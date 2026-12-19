import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { brandWebsite, fetchBrandResource, resolveBrandAddresses, type BrandDial, type BrandResponse } from '../../gateway/brand-network.ts';
import { executeIsolated } from '../../hyperframes.ts';
import { browserAutomation } from '../../shared/browser-executable.ts';
import { BRIEF_ANALYSIS_ERRORS, BRIEF_FACT_KINDS, BRIEF_LIMITS, type BriefAnalysisError, type BriefFactKind } from '../../shared/creative-brief.ts';
import { BriefCheckError, mainColors, type CheckOutput } from './reference-analysis.ts';

export const WEBSITE_LIMITS = { timeoutMs: 30_000, redirects: 5, requests: 120, totalBytes: 25 * 1024 * 1024, parallel: 8, headings: 8 } as const;
/** Kept aside for the logo, so a heavy page cannot use up what is needed to read it. */
const LOGO_RESERVE = { requests: 12, totalBytes: 5 * 1024 * 1024 };
/** Smaller pictures are used only when there is nothing better. */
const GOOD_LOGO_SIZE = 128;
const VIEWPORT = { width: 1440, height: 900 };

export interface CaptureDeps {
  /** Resolves and refuses anything that is not a public address. */
  resolve?: (hostname: string, signal: AbortSignal) => ReturnType<typeof resolveBrandAddresses>;
  dial?: BrandDial;
  limits?: Partial<Record<keyof typeof WEBSITE_LIMITS, number>>;
}
export interface RawCapture { url: string; facts: { kind: BriefFactKind; text: string }[]; logo: boolean; blocked: number; limited?: boolean }

/** All that the capture process and its browser are told about this computer: where system programs are, and one empty folder. */
export function closedEnv(directory: string, platform = process.platform, systemRoot = process.env.SystemRoot ?? 'C:\\Windows'): Record<string, string> {
  return platform === 'win32'
    ? { SystemRoot: systemRoot, PATH: `${systemRoot}\\System32`, USERPROFILE: directory, LOCALAPPDATA: directory, TEMP: directory, TMP: directory }
    : { PATH: '/usr/bin:/bin', HOME: directory, TMPDIR: directory };
}

/** Runs in the page. Page scripts are off, so this reads the document exactly as it was downloaded and laid out. */
function readPage(limit: number) {
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  const meta = (name: string) => clean(document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.getAttribute('content'));
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4 || box.right <= 0 || box.left >= innerWidth || box.bottom + scrollY <= 0) return false;
    return (element as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
  };
  // "Turn on JavaScript" is about this reader, not about the site.
  const notice = /\b(?:enable|turn on|activate)\b.{0,40}\bjavascript\b|\bjavascript\b.{0,20}\b(?:to be enabled|is (?:required|disabled|turned off|not enabled))\b/i;
  const texts = (selector: string) => [...document.querySelectorAll(selector)].filter(visible).map(element => clean((element as HTMLElement).innerText)).filter(text => !notice.test(text));
  /** What the site says about itself to search engines. It is in the HTML as data, so nothing runs. */
  const described: { name: string; description: string; slogan: string; product: boolean }[] = [];
  const collect = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 4 || described.length >= 20) return;
    if (Array.isArray(value)) { for (const item of value.slice(0, 20)) collect(item, depth + 1); return; }
    const item = value as Record<string, unknown>;
    const types = [item['@type']].flat().filter(type => typeof type === 'string').join(' ');
    const text = (key: string) => typeof item[key] === 'string' ? clean(item[key]) : '';
    if (/Organization|Corporation|Business|Brand|Product|WebSite|Application|Service|Store|Restaurant/.test(types)) {
      described.push({ name: text('name'), description: text('description'), slogan: text('slogan'), product: /Product|Application|Service/.test(types) });
    }
    collect(item['@graph'], depth + 1);
    collect(item.mainEntity, depth + 1);
  };
  for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 10)) {
    const source = script.textContent ?? '';
    if (source.length <= 200_000) try { collect(JSON.parse(source), 0); } catch { /* Not valid data. */ }
  }
  const says = (key: 'name' | 'description' | 'slogan') => described.find(item => item[key])?.[key] ?? '';
  const font = (selector: string) => {
    const element = document.querySelector(selector);
    return element ? clean(getComputedStyle(element).fontFamily.split(',')[0].replace(/["']/g, '')) : '';
  };
  const headline = texts('h1')[0] || says('slogan');
  const shown = clean(document.body?.innerText).split(/(?<=[.!?])\s/).filter(text => !notice.test(text)).join(' ');
  const facts = [
    { kind: 'name', text: meta('og:site_name') || says('name') || clean(document.title.split(/[|–—·]/)[0]) },
    { kind: 'headline', text: headline },
    { kind: 'summary', text: meta('description') || meta('og:description') || says('description') || texts('p').find(text => text.length > 40) || '' },
    ...texts('h2, h3').slice(0, limit).map(text => ({ kind: 'detail', text })),
    ...described.filter(item => item.product && item.name).slice(0, 3).map(item => ({ kind: 'detail', text: item.description ? `${item.name}: ${item.description}` : item.name })),
    ...[...new Set([font('h1'), font('body')])].filter(name => !/^(?:system-ui|-apple-system|blinkmacsystemfont|(?:ui-)?(?:sans-)?serif|(?:ui-)?monospace)$/i.test(name)).map(text => ({ kind: 'font', text })),
  ];
  return { facts, limited: shown.length < 120 };
}

/**
 * Runs in the page, after its text was read and before its picture is taken. Scripts never run here, so a loading screen
 * would stay forever and content that fades in would stay invisible. This takes away what covers the window, and shows what is laid out but transparent.
 */
function clearPage() {
  const set = (element: Element, name: string, value: string) => (element as HTMLElement).style.setProperty(name, value, 'important');
  const words = (element: Element) => ((element as HTMLElement).textContent ?? '').replace(/\s+/g, ' ').trim().length;
  const label = (element: Element) => `${element.id} ${element.getAttribute('class') ?? ''} ${element.getAttribute('aria-label') ?? ''}`;
  const all = [...document.body.querySelectorAll('*')].filter(element => !(element instanceof SVGElement) || element instanceof SVGSVGElement).slice(0, 20_000);
  const body = words(document.body);
  for (const root of [document.documentElement, document.body]) { set(root, 'opacity', '1'); set(root, 'visibility', 'visible'); }
  for (const element of all) {
    const style = getComputedStyle(element);
    if (style.display === 'none') continue;
    const box = element.getBoundingClientRect();
    const wide = Math.min(box.right, innerWidth) - Math.max(box.left, 0), high = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
    const covers = wide >= innerWidth * 0.9 && high >= innerHeight * 0.9;
    const loader = /(?:^|[\s_-])(?:pre-?)?load(?:er|ing)(?:$|[\s_-])|preload|splash|spinner/i.test(label(element));
    const above = style.position === 'fixed' || (style.position === 'absolute' && Number(style.zIndex) >= 10);
    // Some sites put the whole page in one fixed box. That box holds the headline or most of the words, so it stays.
    const page = Boolean(element.querySelector('h1, main')) || words(element) > Math.max(400, body / 2);
    const behind = Number(style.zIndex) < 0;
    const notice = (style.position === 'fixed' || style.position === 'sticky' || element.matches('dialog[open], [role="dialog"]'))
      && /cookie|consent|gdpr/i.test(`${label(element)} ${(element.textContent ?? '').slice(0, 2_000)}`) && !element.matches('header, nav') && !element.querySelector('nav');
    if (!page && !behind && ((covers && (above || loader)) || notice)) set(element, 'display', 'none');
  }
  for (const element of all) {
    const own = (element as HTMLElement).style;
    if (element.matches('img[data-src], img[data-lazy-src]') && !/^(?:https?:|\/)/.test(element.getAttribute('src') ?? '')) element.setAttribute('src', (element.getAttribute('data-src') ?? element.getAttribute('data-lazy-src'))!);
    const style = getComputedStyle(element);
    if (style.display === 'none') continue;
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) continue;
    // Menus and tooltips are transparent too, but they float. Content that only waits for a script is in the flow of the page.
    const inFlow = style.position === 'static' || style.position === 'relative';
    const picture = element instanceof HTMLImageElement && Boolean(own.opacity);
    const menu = element.closest('header, nav, [role="menu"], [role="tooltip"], [role="dialog"]');
    if (menu && menu !== element && !element.matches('img, h1, h2')) continue;
    if ((inFlow || picture) && (Number(style.opacity) < 0.1 || (style.visibility === 'hidden' && own.visibility === 'hidden')) && (words(element) > 1 || element.matches('img, video') || element.querySelector('img'))) {
      set(element, 'opacity', '1'); set(element, 'visibility', 'visible'); set(element, 'filter', 'none');
      if (style.transform !== 'none') set(element, 'transform', 'none');
      if (own.clipPath) set(element, 'clip-path', 'none');
      set(element, 'transition', 'none');
      continue;
    }
    // A line of text that a script would slide up out of its own cut-off box.
    const parent = element.parentElement;
    if (own.transform && inFlow && parent?.childElementCount === 1 && words(element) > 1 && /hidden|clip/.test(getComputedStyle(parent).overflowY)) {
      const outer = parent.getBoundingClientRect();
      if (box.top >= outer.bottom - 2 || box.bottom <= outer.top + 2) set(element, 'transform', 'none');
    }
  }
}

/** Where a logo may be, best guess first: either the address of a picture, or a drawing that is part of the page. */
export type LogoSource = { url: string } | { svg: string };
/** Runs in the page. Finds the logo as a file or drawing of its own, so nothing that lies over it can be in the picture. */
function findLogos(): LogoSource[] {
  const found: { rank: number; source: LogoSource }[] = [];
  const name = (document.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ?? document.title.split(/[|–—·:]/)[0]).trim().toLowerCase();
  const home = (link: Element | null) => {
    try { const url = new URL((link as HTMLAnchorElement).href); return url.hostname === location.hostname && url.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?\/?$/i, '/') === '/'; } catch { return false; }
  };
  const drawing = (svg: SVGSVGElement): string | null => {
    const copy = svg.cloneNode(true) as SVGSVGElement;
    const originals = [svg, ...svg.querySelectorAll('*')], copies = [copy, ...copy.querySelectorAll('*')];
    if (originals.length > 2_000) return null;
    const kept = ['color', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stop-color', 'stop-opacity', 'font-family', 'font-size', 'font-weight', 'display'];
    originals.forEach((original, index) => {
      const style = getComputedStyle(original), target = copies[index] as SVGElement;
      // Colors that come from the page's styles have to travel with the drawing.
      for (const key of kept) { const value = style.getPropertyValue(key); if (value && !(key === 'display' && index === 0)) target.style.setProperty(key, value); }
      target.removeAttribute('class');
      const at = target.getAttribute('href') ?? target.getAttribute('xlink:href');
      if (at?.startsWith('#')) {
        const shared = document.getElementById(at.slice(1));
        if (shared && !svg.contains(shared) && !copy.querySelector(`[id="${CSS.escape(at.slice(1))}"]`)) {
          const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs'); defs.append(shared.cloneNode(true)); copy.prepend(defs);
        }
      }
    });
    const box = svg.getBoundingClientRect();
    if (!copy.getAttribute('viewBox')) copy.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    copy.setAttribute('width', String(box.width)); copy.setAttribute('height', String(box.height));
    copy.removeAttribute('style'); copy.style.color = getComputedStyle(svg).color; copy.style.fill = getComputedStyle(svg).fill;
    const text = new XMLSerializer().serializeToString(copy);
    return text.length <= 500_000 ? text : null;
  };
  for (const element of document.querySelectorAll<HTMLElement | SVGSVGElement>('img, svg, [class*="logo" i]')) {
    const svg = element instanceof SVGSVGElement, image = element instanceof HTMLImageElement;
    const box = element.getBoundingClientRect(), top = box.top + scrollY;
    if (box.width < 16 || box.height < 10 || box.width > 900 || box.height > 500) continue;
    const link = element.closest('a'), head = element.closest('header, nav, [role="banner"]');
    const alt = `${element.getAttribute('alt') ?? ''} ${element.getAttribute('aria-label') ?? ''}`.toLowerCase();
    const says = /logo/i.test(`${alt} ${element.id} ${element.getAttribute('class') ?? ''} ${image ? element.currentSrc.split('/').at(-1) : ''}`) || (name.length > 1 && alt.includes(name));
    const layer = element.closest('[class*="load" i], [id*="load" i], [class*="splash" i]');
    const lockup = layer && getComputedStyle(layer).position === 'fixed' && /logo|mark|brand|lockup/i.test(`${element.getAttribute('class') ?? ''} ${element.parentElement?.getAttribute('class') ?? ''}`);
    const rank = lockup ? 2 : home(link) && top < 200 ? 0 : says && (head || top < 200) && (!link || home(link)) ? 1 : head && top < 120 && !link && !element.closest('button') && box.width >= 24 && box.left < innerWidth / 3 ? 3 : home(link) ? 4 : null;
    if (rank === null) continue;
    if (svg) { const text = drawing(element); if (text) found.push({ rank, source: { svg: text } }); }
    else {
      const background = /url\("([^"]+)"\)/.exec(getComputedStyle(element).backgroundImage)?.[1];
      const url = image ? (element.dataset.src && new URL(element.dataset.src, document.baseURI).href) || element.currentSrc || element.src : background;
      if (url) found.push({ rank, source: { url } });
    }
  }
  for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 10)) {
    try {
      const data = JSON.parse((script.textContent ?? '').slice(0, 200_000)) as Record<string, unknown>;
      for (const item of [data, ...[data['@graph'] ?? data].flat()] as Record<string, unknown>[]) {
        const logo = /Organization|Corporation|Business|Brand/.test(String(item?.['@type'])) && item.logo;
        const url = typeof logo === 'string' ? logo : logo && (logo as { url?: unknown }).url;
        if (typeof url === 'string') found.push({ rank: 2, source: { url: new URL(url, document.baseURI).href } });
      }
    } catch { /* Not valid data. */ }
  }
  const icon = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"], link[rel="icon"][type="image/svg+xml"]');
  if (icon?.href) found.push({ rank: 5, source: { url: icon.href } });
  const seen = new Set<string>();
  return found.sort((a, b) => a.rank - b.rank).map(item => item.source).filter(source => { const key = JSON.stringify(source); return !seen.has(key) && seen.add(key); }).slice(0, 8);
}

/** Runs in the page. Draws one picture alone on an empty, transparent page. Resolves to nothing if it cannot be drawn. */
async function drawAlone(address: string) {
  const image = new Image();
  image.src = address;
  try { await image.decode(); } catch { return null; }
  const { naturalWidth: width, naturalHeight: height } = image;
  const vector = address.startsWith('data:image/svg+xml');
  if (!width || !height || (!vector && Math.max(width, height) < 48)) return null;
  const scale = vector ? Math.min(1024 / width, 640 / height) : Math.min(1, 1024 / width, 640 / height);
  for (const sheet of document.querySelectorAll('style, link[rel="stylesheet"]')) sheet.remove();
  document.documentElement.removeAttribute('style'); document.documentElement.removeAttribute('class');
  document.body.removeAttribute('class');
  document.body.style.cssText = 'margin:0;background:transparent';
  document.body.replaceChildren(image);
  image.style.cssText = `display:block;position:absolute;left:0;top:0;width:${Math.max(1, Math.round(width * scale))}px;height:${Math.max(1, Math.round(height * scale))}px`;
  scrollTo(0, 0);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Whether there is nothing to see in a picture: fully transparent, or one color from edge to edge.
 * A logo in one color on a transparent ground has a shape, so it is not blank.
 */
export async function isBlankPicture(picture: Buffer, kind: 'screenshot' | 'logo'): Promise<boolean> {
  const { data, info } = await sharp(picture, { limitInputPixels: 20_000_000 }).ensureAlpha().toColourspace('srgb').resize(400, 400, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const pixels = info.width * info.height, counts = new Map<number, number>();
  for (let at = 0; at < data.length; at += 4) {
    const seen = data[at + 3] < 24 ? -1 : (data[at] >> 4) << 8 | (data[at + 1] >> 4) << 4 | data[at + 2] >> 4;
    counts.set(seen, (counts.get(seen) ?? 0) + 1);
  }
  // One short line of text on a large page is little, but it is not nothing.
  return Math.max(...counts.values()) / pixels > (kind === 'logo' ? 0.995 : 0.9998);
}

/** A light logo on a transparent ground needs a dark ground to be seen. */
async function isLightPicture(picture: Buffer): Promise<boolean> {
  const { data } = await sharp(picture).ensureAlpha().toColourspace('srgb').resize(64, 64, { fit: 'inside' }).raw().toBuffer({ resolveWithObject: true });
  let light = 0, seen = 0, clear = 0;
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3] < 24) { clear++; continue; }
    seen++; light += (data[at] * 0.299 + data[at + 1] * 0.587 + data[at + 2] * 0.114) / 255;
  }
  return clear > 0 && seen > 0 && light / seen > 0.8;
}

/**
 * Read one public page. Node downloads every byte through the checked, pinned transport; the browser only lays it out.
 * Page scripts never run, and anything the browser tries to open by itself ends at a local socket that answers nothing.
 */
export async function captureWebsite(raw: string, directory: string, browserPath: string, outer: AbortSignal, deps: CaptureDeps = {}): Promise<RawCapture> {
  const limits = { ...WEBSITE_LIMITS, ...deps.limits };
  const limit = AbortSignal.timeout(limits.timeoutMs);
  const signal = AbortSignal.any([outer, limit]);
  const resolveOnce = new Map<string, ReturnType<typeof resolveBrandAddresses>>();
  const resolve = (hostname: string) => {
    // One answer per host for the whole capture, so a later DNS change cannot move it to a private address.
    let answer = resolveOnce.get(hostname);
    if (!answer) resolveOnce.set(hostname, answer = (deps.resolve ?? resolveBrandAddresses)(hostname, signal));
    return answer;
  };
  let requests = 0, bytes = 0, blocked = 0, active = 0, reserve = { requests: 0, totalBytes: 0 };
  const waiting: (() => void)[] = [];
  /** Follows redirects itself, checking every hop, so the browser is only ever given a final answer. */
  const download = async (address: string): Promise<BrandResponse & { url: string }> => {
    if (active >= limits.parallel) await new Promise<void>(next => waiting.push(next)); else active++;
    try {
      let url = brandWebsite(address);
      for (let hop = 0; ; hop++) {
        signal.throwIfAborted();
        if (++requests > limits.requests + reserve.requests || bytes > limits.totalBytes + reserve.totalBytes) throw new BriefCheckError('TOO_LARGE');
        const response = await fetchBrandResource(url, signal, resolve, deps.dial);
        bytes += response.body.length;
        if (bytes > limits.totalBytes + reserve.totalBytes) throw new BriefCheckError('TOO_LARGE');
        if (response.status < 300 || response.status >= 400 || !response.headers.location) return { ...response, url };
        if (hop >= limits.redirects) throw new BriefCheckError('BLOCKED', 'too many redirects');
        url = brandWebsite(new URL(response.headers.location, url).href);
      }
    } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };

  let page;
  try { page = await download(raw); } catch (error) {
    if (limit.aborted) throw new BriefCheckError('TIMED_OUT');
    if (error instanceof BriefCheckError) throw error;
    const message = String((error as Error).message);
    throw new BriefCheckError(/private network|public HTTPS|Invalid URL/.test(message) ? 'BLOCKED' : /too large|larger than/i.test(message) ? 'TOO_LARGE' : 'UNREACHABLE', message);
  }
  if (page.status !== 200) throw new BriefCheckError('UNREACHABLE', `status ${page.status}`);
  if (!/^text\/html\b/i.test(page.headers['content-type'] ?? '')) throw new BriefCheckError('UNSUPPORTED_TYPE');

  const deadEnd = net.createServer(socket => { blocked++; socket.on('error', () => {}); socket.destroy(); });
  await new Promise<void>(listening => deadEnd.listen(0, '127.0.0.1', listening));
  const { port } = deadEnd.address() as net.AddressInfo;
  const puppeteer = await browserAutomation(path.resolve(import.meta.dirname, '../..'));
  const browser = await puppeteer.launch({
    executablePath: browserPath, headless: true, timeout: 15_000,
    pipe: true, // No debugging port, and the browser ends with this process.
    env: closedEnv(directory), userDataDir: path.join(directory, 'profile'),
    args: [`--proxy-server=http://127.0.0.1:${port}`, '--proxy-bypass-list=<-loopback>', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--disable-background-networking', '--disable-quic', '--disable-extensions', '--deny-permission-prompts',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
  });
  const close = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const tab = await browser.newPage();
    const session = await tab.createCDPSession();
    await session.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    await tab.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); // The same result on every computer.
    await tab.setJavaScriptEnabled(false);
    await tab.setBypassServiceWorker(true);
    await tab.setViewport({ ...VIEWPORT, deviceScaleFactor: 1 });
    await tab.setRequestInterception(true);
    let served = false;
    tab.on('request', request => void (async () => {
      const type = request.resourceType();
      if (type === 'document' && !served && request.frame() === tab.mainFrame() && request.url() === page.url) {
        served = true;
        await request.respond({ status: 200, body: page.body, headers: { 'content-type': page.headers['content-type'], 'referrer-policy': 'no-referrer',
          'content-security-policy': "sandbox allow-same-origin; script-src 'none'; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; media-src 'none'; form-action 'none'" } });
        return;
      }
      if (request.method() !== 'GET' || !['image', 'stylesheet', 'font'].includes(type)) { blocked++; await request.abort('aborted'); return; } // 'aborted' keeps the page that is shown.
      if (/^data:(?:image|font)\//.test(request.url())) { await request.continue(); return; }
      const response = await download(request.url());
      await request.respond({ status: response.status, body: response.body, headers: {
        ...(response.headers['content-type'] && { 'content-type': response.headers['content-type'] }), 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' } });
    })().catch(async () => { blocked++; if (!request.isInterceptResolutionHandled()) await request.abort().catch(() => {}); }));
    await tab.goto(page.url, { waitUntil: 'domcontentloaded', timeout: limits.timeoutMs });
    await tab.waitForNetworkIdle({ idleTime: 500, timeout: 6_000 }).catch(() => {});
    const read = async () => await tab.evaluate(readPage, limits.headings) as Pick<RawCapture, 'facts' | 'limited'>;
    let { facts, limited } = await read();
    const logos = await tab.evaluate(findLogos); // First: a loading screen often holds the best drawing of the logo.
    await tab.evaluate(clearPage);
    await tab.waitForNetworkIdle({ idleTime: 300, timeout: 3_000 }).catch(() => {});
    // Text that was invisible is used only where the visible page gave no headline.
    if (!facts.some(fact => fact.kind === 'headline' && fact.text)) {
      const shown = await read();
      facts = [...facts, ...shown.facts.filter(fact => fact.kind === 'headline' || fact.kind === 'detail')];
      limited = shown.limited;
    }
    await writeFile(path.join(directory, 'website.png'), await tab.screenshot({ type: 'png' }));
    let hasLogo = false, best = 0;
    // What the page has used is counted as its share, even if it ran over: the logo gets its own.
    reserve = { requests: Math.max(0, requests - limits.requests) + LOGO_RESERVE.requests, totalBytes: Math.max(0, bytes - limits.totalBytes) + LOGO_RESERVE.totalBytes };
    for (const source of logos) {
      signal.throwIfAborted();
      try {
        let address: string;
        if ('svg' in source) address = `data:image/svg+xml;base64,${Buffer.from(source.svg).toString('base64')}`;
        else if (source.url.startsWith('data:image/')) address = source.url;
        else {
          const file = await download(source.url);
          const type = file.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? '';
          if (file.status !== 200 || !type.startsWith('image/')) continue;
          address = `data:${type};base64,${file.body.toString('base64')}`;
        }
        const size = await tab.evaluate(drawAlone, address);
        if (!size || Math.max(size.width, size.height) <= best) continue;
        const drawn = Buffer.from(await tab.screenshot({ type: 'png', omitBackground: true, clip: { x: 0, y: 0, ...size } }));
        if (await isBlankPicture(drawn, 'logo')) continue;
        await writeFile(path.join(directory, 'logo.png'), drawn);
        hasLogo = true;
        best = Math.max(size.width, size.height);
        if (best >= GOOD_LOGO_SIZE) break;
      } catch { signal.throwIfAborted(); /* Not drawable: the next one may be. */ }
    }
    signal.throwIfAborted();
    return { url: page.url, facts, logo: hasLogo, blocked, limited };
  } catch (error) {
    if (limit.aborted) throw new BriefCheckError('TIMED_OUT');
    throw error;
  } finally {
    signal.removeEventListener('abort', close);
    await browser.close().catch(() => {});
    deadEnd.close();
  }
}

const CHILD = fileURLToPath(new URL('./website-capture-child.ts', import.meta.url));

/** Capture in a separate process that is given no credentials, then check everything it wrote before using it. */
export async function runWebsiteCapture(url: string, workDir: string, browserPath: string, signal: AbortSignal, child = CHILD): Promise<CheckOutput> {
  const directory = path.join(workDir, 'site');
  await mkdir(directory, { mode: 0o700 });
  const { code } = await executeIsolated(process.execPath, [child, url, directory, browserPath], directory, {
    env: closedEnv(directory), timeoutMs: WEBSITE_LIMITS.timeoutMs + 8_000, signal,
  }).catch(error => { throw (error as { code?: string }).code === 'COMMAND_TIMEOUT' ? new BriefCheckError('TIMED_OUT') : error; });
  const file = path.join(directory, 'result.json');
  if ((await stat(file).catch(() => null))?.size! > 256 * 1024) throw new BriefCheckError('TOO_LARGE');
  const written = JSON.parse(await readFile(file, 'utf8').catch(() => '{}')) as Partial<RawCapture> & { error?: BriefAnalysisError };
  if (code !== 0 || written.error) throw new BriefCheckError(BRIEF_ANALYSIS_ERRORS.find(known => known === written.error) ?? 'SERVER_ERROR');
  const output: CheckOutput = { images: [], result: { url: brandWebsite(written.url), facts: [], observations: [], images: [], ...(written.limited === true && { limited: true }) } };
  for (const [name, kind] of [['website.png', 'screenshot'], ['logo.png', 'logo']] as const) {
    const source = path.join(directory, name);
    const size = (await stat(source).catch(() => null))?.size;
    if (!size || size > 20_000_000) continue;
    // Drawn again, so what is stored is a plain picture whatever was in the file.
    const { data, info } = await sharp(source, { limitInputPixels: 20_000_000 }).png().toBuffer({ resolveWithObject: true });
    if (await isBlankPicture(data, kind)) continue;
    output.images.push({ name, bytes: data, mimeType: 'image/png' });
    output.result.images.push({ name, kind, width: info.width, height: info.height, mimeType: 'image/png', ...(kind === 'logo' && await isLightPicture(data) && { light: true }) });
    if (kind === 'screenshot') for (const color of await mainColors([data])) output.result.facts.push({ id: '', kind: 'color', text: color });
  }
  const missing = (['screenshot', 'logo'] as const).filter(kind => !output.result.images.some(image => image.kind === kind));
  if (missing.length) output.result.missing = missing;
  const seen = new Set<string>();
  const facts = (Array.isArray(written.facts) ? written.facts : []).filter(fact => BRIEF_FACT_KINDS.includes(fact?.kind) && typeof fact.text === 'string')
    .map(({ kind, text }) => ({ id: '', kind, text: text.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, BRIEF_LIMITS.fact) }))
    .filter(({ kind, text }) => text && !seen.has(`${kind}:${text}`) && seen.add(`${kind}:${text}`));
  output.result.facts = [...facts, ...output.result.facts].slice(0, 20).map((fact, index) => ({ ...fact, id: `f${index + 1}` }));
  await rm(directory, { recursive: true, force: true });
  return output;
}

/** The whole job of the child process. */
export async function captureChild(deps: CaptureDeps = {}): Promise<void> {
  const [url, directory, browserPath] = process.argv.slice(2);
  const stop = new AbortController();
  process.on('SIGTERM', () => { stop.abort(); setTimeout(() => process.exit(1), 2_000).unref(); });
  let result: RawCapture | { error: BriefAnalysisError };
  try { result = await captureWebsite(url, directory, browserPath, stop.signal, deps); } catch (error) {
    console.error(error);
    result = { error: error instanceof BriefCheckError ? error.code : 'SERVER_ERROR' };
  }
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(result));
  process.exit(0);
}

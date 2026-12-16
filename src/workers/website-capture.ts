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
  const logo = [...document.querySelectorAll('header img, header svg, nav img, nav svg, a[href="/"] img, a[href="/"] svg, img[class*="logo" i], img[alt*="logo" i], img[src*="logo" i], svg[class*="logo" i]')]
    .find(element => { const box = element.getBoundingClientRect(); return visible(element) && box.width >= 16 && box.height >= 12 && box.width <= 800 && box.height <= 400 && box.top < innerHeight; });
  logo?.setAttribute('data-om-logo', '');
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
  let requests = 0, bytes = 0, blocked = 0, active = 0;
  const waiting: (() => void)[] = [];
  /** Follows redirects itself, checking every hop, so the browser is only ever given a final answer. */
  const download = async (address: string): Promise<BrandResponse & { url: string }> => {
    if (active >= limits.parallel) await new Promise<void>(next => waiting.push(next)); else active++;
    try {
      let url = brandWebsite(address);
      for (let hop = 0; ; hop++) {
        signal.throwIfAborted();
        if (++requests > limits.requests || bytes > limits.totalBytes) throw new BriefCheckError('TOO_LARGE');
        const response = await fetchBrandResource(url, signal, resolve, deps.dial);
        bytes += response.body.length;
        if (bytes > limits.totalBytes) throw new BriefCheckError('TOO_LARGE');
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
    const { facts, limited } = await tab.evaluate(readPage, limits.headings) as Pick<RawCapture, 'facts' | 'limited'>;
    await writeFile(path.join(directory, 'website.png'), await tab.screenshot({ type: 'png' }));
    const logo = await tab.$('[data-om-logo]');
    let hasLogo = false;
    if (logo) {
      try { await writeFile(path.join(directory, 'logo.png'), await logo.screenshot({ type: 'png', omitBackground: true })); hasLogo = true; } catch { /* Not drawable. */ }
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
    output.images.push({ name, bytes: data, mimeType: 'image/png' });
    output.result.images.push({ name, kind, width: info.width, height: info.height, mimeType: 'image/png' });
    if (kind === 'screenshot') for (const color of await mainColors([data])) output.result.facts.push({ id: '', kind: 'color', text: color });
  }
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

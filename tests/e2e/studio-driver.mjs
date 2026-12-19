/** Starts a separate Motion Studio and drives its page in Chrome, the way a person would. */
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';

export const exec = promisify(execFile);
export const repo = fileURLToPath(new URL('../../', import.meta.url));
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export class Studio {
  constructor({ home, port, programs, memoryUrl }) {
    Object.assign(this, { home, port, programs, memoryUrl, base: `http://127.0.0.1:${port}`, codex: path.join(home, 'scripted') });
  }
  env(extra) {
    const { GENIFFY_API_KEY: _key, ...env } = process.env;
    return { ...env, MOTION_STUDIO_PORT: String(this.port), MOTION_STUDIO_HOME: path.join(this.home, 'data'), MOTION_STUDIO_ALLOW_TEMPORARY: '1',
      CODEX_BIN: path.join(this.codex, 'codex'), GENIFFY_BASE_URL: this.memoryUrl, GENIFFY_API_KEY: 'stand-in', ...extra };
  }
  async prepare() {
    await mkdir(path.join(this.codex, 'runs'), { recursive: true });
    const script = pathToFileURL(path.join(repo, 'tests/e2e/scripted-codex.mjs')).href;
    await writeFile(path.join(this.codex, 'codex'), `#!${process.execPath}\nimport(${JSON.stringify(script)}).then(({ scriptedCodex }) => scriptedCodex(${JSON.stringify(this.codex)}));\n`);
    await chmod(path.join(this.codex, 'codex'), 0o755);
    await this.plan({});
    // The two downloaded programs are large, so a repeated test may use those of an earlier one.
    if (this.programs) { await mkdir(path.join(this.home, 'data'), { recursive: true, mode: 0o700 }); if (!existsSync(path.join(this.home, 'data/programs'))) await symlink(this.programs, path.join(this.home, 'data/programs')); }
  }
  /** What the scripted agent does in its next run. */
  plan(plan) { return writeFile(path.join(this.codex, 'plan.json'), JSON.stringify(plan)); }
  async lastRun() {
    const names = (await readdir(path.join(this.codex, 'runs'))).sort();
    return names.length ? JSON.parse(await readFile(path.join(this.codex, 'runs', names.at(-1)), 'utf8')) : null;
  }
  async launcher(command, extra) {
    const child = spawn(process.execPath, ['scripts/motion-studio.mjs', command], { cwd: repo, env: this.env(extra), stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { text += chunk; });
    const [code] = await once(child, 'exit');
    return { code, text };
  }
  async start(extra) { const { code, text } = await this.launcher('start', extra); if (code) throw new Error(text); return text; }
  async stop() { const { code, text } = await this.launcher('stop'); if (code) throw new Error(text); return text; }
  async api(method, url, body) {
    const response = await fetch(this.base + url, { method, headers: { Origin: this.base, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    const text = await response.text();
    if (!response.ok) throw Object.assign(new Error(`${method} ${url} returned ${response.status}: ${text.slice(0, 300)}`), { status: response.status });
    return text ? JSON.parse(text) : null;
  }
  async film(projectId) { return JSON.parse(await (await fetch(`${this.base}/api/projects/${projectId}/files/index.html`)).text()).content; }
}

export async function openBrowser({ visible = false } = {}) {
  return puppeteer.launch({ executablePath: process.env.CHROME_PATH || CHROME, headless: !visible, defaultViewport: null, args: ['--no-first-run', '--window-size=1460,1000', '--autoplay-policy=no-user-gesture-required'] });
}

/** Finds controls by the name a person reads, waits for them, and collects every page error and failed request. */
export class Page {
  static async open(browser, studio, route, { width = 1440, height = 900, scheme = 'dark', out, problems }) {
    const page = await browser.newPage();
    await page.setViewport({ width, height });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    const self = Object.assign(new Page(), { page, studio, out, problems, allowed: [] });
    const report = text => { if (!self.allowed.some(pattern => pattern.test(text))) problems.push(`${new URL(page.url()).pathname}: ${text.slice(0, 300)}`); };
    page.on('pageerror', error => report(`page error: ${error}`));
    page.on('console', message => { if (message.type() === 'error') report(`console: ${message.text()}`); });
    page.on('response', response => { if (response.status() >= 400) report(`${response.status()} ${response.request().method()} ${response.url().slice(0, 160)}`); });
    page.on('requestfailed', request => { if (!/ERR_ABORTED/.test(request.failure()?.errorText ?? '')) report(`failed: ${request.failure()?.errorText} ${request.url().slice(0, 160)}`); });
    await self.go(route);
    return self;
  }
  async go(route) { await this.page.goto(this.studio.base + route, { waitUntil: 'networkidle2', timeout: 60_000 }); }
  async reload() { await this.page.reload({ waitUntil: 'networkidle2', timeout: 60_000 }); }
  text(selector = 'body') { return this.page.evaluate(name => document.querySelector(name)?.innerText ?? '', selector); }
  async until(text, { ms = 30_000, within = 'body' } = {}) {
    const any = [text].flat();
    try { await this.page.waitForFunction((name, list) => { const now = document.querySelector(name)?.innerText ?? ''; return list.some(item => now.includes(item)); }, { timeout: ms, polling: 200 }, within, any); } catch {
      throw new Error(`"${any.join('" or "')}" did not appear. The page says: ${(await this.text(within)).replace(/\s+/g, ' ').slice(0, 900)}`);
    }
  }
  async find(label, { within = 'body', ms = 15_000, last = false, partial = false } = {}) {
    try {
      const handle = await this.page.waitForFunction((name, wanted, takeLast, part) => {
        const roots = [...document.querySelectorAll(name)], same = text => part ? text?.includes(wanted) : text === wanted;
        const found = roots.flatMap(root => [...root.querySelectorAll('button,a[href],summary,input,textarea,[role=tab],[role=menuitem],[role=menuitemradio],[role=option],[role=switch],[role=checkbox],[role=combobox]')])
          .filter(item => item.checkVisibility({ visibilityProperty: true }) && !item.disabled && (same(item.getAttribute('aria-label')) || same(item.labels?.[0]?.textContent.trim()) || same(item.textContent.trim().replace(/\s+/g, ' '))));
        return takeLast ? found.at(-1) : found[0];
      }, { timeout: ms, polling: 150 }, within, label, last, partial);
      return handle.asElement();
    } catch { throw new Error(`No "${label}" to press. The page says: ${(await this.text(within)).replace(/\s+/g, ' ').slice(0, 900)}`); }
  }
  async press(label, options) {
    const item = await this.find(label, options);
    await item.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await item.click();
    await sleep(350);
  }
  async has(label, options) { return this.find(label, { ms: 800, ...options }).then(() => true, () => false); }
  async type(label, text, options) {
    const field = await this.find(label, options);
    await field.click({ count: 3 });
    await field.evaluate(node => node.select?.());
    await this.page.keyboard.press('Backspace');
    await field.type(text);
  }
  async choose(label, option, options) { await this.press(label, options); await this.press(option, { partial: true, within: '[role=listbox],[role=menu]' }); }
  /** Moves the focus with the Tab key only, the way a person without a mouse does. Returns whether the focus can be seen there. */
  async tabTo(label, { most = 120 } = {}) {
    for (let i = 0; i < most; i++) {
      await this.page.keyboard.press('Tab');
      const at = await this.page.evaluate(() => {
        const item = document.activeElement, text = value => value?.trim().replace(/\s+/g, ' ');
        const seen = [item, item.closest('label,.om-field,.om-brief-composer') ?? item].some(node => { const style = getComputedStyle(node); return (style.outlineStyle !== 'none' && style.outlineWidth !== '0px') || style.boxShadow !== 'none' || node.matches(':focus-visible') && style.borderColor !== ''; });
        return { names: [text(item.getAttribute('aria-label')), text(item.textContent)], seen };
      });
      if (at.names.includes(label)) return at.seen;
    }
    throw new Error(`the Tab key never reached "${label}"`);
  }
  async upload(label, ...files) { const input = await this.page.waitForSelector(`input[type=file][aria-label="${label}"]`); await input.uploadFile(...files); }
  async shot(name) { await this.page.screenshot({ path: path.join(this.out, `${name}.png`) }); }
  async close() { await this.page.close(); }
}

/** An agent outside the app: it has only the address and the token from the connection page. */
export async function connectAgent(url, token) {
  let session, sequence = 0;
  const call = async (method, params, notify) => {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...(session && { 'Mcp-Session-Id': session }) },
      body: JSON.stringify({ jsonrpc: '2.0', ...(!notify && { id: ++sequence }), method, params }) });
    session = response.headers.get('mcp-session-id') || session;
    if (notify) return null;
    if (!response.ok) throw new Error(`${method} returned ${response.status}`);
    const { result, error } = JSON.parse(await response.text());
    if (error) throw new Error(error.message);
    return result;
  };
  await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'outside-agent', version: '1' } });
  await call('notifications/initialized', {}, true);
  return { tools: async () => (await call('tools/list', {})).tools.map(tool => tool.name),
    async tool(name, args) { const result = await call('tools/call', { name, arguments: args }); if (result.isError) throw new Error(result.content?.[0]?.text); return result.structuredContent; } };
}

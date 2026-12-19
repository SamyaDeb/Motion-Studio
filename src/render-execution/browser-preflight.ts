import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import puppeteer from 'puppeteer-core';
import { guestHealthFailure, type GuestHealthStage } from './guest-health.ts';

export const ISOLATED_BROWSER_PATH = '/app/deploy/render-execution/chromium';

async function siteServer(host: string, html: () => string): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return { server, url: `http://${host}:${(server.address() as AddressInfo).port}/` };
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise(resolve => server.close(() => resolve()));
}

/** Chromium 156's status page is a fixed contract, not a substring check. */
export function assertChromiumSandboxStatus(diagnostic: string): void {
  const required = new Map([
    ['Layer 1 Sandbox', 'Namespace'],
    ['PID namespaces', 'Yes'],
    ['Network namespaces', 'Yes'],
    ['Seccomp-BPF sandbox', 'Yes'],
    ['Seccomp-BPF sandbox supports TSYNC', 'Yes'],
  ]);
  const yama = new Set([
    'Ptrace Protection with Yama LSM (Broker)',
    'Ptrace Protection with Yama LSM (Non-broker)',
  ]);
  const lines = diagnostic.split(/\r?\n/).filter(line => line.trim() !== '');
  const invalid = () => new Error('Chromium runtime sandbox diagnostics did not pass');
  if (lines.shift() !== 'Sandbox Status' || lines.pop() !== 'You are adequately sandboxed.') throw invalid();
  const seen = new Set<string>();
  for (const line of lines) {
    const [label, value, ...extra] = line.split('\t');
    if (label === undefined || value === undefined || extra.length || seen.has(label)) throw invalid();
    if (required.has(label)) {
      if (required.get(label) !== value) throw invalid();
    } else if (!yama.has(label) || (value !== 'Yes' && value !== 'No')) {
      throw invalid();
    }
    seen.add(label);
  }
  if ([...required.keys()].some(label => !seen.has(label))) throw invalid();
}

/** Fixed local fixture: prove actual Linux namespace/seccomp diagnostics and OOPIF site isolation. */
export async function verifyBrowserSandbox(signal: AbortSignal): Promise<void> {
  let stage: GuestHealthStage = 'chromium-sandbox';
  try {
    await verifyBrowserSandboxChecks(signal, value => { stage = value; });
  } catch (error) {
    throw guestHealthFailure(stage, error);
  }
}

async function verifyBrowserSandboxChecks(signal: AbortSignal, setStage: (stage: GuestHealthStage) => void): Promise<void> {
  if (process.platform !== 'linux' || process.getuid?.() === 0) {
    throw new Error('Isolated Chromium requires non-root Linux');
  }
  signal.throwIfAborted();
  const browser = await puppeteer.launch({
    executablePath: ISOLATED_BROWSER_PATH,
    headless: true,
    timeout: 15_000,
    args: ['--site-per-process', '--disable-dev-shm-usage'],
  });
  const onAbort = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const page = await browser.newPage();
    await page.goto('chrome://sandbox', { timeout: 5000 });
    const diagnostic = await page.evaluate(() => document.body.innerText);
    assertChromiumSandboxStatus(diagnostic);
    setStage('oopif');
    const child = await siteServer('127.0.0.2', () => '<!doctype html><p>Child site</p>');
    try {
      const parent = await siteServer('127.0.0.1', () => `<!doctype html><iframe src="${child.url}"></iframe>`);
      try {
        await page.goto(parent.url, { timeout: 5000, waitUntil: 'load' });
        const session = await browser.target().createCDPSession();
        try {
          const { targetInfos } = await session.send('Target.getTargets');
          if (!targetInfos.some(target => target.type === 'iframe' && target.url === child.url)) {
            throw new Error('Chromium did not create an isolated cross-site iframe target');
          }
          setStage('chromium-sandbox');
          const { processInfo } = await session.send('SystemInfo.getProcessInfo');
          const renderers = processInfo.filter(info => info.type === 'renderer');
          const browserProcess = processInfo.find(info => info.type === 'browser');
          const filters = (status: string) => Number(/^Seccomp_filters:\s*(\d+)/m.exec(status)?.[1]);
          if (!browserProcess || renderers.length < 2) throw new Error('Chromium renderer processes not observable');
          const parentFilters = filters(await readFile(`/proc/${browserProcess.id}/status`, 'utf8'));
          for (const renderer of renderers) {
            const status = await readFile(`/proc/${renderer.id}/status`, 'utf8');
            const namespacePids = /^NSpid:\s*(.+)$/m.exec(status)?.[1]?.trim().split(/\s+/) ?? [];
            if (!/^Seccomp:\s*2$/m.test(status) || !(filters(status) > parentFilters) || namespacePids.length < 2) {
              throw new Error('Actual Chromium renderer sandbox not verified');
            }
          }
        } finally {
          await session.detach();
        }
      } finally {
        await closeServer(parent.server);
      }
    } finally {
      await closeServer(child.server);
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', onAbort);
    await browser.close().catch(() => {});
  }
}

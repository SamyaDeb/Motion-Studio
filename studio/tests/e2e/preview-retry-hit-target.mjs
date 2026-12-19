// Run against a disposable dev-auth stack containing Welcome and an isolated preview origin.
import assert from 'node:assert/strict';
import { launchStudioChrome } from './chrome-executable.mjs';
import { inputPoint } from './preview-receipt-harness.mjs';

const origin = new URL(process.env.STUDIO_URL).origin;
const projects = `${origin}/motion-api/projects`;
const live = 'iframe[title="Composition preview"]:not([tabindex="-1"])';
const overlays = '[data-preview-edit-overlays]';
const canvas = `${overlays} [aria-label="Composition canvas"]`;
const { browser } = await launchStudioChrome();
let id;
try {
  const created = await fetch(projects, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectType: 'template', templateId: 'openmotion-welcome', title: 'E2E preview retry', requestId: crypto.randomUUID(), selectActive: false }) });
  assert.ok(created.ok, `Create disposable project: HTTP ${created.status}`);
  id = (await created.json()).projectId;
  assert.ok(id);
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1650, height: 950 });
  await page.evaluateOnNewDocument(() => {
    if (window === top) localStorage.setItem('motion.studio.locale', 'en');
  });

  const docPath = `/api/projects/${id}/preview`;
  let failedDocument = false;
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    if (!failedDocument && request.isNavigationRequest() && url.origin !== origin && url.pathname === docPath) {
      failedDocument = true;
      return request.respond({ status: 500, contentType: 'text/html', body: '<!doctype html><title>Injected preview failure</title>' });
    }
    return request.continue();
  });
  await page.goto(`${origin}/editor/${id}?project=${id}#project/${id}?v=1&t=26.367&tab=design&rc=0`, { waitUntil: 'domcontentloaded' });
  const retry = await page.waitForSelector('[data-testid="composition-preview-error"] button', { visible: true, timeout: 60_000 });
  assert.equal(await retry.evaluate(button => button.textContent.trim()), 'Retry preview');
  assert.ok(failedDocument, 'Expected an isolated preview document to fail');

  const layer = await page.waitForSelector(overlays);
  const editor = await page.waitForSelector(canvas);
  // The canvas covers the recovery panel. Check real hit testing before clicking,
  // rather than invoking the button handler through the DOM.
  const hit = await retry.evaluate(button => {
    const rect = button.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { button: target?.closest('button') === button, target: target?.getAttribute('aria-label') || target?.tagName };
  });
  assert.ok(hit.button, `Retry preview is covered by ${hit.target}`);
  assert.equal(await layer.evaluate(node => getComputedStyle(node).visibility), 'hidden');
  assert.equal(await editor.evaluate(node => getComputedStyle(node).visibility), 'hidden');
  const before = await editor.boundingBox();
  assert.ok(before?.width > 0 && before?.height > 0, 'Suspended canvas must retain layout');

  await retry.click();
  await page.waitForSelector('[data-testid="composition-preview-error"]', { hidden: true });
  const iframe = await page.waitForSelector(`${live}[data-clip-painted="true"]`, { timeout: 60_000 });
  const frame = await iframe.contentFrame();
  assert.notEqual(new URL(frame.url()).origin, origin, 'Recovered preview must stay isolated');
  await frame.waitForFunction(() => !!window.__player && !!document.querySelector('#editor-name'));
  await page.waitForFunction((node, selector) => node === document.querySelector(selector) &&
    getComputedStyle(node).visibility === 'visible', {}, layer, overlays);
  assert.ok(await editor.evaluate((node, selector) => node === document.querySelector(selector) &&
    getComputedStyle(node).visibility === 'visible', canvas), 'The same canvas must be visible again');
  const { x, y } = await inputPoint(page, 'editor-name');
  await page.mouse.click(x, y);
  await page.waitForFunction(() => location.hash.includes('selId=editor-name'));
  console.log('Retry preview accepted a real click; the isolated preview and the same editing canvas recovered.');
} finally {
  await browser.close();
  if (id) {
    const trash = await fetch(`${projects}/${id}/trash`, { method: 'POST' });
    if (trash.ok) await fetch(`${projects}/${id}`, { method: 'DELETE' });
  }
}

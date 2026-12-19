// Standalone Chromium regression for the browser's actual cross-tab storage notification.
// Run with: node studio/tests/e2e/private-cache-account-boundary.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { launchStudioChrome } from './chrome-executable.mjs';

const source = await readFile(new URL('../../src/motion/swrCache.ts', import.meta.url), 'utf8');
const module = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;
const server = createServer((request, response) => {
  if (request.url === '/cache.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    response.end(module);
  } else {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end('<!doctype html><script type="module">import * as cache from "/cache.js"; window.fixtureCache = cache;</script>');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  ({ browser } = await launchStudioChrome());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const first = await browser.newPage();
  const second = await browser.newPage();
  await Promise.all([first.goto(origin), second.goto(origin)]);
  await Promise.all([first.waitForFunction('Boolean(window.fixtureCache)'), second.waitForFunction('Boolean(window.fixtureCache)')]);
  await second.evaluate(() => {
    window.boundaries = [];
    window.fixtureCache.subscribeAccountBoundaryChange(signedOut => window.boundaries.push(signedOut));
  });
  await first.evaluate(() => {
    window.fixtureCache.setPrivateSwrIdentity({ userId: 'fixture', workspaceId: 'workspace' });
    window.fixtureCache.writeSwrCache('public', 'sample', 'public snapshot');
    window.fixtureCache.writeSwrCache('private', 'sample', 'private snapshot');
  });
  await second.waitForFunction(() => window.fixtureCache.getPrivateSwrIdentity() === 'fixture:workspace' && window.boundaries.length === 1);
  assert.deepEqual(await second.evaluate(() => window.boundaries), [false]);
  assert.equal(await second.evaluate(() => window.fixtureCache.readSwrCache('private', 'sample')), 'private snapshot');
  await second.evaluate(() => { window.previousSignal = window.fixtureCache.getPrivateCacheSignal(); });
  await first.evaluate(() => window.fixtureCache.clearPrivateSwrCache('logout'));
  await second.waitForFunction(() => window.previousSignal.aborted && window.fixtureCache.getPrivateSwrIdentity() === null && window.boundaries.length === 2);
  assert.deepEqual(await second.evaluate(() => window.boundaries), [false, true]);
  assert.equal(await second.evaluate(() => window.fixtureCache.readSwrCache('private', 'sample')), null);
  assert.equal(await second.evaluate(() => window.fixtureCache.readSwrCache('public', 'sample')), 'public snapshot');
  await first.evaluate(() => {
    window.fixtureCache.setPrivateSwrIdentity({ userId: 'fixture', workspaceId: 'new-workspace' });
    window.fixtureCache.writeSwrCache('private', 'sample', 'new workspace snapshot');
  });
  await second.waitForFunction(() => window.fixtureCache.getPrivateSwrIdentity() === 'fixture:new-workspace' && window.boundaries.length === 3);
  assert.equal(await second.evaluate(() => window.fixtureCache.readSwrCache('private', 'sample')), 'new workspace snapshot');
  await first.evaluate(() => window.fixtureCache.clearPrivateSwrCache('unauthorized'));
  await second.waitForFunction(() => window.fixtureCache.getPrivateSwrIdentity() === null && window.boundaries.length === 4);
  assert.deepEqual(await second.evaluate(() => window.boundaries), [false, true, false, false]);
  console.log('Cross-tab private cache retirement passed.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}

/**
 * The full browser test of Motion Studio: real launcher, database, storage, renderer and Chrome, with a scripted agent
 * and a local stand-in for the memory service. Nothing here uses Codex, Claude or Geniffy.
 *
 *   npm run test:motion                     all parts, in a new folder that is removed afterwards
 *   npm run test:motion -- --show           with a visible browser
 *   npm run test:motion -- --out <folder>   keep pictures, films and the report there
 *   npm run test:motion -- --programs <folder>   use Chrome and FFmpeg that an earlier copy downloaded
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openBrowser, sleep, Studio } from './studio-driver.mjs';
import { scriptedMemory } from './scripted-memory.mjs';
import { parts } from './studio-parts.mjs';

const { values } = parseArgs({ options: { show: { type: 'boolean' }, out: { type: 'string' }, programs: { type: 'string' }, home: { type: 'string' }, only: { type: 'string' }, keep: { type: 'boolean' }, port: { type: 'string', default: '4673' } } });
const home = values.home ? path.resolve(values.home) : await mkdtemp(path.join(tmpdir(), 'motion-e2e-'));
const out = path.resolve(values.out ?? path.join(home, 'result'));
await mkdir(out, { recursive: true });
const memory = await scriptedMemory(Number(values.port) + 50);
const studio = new Studio({ home, port: Number(values.port), programs: values.programs && path.resolve(values.programs), memoryUrl: memory.url });
await studio.prepare();
const browser = await openBrowser({ visible: values.show });
const problems = [], results = [], shared = {};
const wanted = values.only?.split(',');
const began = Date.now();
try {
  for (const [name, work] of Object.entries(parts)) {
    if (wanted && !wanted.includes(name) && name !== 'start') continue;
    const from = Date.now(), checks = [], before = problems.length;
    const context = { studio, browser, memory, out, problems, shared, check(what, pass, detail) { checks.push({ what, pass: Boolean(pass), ...(!pass && { detail }) }); console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${what}${pass ? '' : ` — ${JSON.stringify(detail)}`}`); } };
    console.log(name);
    try { await work(context); } catch (error) { context.check('finished', false, String(error.stack ?? error).slice(0, 1500)); for (const page of (await browser.pages()).slice(-1)) await page.screenshot({ path: path.join(out, `failed-${name}.png`) }).catch(() => {}); }
    for (const page of (await browser.pages()).slice(1)) await page.close().catch(() => {});
    context.check('no page errors and no failed requests', problems.length === before, problems.slice(before));
    results.push({ part: name, seconds: Math.round((Date.now() - from) / 1000), passed: checks.every(item => item.pass), checks });
  }
} finally {
  await browser.close();
  const failed = results.flatMap(result => result.checks).filter(item => !item.pass).length;
  await writeFile(path.join(out, 'report.json'), JSON.stringify({ agent: 'scripted', memory: 'local stand-in', date: new Date().toISOString(), seconds: Math.round((Date.now() - began) / 1000), results }, null, 1));
  console.log(`\n${results.filter(result => result.passed).length} of ${results.length} parts passed, ${failed} failed checks. Pictures and report: ${out}`);
  if (!values.keep) { await studio.stop().catch(error => console.error(error.message)); await sleep(200); }
  await memory.close();
  if (!values.home && !values.keep && values.out) await rm(home, { recursive: true, force: true });
  process.exitCode = failed || !results.length ? 1 : 0;
}

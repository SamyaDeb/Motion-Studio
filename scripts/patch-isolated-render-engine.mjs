import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve('node_modules');
const check = process.argv.includes('--check');
const version = JSON.parse(await readFile(path.join(root, 'hyperframes/package.json'), 'utf8')).version;
if (version !== '0.9.7') throw new Error('Review isolated Chromium patch for new Hyperframes version');

function replaceExact(source, from, to, count) {
  if (source.split(from).length - 1 !== count) {
    throw new Error('Pinned isolated Chromium patch no longer matches its source');
  }
  return source.replaceAll(from, to);
}

async function patch(file, patches) {
  const target = path.join(root, file);
  let code = await readFile(target, 'utf8');
  for (const [from, to, count] of patches) code = replaceExact(code, from, to, count);
  if (!check) await writeFile(target, code);
}

await patch('hyperframes/dist/chunk-IAZ2A7D6.js', [
  ['    "--no-sandbox",\n', '', 3],
  ['    "--disable-setuid-sandbox",\n', '', 3],
  ['    "--no-zygote",\n', '', 2],
  ['--disable-features=AudioServiceOutOfProcess,IsolateOrigins,site-per-process,Translate,BackForwardCache,IntensiveWakeUpThrottling',
    '--disable-features=Translate,BackForwardCache,IntensiveWakeUpThrottling', 1],
  ['  const args = options.args ?? [];\n  const missing = [SINGLE_PROCESS, CPU_COMPOSITING].filter((flag) => !args.includes(flag));\n  return { ...options, pipe: true, args: [...args, ...missing] };',
    '  throw new Error("Single-process Chromium fallback is disabled in isolated rendering");', 1],
]);
await patch('hyperframes/dist/chunk-WE42NVH7.js', [
  ['["--no-sandbox", "--dump-dom", "about:blank"]', '["--headless", "--dump-dom", "about:blank"]', 1],
]);
await patch('hyperframes/dist/capture-FCLAEX5L.js', [
  ['    ...needsLinuxSandboxException ? ["--no-sandbox"] : [],\n', '', 1],
]);
await patch('puppeteer-core/lib/puppeteer/node/ChromeLauncher.js', [
  ["                    'IsolateSandboxedIframes',\n", '', 1],
]);
console.log(check ? 'Pinned isolated Chromium patch matches' : 'Pinned isolated Chromium patch applied');

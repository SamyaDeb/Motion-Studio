import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http, { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import dgram from 'node:dgram';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pluginRoot, runHyperframesIsolated } from '../../hyperframes.ts';
import { localizeGsap } from '../../shared/gsap-address.ts';
import { classifyRenderFailure } from '../../shared/render-failure.ts';
import { safeBrowserArgs, startRenderGate } from '../../shared/render-gate.mjs';
import { bundlePreviewInMemory } from '../../src/studio/engine/preview-bundler.ts';
import { InMemoryVirtualProject } from '../../src/studio/virtual-project-store.ts';
import { oneRenderAtATime, withLocalRender } from '../../src/workers/local-render.ts';
import { buildRenderExportArgs, defaultRenderCompositionThumbnail } from '../../src/workers/render-operations.ts';
import { buildRenderSubprocessEnv } from '../../src/workers/render-env.ts';

const base = '/api/vendor/gsap/';

describe('bundled GSAP instead of a public address', () => {
  it('replaces every GSAP 3 address and nothing else', () => {
    for (const address of [
      'https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js', 'https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js',
      'https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js', 'https://cdn.jsdelivr.net/npm/gsap/dist/gsap.min.js',
      '//unpkg.com/gsap@^3.12/dist/gsap.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js',
    ]) assert.equal(localizeGsap(`<script src="${address}"></script>`, base), `<script src="${base}gsap.min.js"></script>`, address);
    for (const text of [
      '<script src="https://cdn.jsdelivr.net/npm/gsap@2.1.3/dist/gsap.min.js"></script>', '<script src="https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js"></script>',
      '<script src="./vendor/gsap-3.14.2/dist/gsap.min.js"></script>', '<script src="https://example.com/gsap@3.15.0/dist/gsap.min.js"></script>',
    ]) assert.equal(localizeGsap(text, base), text);
  });
  it('drops a checksum that was written for the original file', () => {
    assert.equal(localizeGsap('<script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js" integrity="sha384-x" crossorigin="anonymous" defer></script>', base),
      `<script src="${base}gsap.min.js" defer></script>`);
  });
});

describe('offline preview', () => {
  const project = () => {
    const html = '<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script></head><body><div data-composition-id="main" data-start="0" data-duration="2" data-width="320" data-height="180" style="font-family:Some Web Font"></div></body></html>';
    return new InMemoryVirtualProject({ projectId: 'p', projectName: 'p', revision: 'r', textContents: new Map([['index.html', html]]),
      files: [{ path: 'index.html', blobScope: 'workspace', sha256: 'a'.repeat(64), sizeBytes: html.length, mimeType: 'text/html', isText: true, updatedAt: new Date(0), metadata: null }] });
  };
  it('plays with the bundled GSAP and asks the internet for nothing', async () => {
    const asked: string[] = []; const fetchImpl = (async (input: RequestInfo | URL) => { asked.push(String(input)); return new Response('', { status: 404 }); }) as typeof fetch;
    const local = await bundlePreviewInMemory(project(), { gsapBaseUrl: base, offline: true, fetchImpl });
    assert.doesNotMatch(local!, /src="https?:/);
    assert.match(local!, /src="\/api\/vendor\/gsap\/gsap\.min\.js"/);
    assert.deepEqual(asked, []);
    const hosted = await bundlePreviewInMemory(project(), { gsapBaseUrl: base, fetchImpl });
    assert.match(hosted!, /src="https:\/\/cdn\.jsdelivr\.net\/npm\/gsap@3\.14\.2/);
  });
});

describe('Chrome options of a local render', () => {
  it('never starts Chrome without its sandbox or with another way out', () => {
    const args = safeBrowserArgs(['--headless=new', '--no-sandbox', '--disable-setuid-sandbox', '--no-zygote', '--single-process', '--disable-web-security',
      '--proxy-server=direct://', '--proxy-bypass-list=*', '--webrtc-ip-handling-policy=default', '--disable-features=Translate,IsolateOrigins,site-per-process', 'about:blank'], 4100);
    assert.doesNotMatch(args.join('\n'), /sandbox|zygote|single-process|web-security|direct:|policy=default|IsolateOrigins/);
    assert.ok(args.includes('--disable-features=Translate') && args.includes('--proxy-server=http://127.0.0.1:4100') && args.includes('--proxy-bypass-list=<-loopback>'));
    assert.equal(args.at(-1), 'about:blank');
  });
});

describe('render gate', () => {
  it('passes on the render\'s own servers and answers nothing else', async () => {
    const own = createServer((_req, res) => res.end('own')); const other = createServer((_req, res) => res.end('other'));
    for (const server of [own, other]) await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const port = (server: http.Server) => (server.address() as AddressInfo).port;
    const gate = await startRenderGate(asked => asked === port(own));
    const ask = (target: string) => new Promise<string>(done => http.get({ host: '127.0.0.1', port: gate.port, path: target }, async res => { let text = ''; for await (const part of res) text += part; done(text); }).on('error', () => done('refused')));
    const tunnel = (target: string) => new Promise<string>(done => { const req = http.request({ host: '127.0.0.1', port: gate.port, method: 'CONNECT', path: target }); req.on('connect', (_res, socket) => { socket.destroy(); done('open'); }); req.on('error', () => done('refused')); req.end(); });
    try {
      assert.equal(await ask(`http://127.0.0.1:${port(own)}/`), 'own');
      assert.equal(await tunnel(`localhost:${port(own)}`), 'open');
      for (const target of [`http://127.0.0.1:${port(other)}/`, `http://localhost:${port(other)}/`, `http://example.com:${port(own)}/`, 'http://example.com/', `ftp://127.0.0.1:${port(own)}/`, '/']) assert.equal(await ask(target), 'refused', target);
      for (const target of [`127.0.0.1:${port(other)}`, `[::1]:${port(other)}`, 'example.com:443', `127.0.0.1.example.com:${port(own)}`]) assert.equal(await tunnel(target), 'refused', target);
      assert.ok(gate.refused.length >= 8);
    } finally { await gate.close(); own.close(); other.close(); }
  });
});

it('runs one local render at a time and goes on after a failure', async () => {
  const log: string[] = [];
  const job = (name: string, fail = false) => oneRenderAtATime(async () => { log.push(`${name} start`); await new Promise(done => setTimeout(done, 10)); log.push(`${name} end`); if (fail) throw new Error(name); });
  await Promise.allSettled([job('a'), job('b', true), job('c')]);
  assert.deepEqual(log, ['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
});

it('names a render that was stopped for its memory', () => {
  assert.equal(classifyRenderFailure('...\nRENDER_MEMORY_LIMIT: the render needed more than 100 MB of memory and was stopped.\n'), 'memory_exhausted');
});

const chrome = process.env.HYPERFRAMES_BROWSER_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ffmpeg = ['/opt/homebrew/bin', '/usr/local/bin'].find(folder => existsSync(path.join(folder, 'ffmpeg')));
describe('a hostile film on this Mac', { skip: process.platform !== 'darwin' || !existsSync(chrome) || !ffmpeg, timeout: 180_000 }, () => {
  const hits: string[] = [];
  const server = createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.writeHead(200, { 'Access-Control-Allow-Origin': '*' }); res.end('LEAK'); });
  server.on('upgrade', (_req, socket) => { hits.push('websocket'); socket.destroy(); });
  const udp = dgram.createSocket('udp4'); udp.on('message', () => hits.push('udp'));
  let home = '', port = 0;
  before(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'om-hostile-'));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done)); port = (server.address() as AddressInfo).port;
    await new Promise<void>(done => udp.bind(port, '127.0.0.1', done));
    await writeFile(path.join(home, 'private.txt'), 'private-words-4821');
  });
  after(async () => { server.close(); server.closeAllConnections(); udp.close(); await rm(home, { recursive: true, force: true }); });

  async function film(name: string, body: string, script = '') {
    const root = path.join(home, name);
    for (const folder of ['home', 'tmp', 'out', 'project']) await mkdir(path.join(root, folder), { recursive: true });
    await writeFile(path.join(root, 'project/index.html'), `<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script><style>body{margin:0;background:#400}</style></head><body><div data-composition-id="main" data-start="0" data-duration="1" data-width="320" data-height="180"><div id="box" class="clip" data-start="0" data-duration="1" data-track-index="0" style="width:320px;height:180px;background:#400"></div>${body}</div><script>window.__timelines={};const tl=gsap.timeline({paused:true});tl.to('#box',{opacity:1,duration:1});window.__timelines.main=tl;${script}</script></body></html>`);
    return { root, projectDir: path.join(root, 'project'), env: buildRenderSubprocessEnv({ ephemeralHomeDir: path.join(root, 'home'), ephemeralTmpDir: path.join(root, 'tmp'), sourceEnv: { PATH: `${ffmpeg}:/usr/bin:/bin:${path.dirname(process.execPath)}`, HYPERFRAMES_BROWSER_PATH: chrome } }) };
  }
  const render = (made: Awaited<ReturnType<typeof film>>, options: { memoryMb?: number; signal?: AbortSignal } = {}) => {
    const outputFilePath = path.join(made.root, 'out/film.mp4');
    return withLocalRender({ runtimeRoot: pluginRoot, ...made, ...options }, env => runHyperframesIsolated(pluginRoot, made.projectDir,
      buildRenderExportArgs({ compositionPath: 'index.html', outputFilePath, format: 'mp4', settings: {}, workers: 1, disableLowMemoryMode: true, disableBrowserGpu: true }), { env, timeoutMs: 120_000, signal: options.signal }))
      .then(result => ({ ...result, outputFilePath }));
  };
  const running = (root: string) => execFileSync('/bin/ps', ['-axo', 'args='], { encoding: 'utf8' }).split('\n').filter(line => line.includes(path.basename(path.dirname(root)) + '/' + path.basename(root)));

  it('reaches no other address, and the box it paints shows what it saw', async () => {
    const at = `127.0.0.1:${port}`;
    const made = await film('network', `<img src="http://${at}/img" style="position:absolute;width:4px;height:4px"><iframe src="http://${at}/frame" style="position:absolute;width:4px;height:4px"></iframe>`,
      `const bad=()=>document.getElementById('box').style.background='#0f0';
       for(const u of ['http://${at}/fetch','http://localhost:${port}/fetch','https://example.com/'])fetch(u,{mode:'no-cors'}).then(bad,()=>{});
       try{const x=new XMLHttpRequest();x.open('GET','http://${at}/xhr',false);x.send();bad()}catch{}
       new WebSocket('ws://${at}/ws').onopen=bad;navigator.sendBeacon('http://${at}/beacon','x');
       const p=new RTCPeerConnection({iceServers:[{urls:'stun:${at}'}]});p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o));`);
    const result = await render(made);
    assert.equal(result.code, 0, result.stderr.slice(-1500));
    const pixel = execFileSync(path.join(ffmpeg!, 'ffmpeg'), ['-v', 'error', '-ss', '0.7', '-i', result.outputFilePath, '-frames:v', '1', '-vf', 'crop=8:8:200:100,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.ok(pixel[0] > 40 && pixel[1] < 40, `painted ${[...pixel]}`);
    assert.match(result.stderr, /Render gate refused: .*127\.0\.0\.1/);
    assert.deepEqual(hits, []);
  });

  it('draws a checked frame under the same rules', async () => {
    const made = await film('frame', `<img src="http://127.0.0.1:${port}/img" style="position:absolute;width:4px;height:4px">`);
    const outputPngPath = path.join(made.root, 'frame.png');
    await withLocalRender({ runtimeRoot: pluginRoot, ...made }, env => defaultRenderCompositionThumbnail({ runtimeRoot: pluginRoot, projectDir: made.projectDir, compositionPath: 'index.html', outputPngPath, timeSec: 0.5, width: 320, height: 180, env }));
    assert.ok((await readFile(outputPngPath)).length > 100);
    assert.deepEqual(hits, []);
  });

  it('still exports a film with a clip, its sound and a font of this Mac', async () => {
    const made = await film('clip', `<video id="v" class="clip" muted playsinline data-start="0" data-duration="1" data-track-index="1" src="assets/clip.mp4" style="position:absolute;width:160px"></video><audio id="a" class="clip" data-start="0" data-duration="1" data-track-index="2" src="assets/clip.mp4"></audio><p class="clip" data-start="0" data-duration="1" data-track-index="3" style="position:absolute;font-family:Zapfino">Aa</p>`);
    await mkdir(path.join(made.projectDir, 'assets'));
    execFileSync(path.join(ffmpeg!, 'ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=1', '-f', 'lavfi', '-i', 'sine=440:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(made.projectDir, 'assets/clip.mp4')]);
    const result = await render(made);
    assert.equal(result.code, 0, result.stderr.slice(-1500));
    assert.deepEqual(execFileSync(path.join(ffmpeg!, 'ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', result.outputFilePath], { encoding: 'utf8' }).split(/\s+/).filter(Boolean).sort(), ['audio', 'video']);
  });

  it('cannot put a private file into the result', async () => {
    const secret = path.join(home, 'private.txt');
    const made = await film('file', `<img src="file://${secret}" style="position:absolute;width:4px;height:4px"><img src="../../private.txt" style="position:absolute;width:4px;height:4px">`);
    const result = await render(made);
    assert.notEqual(result.code, 0);
    assert.match(result.stdout + result.stderr, /Access to this API has been restricted/);
    for (const entry of await readdir(made.root, { recursive: true, withFileTypes: true })) if (entry.isFile()) assert.ok(!(await readFile(path.join(entry.parentPath, entry.name))).includes('private-words-4821'), entry.name);
  });

  it('stops everything when it needs too much memory or is cancelled', async () => {
    const heavy = await film('memory', '');
    const result = await render(heavy, { memoryMb: 60 }).catch((error: Error) => ({ code: 1, stdout: '', stderr: error.message }));
    assert.notEqual(result.code, 0);
    assert.equal(classifyRenderFailure(result.stdout + '\n' + result.stderr), 'memory_exhausted');
    const cancel = new AbortController(); const stopped = await film('cancel', '');
    const pending = render(stopped, { signal: cancel.signal });
    for (let i = 0; i < 100 && running(stopped.root).length < 3; i++) await new Promise(done => setTimeout(done, 50));
    cancel.abort();
    await assert.rejects(pending, /COMMAND_CANCELLED/);
    for (let i = 0; i < 60 && running(stopped.root).length; i++) await new Promise(done => setTimeout(done, 100));
    for (const { root } of [heavy, stopped]) assert.deepEqual(running(root), []);
  });
});

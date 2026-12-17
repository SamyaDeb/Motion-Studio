import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { isVideoPart, readTime, showTime } from '../../shared/video-link.ts';
import { CloudError } from '../../src/contracts/errors.ts';
import { boxRules, downloadVideoPage, linkedVideo, localDownloader, publicGate, readProblem, type VideoLinkTools } from '../../src/workers/video-link.ts';
import { BriefCheckError } from '../../src/workers/reference-analysis.ts';

const exec = promisify(execFile);
const mac = process.platform === 'darwin';
const made: string[] = [];
const folder = async () => { const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'om-video-link-'))); made.push(dir); return dir; };
after(async () => { for (const dir of made) await rm(dir, { recursive: true, force: true }); });
const signal = new AbortController().signal;
const publicHost = async () => [{ address: '93.184.215.14', family: 4 }];

/** What the gate answers to one request line. */
const ask = (port: number, line: string) => new Promise<string>((resolve, reject) => {
  const socket = net.connect(port, '127.0.0.1', () => socket.write(`${line}\r\nHost: x\r\n\r\n`));
  socket.once('data', data => { resolve(String(data).split('\r\n')[0]); socket.destroy(); }).once('error', reject);
});

describe('times of a part', () => {
  it('reads and shows them like a player does', () => {
    assert.deepEqual(['1:05', '65', ' 0:07.5 ', '1:02:03', '90:00'].map(readTime), [65, 65, 7.5, 3723, 5400]);
    for (const wrong of ['', 'abc', '1:75', '-5', '1:60:00', '1:2:3:4']) assert.equal(readTime(wrong), null, wrong);
    assert.deepEqual([0, 65, 3723.9].map(showTime), ['0:00', '1:05', '1:02:03']);
    assert.ok(isVideoPart({ startSec: 10, endSec: 70 }));
    for (const wrong of [{ startSec: 10, endSec: 70.1 }, { startSec: 10, endSec: 10.5 }, { startSec: 20, endSec: 10 }, { startSec: -1, endSec: 10 }, { startSec: NaN, endSec: 10 }]) assert.ok(!isVideoPart(wrong));
  });
});

describe('the gate of the video downloader', () => {
  it('refuses private addresses, other ports and plain requests', async () => {
    const gate = await publicGate(async host => { if (host !== 'public.example') throw new CloudError('SSRF_BLOCKED', 'private', { status: 400 }); return publicHost(); }, signal);
    try {
      for (const line of ['CONNECT 127.0.0.1:443 HTTP/1.1', 'CONNECT [::1]:443 HTTP/1.1', 'CONNECT localhost:443 HTTP/1.1', 'CONNECT public.example:22 HTTP/1.1', 'GET http://public.example/ HTTP/1.1']) {
        assert.match(await ask(gate.port, line), / 403 /, line);
      }
      assert.equal(gate.refused.length, 4);
    } finally { gate.close(); }
  });

  it('closes everything when the work is stopped', async () => {
    const stop = new AbortController(), gate = await publicGate(publicHost, stop.signal);
    stop.abort();
    await assert.rejects(() => ask(gate.port, 'CONNECT public.example:443 HTTP/1.1'));
  });
});

describe('the closed box of the video downloader', { skip: !mac }, () => {
  it('reads and writes only its own folder and reaches only the gate', async () => {
    const root = await folder(), box = path.join(root, 'box'), secret = path.join(root, 'secret.txt');
    await mkdir(box);
    await writeFile(secret, 'PRIVATE');
    const server = http.createServer((_request, response) => response.end('hello'));
    const other = http.createServer((_request, response) => response.end('hello'));
    for (const item of [server, other]) await new Promise<void>(done => item.listen(0, '127.0.0.1', done));
    const port = (item: http.Server) => (item.address() as net.AddressInfo).port;
    const inside = (...command: string[]) => exec('/usr/bin/sandbox-exec', ['-p', boxRules(box, ['/private/etc/ssl'], port(server)), ...command], { cwd: box });
    try {
      assert.equal((await inside('/usr/bin/curl', '-s', `http://127.0.0.1:${port(server)}/`)).stdout, 'hello');
      await assert.rejects(inside('/usr/bin/curl', '-s', '-m', '3', `http://127.0.0.1:${port(other)}/`));
      await assert.rejects(inside('/usr/bin/curl', '-s', '-m', '3', 'https://1.1.1.1/'));
      await assert.rejects(inside('/bin/cat', secret));
      await assert.rejects(inside('/usr/bin/touch', path.join(root, 'outside')));
      await inside('/usr/bin/touch', path.join(box, 'inside'));
    } finally { server.close(); other.close(); }
  });
});

describe('a linked reference video', () => {
  const tools = (probe: VideoLinkTools['probe']): VideoLinkTools => ({ resolve: publicHost, probe, ffmpeg: async () => ({ code: 0, stderr: '' }) });
  const video = (durationSec: number, mimeType = 'video/mp4') => async () => ({ modality: 'video', durationSec, mimeType });
  const link = async (probe: VideoLinkTools['probe'], part: { startSec: number; endSec: number } | null = null, fetchFile: () => Promise<unknown> = async () => {}) => {
    const root = await folder();
    return { root, result: await linkedVideo('https://example.com/a.mp4', root, part, { fetchFile, downloader: null, tools: tools(probe) }, signal) };
  };

  it('uses a short file as it is, asks about a long one, and cuts the chosen part', async () => {
    const short = await link(video(12));
    assert.deepEqual(short.result, { file: path.join(short.root, 'fetched.bin'), info: { title: 'a.mp4', durationSec: 12, startSec: 0 } });
    assert.deepEqual((await link(video(100))).result, { info: { title: 'a.mp4', durationSec: 100, startSec: 0 } });
    const cut = await link(video(100), { startSec: 5, endSec: 20 });
    assert.deepEqual(cut.result, { file: path.join(cut.root, 'part.mp4'), info: { title: 'a.mp4', durationSec: 100, startSec: 0 } });
    const other = await link(video(12, 'video/quicktime'));
    assert.deepEqual(other.result, { file: path.join(other.root, 'part.mp4'), info: { title: 'a.mp4', durationSec: 12, startSec: 0 } });
    await assert.rejects(link(video(12), { startSec: 12, endSec: 20 }), { code: 'WRONG_PART' });
  });

  it('never gives a blocked address or a page to a downloader that is not there', async () => {
    const blocked = new CloudError('SSRF_BLOCKED', 'private', { status: 400 });
    await assert.rejects(link(video(1), null, async () => { throw blocked; }), { code: 'BLOCKED' });
    await assert.rejects(link(video(1), null, async () => { throw new CloudError('INVALID_ARGUMENT', 'too big', { status: 413 }); }), { code: 'TOO_LARGE' });
    await assert.rejects(link(video(1), null, async () => { throw new CloudError('INVALID_ARGUMENT', 'HTTP 404', { status: 400 }); }), { code: 'UNREACHABLE' });
    await assert.rejects(link(async () => { throw new CloudError('INVALID_ARGUMENT', 'File is not readable image, video, or audio media', { status: 400 }); }), { code: 'NOT_VIDEO' });
    await assert.rejects(link(async () => ({ modality: 'image', mimeType: 'image/png' })), { code: 'NOT_VIDEO' });
    assert.equal(localDownloader({}), null);
  });

  const page = async (info: object | null, stderr = '', part: { startSec: number; endSec: number } | null = null) => {
    const root = await folder(), program = path.join(root, 'program'), calls: string[][] = [];
    await writeFile(program, '');
    const result = await downloadVideoPage('https://video.example/watch', root, part, { program, ffmpeg: program, node: program }, {
      ...tools(video(10)),
      execute: async (_command, args, cwd, options) => {
        calls.push(args);
        assert.deepEqual(Object.keys(options.env).sort(), ['HOME', 'PATH', 'SSL_CERT_FILE', 'TMPDIR']);
        if (args.includes('--simulate')) return { code: info ? 0 : 1, stdout: info ? `${JSON.stringify(info)}\n` : '', stderr };
        await writeFile(path.join(cwd, 'video.mp4'), 'x');
        return { code: 0, stdout: '', stderr: '' };
      },
    }, signal).catch((error: unknown) => error as BriefCheckError);
    return { root, calls, result };
  };

  it('downloads a short video, and asks before it downloads anything of a long one', async () => {
    const short = await page({ title: 'Short\u0007 film', duration: 20 });
    assert.deepEqual(short.result, { file: path.join(short.root, 'part.mp4'), info: { title: 'Short film', durationSec: 20, startSec: 0 } });
    const long = await page({ title: 'Long', duration: 635, start_time: 30 });
    assert.deepEqual(long.result, { info: { title: 'Long', durationSec: 635, startSec: 30 } });
    assert.equal(long.calls.length, 1);
    assert.deepEqual((await page({ title: 'Unknown' })).result, { info: { title: 'Unknown', durationSec: null, startSec: 0 } });
    const part = await page({ title: 'Long', duration: 635 }, '', { startSec: 30, endSec: 45 });
    assert.ok(part.calls[1].includes('*30-45'));
    for (const args of part.calls) {
      for (const needed of ['--ignore-config', '--no-cookies', '--no-plugin-dirs', '--no-remote-components', '--proxy']) assert.ok(args.includes(needed), needed);
      assert.deepEqual(args.slice(-2), ['--', 'https://video.example/watch']);
    }
  });

  it('says why a page did not work', async () => {
    assert.equal((await page({ title: 'Now', is_live: true })).result instanceof BriefCheckError, true);
    assert.equal(((await page({ duration: 20 }, '', { startSec: 30, endSec: 40 })).result as BriefCheckError).code, 'WRONG_PART');
    assert.equal(((await page(null, 'ERROR: [youtube] x: Private video. Sign in if you have access')).result as BriefCheckError).code, 'PRIVATE');
    for (const [said, code] of [['Unsupported URL: https://example.com/', 'NOT_VIDEO'], ['This video is unavailable', 'PRIVATE'], ['only works when logged-in. Use --cookies', 'SIGN_IN'],
      ['This video is DRM protected', 'PROTECTED'], ['This live event will begin in 3 hours', 'LIVE'], ['Unable to extract player', 'SITE_REFUSED'], ['Sign in to confirm you’re not a bot. Use --cookies', 'SITE_REFUSED']]) assert.equal(readProblem(said), code, said);
  });
});

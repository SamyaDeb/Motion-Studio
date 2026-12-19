import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import type { BriefAnalysisResult } from '../../shared/creative-brief.ts';
import { CloudError } from '../../src/contracts/errors.ts';
import { handleBriefCheckJob } from '../../src/workers/brief-checks.ts';
import { defaultRunFfmpegCommand, probeMediaFile, type MediaIngestDeps } from '../../src/workers/media-ingest.ts';
import { analyzeReferenceVideo, pickFrameTimes } from '../../src/workers/reference-analysis.ts';
import { findBeat, SAMPLE } from '../../src/workers/reference-measure.ts';
import { memoryBriefStore } from './agent-run-fixture.ts';

const ffmpeg = (...args: string[]) => promisify(execFile)('ffmpeg', ['-v', 'error', '-y', ...args]);
let dir: string;
const at = (name: string) => path.join(dir, name);
const work = () => mkdtemp(path.join(dir, 'work-'));
const analyze = async (file: string) => analyzeReferenceVideo(file, await work(), defaultRunFfmpegCommand, new AbortController().signal);

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'om-reference-test-'));
  const shots = ['#0b3d91', '#f2b134', '#1f1f1f'].flatMap(color => ['-f', 'lavfi', '-i', `color=${color}:s=640x360:r=30:d=2`]);
  await ffmpeg(...shots, '-filter_complex', '[0][1][2]concat=n=3:v=1[v]', '-map', '[v]', '-pix_fmt', 'yuv420p', at('shots.mp4'));
  await ffmpeg('-f', 'lavfi', '-i', 'color=red:s=320x240:r=10:d=2', at('plain.webm'));
  await ffmpeg('-f', 'lavfi', '-i', 'color=red:s=64x64:r=1:d=62', '-pix_fmt', 'yuv420p', at('long.mp4'));
});
after(() => rm(dir, { recursive: true, force: true }));

describe('Reference video check', () => {
  it('measures length, cuts and colors, and samples frames inside every shot', async () => {
    const { result, images } = await analyze(at('shots.mp4'));
    assert.deepEqual([result.media!.durationSec, result.media!.width, result.media!.height, result.media!.hasAudio], [6, 640, 360, false]);
    const by = (id: string) => result.observations.find(item => item.id === id)!;
    assert.equal(by('cuts').text, '2 s, 4 s');
    assert.equal(by('pacing').text, '3 × 2 s · 2 s, 2 s, 2 s');
    assert.equal(by('motion').text, '0–6 s: 0 %');
    assert.equal(by('cuts').certainty, 'estimated', 'cuts come from a threshold');
    const [palette, ...perShot] = by('color').text.split(' · ');
    assert.equal(palette.split(', ').length, 3);
    assert.deepEqual(perShot.map(item => item.split(':')[0]), ['0 s', '2 s', '4 s']);
    for (const id of ['composition', 'typography', 'transitions']) assert.deepEqual([by(id).text, by(id).certainty], ['', 'not_measured']);
    const starts = result.images.filter(image => image.sceneChange);
    assert.deepEqual(starts.map(image => Math.round(image.timeSec!)), [2, 4]);
    const second = await sharp(images[result.images.indexOf(starts[0])].bytes).stats();
    assert.ok(second.channels[0].mean > 200 && second.channels[2].mean < 90, 'the frame shows the new shot');
    const frames = result.images.filter(image => image.kind === 'frame'), changes = result.images.filter(image => image.kind === 'change');
    assert.ok(frames.length >= 8 && frames.length <= 24);
    assert.deepEqual(changes.map(image => image.timeSec), [2, 4]);
    // Six moments: the old shot on the left, the new one on the right.
    const strip = sharp(images.find(image => image.name === changes[0].name)!.bytes), { width, height } = await strip.metadata();
    const red = async (left: number) => (await sharp(await strip.clone().extract({ left: Math.round(width! * left), top: 10, width: 40, height: height! - 20 }).toBuffer()).stats()).channels[0].mean;
    assert.ok(width! > height! * 8 && await red(0.03) < 60 && await red(0.9) > 200);
  });

  it('tells soft changes from cuts and from movement', async () => {
    const color = (name: string, length: number) => ['-f', 'lavfi', '-i', `color=${name}:s=640x360:r=30:d=${length}`];
    await ffmpeg(...color('#0b3d91', 3), ...color('#f2b134', 3), '-filter_complex', '[0][1]xfade=transition=fade:duration=0.8:offset=2,format=yuv420p', at('dissolve.mp4'));
    await ffmpeg(...color('#0b3d91', 3), ...color('#f2b134', 3), '-filter_complex', '[0]fade=out:st=2.5:d=0.5[a];[1]fade=in:st=0:d=0.5[b];[a][b]concat=n=2:v=1,format=yuv420p', at('black.mp4'));
    // A square crosses a still picture between 2 and 4 seconds, then stands still again.
    await ffmpeg(...color('#eeeeee', 6), '-f', 'lavfi', '-i', 'color=#c01030:s=160x160:r=30:d=6', '-filter_complex', "[0][1]overlay=x='if(lt(t,2),20,if(lt(t,4),20+(t-2)*220,460))':y=100,format=yuv420p", at('moving.mp4'));
    const read = async (name: string) => {
      const { result } = await analyze(at(name)), text = (id: string) => result.observations.find(item => item.id === id)?.text;
      const soft = [...(text('transitions') ?? '').matchAll(/([\d.]+)–([\d.]+) s/g)].map(match => [Number(match[1]), Number(match[2])]);
      return { text, soft, changes: result.images.filter(image => image.kind === 'change').length };
    };
    const near = (found: number[], wanted: number[]) => found.forEach((value, index) => assert.ok(Math.abs(value - wanted[index]) <= 0.15, `${found} is not ${wanted}`));
    const dissolve = await read('dissolve.mp4');
    assert.deepEqual([dissolve.soft.length, dissolve.text('cuts'), dissolve.changes], [1, undefined, 1]);
    near(dissolve.soft[0], [2, 2.8]);
    assert.match(dissolve.text('pacing')!, /^2 × /);
    const black = await read('black.mp4');
    assert.deepEqual([black.soft.length, black.text('cuts')], [1, undefined], 'out and in again is one change');
    near(black.soft[0], [2.5, 3.5]);
    const moving = await read('moving.mp4');
    assert.deepEqual([moving.soft, moving.text('cuts'), moving.text('pacing')], [[], undefined, '1 × 6 s']);
    assert.equal(moving.text('motion'), '0–2 s: 0 %, 2–4 s: 100 %, 4–6 s: 0 %');
  });

  it('finds the beat of music, and says nothing about sound without one', async () => {
    const rate = SAMPLE.rate;
    /** Short decaying hits at the given times, over a quiet hiss. */
    const hits = (times: number[], seconds: number) => {
      const samples = new Int16Array(seconds * rate);
      let seed = 7;
      const noise = () => { seed = seed * 16_807 % 2_147_483_647; return seed / 1_073_741_823.5 - 1; };
      for (let index = 0; index < samples.length; index++) samples[index] = noise() * 150;
      for (const time of times) for (let index = 0; index < rate * 0.12; index++) {
        const to = Math.round(time * rate) + index;
        if (to < samples.length) samples[to] = Math.max(-32_000, Math.min(32_000, samples[to] + Math.exp(-index / 250) * (14_000 * Math.sin(index / 25) + 5_000 * noise())));
      }
      return samples;
    };
    for (const [bpm, first] of [[120, 0.3], [96, 0.1], [140, 0.25], [75, 0.5]]) {
      const beat = findBeat(hits(Array.from({ length: Math.floor((20 - first) * bpm / 60) }, (_, index) => first + index * 60 / bpm), 20));
      assert.ok(beat && Math.abs(beat.bpm - bpm) <= 1, `${bpm}: ${JSON.stringify(beat)}`);
      assert.ok(Math.abs(beat.firstSec - first) <= 0.03, `${first}: ${beat.firstSec}`);
    }
    let seed = 3;
    const random = () => { seed = seed * 48_271 % 2_147_483_647; return seed / 2_147_483_647; };
    const uneven: number[] = [];
    for (let time = 0.2; time < 20; time += 0.15 + random() * 1.1) uneven.push(time);
    assert.equal(findBeat(hits(uneven, 20)), null, 'uneven hits, like speech');
    assert.equal(findBeat(hits([], 20)), null, 'hiss');
    assert.equal(findBeat(new Int16Array(20 * rate)), null, 'silence');
    assert.equal(findBeat(new Int16Array(100)), null, 'too short');

    await writeFile(at('beat.pcm'), Buffer.from(hits(Array.from({ length: 12 }, (_, index) => 0.25 + index * 0.5), 6).buffer));
    await ffmpeg('-i', at('shots.mp4'), '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', at('beat.pcm'), '-c:v', 'copy', '-c:a', 'aac', at('music.mp4'));
    const { result } = await analyze(at('music.mp4'));
    assert.match(result.observations.find(item => item.id === 'beat')!.text, /^120 BPM · 0\.2\d s$/);
    assert.equal((await analyze(at('shots.mp4'))).result.observations.some(item => item.id === 'beat'), false);
  });

  it('keeps all pictures together small enough for one message', async () => {
    await ffmpeg('-f', 'lavfi', '-i', 'nullsrc=s=960x540:r=10:d=30', '-vf', "geq=random(1)*255:128:128,format=yuv420p", '-preset', 'ultrafast', at('noise.mp4'));
    const { images } = await analyze(at('noise.mp4'));
    assert.ok(images.length >= 15 && images.reduce((sum, image) => sum + image.bytes.length, 0) < 4_000_000, String(images.reduce((sum, image) => sum + image.bytes.length, 0)));
  });

  it('handles WebM and a video without cuts', async () => {
    const { result } = await analyze(at('plain.webm'));
    assert.equal(result.observations.some(item => item.id === 'cuts'), false);
  });

  it('never samples more than 24 frames', () => {
    for (const [duration, cuts] of [[0.2, []], [1, []], [60, []], [60, Array.from({ length: 200 }, (_, index) => index * 0.3)]] as const) {
      const times = pickFrameTimes(duration, cuts);
      assert.ok(times.length >= 1 && times.length <= 24 && times.every((time, index) => time >= 0 && time <= duration && (index === 0 || time > times[index - 1])), JSON.stringify(times));
    }
    assert.equal(pickFrameTimes(60, []).length, 24);
  });

  it('refuses files that are too long, not a video, broken or a script in disguise', async () => {
    await writeFile(at('secret.txt'), 'SECRET');
    await writeFile(at('text.mp4'), 'this is not a video');
    await writeFile(at('page.mp4'), '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>');
    await writeFile(at('hls.mp4'), `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nfile://${at('plain.webm')}\n#EXT-X-ENDLIST\n`);
    await writeFile(at('remote.mp4'), '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://127.0.0.1:9/x.ts\n#EXT-X-ENDLIST\n');
    await writeFile(at('concat.mp4'), `ffconcat version 1.0\nfile '${at('shots.mp4')}'\n`);
    await writeFile(at('image.mp4'), await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).png().toBuffer());
    const whole = await readFile(at('shots.mp4'));
    await writeFile(at('cut.mp4'), whole.subarray(0, 400));
    for (const [name, code] of [['long.mp4', 'TOO_LONG'], ['image.mp4', 'UNSUPPORTED_TYPE'], ['text.mp4', 'UNREADABLE'], ['page.mp4', 'UNREADABLE'],
      ['hls.mp4', 'UNREADABLE'], ['remote.mp4', 'UNREADABLE'], ['concat.mp4', 'UNREADABLE'], ['cut.mp4', 'UNREADABLE']]) {
      await assert.rejects(analyze(at(name)), { code }, name);
    }
  });

  it('keeps the same limits on every upload, not only reference videos', async () => {
    for (const name of ['hls.mp4', 'concat.mp4', 'page.mp4']) await assert.rejects(probeMediaFile(at(name)), name);
    await writeFile(at('logo.html'), await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } }).png().toBuffer());
    assert.equal((await probeMediaFile(at('logo.html'))).mimeType, 'image/png', 'the type comes from the bytes');
  });
});

describe('Reference video job', () => {
  async function job(file: string, options: { run?: MediaIngestDeps['runFfmpegCommand']; sha?: string; link?: { part?: { startSec: number; endSec: number }; fetch?: MediaIngestDeps['fetchPublicUrlToFile'] } } = {}) {
    const bytes = await readFile(file);
    const sha256 = options.sha ?? createHash('sha256').update(bytes).digest('hex');
    const objects = new Map<string, Buffer>();
    const store = memoryBriefStore();
    const tmpBaseDir = await work();
    const deps = {
      tmpBaseDir, logger: { warn() {} }, runFfmpegCommand: options.run, videoDownloader: null,
      fetchPublicUrlToFile: options.link?.fetch ?? (async (_url: string, to: string) => { await writeFile(to, bytes); }),
      db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ sha256, sizeBytes: bytes.length }] }) }) }) },
      storage: { getObjectStream: async () => ({ stream: createReadStream(file) }), putObject: async (key: string, body: Buffer) => { objects.set(key, body); },
        deleteObject: async (key: string) => { objects.delete(key); } },
    } as unknown as MediaIngestDeps;
    const row = (await store.startAnalysis({ workspaceId: randomUUID(), projectId: randomUUID(), inputId: 'r', kind: 'reference',
      ...options.link ? { assetId: null, versionId: null, url: 'https://example.com/films/My%20film.mp4', part: options.link.part ?? null } : { assetId: randomUUID(), versionId: randomUUID(), url: null, part: null } }))!;
    return { deps, store, row, objects, tmpBaseDir, start: (workspaceId = row.workspaceId) => handleBriefCheckJob(deps, 'analyze_reference', { jobId: row.id, workspaceId }, store) };
  }

  it('stores the result and frames under its own project, and cleans up', async () => {
    const f = await job(at('shots.mp4'));
    await f.start(randomUUID());
    assert.equal((await f.store.getAnalysis(f.row.id))!.status, 'processing', 'another workspace cannot run it');
    await f.start();
    const done = (await f.store.getAnalysis(f.row.id))!;
    assert.equal(done.status, 'ready');
    assert.match((done.result as BriefAnalysisResult).contentHash, /^[a-f0-9]{64}$/);
    assert.equal(f.objects.size, done.result!.images.length);
    for (const key of f.objects.keys()) assert.ok(key.startsWith(`workspaces/${f.row.workspaceId}/brief-analyses/${f.row.projectId}/${f.row.id}/`));
    assert.deepEqual(await readdir(f.tmpBaseDir), []);
  });

  it('reads a linked video and keeps its pictures and findings, never the video', async () => {
    const f = await job(at('shots.mp4'), { link: { part: { startSec: 1, endSec: 5 } } });
    await f.start();
    const done = (await f.store.getAnalysis(f.row.id))!;
    assert.deepEqual([done.status, done.result!.linked, done.result!.media!.durationSec], ['ready', { title: 'My film.mp4', durationSec: 6, startSec: 0 }, 4]);
    assert.equal(done.result!.observations.find(item => item.id === 'cuts')!.text, '1 s, 3 s');
    assert.deepEqual([...f.objects.keys()].map(key => path.extname(key)).filter(type => type !== '.jpg'), []);
    assert.equal(f.objects.size, done.result!.images.length);
    assert.deepEqual(await readdir(f.tmpBaseDir), []);
  });

  it('asks which part of a long linked video to read, and says why a link does not work', async () => {
    const long = await job(at('long.mp4'), { link: {} });
    await long.start();
    const asked = (await long.store.getAnalysis(long.row.id))!;
    assert.deepEqual([asked.status, asked.errorCode, asked.result!.linked], ['failed', 'PART_NEEDED', { title: 'My film.mp4', durationSec: 62, startSec: 0 }]);
    for (const [error, code] of [[new CloudError('SSRF_BLOCKED', 'x', { status: 400 }), 'BLOCKED'], [new CloudError('INVALID_ARGUMENT', 'x', { status: 413 }), 'TOO_LARGE'], [new CloudError('INVALID_ARGUMENT', 'x', { status: 400 }), 'UNREACHABLE']] as const) {
      const f = await job(at('shots.mp4'), { link: { fetch: async () => { throw error; } } });
      await f.start();
      assert.equal((await f.store.getAnalysis(f.row.id))!.errorCode, code);
      assert.deepEqual([f.objects.size, await readdir(f.tmpBaseDir)], [0, []]);
    }
    await writeFile(at('page.html'), '<html>');
    const page = await job(at('page.html'), { link: {} });
    await page.start();
    assert.equal((await page.store.getAnalysis(page.row.id))!.errorCode, 'NOT_VIDEO');
  });

  it('reports why it failed, and refuses bytes that are not the chosen version', async () => {
    const long = await job(at('long.mp4'));
    await long.start();
    assert.deepEqual(((row) => [row!.status, row!.errorCode])(await long.store.getAnalysis(long.row.id)), ['failed', 'TOO_LONG']);
    const swapped = await job(at('plain.webm'), { sha: 'a'.repeat(64) });
    await swapped.start();
    assert.equal((await swapped.store.getAnalysis(swapped.row.id))!.errorCode, 'SERVER_ERROR');
    assert.equal(swapped.objects.size, 0);
  });

  it('stops working and keeps nothing when it is cancelled', async () => {
    let stopped = false;
    const f = await job(at('shots.mp4'), { run: (_binary, _args, _cwd, _timeout, signal) => new Promise((_, reject) => {
      signal!.addEventListener('abort', () => { stopped = true; reject(new Error('COMMAND_CANCELLED')); });
    }) });
    const running = f.start();
    await f.store.finishAnalysis(f.row.id, { status: 'cancelled' });
    await running;
    assert.equal(stopped, true);
    assert.equal((await f.store.getAnalysis(f.row.id))!.status, 'cancelled');
    assert.equal(f.objects.size, 0);
  });
});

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
import { handleBriefCheckJob } from '../../src/workers/brief-checks.ts';
import { defaultRunFfmpegCommand, probeMediaFile, type MediaIngestDeps } from '../../src/workers/media-ingest.ts';
import { analyzeReferenceVideo, pickFrameTimes } from '../../src/workers/reference-analysis.ts';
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
    assert.equal(by('pacing').text, '3 × 2 s');
    assert.equal(by('cuts').certainty, 'estimated', 'cuts come from a threshold');
    assert.equal(by('color').text.split(', ').length, 3);
    for (const id of ['composition', 'typography', 'transitions']) assert.deepEqual([by(id).text, by(id).certainty], ['', 'not_measured']);
    const starts = result.images.filter(image => image.sceneChange);
    assert.deepEqual(starts.map(image => Math.round(image.timeSec!)), [2, 4]);
    const second = await sharp(images[result.images.indexOf(starts[0])].bytes).stats();
    assert.ok(second.channels[0].mean > 200 && second.channels[2].mean < 90, 'the frame shows the new shot');
    assert.ok(images.length >= 8 && images.length <= 24);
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
  async function job(file: string, options: { run?: MediaIngestDeps['runFfmpegCommand']; sha?: string } = {}) {
    const bytes = await readFile(file);
    const sha256 = options.sha ?? createHash('sha256').update(bytes).digest('hex');
    const objects = new Map<string, Buffer>();
    const store = memoryBriefStore();
    const tmpBaseDir = await work();
    const deps = {
      tmpBaseDir, logger: { warn() {} }, runFfmpegCommand: options.run,
      db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ sha256, sizeBytes: bytes.length }] }) }) }) },
      storage: { getObjectStream: async () => ({ stream: createReadStream(file) }), putObject: async (key: string, body: Buffer) => { objects.set(key, body); },
        deleteObject: async (key: string) => { objects.delete(key); } },
    } as unknown as MediaIngestDeps;
    const row = (await store.startAnalysis({ workspaceId: randomUUID(), projectId: randomUUID(), inputId: 'r', kind: 'reference', assetId: randomUUID(), versionId: randomUUID(), url: null }))!;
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

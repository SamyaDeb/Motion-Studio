import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { QueueService } from '../../src/infra/queues.ts';
import { ExportService } from '../../src/services/export-service.ts';
import { parseRenderFixtures } from '../../src/render-execution/fixtures.ts';
import { runIsolatedFilmstrip } from '../../src/render-execution/broker-operations.ts';
import { executionManifestDigest, parseExecutionManifest } from '../../src/render-execution/contract.ts';
import { parseCompletion, requireVerifiedSlot } from '../../src/render-execution/results.ts';
import { embedFilmstripComment } from '../../src/studio/engine/composition-filmstrip-sprite.ts';

const workspaceId = '1240c580-fc79-4da5-b36d-fcac4c1b467d';
const projectId = '2240c580-fc79-4da5-b36d-fcac4c1b467d';
const jobId = '3240c580-fc79-4da5-b36d-fcac4c1b467d';
const versionId = '4240c580-fc79-4da5-b36d-fcac4c1b467d';
const revision = 'a'.repeat(64);
const catalogDigest = 'b'.repeat(64);
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');

test('queue selects only the approved frozen project or catalog fixture', async () => {
  const called: string[] = [];
  const fakeQueue = (name: string) => ({
    async add(operation: string, _payload: unknown, options: { attempts: number }) {
      called.push(name + ':' + operation);
      assert.equal(options.attempts, 1);
    },
    async getJob() { return undefined; },
  });
  const fake = {
    renderExport: fakeQueue('legacy'), renderFixtureExport: fakeQueue('fixture'),
    renderFixtures: parseRenderFixtures(JSON.stringify([
      { kind: 'project', workspaceId, revision },
      { kind: 'catalog', templateBakeHash: catalogDigest },
    ])),
  } as unknown as QueueService;
  const exportPayload = { jobId, versionId, projectId, workspaceId, revision, outputName: 'fixture.mp4', format: 'mp4' as const, phase1: true };
  const thumbnail = { projectId, workspaceId, revision, compositionPath: 'index.html', cacheKey: 'fixture', timeSec: 0, width: 320, height: 180 };
  const catalog = { templateId: 'fixture', templateBakeHash: catalogDigest, catalogVersion: 'test', formatVersion: 1,
    files: [{ path: 'index.html', sha256: revision, sizeBytes: 10, mimeType: 'text/html', remoteUrl: 'https://example.invalid/index.html' }] };
  const enqueue = QueueService.prototype.enqueueRenderExport.bind(fake);
  await enqueue('export_render', exportPayload);
  await enqueue('export_render', { ...exportPayload, workspaceId: projectId });
  await enqueue('render_thumbnail', thumbnail);
  await enqueue('render_thumbnail', { ...thumbnail, revision: catalogDigest });
  await enqueue('bake_catalog_filmstrips', catalog);
  await enqueue('bake_catalog_filmstrips', { ...catalog, templateBakeHash: revision });
  assert.deepEqual(called, ['fixture:export_render', 'legacy:export_render', 'fixture:render_thumbnail',
    'legacy:render_thumbnail', 'fixture:bake_catalog_filmstrips', 'legacy:bake_catalog_filmstrips']);
});

test('queued cancellation removes both possible queue entries', async () => {
  const removed: string[] = [];
  const row = { id: jobId, projectId, workspaceId, state: 'queued', updatedAt: new Date(), createdAt: new Date() };
  const query = { from: () => query, where: () => query, for: () => query, limit: async () => [row],
    set: () => query, returning: async () => [{ ...row, state: 'cancelled' }] };
  const queue = (name: string) => ({ getJob: async (id: string) => {
    assert.equal(id, jobId);
    return { remove: async () => { removed.push(name); } };
  } });
  const svc = new ExportService({
    db: { transaction: async (fn: Function) => fn({ select: () => query, update: () => query }) },
    queues: { renderExport: queue('legacy'), renderFixtureExport: queue('fixture') },
    storage: {}, eventBus: { publish: async () => {} },
  } as any);
  const result = await svc.cancelExport({ workspaceId } as any, jobId);
  assert.equal(result.state, 'cancelled');
  assert.deepEqual(removed.sort(), ['fixture', 'legacy']);
});

test('catalog filmstrip verifies the returned slot before publishing and preserves yield', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r1-filmstrip-test-'));
  try {
    const source = Buffer.from('<html><p>Benign fixture</p></html>');
    const jpeg = embedFilmstripComment(await sharp({
      create: { width: 128, height: 36, channels: 3, background: '#ffffff' },
    }).jpeg().toBuffer(), { version: 1, frameCount: 2, frameWidth: 64, frameHeight: 36, aspect: 16 / 9 })!;
    assert.ok(jpeg);
    for (const passed of [true, false]) {
      const operations: string[] = [];
      const shouldYield = () => true;
      const result = await runIsolatedFilmstrip({
        adapter: {
          readiness: async () => ({ ffmpeg: true, ffprobe: true, chromium: true }),
          async execute(input) {
            const { manifest } = input;
            operations.push(manifest.operation.kind);
            const artifact = { slot: 0, bytes: jpeg.length, sha256: hash(jpeg) };
            const base = { manifestDigest: executionManifestDigest(manifest), artifacts: [], log: '', yielded: false };
            if (manifest.operation.kind === 'filmstrip') {
              assert.equal(input.shouldYield, shouldYield);
              await writeFile(path.join(input.outputRoot, 'artifact-0.jpeg'), jpeg);
              return { ...base, artifacts: [artifact], yielded: true };
            }
            assert.equal(manifest.operation.kind, 'verify');
            assert.equal(manifest.files.length, 1);
            assert.deepEqual(await readFile(path.join(input.sourceRoot, 'artifact-0.jpeg')), jpeg);
            return { ...base, verifications: [{ ...artifact, passed }] };
          },
        },
        server: {
          projectId, revision, textContents: new Map([['index.html', source.toString()]]),
          files: ['index.html', 'other.html'].map(path => ({ path, sha256: hash(source), sizeBytes: source.length,
            blobScope: 'catalog', mimeType: 'text/html', isText: true, updatedAt: new Date() })),
          resolveAsset: () => ({ bytes: source, mimeType: 'text/html' }),
        },
        inputIdentity: catalogDigest, targetCompositions: ['index.html', 'other.html'], shouldYield, tmpBaseDir: root,
      });
      assert.deepEqual(operations, ['filmstrip', 'verify']);
      assert.equal(result.yielded, true);
      assert.equal(result.results.size, 1);
      assert.equal(result.results.get('index.html')?.ok, passed);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('completion and independent report require exact artifact identity and successful verification', () => {
  const manifest = parseExecutionManifest({
    version: 1, attempt: 'c'.repeat(32), deadlineMs: Date.now() + 60_000, inputIdentity: revision,
    operation: { kind: 'thumbnail', compositionPath: 'index.html', timeSec: 0, width: 320, height: 180 },
    files: [{ path: 'index.html', bytes: 12, sha256: revision, mimeType: 'text/html' }],
  });
  const digest = executionManifestDigest(manifest);
  const artifact = { slot: 0, bytes: 100, sha256: revision };
  const completion = { manifestDigest: digest, artifacts: [artifact], yielded: false, log: '' };
  assert.deepEqual(parseCompletion(completion, manifest, digest), completion);
  assert.throws(() => parseCompletion({ ...completion, manifestDigest: catalogDigest }, manifest, digest));
  assert.throws(() => parseCompletion({ ...completion, artifacts: [artifact, artifact] }, manifest, digest));
  const slot = { ...artifact, format: 'png' as const, imageBounds: { width: 320, height: 180, exact: false } };
  requireVerifiedSlot(slot, { ...artifact, passed: true });
  assert.throws(() => requireVerifiedSlot(slot, { ...artifact, passed: false }));
  assert.throws(() => requireVerifiedSlot(slot, { ...artifact, sha256: catalogDigest, passed: true }));
});

test('Chromium launch guard permits the approved sandbox options and rejects disabled sandbox configuration', () => {
  const guard = 'deploy/render-execution/chromium-guard.mjs';
  assert.doesNotThrow(() => execFileSync(process.execPath, [guard, '--headless', '--site-per-process'], { stdio: 'pipe' }));
  assert.throws(() => execFileSync(process.execPath, [guard, '--no-sandbox'], { stdio: 'pipe' }));
});

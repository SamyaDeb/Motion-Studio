import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { browserExecutable } from '../../shared/browser-executable.ts';
import { BRIEF_ROLE_RULES } from '../../shared/creative-brief.ts';
import type { MediaIngestPayloadMap } from '../contracts/jobs.ts';
import { assetVersions } from '../db/schema/index.ts';
import { briefAnalysisKey, workspaceBlobKey } from '../infra/storage.ts';
import { createBriefStore, type BriefAnalysisRow, type BriefStore } from '../services/briefs/store.ts';
import { defaultRunFfmpegCommand, probeMediaFile, resolvePublicAddressesStrict, safePublicHttpsFetchToFile, streamS3ObjectToFile, type MediaIngestDeps } from './media-ingest.ts';
import { analyzeReferenceVideo, BriefCheckError, type CheckOutput } from './reference-analysis.ts';
import { linkedVideo, localDownloader } from './video-link.ts';
import { runWebsiteCapture } from './website-capture.ts';


const TIMEOUT_MS = { link: 9 * 60_000, reference: 4 * 60_000, website: 45_000 };

async function referenceCheck(deps: MediaIngestDeps, row: BriefAnalysisRow, workDir: string, signal: AbortSignal) {
  const run = deps.runFfmpegCommand ?? defaultRunFfmpegCommand;
  if (row.url) {
    // The video lives only in this folder, which is deleted at the end. What stays is what the check found.
    const { file, info } = await linkedVideo(row.url, workDir, row.part, {
      fetchFile: to => (deps.fetchPublicUrlToFile ?? safePublicHttpsFetchToFile)(row.url!, to, { signal, maxBytes: BRIEF_ROLE_RULES.reference.maxBytes, maxRedirects: 5, idleTimeoutMs: 15_000, totalTimeoutMs: 240_000, allowDohFakeIpFallback: deps.allowDohFakeIpFallback ?? false }),
      downloader: deps.videoDownloader === undefined ? localDownloader() : deps.videoDownloader,
      tools: {
        resolve: (hostname, abort) => resolvePublicAddressesStrict(hostname, abort, deps.allowDohFakeIpFallback ?? false),
        probe: file => probeMediaFile(file, (binary, args, cwd, timeout) => run(binary, args, cwd, timeout, signal)),
        ffmpeg: (args, folder, abort) => run('ffmpeg', args, folder, 120_000, abort),
      },
    }, signal);
    if (!file) throw new BriefCheckError('PART_NEEDED', 'PART_NEEDED', info);
    const output = await analyzeReferenceVideo(file, workDir, run, signal);
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(file)) digest.update(chunk);
    return { ...output, result: { ...output.result, linked: info }, contentHash: digest.digest('hex') };
  }
  const [version] = await deps.db.select({ sha256: assetVersions.sha256, sizeBytes: assetVersions.sizeBytes }).from(assetVersions)
    .where(and(eq(assetVersions.workspaceId, row.workspaceId), eq(assetVersions.assetId, row.assetId!), eq(assetVersions.id, row.versionId!))).limit(1);
  if (!version) throw new BriefCheckError('UNREADABLE', 'asset version not found');
  if (Number(version.sizeBytes) > BRIEF_ROLE_RULES.reference.maxBytes) throw new BriefCheckError('TOO_LARGE');
  const file = path.join(workDir, 'source.bin');
  const { sha256 } = await streamS3ObjectToFile(deps.storage, workspaceBlobKey(row.workspaceId, version.sha256), file, BRIEF_ROLE_RULES.reference.maxBytes);
  if (sha256 !== version.sha256.trim()) throw new Error('Pinned asset blob digest mismatch');
  return { ...await analyzeReferenceVideo(file, workDir, run, signal), contentHash: sha256 };
}

async function websiteCheck(row: BriefAnalysisRow, workDir: string, signal: AbortSignal) {
  const output = await runWebsiteCapture(row.url!, workDir, await browserExecutable(), signal);
  // Identifies what was read: the facts and pictures, not the page's changing HTML.
  const digest = createHash('sha256').update(JSON.stringify(output.result.facts));
  for (const image of output.images) digest.update(image.bytes);
  return { ...output, contentHash: digest.digest('hex') };
}

/** Run one check. Everything it needs comes from its own database row, and it stops when the person cancels it. */
export async function handleBriefCheckJob(
  deps: MediaIngestDeps, name: 'analyze_reference' | 'capture_website', payload: MediaIngestPayloadMap['analyze_reference'],
  store: BriefStore = createBriefStore(deps.db),
): Promise<void> {
  const row = await store.getAnalysis(payload.jobId);
  if (!row || row.workspaceId !== payload.workspaceId || row.status !== 'processing' || row.kind !== (name === 'analyze_reference' ? 'reference' : 'website')) return;
  const stop = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; stop.abort(); }, TIMEOUT_MS[row.kind === 'reference' && row.url ? 'link' : row.kind]);
  const watch = setInterval(() => {
    void store.getAnalysis(row.id).then(now => { if (now?.status !== 'processing') stop.abort(); }, () => {});
  }, 1_000);
  const workDir = await mkdtemp(path.join(deps.tmpBaseDir ?? os.tmpdir(), 'om-brief-'));
  const uploaded: string[] = [];
  try {
    const output: CheckOutput & { contentHash: string } = row.kind === 'website'
      ? await websiteCheck(row, workDir, stop.signal) : await referenceCheck(deps, row, workDir, stop.signal);
    for (const image of output.images) {
      const key = briefAnalysisKey(row.workspaceId, row.projectId, row.id, image.name);
      uploaded.push(key);
      await deps.storage.putObject(key, image.bytes, image.mimeType);
    }
    if (timedOut) throw new BriefCheckError('TIMED_OUT');
    const kept = await store.finishAnalysis(row.id, { status: 'ready', result: { ...output.result, contentHash: output.contentHash, capturedAt: new Date().toISOString() } });
    if (kept) uploaded.length = 0; // Cancelled meanwhile: remove what was just stored.
  } catch (error) {
    const asked = error instanceof BriefCheckError && error.linked ? { contentHash: '', capturedAt: new Date().toISOString(), facts: [], observations: [], images: [], linked: error.linked } : undefined;
    const errorCode = timedOut ? 'TIMED_OUT' : error instanceof BriefCheckError ? error.code : 'SERVER_ERROR';
    if (await store.finishAnalysis(row.id, { status: 'failed', errorCode, ...(!timedOut && asked && { result: asked }) }) && !asked) deps.logger.warn('Brief check failed', { analysisId: row.id, kind: row.kind, errorCode, error });
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    for (const key of uploaded) await deps.storage.deleteObject(key).catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

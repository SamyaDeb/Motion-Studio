import { getPrivateCacheEpoch, getPrivateCacheSignal } from './swrCache';
import { gatewayRequest } from './gatewayClient';
import type { LibraryAsset } from '../../../shared/asset-library';
import { MAX_ASSET_BYTES } from '../../../shared/asset-limits';
import { AssetUploadError, uploadResponseError } from './assetUploadError';
import { VIDEO_LINK_PROBLEMS, type VideoLinkProblem, type VideoPart, type VideoPartNeeded } from '../../../shared/video-link';

const READ_ONLY_ASSET_ACTIONS = new Set(['list', 'get', 'jobs']);

export async function assetRequest<T>(args: Record<string, unknown>): Promise<T> {
  const action = typeof args.action === 'string' ? args.action : '';
  const epoch = getPrivateCacheEpoch();
  const result = await gatewayRequest<T>(
    'phase1/call',
    'POST',
    { name: 'openmotion_assets_use', arguments: args },
    READ_ONLY_ASSET_ACTIONS.has(action) ? { suppressAuthRecovery: true } : undefined,
  );
  if (epoch !== getPrivateCacheEpoch()) throw new DOMException('Aborted', 'AbortError');
  return result;
}

interface PresignedTicketResponse {
  ticketId?: string;
  uploadId?: string;
  uploadUrl?: string;
  method?: string;
  headers?: Record<string, string>;
}

interface ConfirmUploadResponse {
  ticketId?: string;
  jobId?: string | null;
  state?: string;
  replayed?: boolean;
  asset?: LibraryAsset;
  result?: {
    asset?: LibraryAsset;
    assetId?: string;
    versionId?: string;
    error?: string;
  } | null;
}

function isValidLibraryAsset(asset: unknown, modality?: 'video'): asset is LibraryAsset {
  const candidate = asset as Partial<LibraryAsset> | null | undefined;
  if (!candidate || typeof candidate.id !== 'string' || !candidate.id) return false;
  if (modality && candidate.modality !== modality) return false;
  if (typeof candidate.currentVersionId !== 'string' || !candidate.currentVersionId) return false;
  if (!Array.isArray(candidate.versions)) return false;
  return candidate.versions.some((version: { id?: string }) => version?.id === candidate.currentVersionId);
}

async function resolveCommittedAsset(
  uploadId: string,
  confirmed: ConfirmUploadResponse,
  requestId: string,
  signal: AbortSignal,
  parentVersionId?: string,
  modality?: 'video',
): Promise<LibraryAsset> {
  const extract = async (payload: ConfirmUploadResponse): Promise<LibraryAsset | null> => {
    signal.throwIfAborted();
    const direct = payload.asset ?? payload.result?.asset;
    if (isValidLibraryAsset(direct, modality)) return direct;
    const committedAssetId = payload.result?.assetId;
    if (typeof committedAssetId === 'string' && committedAssetId) {
      const res = await fetch(`/motion-api/assets/${encodeURIComponent(committedAssetId)}`, { signal });
      if (res.ok) {
        const fetched = (await res.json()) as { asset?: LibraryAsset };
        signal.throwIfAborted();
        if (isValidLibraryAsset(fetched.asset, modality)) return fetched.asset;
      }
    }
    return null;
  };

  const immediate = await extract(confirmed);
  if (immediate) return immediate;

  // Subscribe to media-job SSE first when available, then poll idempotent confirm endpoint (up to 180s for large videos).
  if (confirmed.state === 'queued' || confirmed.state === 'processing' || confirmed.state === 'uploaded') {
    if (confirmed.jobId && typeof EventSource !== 'undefined') {
      const sseResult = await new Promise<{ assetId?: string; failed?: string } | null>((resolve) => {
        let settled = false;
        const es = new EventSource(`/api/media-jobs/${encodeURIComponent(confirmed.jobId!)}/progress`);
        const finish = (value: { assetId?: string; failed?: string } | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          es.close();
          resolve(value);
        };
        const timer = setTimeout(() => finish(null), 180_000);
        const onAbort = () => finish(null);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) { onAbort(); return; }
        es.addEventListener('progress', (evt) => {
          if (settled || signal.aborted) return;
          try {
            const data = JSON.parse((evt as MessageEvent).data) as {
              state?: string;
              result?: { assetId?: string } | null;
              error?: string | null;
            };
            if (data.state === 'completed') finish({ assetId: data.result?.assetId });
            else if (data.state === 'failed' || data.state === 'cancelled') {
              finish({ failed: data.error || 'Upload processing failed' });
            }
          } catch { /* ignore malformed event */ }
        });
        es.onerror = () => finish(null);
      });
      signal.throwIfAborted();
      if (sseResult?.failed) {
        throw uploadResponseError(400, { error: sseResult.failed, applied: false });
      }
      if (sseResult?.assetId) {
        const asset = await extract({ result: { assetId: sseResult.assetId } });
        if (asset) return asset;
      }
    }

    const deadline = Date.now() + 180_000;
    let delayMs = 400;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
      signal.throwIfAborted();
      delayMs = Math.min(2000, Math.round(delayMs * 1.3));
      const pollRes = await fetch(`/motion-api/assets/uploads/${encodeURIComponent(uploadId)}/confirm`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, ...(parentVersionId ? { parentVersionId } : {}) }),
      });
      let pollData: ConfirmUploadResponse & { error?: unknown; applied?: unknown } = {};
      try { pollData = (await pollRes.json()) as typeof pollData; } catch { /* non-JSON */ }
      if (!pollRes.ok) throw uploadResponseError(pollRes.status, pollData);
      if (pollData.state === 'failed') {
        throw uploadResponseError(400, { error: pollData.result?.error ?? 'Upload processing failed', applied: false });
      }
      const asset = await extract(pollData);
      if (asset) return asset;
    }
  }
  throw new AssetUploadError('unknown');
}

async function uploadDirectFallback(
  file: File,
  requestId: string,
  signal: AbortSignal,
  { assetId, parentVersionId, modality }: { assetId?: string; parentVersionId?: string; modality?: 'video' },
): Promise<LibraryAsset> {
  const query = new URLSearchParams({ requestId });
  if (assetId) query.set('assetId', assetId);
  if (parentVersionId) query.set('parentVersionId', parentVersionId);
  if (modality) query.set('modality', modality);
  const response = await fetch('/motion-api/assets/upload?' + query, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
    body: file,
    signal,
  });
  if (response.status === 413) throw uploadResponseError(413);
  const data = await response.json();
  signal.throwIfAborted();
  if (!response.ok) throw uploadResponseError(response.status, data);
  if (!isValidLibraryAsset(data?.asset, modality)) throw new AssetUploadError('unknown');
  return data.asset as LibraryAsset;
}

/**
 * Cloud presigned asset upload flow:
 * 1. POST /motion-api/assets/uploads/tickets (with fallback to /motion-api/assets/uploads)
 * 2. PUT file bytes directly to the presigned S3 URL
 * 3. POST /motion-api/assets/uploads/:id/confirm to enqueue & commit via worker-media
 * Falls back gracefully to legacy direct /motion-api/assets/upload only if ticket routes return 404/405.
 */
export async function uploadLibraryAsset(
  file: File,
  { assetId, parentVersionId, modality }: { assetId?: string; parentVersionId?: string; modality?: 'video' } = {},
): Promise<LibraryAsset> {
  if (file.size > MAX_ASSET_BYTES) throw new AssetUploadError('rejected', 'size');
  if (!file.size) throw new AssetUploadError('rejected', 'unreadable');
  if (file.type === 'image/svg+xml' || /\.svgz?$/i.test(file.name)) {
    throw new AssetUploadError('rejected', 'unsupported');
  }
  const signal = getPrivateCacheSignal();
  const requestId = crypto.randomUUID();
  const mimeType = file.type || 'application/octet-stream';
  const ticketBody = JSON.stringify({
    purpose: 'library_asset',
    filename: file.name,
    mimeType,
    sizeBytes: file.size,
    ...(modality ? { expectedModality: modality } : {}),
    ...(assetId ? { targetAssetId: assetId } : {}),
    requestId,
  });

  try {
    let ticketRes = await fetch('/motion-api/assets/uploads/tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: ticketBody,
      signal,
    });
    if (ticketRes.status === 404 || ticketRes.status === 405) {
      ticketRes = await fetch('/motion-api/assets/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: ticketBody,
        signal,
      });
    }
    if (ticketRes.status === 404 || ticketRes.status === 405) {
      return await uploadDirectFallback(file, requestId, signal, { assetId, parentVersionId, modality });
    }
    if (ticketRes.status === 413) throw uploadResponseError(413);
    const ticketData = (await ticketRes.json()) as PresignedTicketResponse & { error?: unknown; applied?: unknown };
    if (!ticketRes.ok) throw uploadResponseError(ticketRes.status, ticketData);
    const uploadId = ticketData.uploadId ?? ticketData.ticketId;
    const uploadUrl = ticketData.uploadUrl;
    if (!uploadId || !uploadUrl) throw new AssetUploadError('unknown');

    // Upload bytes directly to S3 presigned PUT URL (omit forbidden Content-Length header in browser fetch).
    const putHeaders: Record<string, string> = {};
    const signedContentType = ticketData.headers?.['Content-Type'] ?? ticketData.headers?.['content-type'] ?? mimeType;
    if (signedContentType) putHeaders['Content-Type'] = signedContentType;
    const putRes = await fetch(uploadUrl, {
      method: ticketData.method === 'PUT' || !ticketData.method ? 'PUT' : ticketData.method,
      headers: putHeaders,
      body: file,
      signal,
    });
    if (!putRes.ok) {
      if (putRes.status === 413) throw uploadResponseError(413);
      throw new AssetUploadError('unknown');
    }

    const confirmRes = await fetch(`/motion-api/assets/uploads/${encodeURIComponent(uploadId)}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        name: file.name,
        requestId,
        ...(parentVersionId ? { parentVersionId } : {}),
      }),
    });
    if (confirmRes.status === 413) throw uploadResponseError(413);
    const confirmData = (await confirmRes.json()) as ConfirmUploadResponse & { error?: unknown; applied?: unknown };
    if (!confirmRes.ok) throw uploadResponseError(confirmRes.status, confirmData);

    return await resolveCommittedAsset(uploadId, confirmData, requestId, signal, parentVersionId, modality);
  } catch (error) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (error instanceof AssetUploadError) throw error;
    throw new AssetUploadError('unknown');
  }
}

export class VideoLinkError extends Error {
  constructor(public readonly reason: VideoLinkProblem) { super(reason); }
}

interface ImportProgress { state?: string; result?: { assetId?: string; partNeeded?: VideoPartNeeded } | null; error?: string | null; code?: string | null }

/** Longer than the server may take to download a file. */
const LINK_TIMEOUT_MS = 6 * 60_000;
/** The stream starts with the current state, so opening it again finds an end that was missed in between. */
const LINK_REOPEN_MS = 10_000;

async function importEnd(jobId: string, signal: AbortSignal): Promise<ImportProgress | null> {
  const deadline = Date.now() + LINK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const end = await new Promise<ImportProgress | null>(resolve => {
      const source = new EventSource(`/api/media-jobs/${encodeURIComponent(jobId)}/progress`);
      const finish = (value: ImportProgress | null) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        source.close();
        resolve(value);
      };
      const stop = () => finish(null);
      const timer = setTimeout(stop, LINK_REOPEN_MS);
      signal.addEventListener('abort', stop, { once: true });
      source.addEventListener('progress', event => {
        const progress = JSON.parse((event as MessageEvent<string>).data) as ImportProgress;
        if (progress.state === 'completed' || progress.state === 'failed' || progress.state === 'cancelled') finish(progress);
      });
    });
    signal.throwIfAborted();
    if (end) return end;
  }
  return null;
}

/**
 * The server gets the video, with its own limits, and adds it to the library like an upload. The person has said that
 * they may use it. A long video comes back as a question: which part?
 */
export async function importVideoLink(url: string, name: string, part?: VideoPart): Promise<LibraryAsset | VideoPartNeeded> {
  const signal = getPrivateCacheSignal();
  const response = await fetch('/motion-api/assets/import-url', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, name, requestId: crypto.randomUUID(), expectedModality: 'video', video: { mayUse: true, ...(part && { part }) } }),
  });
  const started = await response.json() as { jobId?: string; code?: string };
  if (!response.ok || !started.jobId) throw new VideoLinkError(started.code === 'SSRF_BLOCKED' ? 'blocked' : 'unreachable');
  const end = await importEnd(started.jobId, signal);
  if (!end) throw new VideoLinkError('too_slow');
  if (end.state === 'completed' && end.result?.partNeeded) return end.result.partNeeded;
  const assetId = end.state === 'completed' && end.result?.assetId;
  if (!assetId) {
    if (end.code === 'SSRF_BLOCKED') throw new VideoLinkError('blocked');
    const known = VIDEO_LINK_PROBLEMS.find(problem => problem === end.code);
    if (known) throw new VideoLinkError(known);
    if (end.error?.startsWith('Remote asset exceeds')) throw new AssetUploadError('rejected', 'size');
    const { reason } = uploadResponseError(400, { error: end.error ?? undefined });
    throw new VideoLinkError(reason || end.error?.startsWith('Uploaded media modality') ? 'not_video' : 'unreachable');
  }
  const found = await fetch(`/motion-api/assets/${encodeURIComponent(assetId)}`, { signal });
  const { asset } = await found.json() as { asset?: LibraryAsset };
  if (!found.ok || !isValidLibraryAsset(asset, 'video')) throw new VideoLinkError('unreachable');
  return asset;
}

const MAX_MARKDOWN_BYTES = 512_000;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 4096;
const MAX_EOCD_SEARCH = 65_557;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

type ReadableResponse = {
  headers?: Pick<Headers, 'get'>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  text?: () => Promise<string>;
  blob?: () => Promise<Blob>;
};

export function isZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  );
}

function normalizedMediaType(contentType: string | null | undefined): string {
  return (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

export function isZipContentType(contentType: string | null | undefined): boolean {
  const media = normalizedMediaType(contentType);
  return media === 'application/zip' || media === 'application/x-zip' || media === 'application/x-zip-compressed';
}

function isDisallowedTextContentType(contentType: string | null | undefined): boolean {
  const media = normalizedMediaType(contentType);
  if (!media) return false;
  if (media.startsWith('text/')) return false;
  if (
    media === 'application/markdown' ||
    media === 'application/x-markdown' ||
    media === 'application/octet-stream'
  ) {
    return false;
  }
  return true;
}

export function looksLikeBinaryText(text: string): boolean {
  if (!text) return false;
  if (
    text.startsWith('PK\u0003\u0004') ||
    text.startsWith('PK\u0005\u0006') ||
    text.startsWith('PK\u0007\u0008')
  ) {
    return true;
  }
  let controlCount = 0;
  let replacementCount = 0;
  const sampleLength = Math.min(text.length, 4096);
  for (let i = 0; i < sampleLength; i++) {
    const code = text.charCodeAt(i);
    if (code === 0) return true;
    if (code === 0xfffd) {
      replacementCount++;
    } else if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x0c) {
      controlCount++;
    }
  }
  if (controlCount > 4 && controlCount / sampleLength > 0.01) return true;
  if (replacementCount > 16 && replacementCount / sampleLength > 0.05) return true;
  return false;
}

function normalizeZipEntryPath(rawPath: string): string | null {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
  if (!cleaned || cleaned.endsWith('/')) return null;
  const segments = cleaned.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null;
  return cleaned;
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array | null> {
  if (typeof DecompressionStream !== 'function') return null;
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const writePromise = writer
    .write(compressed as BufferSource)
    .then(() => writer.close())
    .catch(() => {});

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  } finally {
    await writePromise;
  }

  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

type CandidateEntry = {
  path: string;
  depth: number;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
};

/**
 * Extract the authored `motion.md` text from a CMS template ZIP archive in the browser.
 * Returns `null` when the archive is invalid, encrypted, oversized, unsupported, or lacks `motion.md`.
 */
export async function extractMotionMarkdownFromZip(bytes: Uint8Array): Promise<string | null> {
  if (bytes.byteLength < 22 || bytes.byteLength > MAX_ARCHIVE_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.byteLength - MAX_EOCD_SEARCH);
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) !== SIG_EOCD) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength === bytes.byteLength) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (
    diskNumber !== 0 ||
    cdDisk !== 0 ||
    diskEntries !== totalEntries ||
    totalEntries > MAX_ARCHIVE_ENTRIES ||
    cdOffset + cdSize > eocdOffset
  ) {
    return null;
  }

  const utf8 = new TextDecoder('utf-8', { fatal: false });
  let best: CandidateEntry | null = null;
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== SIG_CENTRAL) return null;
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > cdEnd) return null;

    const rawName = utf8.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const normalized = normalizeZipEntryPath(rawName);
    cursor = recordEnd;

    if (!normalized) continue;
    const lower = normalized.toLowerCase();
    if (lower !== 'motion.md' && !lower.endsWith('/motion.md')) continue;
    if ((flags & 1) !== 0) continue; // encrypted
    if (method !== 0 && method !== 8) continue;
    if (uncompressedSize > MAX_MARKDOWN_BYTES) continue;

    const depth = normalized.split('/').length;
    if (!best || depth < best.depth) {
      best = { path: normalized, depth, method, compressedSize, uncompressedSize, localOffset };
      if (depth === 1) break;
    }
  }

  if (!best) return null;
  if (best.localOffset + 30 > cdOffset || view.getUint32(best.localOffset, true) !== SIG_LOCAL) return null;

  const localNameLength = view.getUint16(best.localOffset + 26, true);
  const localExtraLength = view.getUint16(best.localOffset + 28, true);
  const dataStart = best.localOffset + 30 + localNameLength + localExtraLength;
  const dataEnd = dataStart + best.compressedSize;
  if (dataEnd > cdOffset) return null;

  const payload = bytes.subarray(dataStart, dataEnd);
  let unpacked: Uint8Array | null;
  if (best.method === 0) {
    if (payload.byteLength > MAX_MARKDOWN_BYTES) return null;
    unpacked = payload;
  } else {
    unpacked = await inflateRawBounded(payload, MAX_MARKDOWN_BYTES);
  }
  if (!unpacked || unpacked.byteLength > MAX_MARKDOWN_BYTES) return null;

  const text = utf8.decode(unpacked);
  if (looksLikeBinaryText(text)) return null;
  return text;
}

/**
 * Read a `motionDocumentUrl` response as Markdown text.
 * Supports plain-text `motion.md` responses and CMS `application/zip` packages containing `motion.md`.
 * Never returns raw ZIP/binary garbage.
 */
export async function readMotionDocumentText(response: ReadableResponse): Promise<string | null> {
  const contentType = response.headers?.get?.('content-type') ?? null;
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_ARCHIVE_BYTES) return null;

  if (typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_ARCHIVE_BYTES) return null;
    const bytes = new Uint8Array(buffer);
    if (isZipBytes(bytes) || isZipContentType(contentType)) {
      return extractMotionMarkdownFromZip(bytes);
    }
    if (isDisallowedTextContentType(contentType) || bytes.byteLength > MAX_MARKDOWN_BYTES) return null;
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return looksLikeBinaryText(text) ? null : text;
  }

  if (typeof response.text === 'function') {
    if (isZipContentType(contentType) || isDisallowedTextContentType(contentType)) return null;
    const text = await response.text();
    if (text.length > MAX_MARKDOWN_BYTES || looksLikeBinaryText(text)) return null;
    return text;
  }

  return null;
}

/**
 * Prepare a downloadable `motion.md` file from a `motionDocumentUrl` response.
 * When the server returns a CMS ZIP archive, extracts `motion.md` so the downloaded file is readable Markdown;
 * if extraction fails or `motion.md` is absent, keeps the original ZIP bytes with a `.zip` filename.
 */
export async function prepareMotionDocumentDownload(
  response: ReadableResponse,
): Promise<{ blob: Blob; filename: string }> {
  const contentType = response.headers?.get?.('content-type') ?? null;
  if (typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (isZipBytes(bytes) || isZipContentType(contentType)) {
      const markdown = await extractMotionMarkdownFromZip(bytes);
      if (markdown !== null) {
        return {
          blob: new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
          filename: 'motion.md',
        };
      }
      return {
        blob: new Blob([bytes], { type: 'application/zip' }),
        filename: 'motion-package.zip',
      };
    }
    return {
      blob: new Blob([bytes], { type: contentType || 'text/markdown;charset=utf-8' }),
      filename: 'motion.md',
    };
  }

  if (typeof response.blob === 'function') {
    return { blob: await response.blob(), filename: 'motion.md' };
  }

  const text = typeof response.text === 'function' ? await response.text() : '';
  return { blob: new Blob([text], { type: 'text/markdown;charset=utf-8' }), filename: 'motion.md' };
}

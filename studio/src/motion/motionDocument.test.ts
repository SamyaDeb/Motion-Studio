// @vitest-environment happy-dom
import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  extractMotionMarkdownFromZip,
  isZipBytes,
  looksLikeBinaryText,
  prepareMotionDocumentDownload,
  readMotionDocumentText,
} from './motionDocument';

type ZipFileSpec = { name: string; content: string | Uint8Array; compress?: boolean };

function buildZip(files: ZipFileSpec[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const raw = typeof file.content === 'string' ? encoder.encode(file.content) : file.content;
    const compress = file.compress ?? false;
    const payload = compress ? new Uint8Array(deflateRawSync(raw)) : raw;
    const method = compress ? 8 : 0;
    const checksum = crc32(raw) >>> 0;

    const local = new Uint8Array(30 + nameBytes.length + payload.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, method, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, payload.length, true);
    localView.setUint32(22, raw.length, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(payload, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, method, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, payload.length, true);
    centralView.setUint32(24, raw.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const cdSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, files.length, true);
  eocdView.setUint16(10, files.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const archive = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  return archive;
}

function arrayBufferFrom(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('motionDocument', () => {
  it('extracts stored and deflated motion.md from CMS ZIP archives and prefers root motion.md', async () => {
    const markdown = '# Aesthetics\n\n先用作品建立审美期待，再用实际操作说明过程。\n';
    const deflatedZip = buildZip([
      { name: 'assets/reference-1.jpg', content: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]) },
      { name: 'source/motion.md', content: '# Nested copy\n', compress: true },
      { name: 'motion.md', content: markdown, compress: true },
    ]);
    expect(isZipBytes(deflatedZip)).toBe(true);
    expect(await extractMotionMarkdownFromZip(deflatedZip)).toBe(markdown);

    const storedZip = buildZip([
      { name: 'source/motion.md', content: '# Stored nested\n\nBody copy.\n', compress: false },
    ]);
    expect(await extractMotionMarkdownFromZip(storedZip)).toBe('# Stored nested\n\nBody copy.\n');
  });

  it('reads plain markdown responses and extracts markdown from application/zip responses', async () => {
    const plain = new Response('# Plain guide\n\nReadable notes.', {
      headers: { 'content-type': 'text/markdown; charset=utf-8' },
    });
    expect(await readMotionDocumentText(plain)).toBe('# Plain guide\n\nReadable notes.');

    const zipBytes = buildZip([
      { name: 'assets/reference-1.jpg', content: new Uint8Array([0xff, 0xd8, 0xff, 0xdb]) },
      { name: 'motion.md', content: '# Lovable Aesthetics\n\nExtracted from archive.', compress: true },
    ]);
    const zipResponse = new Response(arrayBufferFrom(zipBytes), {
      headers: { 'content-type': 'application/zip' },
    });
    expect(await readMotionDocumentText(zipResponse)).toBe('# Lovable Aesthetics\n\nExtracted from archive.');
  });

  it('never returns raw binary text for corrupt archives, archives without motion.md, or binary responses', async () => {
    const noMotionZip = buildZip([{ name: 'assets/reference-1.jpg', content: new Uint8Array([1, 2, 3, 4]) }]);
    expect(await readMotionDocumentText(new Response(arrayBufferFrom(noMotionZip), {
      headers: { 'content-type': 'application/zip' },
    }))).toBeNull();

    const truncatedZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    expect(await readMotionDocumentText(new Response(arrayBufferFrom(truncatedZip)))).toBeNull();

    expect(await readMotionDocumentText({
      headers: new Headers({ 'content-type': 'text/plain' }),
      text: async () => 'PK\u0003\u0004assets/reference-1.jpg\u0000\u0001\u0002',
    })).toBeNull();
    expect(looksLikeBinaryText('PK\u0003\u0004assets/reference-1.jpg')).toBe(true);
    expect(looksLikeBinaryText('# 中文标题\n\n正常的中文与 English 文本。')).toBe(false);
  });

  it('prepares readable motion.md downloads from ZIP archives and falls back to .zip when motion.md is missing', async () => {
    const markdown = '# Aesthetics\n\nDownloadable markdown.\n';
    const zipWithMd = buildZip([{ name: 'motion.md', content: markdown, compress: true }]);
    const extracted = await prepareMotionDocumentDownload(new Response(arrayBufferFrom(zipWithMd), {
      headers: { 'content-type': 'application/zip' },
    }));
    expect(extracted.filename).toBe('motion.md');
    expect(extracted.blob.type).toContain('text/markdown');
    expect(await extracted.blob.text()).toBe(markdown);

    const zipWithoutMd = buildZip([{ name: 'assets/reference-1.jpg', content: new Uint8Array([9, 8, 7]) }]);
    const fallback = await prepareMotionDocumentDownload(new Response(arrayBufferFrom(zipWithoutMd), {
      headers: { 'content-type': 'application/zip' },
    }));
    expect(fallback.filename).toBe('motion-package.zip');
    expect(fallback.blob.type).toBe('application/zip');
    expect(new Uint8Array(await fallback.blob.arrayBuffer())).toEqual(zipWithoutMd);
  });
});

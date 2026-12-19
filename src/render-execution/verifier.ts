import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { verifyExport, verificationBinaries } from '../../scripts/verify-export.ts';
import { extractFilmstripMeta } from '../studio/engine/composition-filmstrip-sprite.ts';
import { computeFileSha256, verifyContainerHeader } from '../workers/render-operations.ts';
import type { VerificationSlot } from './contract.ts';
import type { ArtifactVerification } from './results.ts';

const execute = promisify(execFile);

async function verifyImage(file: string, slot: VerificationSlot): Promise<void> {
  const bounds = slot.imageBounds;
  if (!bounds) throw new Error('Missing image verification bounds');
  const image = sharp(file, { failOn: 'error', limitInputPixels: 10_000_000 });
  const meta = await image.metadata();
  if (meta.format !== slot.format || !meta.width || !meta.height ||
      meta.width > bounds.width || meta.height > bounds.height ||
      (bounds.exact && (meta.width !== bounds.width || meta.height !== bounds.height))) {
    throw new Error('Image format or dimensions do not match');
  }
  if (slot.format === 'jpeg') {
    const filmstrip = extractFilmstripMeta(await readFile(file));
    if (!filmstrip || filmstrip.frameWidth * filmstrip.frameCount !== meta.width ||
        filmstrip.frameHeight !== meta.height) throw new Error('Image filmstrip metadata does not match dimensions');
  }
  await image.raw().toBuffer();
}

async function verifyOtherVideo(file: string, slot: VerificationSlot, signal: AbortSignal): Promise<void> {
  const bins = verificationBinaries();
  const options = { timeout: 60_000, maxBuffer: 2 * 1024 * 1024, signal };
  if (slot.format === 'mov') await verifyContainerHeader(file, 'mov');
  const { stdout, stderr } = await execute(bins.ffprobe, [
    '-protocol_whitelist', 'file,pipe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file,
  ], options);
  if (stderr.trim()) throw new Error('Artifact metadata probe failed');
  const probe = JSON.parse(stdout) as { format?: { format_name?: string; duration?: string }; streams?: Array<{
    codec_type?: string; width?: number; height?: number; r_frame_rate?: string; duration?: string;
  }> };
  const names = probe.format?.format_name?.split(',') ?? [];
  const video = probe.streams?.filter(stream => stream.codec_type === 'video') ?? [];
  if (!names.includes(slot.format) || video.length !== 1 ||
      !Number.isSafeInteger(video[0]?.width) || !Number.isSafeInteger(video[0]?.height) ||
      video[0]!.width! < 1 || video[0]!.height! < 1) throw new Error('Invalid rendered container or video stream');
  if (slot.format === 'mov' || slot.format === 'webm') {
    const [num, den = '1'] = (video[0]?.r_frame_rate ?? '').split('/');
    const fps = Number(num) / Number(den);
    const duration = Number(video[0]?.duration ?? probe.format?.duration);
    if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(duration) || duration <= 0) {
      throw new Error('Rendered video has invalid frame rate or duration');
    }
  }
  const decoded = await execute(bins.ffmpeg, [
    '-protocol_whitelist', 'file,pipe', '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-xerror', '-err_detect', 'explode', '-i', file, '-map', '0:v:0', '-map', '0:a?',
    '-progress', 'pipe:1', '-f', 'null', '-',
  ], options);
  if (decoded.stderr.trim() || ![...decoded.stdout.matchAll(/^frame=(\d+)\s*$/gm)].some(m => Number(m[1]) > 0)) {
    throw new Error('Artifact full decode failed');
  }
}

export async function verifyArtifactSlot(
  root: string, slot: VerificationSlot, signal: AbortSignal,
): Promise<ArtifactVerification> {
  const file = path.join(root, `artifact-${slot.slot}.${slot.format}`);
  const info = await stat(file);
  const sha256 = await computeFileSha256(file);
  if (!info.isFile() || info.size !== slot.bytes || sha256 !== slot.sha256) {
    throw new Error('Verifier input does not match broker artifact');
  }
  const base = { slot: slot.slot, sha256, bytes: info.size };
  if (slot.format === 'mp4') {
    if (!slot.expected) throw new Error('Missing MP4 expectation');
    const report = await verifyExport(file, slot.expected, { ...verificationBinaries(), localOnly: true }, signal);
    return { ...base, passed: report.status === 'passed', report };
  }
  if (slot.format === 'png' || slot.format === 'jpeg') await verifyImage(file, slot);
  else await verifyOtherVideo(file, slot, signal);
  if (await computeFileSha256(file) !== sha256) throw new Error('Artifact changed during verification');
  return { ...base, passed: true };
}

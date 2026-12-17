import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { BRIEF_LIMITS, BRIEF_ROLE_RULES, MAX_REFERENCE_CHANGES, MAX_REFERENCE_FRAMES, type BriefAnalysisError, type BriefAnalysisResult } from '../../shared/creative-brief.ts';
import type { LinkedVideoInfo } from '../../shared/video-link.ts';
import { findBeat, motionStretches, SAMPLE, softChanges, splitFrames } from './reference-measure.ts';
import { UNTRUSTED_MEDIA_ARGS, probeMediaFile, type MediaIngestDeps } from './media-ingest.ts';

/** A check that ended for a reason the person can act on. */
export class BriefCheckError extends Error {
  readonly code: BriefAnalysisError;
  /** With PART_NEEDED, which is a question and not a fault: the video that is too long. */
  readonly linked?: LinkedVideoInfo;
  constructor(code: BriefAnalysisError, message: string = code, linked?: LinkedVideoInfo) { super(message); this.code = code; this.linked = linked; }
}

type RunCommand = NonNullable<MediaIngestDeps['runFfmpegCommand']>;
export interface CheckImage { name: string; bytes: Buffer; mimeType: string }
export interface CheckOutput { result: Omit<BriefAnalysisResult, 'contentHash' | 'capturedAt'>; images: CheckImage[] }

const FRAME_EDGE = 960;
/** An agent gets every picture in one message of limited size, together with the person's own pictures. */
const ALL_PICTURES_BYTES = 3_000_000;
/** FFmpeg's own score for how different two neighbouring frames are. Soft transitions stay below it. */
const SCENE_SCORE = 0.3;
const round = (value: number, digits = 2) => Number(value.toFixed(digits));

/** The first and last frame, the start of each shot, then the middle of the widest gaps. */
export function pickFrameTimes(durationSec: number, cuts: readonly number[], max = MAX_REFERENCE_FRAMES): number[] {
  const last = Math.max(0, durationSec - 0.1);
  const room = max - 2;
  const starts = cuts.map(cut => Math.min(last, cut + 0.05)); // Just inside the new shot.
  const shown = starts.length <= room ? starts : Array.from({ length: room }, (_, index) => starts[Math.floor(index * starts.length / room)]);
  const times = [...new Set([0, ...shown, last].map(time => round(time)))].sort((a, b) => a - b);
  const target = Math.min(max, Math.max(8, Math.ceil(durationSec / 2), (cuts.length + 1) * 2));
  while (times.length < target) {
    let widest = 0;
    for (let index = 1; index < times.length - 1; index++) if (times[index + 1] - times[index] > times[widest + 1] - times[widest]) widest = index;
    if (!(times[widest + 1] - times[widest] > 0.2)) break;
    times.splice(widest + 1, 0, round((times[widest] + times[widest + 1]) / 2));
  }
  return times;
}

export async function mainColors(frames: readonly Buffer[]): Promise<string[]> {
  const counts = new Map<number, { count: number; sum: [number, number, number] }>();
  for (const frame of frames) {
    const pixels = await sharp(frame).resize(48, 48, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
    for (let index = 0; index + 2 < pixels.length; index += 3) {
      const [r, g, b] = [pixels[index], pixels[index + 1], pixels[index + 2]];
      const bucket = (r >> 5) << 6 | (g >> 5) << 3 | b >> 5;
      const entry = counts.get(bucket) ?? { count: 0, sum: [0, 0, 0] };
      entry.count++; entry.sum[0] += r; entry.sum[1] += g; entry.sum[2] += b;
      counts.set(bucket, entry);
    }
  }
  const total = [...counts.values()].reduce((sum, entry) => sum + entry.count, 0);
  const chosen: number[][] = [];
  for (const { count, sum } of [...counts.values()].sort((a, b) => b.count - a.count)) {
    const color = sum.map(value => Math.round(value / count));
    if (chosen.length === 5 || count / total < 0.01) break;
    if (chosen.every(other => Math.hypot(...color.map((value, index) => value - other[index])) > 60)) chosen.push(color);
  }
  return chosen.map(color => `#${color.map(value => value.toString(16).padStart(2, '0')).join('')}`);
}

/**
 * Measure what can be measured in a local video and take pictures for the rest. The words inside the video are
 * never read here, and nothing is said about what moves or with which easing.
 */
export async function analyzeReferenceVideo(file: string, workDir: string, run: RunCommand, signal: AbortSignal): Promise<CheckOutput> {
  const rule = BRIEF_ROLE_RULES.reference;
  const media = await probeMediaFile(file, (binary, args, cwd, timeout) => run(binary, args, cwd, timeout, signal)).catch(error => {
    if (signal.aborted) throw error;
    throw new BriefCheckError('UNREADABLE', String(error));
  });
  if (!rule.mimeTypes.includes(media.mimeType)) throw new BriefCheckError('UNSUPPORTED_TYPE');
  if (media.sizeBytes > rule.maxBytes) throw new BriefCheckError('TOO_LARGE');
  const duration = media.durationSec;
  if (!duration || !media.width || !media.height) throw new BriefCheckError('UNREADABLE');
  if (duration > rule.maxSeconds! + 0.5) throw new BriefCheckError('TOO_LONG');

  const command = async (args: string[], timeout: number) => {
    const { code, stdout, stderr } = await run('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', ...args], workDir, timeout, signal);
    if (code !== 0) throw new BriefCheckError('UNREADABLE', stderr.slice(-500));
    return stdout;
  };
  const scores = await command([...UNTRUSTED_MEDIA_ARGS, '-i', file, '-map', '0:v:0',
    '-vf', `scale=320:-2,select='gt(scene,${SCENE_SCORE})',metadata=print:file=-`, '-f', 'null', '-'], 90_000);
  const cuts: number[] = [];
  for (const [, time] of scores.matchAll(/pts_time:\s*([\d.]+)/g)) {
    const cut = round(Number(time));
    if (cut > 0.1 && cut < duration && cut - (cuts.at(-1) ?? -1) >= 0.2) cuts.push(cut);
  }

  // Small copies of every frame, and the sound as plain samples. Both stay in the work folder.
  const small = path.join(workDir, 'small.rgb'), sound = path.join(workDir, 'sound.pcm');
  await command(['-y', ...UNTRUSTED_MEDIA_ARGS, '-i', file, '-map', '0:v:0', '-vf', `fps=${SAMPLE.fps},scale=${SAMPLE.width}:${SAMPLE.height}:flags=area,format=rgb24`, '-f', 'rawvideo', small], 90_000);
  const samples = splitFrames(await readFile(small));
  const soft = softChanges(samples, cuts);
  const motion = motionStretches(samples, duration, [...soft, ...cuts.map(cut => ({ startSec: cut, endSec: cut }))]);
  let beat: ReturnType<typeof findBeat> = null;
  if (media.hasAudio) {
    await command(['-y', ...UNTRUSTED_MEDIA_ARGS, '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE.rate), '-f', 's16le', sound], 60_000);
    const bytes = await readFile(sound);
    beat = findBeat(new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length - bytes.length % 2)));
  }
  // A fade from black at the start, or to black at the end, does not begin another shot.
  const inside = soft.filter(change => change.startSec > 0.3 && change.endSec < duration - 0.3);
  const starts = [...cuts, ...inside.map(change => round(change.endSec))].sort((a, b) => a - b);

  const images: CheckImage[] = [];
  const listed: CheckOutput['result']['images'] = [];
  for (const time of pickFrameTimes(duration, starts)) {
    const name = `frame-${String(images.length).padStart(2, '0')}.jpg`;
    const out = path.join(workDir, name);
    await command(['-y', '-ss', String(time), ...UNTRUSTED_MEDIA_ARGS, '-i', file, '-map', '0:v:0', '-frames:v', '1',
      '-vf', `scale='min(${FRAME_EDGE},iw)':'min(${FRAME_EDGE},ih)':force_original_aspect_ratio=decrease`, '-q:v', '4', out], 30_000);
    if (!await stat(out).catch(() => null)) continue; // Nothing decodes at the very end of some files.
    const { data, info } = await sharp(out).jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
    images.push({ name, bytes: data, mimeType: 'image/jpeg' });
    listed.push({ name, kind: 'frame', timeSec: time, width: info.width, height: info.height, mimeType: 'image/jpeg',
      ...(starts.some(cut => Math.abs(time - cut - 0.05) < 0.02) && { sceneChange: true }) });
  }
  if (images.length === 0) throw new BriefCheckError('UNREADABLE');
  const frames = [...listed];
  const changes = [...cuts.map(cut => ({ startSec: cut, endSec: cut })), ...soft].sort((a, b) => a.startSec - b.startSec);
  const every = Math.max(1, changes.length / MAX_REFERENCE_CHANGES);
  for (let index = 0; index < Math.min(changes.length, MAX_REFERENCE_CHANGES); index++) {
    const { startSec, endSec } = changes[Math.floor(index * every)];
    const from = Math.max(0, startSec - 0.15), length = endSec - startSec + 0.6;
    const name = `change-${String(index).padStart(2, '0')}.jpg`, out = path.join(workDir, name);
    await command(['-y', '-ss', String(round(from)), ...UNTRUSTED_MEDIA_ARGS, '-i', file, '-map', '0:v:0', '-frames:v', '1',
      '-vf', `fps=${round(6 / length, 3)},scale=w=320:h=320:force_original_aspect_ratio=decrease:force_divisible_by=2,tile=6x1:padding=4`, '-q:v', '4', out], 30_000);
    if (!await stat(out).catch(() => null)) continue;
    const { data, info } = await sharp(out).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
    images.push({ name, bytes: data, mimeType: 'image/jpeg' });
    listed.push({ name, kind: 'change', timeSec: round(startSec), width: info.width, height: info.height, mimeType: 'image/jpeg' });
  }
  for (const quality of [65, 45, 30]) {
    if (images.reduce((sum, image) => sum + image.bytes.length, 0) <= ALL_PICTURES_BYTES) break;
    for (const image of images) image.bytes = await sharp(image.bytes).jpeg({ quality }).toBuffer();
  }

  const shots = starts.length + 1;
  const lengths = [...starts, duration].map((end, index) => round(end - (starts[index - 1] ?? 0), 1));
  const times = frames.map(image => image.timeSec!);
  const picture = new Map(images.map(image => [image.name, image.bytes]));
  const colorsOf = (wanted: typeof frames) => mainColors(wanted.map(image => picture.get(image.name)!));
  const colors = await colorsOf(frames);
  const perShot: string[] = [];
  if (starts.length) {
    for (const [index, start] of [0, ...starts].slice(0, 12).entries()) {
      const own = frames.filter(image => image.timeSec! >= start && image.timeSec! < (starts[index] ?? Infinity) - 0.05);
      if (own.length) perShot.push(`${round(start, 1)} s: ${(await colorsOf(own)).slice(0, 2).join(' ')}`);
    }
  }
  const fits = (parts: string[], separator: string) => { while (parts.join(separator).length > BRIEF_LIMITS.fact) parts.pop(); return parts.join(separator); };
  const range = (item: { startSec: number; endSec: number }) => `${round(item.startSec, 1)}–${round(item.endSec, 1)} s`;
  return {
    images,
    result: {
      media: { durationSec: round(duration), fps: media.fps ?? null, width: media.width, height: media.height, hasAudio: Boolean(media.hasAudio) },
      facts: [],
      // Short values instead of sentences, so they read the same in every language. Empty means: look at the frames.
      observations: [
        { id: 'pacing', trait: 'pacing', text: fits([`${shots} × ${round(duration / shots, 1)} s`, ...(shots > 1 ? [lengths.slice(0, 40).map(length => `${length} s`).join(', ')] : [])], ' · '), frames: [], certainty: 'estimated' },
        ...(cuts.length ? [{ id: 'cuts', trait: 'cuts' as const, text: cuts.slice(0, 30).map(cut => `${round(cut, 1)} s`).join(', '),
          frames: frames.filter(image => image.sceneChange).map(image => image.timeSec!), certainty: 'estimated' as const }] : []),
        ...(colors.length ? [{ id: 'color', trait: 'color' as const, text: fits([colors.join(', '), ...perShot], ' · '), frames: times, certainty: 'measured' as const }] : []),
        { id: 'motion', trait: 'motion', text: fits(motion.map(item => `${range(item)}: ${item.percent} %`), ', '), frames: [], certainty: 'estimated' },
        ...(beat ? [{ id: 'beat', trait: 'beat' as const, text: `${beat.bpm} BPM · ${beat.firstSec} s`, frames: [], certainty: 'estimated' as const }] : []),
        { id: 'transitions', trait: 'transitions', text: fits(soft.map(range), ', '), frames: soft.length ? [] : times, certainty: soft.length ? 'estimated' : 'not_measured' },
        ...(['composition', 'typography'] as const).map(trait => ({ id: trait, trait, text: '', frames: times, certainty: 'not_measured' as const })),
      ],
      images: listed,
    },
  };
}

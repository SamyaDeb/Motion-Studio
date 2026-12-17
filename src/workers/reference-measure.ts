/**
 * What small copies of every frame and the sound of a video can tell. Plain arithmetic on local data: nothing here
 * names objects, words or people, and everything it returns is an estimate the person sees before it is used.
 */
export const SAMPLE = { width: 48, height: 27, fps: 15, rate: 11_025 } as const;
const FRAME_BYTES = SAMPLE.width * SAMPLE.height * 3;

export interface SoftChange { startSec: number; endSec: number }
export interface MotionStretch { startSec: number; endSec: number; percent: number }

export function splitFrames(raw: Uint8Array): Uint8Array[] {
  return Array.from({ length: Math.floor(raw.length / FRAME_BYTES) }, (_, index) => raw.subarray(index * FRAME_BYTES, (index + 1) * FRAME_BYTES));
}
/** 0 for the same picture, 1 for black against white. */
function difference(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index++) sum += Math.abs(a[index] - b[index]);
  return sum / a.length / 255;
}

/** A fade or dissolve mixes two pictures, so every frame in between lies on the line between them. Movement does not. */
export function softChanges(frames: readonly Uint8Array[], cuts: readonly number[]): SoftChange[] {
  const at = (frame: number) => frame / SAMPLE.fps;
  const found: SoftChange[] = [];
  for (const span of [30, 15, 8]) {
    const distances = frames.slice(span).map((frame, index) => difference(frames[index], frame));
    const order = distances.map((_, index) => index).filter(index => distances[index] > 0.08).sort((a, b) => distances[b] - distances[a]);
    for (const first of order) {
      const last = first + span;
      if (cuts.some(cut => cut > at(first) - 0.05 && cut < at(last) + 0.05)) continue;
      if (found.some(item => at(first) < item.endSec && at(last) > item.startSec)) continue;
      const from = frames[first], to = frames[last];
      let length = 0;
      for (let index = 0; index < from.length; index++) length += (to[index] - from[index]) ** 2;
      const shares: number[] = [];
      let mixed = true;
      for (let frame = first; frame <= last && mixed; frame++) {
        let along = 0, size = 0;
        for (let index = 0; index < from.length; index++) {
          const moved = frames[frame][index] - from[index];
          along += moved * (to[index] - from[index]);
          size += moved ** 2;
        }
        const share = along / length;
        // What is left after taking out the mix of both pictures.
        mixed = Math.sqrt(Math.max(0, size - share * along) / length) < 0.2 && share > (shares.at(-1) ?? 0) - 0.08;
        shares.push(share);
      }
      if (!mixed || shares.filter(share => share > 0.1 && share < 0.9).length < 2) continue;
      const start = shares.findLastIndex(share => share < 0.05), end = shares.findIndex(share => share > 0.95);
      found.push({ startSec: at(first + Math.max(0, start)), endSec: at(first + (end < 0 ? span : end)) });
    }
  }
  // Out to black and in again is one change.
  return found.sort((a, b) => a.startSec - b.startSec).reduce<SoftChange[]>((all, item) => {
    const before = all.at(-1);
    if (before && item.startSec - before.endSec < 0.4) before.endSec = Math.max(before.endSec, item.endSec); else all.push({ ...item });
    return all;
  }, []);
}

/** How active the picture is over time, compared with its own most active moment. Changes of shot are left out. */
export function motionStretches(frames: readonly Uint8Array[], durationSec: number, changes: readonly SoftChange[]): MotionStretch[] {
  const step = durationSec > 24 ? 2 : durationSec > 10 ? 1 : 0.5;
  const sums = Array.from({ length: Math.ceil(durationSec / step) }, () => ({ sum: 0, count: 0 }));
  for (let index = 1; index < frames.length; index++) {
    const time = (index - 0.5) / SAMPLE.fps; // Between the two frames.
    if (changes.some(change => time > change.startSec - 0.1 && time < change.endSec + 0.15)) continue;
    const bucket = sums[Math.min(sums.length - 1, Math.floor(time / step))];
    bucket.sum += difference(frames[index - 1], frames[index]);
    bucket.count++;
  }
  const levels = sums.map(({ sum, count }) => count ? sum / count : null);
  const most = Math.max(...levels.map(level => level ?? 0));
  const stretches: MotionStretch[] = [];
  levels.forEach((level, index) => {
    const before = stretches.at(-1);
    const percent = level === null ? before?.percent ?? 0 : most < 0.0015 || level < 0.0008 ? 0 : Math.round(level / most * 10) * 10;
    const endSec = Math.min(durationSec, (index + 1) * step);
    if (before && Math.abs(before.percent - percent) <= 10 && (before.percent === 0) === (percent === 0)) {
      before.percent = Math.round((before.percent * (before.endSec - before.startSec) + percent * (endSec - before.endSec)) / (endSec - before.startSec) / 10) * 10;
      before.endSec = endSec;
    } else stretches.push({ startSec: index * step, endSec, percent });
  });
  return stretches;
}

/** Tempo and first beat of music, or null when nothing in the sound repeats clearly enough. */
export function findBeat(samples: Int16Array): { bpm: number; firstSec: number } | null {
  const hop = 128, perSecond = SAMPLE.rate / hop, count = Math.floor(samples.length / hop);
  if (count < perSecond * 4) return null;
  // Sudden rises in loudness, in a low and a high band, mark the start of drums and notes.
  const rises = new Float64Array(count);
  let low = 0, lowBefore = 0, highBefore = 0;
  for (let index = 0; index < count; index++) {
    let lowEnergy = 0, highEnergy = 0;
    for (let offset = index * hop; offset < (index + 1) * hop; offset++) {
      const value = samples[offset] / 32_768;
      low += 0.1 * (value - low);
      lowEnergy += low * low;
      highEnergy += (value - low) ** 2;
    }
    const lowLevel = Math.log10(1e-5 + lowEnergy / hop), highLevel = Math.log10(1e-5 + highEnergy / hop);
    if (index) rises[index] = Math.max(0, lowLevel - lowBefore) + Math.max(0, highLevel - highBefore);
    lowBefore = lowLevel; highBefore = highLevel;
  }
  const around = Math.round(perSecond / 2);
  const onset = rises.map((value, index) => {
    const near = rises.subarray(Math.max(0, index - around), index + around);
    return Math.max(0, value - near.reduce((sum, item) => sum + item, 0) / near.length);
  });
  const repeats = (lag: number) => { let sum = 0; for (let index = lag; index < count; index++) sum += onset[index] * onset[index - lag]; return sum / (count - lag); };
  const loudest = repeats(0);
  if (!(loudest > 1e-4)) return null;
  let best = { score: 0, lag: 0 };
  for (let lag = Math.floor(perSecond * 60 / 185); lag <= perSecond * 60 / 60; lag++) {
    const bpm = perSecond * 60 / lag;
    // One neighbour on each side, because a beat rarely falls on the same spot of a short step.
    const score = Math.max(repeats(lag - 1), repeats(lag), repeats(lag + 1)) * Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.9) ** 2);
    if (score > best.score) best = { score, lag };
  }
  const average = onset.reduce((sum, value) => sum + value, 0) / count;
  let exact = { score: 0, period: 0, phase: 0 };
  for (let period = best.lag * 0.96; period <= best.lag * 1.04; period += best.lag * 0.001) {
    for (let phase = 0; phase < period; phase++) {
      let sum = 0, beats = 0;
      for (let time = phase; time < count - 1; time += period, beats++) { const at = Math.round(time); sum += Math.max(onset[at], onset[at + 1], onset[at - 1] ?? 0); }
      if (sum / beats > exact.score) exact = { score: sum / beats, period, phase };
    }
  }
  if (best.score / loudest < 0.25 || exact.score < average * 4) return null;
  return { bpm: Math.round(perSecond * 60 / exact.period), firstSec: Math.round(exact.phase / perSecond * 100) / 100 };
}

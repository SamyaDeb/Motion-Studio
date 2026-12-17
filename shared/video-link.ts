/** A reference video from a link: the page, the server and the worker agree on these shapes and limits. */
export const MAX_VIDEO_PART_SECONDS = 60;

/** Seconds from the start of the original video. */
export interface VideoPart { startSec: number; endSec: number }
/** What a link leads to. `startSec` is where the link itself starts, such as ?t=90. The length is null when the site does not tell it. */
export interface LinkedVideoInfo { title: string; durationSec: number | null; startSec: number }

export const isVideoPart = ({ startSec, endSec }: VideoPart): boolean => Number.isFinite(startSec) && Number.isFinite(endSec)
  && startSec >= 0 && endSec - startSec >= 1 && endSec - startSec <= MAX_VIDEO_PART_SECONDS;

/** "1:05", "65" or "1:02:03" as seconds, or null. */
export function readTime(text: string): number | null {
  const match = /^(?:(?:(\d{1,2}):)?(\d{1,3}):)?(\d{1,5}(?:\.\d{1,2})?)$/.exec(text.trim());
  if (!match) return null;
  const [hours, minutes, seconds] = [match[1], match[2], match[3]].map(part => Number(part ?? 0));
  return match[2] !== undefined && seconds >= 60 || match[1] !== undefined && minutes >= 60 ? null : hours * 3600 + minutes * 60 + seconds;
}
export function showTime(seconds: number): string {
  const whole = Math.floor(seconds), two = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(whole / 3600), minutes = Math.floor(whole / 60) % 60;
  return hours ? `${hours}:${two(minutes)}:${two(whole % 60)}` : `${minutes}:${two(whole % 60)}`;
}

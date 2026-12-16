import { randomUUID } from 'node:crypto';
import { parseHTMLContent } from '@hyperframes/core/compiler';
import sharp from 'sharp';
import type { FilmFrame, FrameSubject } from '../../../shared/agent-runs.ts';
import type { AuthContext } from '../../contracts/auth.ts';
import { buildCompThumbCacheKey } from '../../contracts/render-cache.ts';
import type { StoragePort } from '../../contracts/storage.ts';
import { compThumbnailKey } from '../../infra/storage.ts';
import type { QueueService } from '../../infra/queues.ts';
import { timelineInMemory } from '../../studio/engine/inspect.ts';
import type { VirtualProjectReader } from '../../studio/virtual-project-store.ts';
import type { ProjectFilesService } from '../project-files-service.ts';
import type { RunVersion } from './store.ts';

const MAX_FRAMES = 8;
/** Enough to show what happens between two texts that share one long clip. */
const WANTED_FRAMES = 6;
const CLOSE_SEC = 0.4;
/** Fits any shape of film, and is small enough to send eight of them to the agent. */
const EDGE = 960;
const POLL_MS = 250;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
/** The largest difference inside one color channel that still counts as a single flat color. */
const FLAT_RANGE = 3;

interface Clip { start: number; duration: number; shows: FrameSubject | null }

const LOGO = /logo|wordmark|brand/i;
const isLogo = (element: Element) => /^(?:img|svg|picture)$/i.test(element.tagName) && [...element.attributes].some(({ value }) => LOGO.test(value));

/** The existing timeline reader already knows nested scenes and relative starts. This adds what each clip shows. */
function clips(project: VirtualProjectReader): { clips: Clip[]; end: number } {
  const timeline = timelineInMemory(project);
  const documents = new Map<string, ParentNode>();
  const open = (file: string) => {
    const document = parseHTMLContent(project.readText(file) ?? '');
    const template = document.querySelector('template') as HTMLTemplateElement | null;
    documents.set(file, template?.content ?? document);
    return documents.get(file)!;
  };
  const found = timeline.tracks.flatMap(track => track.rows).filter(row => row.trackKind !== 'audio' && row.absEnd > row.absStart).map(row => {
    const within = documents.get(row.file) ?? open(row.file);
    const element = [...within.querySelectorAll('[data-start]')].find(item => (row.hfId && item.getAttribute('data-hf-id') === row.hfId) || (row.elementId && item.id === row.elementId));
    const shows = !element ? null : [element, ...element.querySelectorAll('*')].some(isLogo) ? 'logo' as const : element.textContent?.trim() ? 'text' as const : null;
    return { start: row.absStart, duration: row.absEnd - row.absStart, shows };
  });
  return { clips: found, end: timeline.duration || Math.max(0, ...found.map(clip => clip.start + clip.duration)) };
}

/**
 * When to look: the opening, the logo, each text at rest and the ending, then the widest gaps. The times come from the
 * film's own clips, so a text that only an animation shows or hides can still be missed.
 */
export function frameTimes(project: VirtualProjectReader): { timeSec: number; shows: FrameSubject }[] {
  const { clips: found, end } = clips(project);
  if (end <= 0) return [];
  const times: { timeSec: number; shows: FrameSubject }[] = [];
  const add = (time: number, shows: FrameSubject, gap = CLOSE_SEC) => {
    const timeSec = Math.round(Math.min(Math.max(time, 0), Math.max(end - 0.1, 0)) * 100) / 100;
    if (times.length < MAX_FRAMES && times.every(item => Math.abs(item.timeSec - timeSec) >= gap)) times.push({ timeSec, shows });
  };
  add(Math.min(0.5, end / 10), 'opening');
  add(end - 0.2, 'ending');
  // Past the middle an entrance has finished and an exit has not begun.
  const rest = (shows: FrameSubject) => found.filter(clip => clip.shows === shows).map(clip => clip.start + clip.duration * 0.6).sort((a, b) => a - b);
  for (const time of rest('logo').slice(0, 2)) add(time, 'logo');
  const texts = rest('text');
  const room = MAX_FRAMES - times.length;
  for (let index = 0; index < Math.min(texts.length, room); index++) add(texts[Math.floor(index * texts.length / Math.min(texts.length, room))], 'text');
  while (times.length < WANTED_FRAMES) {
    const sorted = [...times].sort((a, b) => a.timeSec - b.timeSec);
    const [from, to] = sorted.slice(1).map((item, index) => [sorted[index].timeSec, item.timeSec]).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0] ?? [0, 0];
    if (to - from < 1) break;
    add((from + to) / 2, 'between', 0.2);
  }
  return times.sort((a, b) => a.timeSec - b.timeSec);
}

/** Only says that a frame is one flat color, not that the film is wrong: a film may fade from or to black. */
export async function isFlat(png: Buffer): Promise<boolean> {
  const { channels } = await sharp(png).removeAlpha().stats();
  return channels.every(channel => channel.max - channel.min <= FLAT_RANGE);
}

export interface RenderedFrame extends FilmFrame { image: string }
export interface FilmFrames {
  /** The frames that could be rendered in time, and how many were wanted. */
  capture(auth: AuthContext, projectId: string, version: RunVersion, options: { signal: AbortSignal; timeoutMs: number }): Promise<{ frames: RenderedFrame[]; wanted: number }>;
  /** One stored frame as a PNG. Null once storage has let it go. */
  read(auth: AuthContext, projectId: string, key: string): Promise<Buffer | null>;
}

/** Uses the render worker that already makes thumbnails, with the version pinned, so later edits cannot change the pictures. */
export function createFilmFrames(deps: { files: ProjectFilesService; storage: StoragePort; queues: Pick<QueueService, 'enqueueRenderExport'> }): FilmFrames {
  const stored = (auth: AuthContext, projectId: string, key: string) => compThumbnailKey(auth.workspaceId, projectId, key);
  return {
    async capture(auth, projectId, version, { signal, timeoutMs }) {
      const project = await deps.files.loadVirtualProject(auth, projectId);
      // Somebody saved in between. Their version is not the one to look at.
      if (project.revision.trim() !== version.revision) return { frames: [], wanted: 0 };
      const times = frameTimes(project);
      const stop = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      const render = async ({ timeSec, shows }: (typeof times)[number]): Promise<RenderedFrame | null> => {
        const key = buildCompThumbCacheKey(version.revision, 'index.html', timeSec, EDGE, EDGE);
        const job = await deps.queues.enqueueRenderExport('render_thumbnail', {
          workspaceId: auth.workspaceId, projectId, versionId: version.versionId, revision: version.revision,
          compositionPath: 'index.html', cacheKey: key, timeSec, width: EDGE, height: EDGE,
          // A failed job keeps its ID for a day, so reusing one would never render this frame again.
        }, { jobId: `film-check-${randomUUID()}` });
        while (!stop.aborted) {
          const state = await job.getState();
          if (state === 'completed') break;
          if (state === 'failed' || state === 'unknown') return null;
          await new Promise(resolve => setTimeout(resolve, POLL_MS));
        }
        if (stop.aborted) { await job.remove().catch(() => {}); return null; } // One that is already running finishes by itself.
        const png = await deps.storage.getObjectBuffer(stored(auth, projectId, key), MAX_FRAME_BYTES);
        const jpeg = await sharp(png).flatten().jpeg({ quality: 82 }).toBuffer();
        return { timeSec, shows, key, flat: await isFlat(png), image: `data:image/jpeg;base64,${jpeg.toString('base64')}` };
      };
      const frames = await Promise.all(times.map(time => render(time).catch(() => null)));
      return { frames: frames.filter(frame => frame !== null), wanted: times.length };
    },
    async read(auth, projectId, key) {
      const name = stored(auth, projectId, key);
      return await deps.storage.headObject(name) ? deps.storage.getObjectBuffer(name, MAX_FRAME_BYTES) : null;
    },
  };
}

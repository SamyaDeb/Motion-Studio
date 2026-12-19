import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withLocalGsap } from './local-gsap.ts';

/**
 * On a person's own Mac nothing but Chrome's sandbox stands between generated film code and their files, so it is
 * always on there. Hosted renders run in containers with their own boundary and keep their settings.
 */
export const guardsLocalRenders = process.platform === 'darwin';

const GUARD_URL = new URL('../../shared/local-render-guard.mjs', import.meta.url).href;

/** NODE_OPTIONS is split at spaces, and "Google Chrome.app" has one. */
const quoted = (option: string) => /[\s"\\]/.test(option) ? `"${option.replace(/["\\]/g, '\\$&')}"` : option;

let last: Promise<unknown> = Promise.resolve();
/** One guarded render at a time, so a preview frame and an export never compete for memory. */
export function oneRenderAtATime<T>(run: () => Promise<T>): Promise<T> {
  const next = last.then(run, run);
  last = next.catch(() => {});
  return next;
}

export interface LocalRenderInput {
  readonly runtimeRoot: string;
  /** Holds everything of this one render: project copy, home, temporary files and result. */
  readonly root: string;
  readonly projectDir: string;
  readonly env: Record<string, string>;
  readonly signal?: AbortSignal;
  /** Memory of the whole render, browsers included. */
  readonly memoryMb?: number;
}

/** Run the render engine on this computer with Chrome's sandbox, the bundled GSAP and no other network. */
export function withLocalRender<T>(input: LocalRenderInput, run: (env: Record<string, string>) => Promise<T>): Promise<T> {
  if (!guardsLocalRenders) return run(input.env);
  return oneRenderAtATime(async () => {
    input.signal?.throwIfAborted();
    // macOS reaches its temporary folder through a link. File rules are checked against the real path.
    const root = await realpath(input.root);
    // The engine also reads files for the film it lays out. Node itself refuses any path outside this render and the engine.
    const own = [...new Set([root, input.root])];
    const readable = [...own, ...['node_modules', 'shared', 'scripts', 'package.json'].map(name => path.join(input.runtimeRoot, name)),
      // Fonts of this Mac. The engine looks through them when a film names one, and Chrome may draw with them anyway.
      '/System/Library/Fonts', '/System/Library/AssetsV2', '/Library/Fonts', path.join(os.homedir(), 'Library/Fonts'),
      // To find and start Chrome and FFmpeg, and what the engine itself looks for on a Mac.
      ...['/Library/Apple/usr/libexec/oah', '/Applications/HyperFrames.app', input.env.HYPERFRAMES_BROWSER_PATH, input.env.PRODUCER_HEADLESS_SHELL_PATH, input.env.HYPERFRAMES_FFMPEG_PATH, input.env.HYPERFRAMES_FFPROBE_PATH, ...(input.env.PATH ?? '').split(path.delimiter)].filter((entry): entry is string => Boolean(entry) && path.isAbsolute(entry!))];
    const rules = ['--permission', '--allow-child-process', '--allow-worker', '--allow-addons', '--allow-wasi', '--allow-net',
      ...readable.map(entry => `--allow-fs-read=${entry}`), ...own.map(entry => `--allow-fs-write=${entry}`), '--no-warnings'];
    return withLocalGsap(input.runtimeRoot, input.projectDir, base => run({
      ...input.env,
      NODE_OPTIONS: [input.env.NODE_OPTIONS, `--import=${GUARD_URL}`, ...rules.map(quoted)].filter(Boolean).join(' '),
      MOTION_RENDER_ROOT: root,
      MOTION_RENDER_MEMORY_MB: String(input.memoryMb ?? Math.round(Math.min(8_192, os.totalmem() / 2 ** 20 * 0.6))),
      HYPERFRAMES_GSAP_BASE_URL: base,
      HYPERFRAMES_FONT_CACHE_DIR: `${root}/home/.cache/fonts`,
    }));
  });
}

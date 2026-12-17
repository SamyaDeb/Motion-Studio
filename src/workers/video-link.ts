import { mkdir, readdir, realpath, stat } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import http from 'node:http';
import { executeIsolated, type CommandResult } from '../../hyperframes.ts';
import { BRIEF_ROLE_RULES } from '../../shared/creative-brief.ts';
import { MAX_VIDEO_PART_SECONDS, type VideoLinkProblem, type VideoPart, type VideoPartNeeded } from '../../shared/video-link.ts';
import { closedEnv } from './website-capture.ts';

/**
 * A video behind a link to a page, such as YouTube. The page is read by yt-dlp, a separate program the launcher installs.
 * It handles text and code from any website, so it runs in a closed box: one empty folder, no cookies, no keys, no home
 * folder, and one way out, a gate that only connects to public addresses.
 */
export class VideoLinkFailure extends Error {
  readonly code: VideoLinkProblem;
  constructor(code: VideoLinkProblem, detail = '') { super(`${code}${detail && `: ${detail.slice(-500)}`}`); this.code = code; }
}

export interface Downloader { program: string; ffmpeg: string; node: string }
/** Only the local launcher sets this, and the closed box exists only on macOS. Without it, links to pages are refused. */
export function localDownloader(env: NodeJS.ProcessEnv = process.env): Downloader | null {
  return process.platform === 'darwin' && env.VIDEO_DOWNLOADER_PATH && env.FFMPEG_PATH
    ? { program: env.VIDEO_DOWNLOADER_PATH, ffmpeg: env.FFMPEG_PATH, node: process.execPath } : null;
}

type Resolve = (hostname: string, signal: AbortSignal) => Promise<{ address: string; family: number }[]>;
export const VIDEO_LIMITS = { totalBytes: 600_000_000, connections: 64, infoMs: 60_000, downloadMs: 200_000, height: 720 } as const;

/** Passes on encrypted connections to public addresses, and nothing else. The address that was checked is the one dialled. */
export async function publicGate(resolve: Resolve, signal: AbortSignal, totalBytes: number = VIDEO_LIMITS.totalBytes): Promise<{ port: number; refused: string[]; close: () => void }> {
  const refused: string[] = [], open = new Set<Duplex>();
  let bytes = 0;
  const server = http.createServer((_request, response) => { response.writeHead(403).end(); });
  server.on('connect', (request, client) => {
    open.add(client);
    client.on('error', () => client.destroy()).on('close', () => open.delete(client));
    const deny = () => { if (refused.length < 20) refused.push(String(request.url).slice(0, 200)); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); };
    void (async () => {
      const [, host, port] = /^\[?([^\]]+?)\]?:(\d+)$/.exec(request.url ?? '') ?? [];
      if (!host || port !== '443' || open.size > VIDEO_LIMITS.connections * 2 || bytes > totalBytes) return deny();
      const [found] = await resolve(host, signal);
      if (!found || client.destroyed) return deny();
      const remote = net.connect({ host: found.address, port: 443, family: found.family });
      open.add(remote);
      remote.setTimeout(30_000, () => remote.destroy());
      remote.on('error', () => client.destroy()).on('close', () => { open.delete(remote); client.destroy(); });
      client.on('close', () => remote.destroy());
      remote.on('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        remote.on('data', chunk => { bytes += chunk.length; if (bytes > totalBytes) { remote.destroy(); client.destroy(); } });
        remote.pipe(client); client.pipe(remote);
      });
    })().catch(deny);
  });
  await new Promise<void>((listening, failed) => server.once('error', failed).listen(0, '127.0.0.1', listening));
  const close = () => { server.close(); for (const socket of open) socket.destroy(); };
  signal.addEventListener('abort', close, { once: true });
  return { port: (server.address() as net.AddressInfo).port, refused, close };
}

/** The same idea as the rules for media tools in shared/local-render-guard.mjs, with one address allowed. */
export function boxRules(folder: string, readable: readonly string[], port: number): string {
  const quote = (value: string) => JSON.stringify(value);
  const homes = [path.dirname(os.userInfo().homedir), '/Volumes', '/private/tmp', '/private/var/folders', '/private/etc'].map(item => `(subpath ${quote(item)})`).join(' ');
  return `(version 1)(allow default)(deny network*)(allow network-outbound (remote ip "localhost:${port}"))(deny file-read-data ${homes})(deny file-write*)`
    + `(allow file-read-data ${[folder, ...readable].map(item => `(subpath ${quote(item)})`).join(' ')})(allow file-write* (subpath ${quote(folder)}) (subpath "/dev"))`;
}

/** What a refusal means for the person. yt-dlp has no codes, only sentences. */
export function readProblem(said: string): VideoLinkProblem {
  if (/DRM/i.test(said)) return 'protected';
  if (/live event|premieres in|will begin in|is live|live stream/i.test(said)) return 'live';
  if (/private video|video is private|protected tweet|has been removed|no longer available|video (?:is )?unavailable|does not exist|HTTP Error 404|account .*terminated/i.test(said)) return 'private';
  if (/sign in|log ?in|logged|registered users|cookies|password|members?-only|purchase|subscri|age-restricted/i.test(said)) return 'sign_in';
  if (/Unsupported URL|no video|matches no streams|no media|no formats/i.test(said)) return 'not_video';
  return 'failed';
}

/** The public certificate list of macOS. The installed FFmpeg has none of its own, and yt-dlp downloads a part through it. */
const CERTIFICATES = '/private/etc/ssl/cert.pem';

interface Found { title: string; durationSec: number | null; startSec: number; live: boolean }
export interface LinkedVideo { file: string; title: string | null }

export interface VideoLinkTools {
  resolve: Resolve;
  /** Reads length and size of a file, or throws when it is not a video. */
  probe: (file: string) => Promise<{ durationSec?: number; modality: string; mimeType: string }>;
  ffmpeg: (args: string[], folder: string, signal: AbortSignal) => Promise<{ code: number; stderr: string }>;
  execute?: typeof executeIsolated;
}

const seconds = (value: number) => String(Math.round(value * 100) / 100);
const plain = (value: unknown) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) : '';

/** Cut one part, without sound, as a file every browser plays. A reference never lends its sound to a film. */
async function cut(from: string, folder: string, part: VideoPart | null, tools: VideoLinkTools, signal: AbortSignal): Promise<string> {
  const to = path.join(folder, 'part.mp4');
  const { code, stderr } = await tools.ffmpeg(['-hide_banner', '-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,mpegts,mpeg,avi,flv',
    ...(part ? ['-ss', seconds(part.startSec)] : []), '-i', from, '-t', seconds(part ? part.endSec - part.startSec : MAX_VIDEO_PART_SECONDS),
    '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-vf', `scale=-2:'min(${VIDEO_LIMITS.height},ih)',format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart', to], folder, signal);
  if (code !== 0) throw new VideoLinkFailure(readProblem(stderr), stderr);
  return to;
}

/** A file that was already downloaded from a direct link: used as it is, cut, or sent back with the question which part to use. */
export async function fitVideo(file: string, folder: string, title: string, part: VideoPart | null, tools: VideoLinkTools, signal: AbortSignal): Promise<LinkedVideo | VideoPartNeeded> {
  const { durationSec, modality, mimeType } = await tools.probe(file);
  if (modality !== 'video') throw new VideoLinkFailure('not_video');
  if (part) return { file: await cut(file, folder, part, tools, signal), title };
  if (durationSec && durationSec > MAX_VIDEO_PART_SECONDS + 0.5) return { title, durationSec, startSec: 0 };
  return { file: BRIEF_ROLE_RULES.reference.mimeTypes.includes(mimeType) ? file : await cut(file, folder, null, tools, signal), title };
}

/** Ask yt-dlp what is behind a link, and download one short part of it. Nothing longer than the part is kept. */
export async function downloadVideoPage(url: string, root: string, part: VideoPart | null, downloader: Downloader, tools: VideoLinkTools, outer: AbortSignal): Promise<LinkedVideo | VideoPartNeeded> {
  await mkdir(path.join(root, 'box'), { recursive: true, mode: 0o700 });
  const folder = await realpath(path.join(root, 'box')); // File rules are checked against the real path.
  const real = { program: await realpath(downloader.program), ffmpeg: await realpath(downloader.ffmpeg), node: await realpath(downloader.node) };
  const stop = new AbortController();
  const signal = AbortSignal.any([outer, stop.signal]);
  const gate = await publicGate(tools.resolve, signal);
  const proxy = `http://127.0.0.1:${gate.port}`;
  const rules = boxRules(folder, [path.dirname(real.program), path.dirname(real.ffmpeg), real.node, CERTIFICATES], gate.port);
  const run = async (args: string[], timeoutMs: number): Promise<CommandResult> => {
    const result = await (tools.execute ?? executeIsolated)('/usr/bin/sandbox-exec', ['-p', rules, real.program,
      '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-cookies', '--no-remote-components', '--no-playlist', '--playlist-items', '1', '--no-progress', '--no-warnings',
      '--proxy', proxy, '--socket-timeout', '20', '--retries', '2', '--extractor-retries', '1', '--no-js-runtimes', '--js-runtimes', `node:${real.node}`, '--ffmpeg-location', real.ffmpeg,
      ...args, '--', url], folder, { env: closedEnv(folder), timeoutMs, signal }).catch(error => {
      outer.throwIfAborted();
      throw new VideoLinkFailure(/time/i.test(String(error)) ? 'too_slow' : 'failed', String(error));
    });
    if (result.code === 0) return result;
    if (gate.refused.length) throw new VideoLinkFailure('blocked', gate.refused.join(', '));
    throw new VideoLinkFailure(readProblem(result.stderr), result.stderr);
  };
  try {
    const { stdout } = await run(['--simulate', '--print', '%(.{title,duration,start_time,is_live,live_status,formats.:.vcodec})j'], VIDEO_LIMITS.infoMs);
    const said = stdout.trim().split('\n')[0];
    if (!said) throw new VideoLinkFailure('not_video');
    const info = JSON.parse(said) as Record<string, unknown>;
    const found: Found = { title: plain(info.title), durationSec: typeof info.duration === 'number' && info.duration > 0 ? info.duration : null,
      startSec: typeof info.start_time === 'number' && info.start_time > 0 ? info.start_time : 0, live: info.is_live === true || info.live_status === 'is_upcoming' };
    if (found.live) throw new VideoLinkFailure('live');
    if (!part && (found.durationSec === null || found.durationSec > MAX_VIDEO_PART_SECONDS + 0.5)) return { title: found.title, durationSec: found.durationSec, startSec: found.startSec };
    if (part && found.durationSec !== null && part.startSec >= found.durationSec) throw new VideoLinkFailure('wrong_part');
    await run(['--format', `bv*[height<=${VIDEO_LIMITS.height}]/bv*/b`, '--format-sort', `res:${VIDEO_LIMITS.height},fps:30,vcodec:h264,proto`, '--no-part', '--no-mtime', '--max-filesize', '300M',
      ...(part ? ['--download-sections', `*${seconds(part.startSec)}-${seconds(part.endSec)}`, '--force-keyframes-at-cuts', '--downloader-args', `ffmpeg_i:-ca_file ${CERTIFICATES}`] : []), '--output', path.join(folder, 'video.%(ext)s')], VIDEO_LIMITS.downloadMs);
    const name = (await readdir(folder)).find(item => item.startsWith('video.'));
    if (!name || !(await stat(path.join(folder, name))).size) throw new VideoLinkFailure('failed', 'nothing was downloaded');
    const file = await cut(path.join(folder, name), root, null, tools, signal);
    return { file, title: found.title };
  } finally { stop.abort(); gate.close(); }
}

/** A link to a file is downloaded by the app itself. Only what turns out not to be a video file is given to yt-dlp. */
export async function linkedVideo(url: string, root: string, name: string, part: VideoPart | null, deps: {
  fetchFile: (to: string) => Promise<unknown>; downloader: Downloader | null; tools: VideoLinkTools;
}, signal: AbortSignal): Promise<LinkedVideo | VideoPartNeeded> {
  const { downloader, tools } = deps, direct = path.join(root, 'fetched.bin');
  try {
    await deps.fetchFile(direct);
    await tools.probe(direct);
  } catch (error) {
    signal.throwIfAborted();
    const { code, status } = error as { code?: string; status?: number };
    if (!downloader || code === 'SSRF_BLOCKED' || status === 413) throw error;
    return downloadVideoPage(url, root, part, downloader, tools, signal);
  }
  return fitVideo(direct, root, name, part, tools, signal);
}

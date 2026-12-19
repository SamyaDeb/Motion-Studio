import { mkdir, readdir, realpath, stat } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import http from 'node:http';
import { executeIsolated, type CommandResult } from '../../hyperframes.ts';
import { BRIEF_ROLE_RULES, type BriefAnalysisError } from '../../shared/creative-brief.ts';
import { MAX_VIDEO_PART_SECONDS, type LinkedVideoInfo, type VideoPart } from '../../shared/video-link.ts';
import { BriefCheckError } from './reference-analysis.ts';
import { SYSTEM_CERTIFICATES } from './render-env.ts';
import { closedEnv } from './website-capture.ts';

/**
 * A video behind a link to a page, such as YouTube. The page is read by yt-dlp, a separate program the launcher installs.
 * It handles text and code from any website, so it runs in a closed box: one empty folder, no cookies, no keys, no home
 * folder, and one way out, a gate that only connects to public addresses.
 */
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
export function readProblem(said: string): BriefAnalysisError {
  if (/DRM/i.test(said)) return 'PROTECTED';
  if (/live event|premieres in|will begin in|is live|live stream/i.test(said)) return 'LIVE';
  if (/private video|video is private|protected tweet|has been removed|no longer available|video (?:is )?unavailable|does not exist|HTTP Error 404|account .*terminated/i.test(said)) return 'PRIVATE';
  if (/not a bot|captcha/i.test(said)) return 'SITE_REFUSED';
  if (/sign in|log ?in|logged|registered users|cookies|password|members?-only|purchase|subscri|age-restricted/i.test(said)) return 'SIGN_IN';
  if (/Unsupported URL|no video|matches no streams|no media|no formats/i.test(said)) return 'NOT_VIDEO';
  return 'SITE_REFUSED';
}

/** Without a file, the video is too long and the person has to choose a part. */
export interface LinkedVideo { info: LinkedVideoInfo; file?: string }

export interface VideoLinkTools {
  resolve: Resolve;
  /** Reads length and size of a file, or throws when it is not a video. */
  probe: (file: string) => Promise<{ durationSec?: number; modality: string; mimeType: string }>;
  ffmpeg: (args: string[], folder: string, signal: AbortSignal) => Promise<{ code: number; stderr: string }>;
  execute?: typeof executeIsolated;
}

const seconds = (value: number) => String(Math.round(value * 100) / 100);
const plain = (value: unknown) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) : '';

/** Cut one part, in one simple format. Its sound is only measured for a beat, and is deleted with the rest. */
async function cut(from: string, folder: string, part: VideoPart | null, tools: VideoLinkTools, signal: AbortSignal): Promise<string> {
  const to = path.join(folder, 'part.mp4');
  const { code, stderr } = await tools.ffmpeg(['-hide_banner', '-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,mpegts,mpeg,avi,flv',
    ...(part ? ['-ss', seconds(part.startSec)] : []), '-i', from, '-t', seconds(part ? part.endSec - part.startSec : MAX_VIDEO_PART_SECONDS),
    '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-vf', `scale=-2:'min(${VIDEO_LIMITS.height},ih)',format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-ac', '1', '-b:a', '96k', to], folder, signal);
  if (code !== 0) throw new BriefCheckError(readProblem(stderr), stderr);
  return to;
}

/** A file that was already downloaded from a direct link: used as it is, cut, or sent back with the question which part to use. */
export async function fitVideo(file: string, folder: string, title: string, part: VideoPart | null, tools: VideoLinkTools, signal: AbortSignal): Promise<LinkedVideo> {
  const { durationSec, modality, mimeType } = await tools.probe(file);
  if (modality !== 'video') throw new BriefCheckError('NOT_VIDEO');
  const info = { title, durationSec: durationSec ?? null, startSec: 0 };
  if (part && durationSec && part.startSec >= durationSec) throw new BriefCheckError('WRONG_PART');
  if (part) return { info, file: await cut(file, folder, part, tools, signal) };
  if (durationSec && durationSec > MAX_VIDEO_PART_SECONDS + 0.5) return { info };
  return { info, file: BRIEF_ROLE_RULES.reference.mimeTypes.includes(mimeType) ? file : await cut(file, folder, null, tools, signal) };
}

/** Ask yt-dlp what is behind a link, and download one short part of it. Nothing longer than the part is kept. */
export async function downloadVideoPage(url: string, root: string, part: VideoPart | null, downloader: Downloader, tools: VideoLinkTools, outer: AbortSignal): Promise<LinkedVideo> {
  await mkdir(path.join(root, 'box'), { recursive: true, mode: 0o700 });
  const folder = await realpath(path.join(root, 'box')); // File rules are checked against the real path.
  const real = { program: await realpath(downloader.program), ffmpeg: await realpath(downloader.ffmpeg), node: await realpath(downloader.node) };
  const stop = new AbortController();
  const signal = AbortSignal.any([outer, stop.signal]);
  const gate = await publicGate(tools.resolve, signal);
  const proxy = `http://127.0.0.1:${gate.port}`;
  const rules = boxRules(folder, [path.dirname(real.program), path.dirname(real.ffmpeg), real.node, SYSTEM_CERTIFICATES], gate.port);
  const run = async (args: string[], timeoutMs: number): Promise<CommandResult> => {
    // The installed FFmpeg has no certificate list of its own, and yt-dlp downloads a part through it.
    const result = await (tools.execute ?? executeIsolated)('/usr/bin/sandbox-exec', ['-p', rules, real.program,
      '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-cookies', '--no-remote-components', '--no-playlist', '--playlist-items', '1', '--no-progress', '--no-warnings',
      '--proxy', proxy, '--socket-timeout', '20', '--retries', '2', '--extractor-retries', '1', '--no-js-runtimes', '--js-runtimes', `node:${real.node}`, '--ffmpeg-location', real.ffmpeg,
      ...args, '--', url], folder, { env: { ...closedEnv(folder), SSL_CERT_FILE: SYSTEM_CERTIFICATES }, timeoutMs, signal }).catch(error => {
      outer.throwIfAborted();
      throw new BriefCheckError(/time/i.test(String(error)) ? 'TIMED_OUT' : 'SITE_REFUSED', String(error));
    });
    if (result.code === 0) return result;
    if (gate.refused.length) throw new BriefCheckError('BLOCKED', gate.refused.join(', '));
    throw new BriefCheckError(readProblem(result.stderr), result.stderr);
  };
  try {
    const { stdout } = await run(['--simulate', '--print', '%(.{title,duration,start_time,is_live,live_status,formats.:.vcodec})j'], VIDEO_LIMITS.infoMs);
    const said = stdout.trim().split('\n')[0];
    if (!said) throw new BriefCheckError('NOT_VIDEO');
    const page = JSON.parse(said) as Record<string, unknown>;
    if (page.is_live === true || page.live_status === 'is_upcoming') throw new BriefCheckError('LIVE');
    const positive = (value: unknown) => typeof value === 'number' && value > 0 ? value : null;
    const info: LinkedVideoInfo = { title: plain(page.title), durationSec: positive(page.duration), startSec: positive(page.start_time) ?? 0 };
    if (!part && (info.durationSec === null || info.durationSec > MAX_VIDEO_PART_SECONDS + 0.5)) return { info };
    if (part && info.durationSec !== null && part.startSec >= info.durationSec) throw new BriefCheckError('WRONG_PART');
    await run(['--format', `bv*[height<=${VIDEO_LIMITS.height}]+ba/b[height<=${VIDEO_LIMITS.height}]/bv*+ba/b/bv*`, '--format-sort', `res:${VIDEO_LIMITS.height},fps:30,vcodec:h264,proto`, '--no-part', '--no-mtime', '--max-filesize', '300M',
      ...(part ? ['--download-sections', `*${seconds(part.startSec)}-${seconds(part.endSec)}`, '--force-keyframes-at-cuts'] : []), '--output', path.join(folder, 'video.%(ext)s')], VIDEO_LIMITS.downloadMs);
    const name = (await readdir(folder)).find(item => item.startsWith('video.'));
    if (!name || !(await stat(path.join(folder, name))).size) throw new BriefCheckError('SITE_REFUSED', 'nothing was downloaded');
    const file = await cut(path.join(folder, name), root, null, tools, signal);
    return { info, file };
  } finally { stop.abort(); gate.close(); }
}

/** A link to a file is downloaded by the app itself. Only what turns out not to be a video file is given to yt-dlp. */
export async function linkedVideo(url: string, root: string, part: VideoPart | null, deps: {
  fetchFile: (to: string) => Promise<unknown>; downloader: Downloader | null; tools: VideoLinkTools;
}, signal: AbortSignal): Promise<LinkedVideo> {
  const { downloader, tools } = deps, direct = path.join(root, 'fetched.bin');
  let fetched = false;
  try {
    await deps.fetchFile(direct);
    fetched = true;
    await tools.probe(direct);
  } catch (error) {
    signal.throwIfAborted();
    const { code, status } = error as { code?: string; status?: number };
    if (code === 'SSRF_BLOCKED') throw new BriefCheckError('BLOCKED', String(error));
    if (status === 413) throw new BriefCheckError('TOO_LARGE', String(error));
    if (!downloader) throw new BriefCheckError(fetched ? 'NOT_VIDEO' : 'UNREACHABLE', String(error));
    return downloadVideoPage(url, root, part, downloader, tools, signal);
  }
  return fitVideo(direct, root, fileName(url), part, tools, signal);
}

/** The last part of the address when it looks like a file, otherwise nothing: the page then keeps the name it has. */
function fileName(url: string): string {
  const last = new URL(url).pathname.split('/').at(-1) ?? '';
  try { return /\.\w{2,5}$/.test(last) ? plain(decodeURIComponent(last)) : ''; } catch { return ''; }
}

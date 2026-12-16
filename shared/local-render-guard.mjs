/**
 * Loaded before the render engine in every local render process (`NODE_OPTIONS=--import`).
 * The engine lays out and runs film code that a model wrote, so here it may use: Chrome with Chrome's own sandbox,
 * its own loopback servers, and the folder of this one render. Anything else is refused. Nothing falls back quietly.
 */
import childProcess from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isLoopback, safeBrowserArgs, startRenderGate } from './render-gate.mjs';

const root = process.env.MOTION_RENDER_ROOT;
if (!root) throw new Error('A local render needs its own folder (MOTION_RENDER_ROOT)');

/** Ports this process listens on itself, the bundled GSAP server, and the control ports of the browsers it started. */
const own = new Set();
const control = new Set();
const gsap = process.env.HYPERFRAMES_GSAP_BASE_URL;
const gsapPort = gsap ? Number(new URL(gsap).port) : 0;

const gate = await startRenderGate(port => own.has(port) || port === gsapPort);
gate.unref();

const { listen } = net.Server.prototype;
net.Server.prototype.listen = function (...args) {
  this.once('listening', () => {
    const address = this.address();
    if (!address || typeof address !== 'object') return;
    own.add(address.port);
    this.once('close', () => own.delete(address.port));
  });
  return listen.apply(this, args);
};

const refusal = target => Object.assign(new Error(`Blocked: a local render cannot connect to ${target}`), { code: 'ECONNREFUSED' });
const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = first && typeof first === 'object' ? first
    : /^\d+$/.test(String(first)) ? { port: first, host: typeof args[1] === 'string' ? args[1] : undefined } : { path: first };
  const port = Number(options.port);
  if (options.path || (isLoopback(options.host ?? 'localhost') && (own.has(port) || control.has(port) || port === gsapPort || port === gate.port))) return connect.apply(this, args);
  process.nextTick(() => this.destroy(refusal(`${options.host ?? 'localhost'}:${options.port}`)));
  return this;
};
for (const [api, fail] of [[dns, (done, error) => process.nextTick(done, error)], [dns.promises, (_done, error) => Promise.reject(error)]]) {
  const { lookup } = api;
  api.lookup = function (name, ...rest) {
    return isLoopback(name) || net.isIP(name) ? lookup.call(this, name, ...rest) : fail(rest.at(-1), refusal(name));
  };
}

const browsers = new Set([process.env.HYPERFRAMES_BROWSER_PATH, process.env.PRODUCER_HEADLESS_SHELL_PATH].filter(Boolean));
const isBrowser = file => browsers.has(file) || /chrom(?:e|ium)/i.test(path.basename(file));
const isMediaTool = file => /^ff(?:mpeg|probe)(?:\.exe)?$/i.test(path.basename(file));

/** Media files can point to other files and addresses (playlists), so the media tools only see this render's folder. */
function mediaToolRules(file) {
  const quote = value => JSON.stringify(value);
  const folders = [root, path.dirname(path.dirname(file))].map(folder => `(subpath ${quote(folder)})`).join(' ');
  const elsewhere = [path.dirname(os.userInfo().homedir), '/Volumes', '/private/tmp', '/private/var/folders', '/private/etc'].map(folder => `(subpath ${quote(folder)})`).join(' ');
  return `(version 1)(allow default)(deny network*)(deny file-read-data ${elsewhere})(deny file-write*)(allow file-read-data ${folders})(allow file-write* (subpath ${quote(root)}) (subpath "/dev"))`;
}

function guarded(file, args) {
  if (isBrowser(file)) return { file, args: safeBrowserArgs(args, gate.port), browser: true };
  if (isMediaTool(file) && process.platform === 'darwin') return { file: '/usr/bin/sandbox-exec', args: ['-p', mediaToolRules(file), file, ...args] };
  return { file, args };
}

const { spawn } = childProcess.ChildProcess.prototype;
childProcess.ChildProcess.prototype.spawn = function (options) {
  const next = guarded(options.file, options.args.slice(1));
  options.file = next.file;
  options.args = [next.file, ...next.args];
  // One process group for the whole render: ending it can never leave a browser behind.
  if (next.browser) options.detached = false;
  const result = spawn.call(this, options);
  if (next.browser && this.stderr) {
    const { stderr } = this;
    const { push } = stderr;
    let seen = '';
    stderr.push = function (chunk, encoding) {
      if (chunk && seen.length < 65_536) {
        seen += String(chunk);
        for (const [, port] of seen.matchAll(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//g)) control.add(Number(port));
      }
      return push.call(this, chunk, encoding);
    };
  }
  return result;
};
for (const name of ['spawnSync', 'execFileSync']) {
  const original = childProcess[name];
  childProcess[name] = (file, args, options) => {
    const next = guarded(file, Array.isArray(args) ? args : []);
    return original(next.file, next.args, Array.isArray(args) ? options : args);
  };
}
// Node's file rules refuse every link. The engine copies instead, but only when it is told so in the system's own words.
fs.symlinkSync = () => { throw Object.assign(new Error('EPERM: links are not allowed in a local render'), { code: 'EPERM' }); };
syncBuiltinESMExports();

// The process the worker started looks after the whole render. Its helpers inherit this mark.
if (!process.env.MOTION_RENDER_GUARD_PID) {
  process.env.MOTION_RENDER_GUARD_PID = String(process.pid);
  const parent = process.ppid;
  const limitMb = Number(process.env.MOTION_RENDER_MEMORY_MB) || 6_144;
  const endGroup = message => {
    try { process.stderr.write(`${message}\n`); } finally { try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(70); } }
  };
  let busy = false;
  setInterval(() => {
    // The worker is gone, so nobody would stop this render or collect its result.
    if (process.ppid !== parent) return endGroup('Render stopped: its worker is gone.');
    if (busy) return;
    busy = true;
    childProcess.execFile('/bin/ps', ['-axo', 'pgid=,rss='], { timeout: 5_000 }, (error, output) => {
      busy = false;
      if (error) return;
      let used = 0;
      for (const line of output.split('\n')) { const [group, size] = line.trim().split(/\s+/); if (Number(group) === process.pid) used += Number(size); }
      if (used / 1024 > limitMb) endGroup(`RENDER_MEMORY_LIMIT: the render needed more than ${limitMb} MB of memory and was stopped.`);
    });
  }, 2_000).unref();
}
process.on('exit', () => { if (gate.refused.length) process.stderr.write(`Render gate refused: ${[...new Set(gate.refused)].slice(0, 10).join(', ')}\n`); });

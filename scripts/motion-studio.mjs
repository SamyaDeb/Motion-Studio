/**
 * Motion Studio on one Mac: `npm run motion:start`, `motion:stop` and `motion:status`.
 * Starts PostgreSQL, Redis, object storage, the app and its workers on loopback, with data outside the repository.
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, realpathSync } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { download } from './runtime-assets.mjs';

const run = promisify(execFile);
const repo = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const MIN_FREE_GB = 3;
const POSTGRES_MAJOR = '16';

/** A problem the person can act on. Shown without a stack trace. */
export class Problem extends Error {}

/** Everything that has a fixed place or port, decided once. */
export function settings(env = process.env, home = os.homedir()) {
  const port = Number(env.MOTION_STUDIO_PORT || 4173);
  if (!Number.isInteger(port) || port < 1024 || port > 45_000) throw new Problem('MOTION_STUDIO_PORT must be a number from 1024 to 45000.');
  const data = path.resolve(env.MOTION_STUDIO_HOME || path.join(home, 'Library/Application Support/Motion Studio'));
  let real = data;
  for (let at = data; ; at = path.dirname(at)) if (existsSync(at)) { real = path.join(realpathSync(at), path.relative(at, data)); break; }
  const inside = folder => real === folder || real.startsWith(folder + '/');
  if (inside(realpathSync(repo))) throw new Problem('The data folder cannot be inside the repository. Choose another MOTION_STUDIO_HOME.');
  if (!env.MOTION_STUDIO_ALLOW_TEMPORARY && ['/private/tmp', '/private/var/folders', '/private/var/tmp'].some(inside)) {
    throw new Problem('The data folder cannot be in a temporary folder, because macOS empties those. Choose another MOTION_STUDIO_HOME.');
  }
  return {
    data, port, postgres: port + 20_000, redis: port + 20_001, storage: port + 20_002, storageConsole: port + 20_003,
    origin: `http://127.0.0.1:${port}`, preview: `http://preview.localhost:${port}`,
    at: (...names) => path.join(data, ...names),
  };
}

/** Made once, on the first start. They never appear in a command line, where other programs could read them. */
export async function secrets(place) {
  const file = place.at('secrets.json');
  const found = await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (found) {
    const mode = (await stat(file)).mode & 0o777;
    if (mode !== 0o600) await chmod(file, 0o600);
    try { return JSON.parse(found); } catch { throw new Problem(`${file} is damaged. Restore it from a backup. Without it the database cannot be opened.`); }
  }
  if (existsSync(place.at('postgres', 'PG_VERSION'))) throw new Problem(`${file} is missing, but there is a database that needs it. Restore it from a backup.`);
  const word = () => randomBytes(24).toString('base64url');
  const made = { postgres: word(), redis: word(), storageUser: 'motion-' + randomBytes(6).toString('hex'), storage: word(), session: randomBytes(48).toString('base64url'), token: 'om_pat_' + randomBytes(24).toString('hex') };
  await writeFile(file, JSON.stringify(made, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  return made;
}

/** Only what each program needs. Nothing from the person's own shell is passed on. */
export function appEnv(place, keys, programs, extra = {}) {
  return {
    PATH: [path.dirname(process.execPath), path.dirname(programs.ffmpeg), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    HOME: os.homedir(), TMPDIR: place.at('tmp'), LANG: 'en_US.UTF-8', USER: os.userInfo().username,
    NODE_ENV: 'development', LOG_LEVEL: 'info', AUTH_MODE: 'dev', STUDIO_PROFILE: 'motion', MODEL_GATEWAY_MODE: 'mock', OPENDESIGN_BILLING_SYNC_ENABLED: 'false',
    PORT: String(place.port), BIND_HOST: '127.0.0.1', APP_PUBLIC_ORIGIN: place.origin, PREVIEW_PUBLIC_ORIGIN: place.preview,
    DATABASE_URL: `postgres://openmotion:${keys.postgres}@127.0.0.1:${place.postgres}/openmotion`,
    REDIS_URL: `redis://:${keys.redis}@127.0.0.1:${place.redis}`,
    S3_ENDPOINT: `http://127.0.0.1:${place.storage}`, S3_PUBLIC_ENDPOINT: `http://127.0.0.1:${place.storage}`, S3_BUCKET: 'openmotion', S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: keys.storageUser, S3_SECRET_ACCESS_KEY: keys.storage, S3_FORCE_PATH_STYLE: 'true',
    SESSION_SECRET: keys.session, DEV_PAT: keys.token, MCP_REQUIRE_BEARER: 'true',
    HYPERFRAMES_BROWSER_PATH: programs.browser, HYPERFRAMES_FFMPEG_PATH: programs.ffmpeg, HYPERFRAMES_FFPROBE_PATH: programs.ffprobe,
    FFMPEG_PATH: programs.ffmpeg, FFPROBE_PATH: programs.ffprobe, HYPERFRAMES_NO_TELEMETRY: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1', HYPERFRAMES_NO_AUTO_INSTALL: '1',
    ...(programs.videoDownloader && { VIDEO_DOWNLOADER_PATH: programs.videoDownloader }),
    ...extra,
  };
}

// Programs ---------------------------------------------------------------------------------------------------------

const BREW = { postgres: ['postgresql@16', 'bin/postgres'], initdb: ['postgresql@16', 'bin/initdb'], psql: ['postgresql@16', 'bin/psql'], controldata: ['postgresql@16', 'bin/pg_controldata'], redis: ['redis', 'bin/redis-server'], redisCli: ['redis', 'bin/redis-cli'], minio: ['minio', 'bin/minio'] };

export function findServers(prefixes = ['/opt/homebrew/opt', '/usr/local/opt']) {
  const found = {}, missing = new Set();
  for (const [name, [formula, file]] of Object.entries(BREW)) {
    found[name] = prefixes.map(prefix => path.join(prefix, formula, file)).find(file => existsSync(file));
    if (!found[name]) missing.add(formula);
  }
  if (missing.size) throw new Problem(`Missing on this Mac: ${[...missing].join(', ')}. Install with: brew install ${[...missing].join(' ')}`);
  return found;
}

/** The exact Chrome and FFmpeg this release was tested with, checked against the checksums in runtime-lock.json. */
async function mediaPrograms(place, say) {
  const lock = JSON.parse(await readFile(path.join(repo, 'scripts/runtime-lock.json'), 'utf8'));
  const target = Object.values(lock.targets).find(entry => entry.platform === process.platform && entry.arch === process.arch);
  if (!target) throw new Problem('There is no tested Chrome and FFmpeg for this kind of Mac.');
  const programs = {};
  for (const name of ['browser', 'ffmpeg', 'ffprobe']) {
    const asset = target[name], version = name === 'browser' ? lock.chromium : lock.ffmpeg;
    const folder = place.at('programs', `${name}-${version}`), executable = path.join(folder, asset.executable);
    programs[name] = executable;
    if (existsSync(path.join(folder, '.complete')) && existsSync(executable)) continue;
    say(`Downloading ${name === 'browser' ? 'Chrome for Testing' : name} ${version} (only once)`);
    const archive = place.at('programs', `${name}-${version}.zip`), unpacked = folder + '.new';
    await download(asset, archive).catch(error => { throw new Problem(`Could not get ${name} ${version}: ${error.message}. Check the internet connection and start again.`); });
    await rm(unpacked, { recursive: true, force: true });
    await mkdir(unpacked, { recursive: true, mode: 0o700 });
    await run('/usr/bin/ditto', ['-x', '-k', archive, unpacked]);
    const { stdout } = await run(path.join(unpacked, asset.executable), [name === 'browser' ? '--version' : '-version'], { timeout: 60_000 });
    if (!stdout.includes(version)) throw new Problem(`${name} reports "${stdout.split('\n')[0]}" instead of ${version}.`);
    await writeFile(path.join(unpacked, '.complete'), asset.sha256 + '\n');
    await rm(folder, { recursive: true, force: true });
    await rename(unpacked, folder);
    await rm(archive, { force: true });
  }
  return programs;
}

/** Reads videos behind links such as YouTube. Everything else works without it, so a failed download only leaves this out. */
async function videoDownloader(place, say) {
  const { version, executable, ...asset } = JSON.parse(await readFile(path.join(repo, 'scripts/video-downloader.json'), 'utf8'));
  const folder = place.at('programs', `yt-dlp-${version}`), program = path.join(folder, executable);
  if (existsSync(path.join(folder, '.complete')) && existsSync(program)) return program;
  say(`Downloading yt-dlp ${version} (only once)`);
  const archive = folder + '.zip', unpacked = folder + '.new';
  try {
    await download(asset, archive);
    await rm(unpacked, { recursive: true, force: true });
    await mkdir(unpacked, { recursive: true, mode: 0o700 });
    await run('/usr/bin/ditto', ['-x', '-k', archive, unpacked]);
    const { stdout } = await run(path.join(unpacked, executable), ['--version'], { timeout: 120_000 });
    if (stdout.trim() !== version) throw new Error(`it reports version ${stdout.trim()}`);
    await writeFile(path.join(unpacked, '.complete'), asset.sha256 + '\n');
    await rm(folder, { recursive: true, force: true });
    await rename(unpacked, folder);
    return program;
  } catch (error) {
    say(`Could not get yt-dlp ${version}: ${error.message}. Links to video pages will not work until the next start. Links to files still do.`);
    return null;
  } finally { await rm(archive, { force: true }); }
}

// Processes --------------------------------------------------------------------------------------------------------

/** What macOS says about a process: when it started and what it runs. A process ID alone can be reused. */
async function identity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const { stdout } = await run('/bin/ps', ['-o', 'lstart=,command=', '-p', String(pid)], { env: { LC_ALL: 'C' } }).catch(() => ({ stdout: '' }));
  const line = stdout.trim();
  return line ? { started: line.slice(0, 24), command: line.slice(24).trim() } : null;
}
/** Started at the same moment and still the same program. Redis and PostgreSQL rewrite the rest of their command line. */
export async function isOurs(record) {
  const now = record && await identity(record.pid);
  return Boolean(now && now.started === record.started && now.command.includes(record.marker));
}
const loadState = async place => JSON.parse(await readFile(place.at('run', 'state.json'), 'utf8').catch(() => '{}'));
async function saveState(place, state) {
  const file = place.at('run', 'state.json');
  await writeFile(file + '.new', JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  await rename(file + '.new', file);
}

async function withLock(place, work) {
  const file = place.at('run', 'lock');
  for (let attempt = 0; ; attempt++) {
    try { const handle = await open(file, 'wx', 0o600); await handle.writeFile(String(process.pid)); await handle.close(); break; } catch (error) {
      if (error.code !== 'EEXIST' || attempt > 2) throw error;
      const owner = Number(await readFile(file, 'utf8').catch(() => ''));
      const who = await identity(owner);
      if (who?.command.includes('motion-studio.mjs')) throw new Problem('Motion Studio is already being started or stopped in another window. Wait for it to finish.');
      await rm(file, { force: true });
    }
  }
  try { return await work(); } finally { await rm(file, { force: true }); }
}

async function portOwner(port) {
  const free = await new Promise(resolve => { const probe = net.createServer(); probe.once('error', () => resolve(false)); probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true))); });
  if (free) return null;
  const { stdout } = await run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']).catch(() => ({ stdout: '' }));
  return { name: /^c(.*)$/m.exec(stdout)?.[1] ?? 'another program', pid: /^p(\d+)$/m.exec(stdout)?.[1] };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function tail(file, lines = 12) { return (await readFile(file, 'utf8').catch(() => '')).trimEnd().split('\n').slice(-lines).join('\n'); }

async function launch(place, state, service, env) {
  const log = place.at('logs', `${service.name}.log`);
  const size = (await stat(log).catch(() => null))?.size ?? 0;
  if (size > 20 * 1024 * 1024) await rename(log, log + '.1');
  const output = openSync(log, 'a', 0o600);
  const child = spawn(service.command, service.args, { cwd: service.cwd ?? place.data, env, detached: true, stdio: ['ignore', output, output] });
  closeSync(output);
  const ended = new Promise(resolve => { child.once('error', error => resolve(error.message)); child.once('exit', (code, signal) => resolve(signal ?? `code ${code}`)); });
  if (!child.pid) throw new Problem(`${service.title} could not be started: ${await ended}`);
  child.unref();
  let record = null;
  for (let i = 0; i < 40 && !record; i++) { const now = await identity(child.pid); if (now?.command.includes(service.marker)) record = { pid: child.pid, started: now.started, marker: service.marker }; else await sleep(25); }
  if (record) { state[service.name] = record; await saveState(place, state); }
  let why; void ended.then(reason => { why = reason; });
  const deadline = Date.now() + (service.waitMs ?? 60_000);
  for (;;) {
    if (why) throw new Problem(`${service.title} stopped right after it started (${why}). Its log ends with:\n${await tail(log)}\nFull log: ${log}`);
    if (record && await service.healthy(record).catch(() => false)) return;
    if (Date.now() > deadline) throw new Problem(`${service.title} did not become ready. Its log ends with:\n${await tail(log)}\nFull log: ${log}`);
    await sleep(200);
  }
}

/** Ask politely, wait, and only end an app process by force. A database is never forced. */
async function halt(place, state, service, say) {
  const record = state[service.name];
  if (!record) return true;
  const gone = async () => { delete state[service.name]; await saveState(place, state); };
  if (!await isOurs(record)) { await gone(); return true; }
  process.kill(record.pid, service.signal ?? 'SIGTERM');
  for (let i = 0; i < (service.stopMs ?? 30_000) / 100; i++) {
    if (!await isOurs(record)) {
      const problem = await service.stoppedWell?.();
      await gone();
      say(problem ? `${service.title} stopped, but ${problem}` : `${service.title} stopped`);
      return !problem;
    }
    await sleep(100);
  }
  if (!service.mayForce) { say(`${service.title} is still stopping (process ${record.pid}). Run motion:stop again in a minute.`); return false; }
  process.kill(record.pid, 'SIGKILL');
  await sleep(500);
  await gone();
  say(`${service.title} did not answer and was ended by force`);
  return false;
}

// Services, in the order they start ----------------------------------------------------------------------------------

export function services(place, servers, keys) {
  const node = process.execPath;
  const app = (role, name, title, healthy) => ({ name, title, command: node, args: [path.join(repo, `src/entrypoints/${role === 'api' ? 'api' : 'worker'}.ts`)], cwd: repo, marker: `src/entrypoints/${role === 'api' ? 'api' : 'worker'}.ts`, role, healthy, mayForce: true });
  const redis = (...args) => run(servers.redisCli, ['-h', '127.0.0.1', '-p', String(place.redis), '--no-auth-warning', ...args], { env: { REDISCLI_AUTH: keys?.redis ?? '' }, timeout: 3_000 });
  /** The video worker reports to the queue every few seconds and names its process. */
  const beats = async record => (await redis('hkeys', 'om:workers:render:health')).stdout.includes(`-${record.pid}-`);
  /** The media worker only says so in its log, once per start. */
  const spoke = async record => { const log = (await readFile(place.at('logs', 'worker-media.log'), 'utf8')).split('\n'); return log.slice(log.findLastIndex(line => line.includes('Booting OpenMotion'))).some(line => line.includes('worker-media started') ) && isOurs(record); };
  return [
    { name: 'postgres', title: 'Database', port: place.postgres, command: servers.postgres, marker: 'postgres',
      args: ['-D', place.at('postgres'), '-h', '127.0.0.1', '-p', String(place.postgres), '-c', 'unix_socket_directories='],
      healthy: async () => (await run(servers.psql, ['-w', '-h', '127.0.0.1', '-p', String(place.postgres), '-U', 'openmotion', '-d', 'postgres', '-Atc', 'select 1'], { env: { PGPASSWORD: keys?.postgres ?? '' }, timeout: 3_000 })).stdout.trim() === '1',
      // SIGINT is PostgreSQL's quick and clean shutdown.
      signal: 'SIGINT', stopMs: 60_000,
      stoppedWell: async () => (await run(servers.controldata, ['-D', place.at('postgres')], { env: { LC_ALL: 'C' } })).stdout.includes('shut down') ? null : 'it did not report a clean shutdown. It repairs itself at the next start.' },
    { name: 'redis', title: 'Queue', port: place.redis, command: servers.redis, args: [place.at('run', 'redis.conf')], marker: 'redis-server', healthy: async () => (await redis('ping')).stdout.trim() === 'PONG' },
    { name: 'storage', title: 'File storage', port: place.storage, command: servers.minio, marker: 'minio',
      args: ['server', place.at('storage'), '--address', `127.0.0.1:${place.storage}`, '--console-address', `127.0.0.1:${place.storageConsole}`, '--quiet'],
      healthy: async () => (await fetch(`http://127.0.0.1:${place.storage}/minio/health/ready`, { signal: AbortSignal.timeout(2_000) })).ok },
    { ...app('api', 'app', 'App', async () => (await (await fetch(`${place.origin}/api/health`, { signal: AbortSignal.timeout(5_000) })).json()).ok === true), port: place.port },
    app('media', 'worker-media', 'Media worker', spoke),
    app('render', 'worker-render', 'Video worker', beats),
  ];
}

async function prepareData(place, servers, keys, say) {
  if (!existsSync(place.at('postgres', 'PG_VERSION'))) {
    say('Creating an empty database');
    const unfinished = place.at('postgres.new'), password = place.at('run', 'new-password');
    await rm(unfinished, { recursive: true, force: true });
    await writeFile(password, keys.postgres, { mode: 0o600 });
    try { await run(servers.initdb, ['-D', unfinished, '-U', 'openmotion', `--pwfile=${password}`, '--auth=scram-sha-256', '--encoding=UTF8', '--locale=C'], { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } }); } finally { await rm(password, { force: true }); }
    await rename(unfinished, place.at('postgres'));
  }
  const major = (await readFile(place.at('postgres', 'PG_VERSION'), 'utf8')).trim();
  if (major !== POSTGRES_MAJOR) throw new Problem(`The database was made with PostgreSQL ${major}. This version of Motion Studio uses PostgreSQL ${POSTGRES_MAJOR}.`);
  const quote = text => `"${text.replace(/["\\]/g, '\\$&')}"`;
  await writeFile(place.at('run', 'redis.conf'), ['bind 127.0.0.1', `port ${place.redis}`, `requirepass ${quote(keys.redis)}`, `dir ${quote(place.at('redis'))}`, 'appendonly yes', 'maxmemory 512mb', 'maxmemory-policy noeviction', 'daemonize no', ''].join('\n'), { mode: 0o600 });
}

/** One preparation step of the app, with its own log. */
async function step(place, title, name, args, env, say) {
  say(title);
  const log = place.at('logs', `${name}.log`), output = openSync(log, 'a', 0o600);
  const code = await new Promise(resolve => { const child = spawn(process.execPath, args, { cwd: repo, env, stdio: ['ignore', output, output] }); child.once('error', () => resolve(-1)); child.once('exit', resolve); });
  closeSync(output);
  if (code !== 0) throw new Problem(`${title} failed. The log ends with:\n${await tail(log, 6)}\nFull log: ${log}`);
}

/** The memory key is read at each start and handed to the app only. It is not stored anywhere else. */
async function memoryKey() {
  // Tests use a stand-in for the memory service. It never gets the person's own key.
  if (process.env.GENIFFY_BASE_URL) return process.env.GENIFFY_API_KEY;
  const text = await readFile(path.join(repo, '.env'), 'utf8').catch(() => '');
  return /^GENIFFY_API_KEY=["']?([^"'\s]+)["']?\s*$/m.exec(text)?.[1];
}

async function checkMachine(place) {
  if (process.platform !== 'darwin') throw new Problem('This launcher is for macOS. On Linux use deploy/docker-compose.yml.');
  const lock = JSON.parse(await readFile(path.join(repo, 'scripts/runtime-lock.json'), 'utf8'));
  if (process.versions.node !== lock.node) throw new Problem(`Motion Studio needs Node ${lock.node}, but this is ${process.versions.node}. With nvm: nvm install ${lock.node} && nvm use ${lock.node}`);
  if (!existsSync(path.join(repo, 'node_modules/hyperframes'))) throw new Problem('The packages are not installed. Run: npm ci');
  if (!existsSync(path.join(repo, 'studio/build/index.html'))) throw new Problem('The page is not built yet. Run: NODE_OPTIONS=--max-old-space-size=4096 npm run build:studio');
  await mkdir(place.data, { recursive: true, mode: 0o700 });
  await chmod(place.data, 0o700);
  const { bavail, bsize } = await statfs(place.data);
  const free = bavail * bsize / 1e9, needed = Number(process.env.MOTION_STUDIO_MIN_FREE_GB || MIN_FREE_GB);
  if (free < needed) throw new Problem(`Only ${free.toFixed(1)} GB is free on this disk. Motion Studio needs at least ${needed} GB. Free some space and start again.`);
  for (const name of ['run', 'logs', 'tmp', 'redis', 'storage', 'programs']) await mkdir(place.at(name), { recursive: true, mode: 0o700 });
}

// Commands ---------------------------------------------------------------------------------------------------------

async function start(place, say) {
  await checkMachine(place);
  const servers = findServers();
  return withLock(place, async () => {
    const keys = await secrets(place);
    const state = await loadState(place);
    const list = services(place, servers, keys);
    const alive = new Map();
    for (const service of list) alive.set(service.name, await isOurs(state[service.name]));
    if (list.every(service => alive.get(service.name))) { say(`Motion Studio is already running: ${place.origin}/motion`); return 0; }
    for (const service of list) {
      if (alive.get(service.name)) continue;
      if (state[service.name]) say(`${service.title} had stopped unexpectedly. Starting it again.`);
      const owner = service.port && await portOwner(service.port);
      if (owner) throw new Problem(`Port ${service.port} is used by ${owner.name}${owner.pid ? ` (process ${owner.pid})` : ''}. Close it, or choose other ports with MOTION_STUDIO_PORT, for example MOTION_STUDIO_PORT=${place.port + 100}.`);
    }
    const programs = { ...await mediaPrograms(place, say), videoDownloader: await videoDownloader(place, say) };
    await prepareData(place, servers, keys, say);
    const env = appEnv(place, keys, programs);
    const started = [];
    try {
      for (const service of list) {
        if (service.name === 'app' && !alive.get('app')) {
          const sql = async (database, text) => (await run(servers.psql, ['-w', '-h', '127.0.0.1', '-p', String(place.postgres), '-U', 'openmotion', '-d', database, '-Atc', text], { env: { PGPASSWORD: keys.postgres } })).stdout.trim();
          if (await sql('postgres', "select 1 from pg_database where datname = 'openmotion'") !== '1') await sql('postgres', 'create database openmotion');
          await step(place, 'Updating the database', 'migrate', ['src/db/migrate.ts'], env, say);
          await step(place, 'Checking file storage and browser uploads', 'storage-check', ['scripts/init-s3.ts'], env, say);
          await step(place, 'Adding the built-in templates', 'templates', ['scripts/sync-catalog-cas.ts', '--builtin-only'], env, say);
        }
        if (alive.get(service.name)) continue;
        let own = env;
        if (service.name === 'postgres') own = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
        else if (service.name === 'redis') own = { PATH: '/usr/bin:/bin' };
        else if (service.name === 'storage') own = { PATH: '/usr/bin:/bin', HOME: place.data, MINIO_ROOT_USER: keys.storageUser, MINIO_ROOT_PASSWORD: keys.storage, MINIO_API_CORS_ALLOW_ORIGIN: `${place.origin},http://localhost:${place.port},${place.preview}`, MINIO_UPDATE: 'off' };
        else if (service.role === 'api') {
          const memory = await memoryKey();
          // The settings above meet every rule the app checks before it lets a page start Codex.
          own = { ...env, AGENT_BRIDGE: 'codex', WEBSITE_CAPTURE: 'true', AGENT_WORK_DIR: place.at('work'), PATH: `${env.PATH}:/opt/homebrew/bin:/usr/local/bin`, ...(process.env.CODEX_BIN && { CODEX_BIN: process.env.CODEX_BIN }), ...(process.env.CLAUDE_BIN && { CLAUDE_BIN: process.env.CLAUDE_BIN }), ...(memory && { GENIFFY_API_KEY: memory }), ...(process.env.GENIFFY_BASE_URL && { GENIFFY_BASE_URL: process.env.GENIFFY_BASE_URL }) };
        } else own = { ...env, WORKER_ROLE: service.role };
        started.push(service);
        await launch(place, state, service, own);
        say(`${service.title} is ready`);
      }
    } catch (error) {
      if (started.length) say('Stopping what was just started');
      for (const service of started.reverse()) await halt(place, state, service, say);
      throw error;
    }
    say(`\nMotion Studio is running: ${place.origin}/motion\nData: ${place.data}\nStop it with: npm run motion:stop`);
    return 0;
  });
}

async function stop(place, say) {
  if (!existsSync(place.at('run'))) { say('Motion Studio is not running.'); return 0; }
  return withLock(place, async () => {
    const state = await loadState(place);
    if (!Object.keys(state).length) { say('Motion Studio is not running.'); return 0; }
    let clean = true;
    for (const service of services(place, findServers()).reverse()) clean = await halt(place, state, service, say) && clean;
    say(clean ? 'Everything stopped cleanly.' : 'Stopped, with the remarks above.');
    return clean ? 0 : 1;
  });
}

async function status(place, say) {
  const state = await loadState(place);
  if (!Object.keys(state).length) { say('Motion Studio is not running.'); return 3; }
  const keys = await secrets(place);
  let healthy = true;
  for (const service of services(place, findServers(), keys)) {
    const record = state[service.name];
    const up = await isOurs(record), well = up && await service.healthy(record).catch(() => false);
    healthy &&= Boolean(well);
    say(`${service.title.padEnd(14)} ${well ? 'running' : up ? 'running, but not answering' : record ? 'stopped unexpectedly' : 'not started'}${up ? `  process ${record.pid}` : ''}${service.port ? `  port ${service.port}` : ''}${well ? '' : `  log ${place.at('logs', service.name + '.log')}`}`);
  }
  say(healthy ? `\nOpen ${place.origin}/motion\nData: ${place.data}` : '\nRun npm run motion:start to start what is missing.');
  return healthy ? 0 : 1;
}

export async function main([command] = process.argv.slice(2), say = text => console.log(text)) {
  const commands = { start, stop, status };
  if (!commands[command]) { say('Use: npm run motion:start, npm run motion:stop or npm run motion:status'); return 2; }
  try { return await commands[command](settings(), say); } catch (error) {
    if (!(error instanceof Problem)) throw error;
    say(`\n${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main();

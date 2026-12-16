import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { appEnv, findServers, isOurs, secrets, services, settings } from '../scripts/motion-studio.mjs';
import { parseConfig } from '../src/infra/config.ts';

const home = await mkdtemp(path.join(os.tmpdir(), 'motion-launcher-'));
after(() => rm(home, { recursive: true, force: true }));
const allowed = { MOTION_STUDIO_ALLOW_TEMPORARY: '1' };
const place = settings({ ...allowed, MOTION_STUDIO_HOME: path.join(home, 'Motion Studio') });
const programs = { browser: '/p/Chrome', ffmpeg: '/p/ffmpeg', ffprobe: '/p/ffprobe' };
const repo = path.resolve(import.meta.dirname, '..');

describe('Motion Studio launcher', () => {
  it('keeps data in a permanent folder outside the repository', async () => {
    assert.equal(settings({}, '/Users/someone').data, '/Users/someone/Library/Application Support/Motion Studio');
    assert.throws(() => settings({ MOTION_STUDIO_HOME: path.join(repo, 'data') }), /inside the repository/);
    for (const folder of ['/tmp/motion', '/private/tmp/motion', home]) assert.throws(() => settings({ MOTION_STUDIO_HOME: folder }), /temporary folder/, folder);
    await symlink(repo, path.join(home, 'link'));
    assert.throws(() => settings({ ...allowed, MOTION_STUDIO_HOME: path.join(home, 'link/data') }), /inside the repository/);
    for (const port of ['80', 'abc', '60000']) assert.throws(() => settings({ ...allowed, MOTION_STUDIO_HOME: home, MOTION_STUDIO_PORT: port }), /MOTION_STUDIO_PORT/);
  });

  it('makes its secrets once, readable only by their owner', async () => {
    await mkdir(place.data, { recursive: true });
    const first = await secrets(place), file = place.at('secrets.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal(new Set(Object.values(first)).size, Object.keys(first).length);
    await chmod(file, 0o644);
    assert.deepEqual(await secrets(place), first);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  });

  it('does not make new secrets for a database that needs the old ones', async () => {
    const other = settings({ ...allowed, MOTION_STUDIO_HOME: path.join(home, 'lost') });
    await mkdir(other.at('postgres'), { recursive: true });
    await writeFile(other.at('postgres/PG_VERSION'), '16\n');
    await assert.rejects(secrets(other), /missing, but there is a database/);
    await assert.rejects(readFile(other.at('secrets.json')), { code: 'ENOENT' });
  });

  it('gives the app settings that pass the agent bridge rules, and never the public token', async () => {
    const keys = await secrets(place);
    process.env.OPENMOTION_LAUNCHER_PROBE = 'from the shell';
    const env = appEnv(place, keys, programs, { AGENT_BRIDGE: 'codex' });
    delete process.env.OPENMOTION_LAUNCHER_PROBE;
    const config = parseConfig(env);
    assert.equal(config.BIND_HOST, '127.0.0.1');
    assert.equal(config.MCP_REQUIRE_BEARER, true);
    assert.equal(config.DEV_PAT, keys.token);
    assert.doesNotMatch(config.DEV_PAT, /devlocal/);
    assert.ok(!Object.values(env).includes('from the shell'));
    for (const address of [env.DATABASE_URL, env.REDIS_URL, env.S3_ENDPOINT, env.APP_PUBLIC_ORIGIN]) assert.equal(new URL(address).hostname, '127.0.0.1');
  });

  it('starts in order on loopback only, with no secret in a command line', async () => {
    const keys = await secrets(place), servers = { postgres: '/s/postgres', redis: '/s/redis-server', redisCli: '/s/redis-cli', minio: '/s/minio', psql: '/s/psql', controldata: '/s/pg_controldata' };
    const list = services(place, servers, keys);
    assert.deepEqual(list.map(service => service.name), ['postgres', 'redis', 'storage', 'app', 'worker-media', 'worker-render']);
    const lines = list.map(service => [service.command, ...service.args].join(' ')).join('\n');
    for (const secret of Object.values(keys)) assert.ok(!lines.includes(secret));
    assert.doesNotMatch(lines, /0\.0\.0\.0| :\d/);
    assert.equal(new Set(list.map(service => service.port).filter(Boolean)).size, 4);
  });

  it('recognizes its own process and not a reused process ID', async () => {
    const child = spawn('/bin/sleep', ['30']);
    try {
      const { execFileSync } = await import('node:child_process');
      const started = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(child.pid)], { encoding: 'utf8', env: { LC_ALL: 'C' } }).slice(0, 24);
      assert.equal(await isOurs({ pid: child.pid, started, marker: 'sleep' }), true);
      assert.equal(await isOurs({ pid: child.pid, started, marker: 'postgres' }), false);
      assert.equal(await isOurs({ pid: child.pid, started: 'Thu Jan  1 00:00:00 2026', marker: 'sleep' }), false);
      for (const record of [undefined, { pid: 1, started, marker: '' }, { pid: 'x', started, marker: 'sleep' }]) assert.equal(await isOurs(record), false);
    } finally { child.kill(); }
  });

  it('says which programs are missing and how to get them', () => {
    assert.throws(() => findServers([path.join(home, 'nothing')]), /brew install postgresql@16 redis minio/);
  });
});

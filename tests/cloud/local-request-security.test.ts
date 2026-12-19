import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, type TestContext } from 'node:test';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { parseConfig } from '../../src/infra/config.ts';
import { createApiFixture, makeConfig } from './api-fixture.ts';

const APP = 'http://127.0.0.1:4173';
const PREVIEW = 'http://preview.localhost:4173';
const LOCAL = {
  AUTH_MODE: 'dev',
  APP_PUBLIC_ORIGIN: APP,
  PREVIEW_PUBLIC_ORIGIN: PREVIEW,
};

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** A real socket is required: fetch() and in-process requests cannot forge Host. */
async function startServer(t: TestContext, config: Record<string, string | undefined> = {}) {
  const fixture = createApiFixture({ config: { ...LOCAL, ...config } });
  const server = serve({ fetch: fixture.app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const { port } = server.address() as AddressInfo;
  const send = (
    path: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<RawResponse> => new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1', port, path, method: options.method ?? 'GET',
      headers: { Host: '127.0.0.1:4173', ...options.headers },
    }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk as Buffer));
      res.on('end', () => resolve({
        status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
  return { ...fixture, send };
}

const createBody = JSON.stringify({ title: 'Attacker project' });

describe('Local request security — trusted Host', () => {
  it('rejects a rebinding Host on the API, the SPA and /mcp without returning data', async t => {
    const { send, pgClient } = await startServer(t);
    for (const host of ['evil.example', 'evil.example:4173', '127.0.0.1.evil.example:4173', 'localhost.evil.example', 'user@127.0.0.1:4173']) {
      for (const path of ['/motion-api/projects', '/api/projects', '/', '/mcp', '/auth/me', '/__hyperframes_config']) {
        const res = await send(path, { headers: { Host: host } });
        assert.ok(res.status === 403 || res.status === 400, `${host} ${path} returned ${res.status}`);
        assert.doesNotMatch(res.body, /"projects"/);
      }
    }
    const write = await send('/motion-api/projects', {
      method: 'POST', headers: { Host: 'evil.example', 'Content-Type': 'application/json' }, body: createBody,
    });
    assert.equal(write.status, 403);
    assert.equal(pgClient.rows('projects').length, 0);
  });

  it('does not let a forwarded host vouch for an untrusted Host in dev mode', async t => {
    const { send } = await startServer(t);
    const res = await send('/motion-api/projects', {
      headers: { Host: 'evil.example', 'X-Forwarded-Host': '127.0.0.1:4173' },
    });
    assert.equal(res.status, 403);
  });

  it('keeps loopback names, the Vite dev port and health probes working', async t => {
    const { send } = await startServer(t);
    for (const host of ['127.0.0.1:4173', 'localhost:4173', '127.0.0.1:5173']) {
      assert.equal((await send('/motion-api/projects', { headers: { Host: host } })).status, 200, host);
    }
    assert.equal((await send('/api/health/live', { headers: { Host: '10.0.0.12:4173' } })).status, 200);
  });

  it('applies to OIDC mode while honouring a trusted proxy and declared extra hosts', async t => {
    const { send } = await startServer(t, {
      AUTH_MODE: 'oidc', APP_PUBLIC_ORIGIN: 'https://motion.example.test',
      PREVIEW_PUBLIC_ORIGIN: undefined, APP_ALLOWED_HOSTS: 'motion-api.internal:8080',
    });
    const status = async (headers: Record<string, string>) => (await send('/__hyperframes_config', { headers })).status;
    assert.equal(await status({ Host: 'evil.example' }), 403);
    assert.equal(await status({ Host: 'motion.example.test' }), 200);
    assert.equal(await status({ Host: 'motion.example.test:443' }), 200);
    assert.equal(await status({ Host: 'motion-api.internal:8080' }), 200);
    assert.equal(await status({ Host: 'pod-7', 'X-Forwarded-Host': 'motion.example.test' }), 200);
    assert.equal(await status({ Host: 'pod-7', 'X-Forwarded-Host': 'evil.example' }), 403);
  });
});

describe('Local request security — dev identity requires a trusted origin', () => {
  const foreign: Array<[string, Record<string, string>]> = [
    ['foreign site', { Origin: 'https://evil.example' }],
    ['opaque origin', { Origin: 'null' }],
    ['preview origin', { Origin: PREVIEW }],
    ['another local port', { Origin: 'http://127.0.0.1:9999' }],
    ['cross-site without Origin', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' }],
    ['same-site without Origin', { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors' }],
    ['framed by another site', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' }],
  ];

  for (const [name, headers] of foreign) {
    it(`rejects ${name} for reads and writes`, async t => {
      const { send, pgClient } = await startServer(t);
      const read = await send('/motion-api/projects', { headers });
      assert.equal(read.status, 403);
      assert.equal(JSON.parse(read.body).code, 'FORBIDDEN');
      // text/plain is a CORS-safelisted type, so this is the request a hostile page can really send.
      const write = await send('/motion-api/projects', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body: createBody,
      });
      assert.equal(write.status, 403);
      const token = await send('/motion-api/tokens', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body: JSON.stringify({ name: 'x' }),
      });
      assert.equal(token.status, 403);
      assert.equal(pgClient.rows('projects').length, 0);
    });
  }

  it('rejects a foreign OAuth consent submission', async t => {
    const { send } = await startServer(t);
    const res = await send('/oauth/authorize', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'action=approve',
    });
    assert.equal(res.status, 403);
  });

  it('accepts the Studio origin, its loopback alias, the Vite proxy and non-browser clients', async t => {
    const { send } = await startServer(t);
    const accepted: Record<string, string>[] = [
      { Origin: APP, 'Sec-Fetch-Site': 'same-origin' },
      { Host: 'localhost:4173', Origin: 'http://localhost:4173' },
      { Host: '127.0.0.1:5173', Origin: 'http://127.0.0.1:5173' },
      { 'Sec-Fetch-Site': 'same-origin' },
      { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' },
      {},
    ];
    for (const headers of accepted) {
      const res = await send('/motion-api/projects', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: createBody,
      });
      assert.equal(res.status, 201, JSON.stringify(headers));
    }
  });

  it('keeps explicit bearer tokens working for programmatic clients', async t => {
    const { send, config } = await startServer(t);
    const res = await send('/motion-api/projects', { headers: { Authorization: `Bearer ${config.DEV_PAT}` } });
    assert.equal(res.status, 200);
  });
});

describe('Local request security — /mcp token', () => {
  const initialize = JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } },
  });
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

  it('rejects a tokenless client by default and accepts one with a token', async t => {
    const { send, config } = await startServer(t);
    const anonymous = await send('/mcp', { method: 'POST', headers, body: initialize });
    assert.equal(anonymous.status, 401);
    assert.match(String(anonymous.headers['www-authenticate']), /^Bearer /);
    const authorized = await send('/mcp', {
      method: 'POST', headers: { ...headers, Authorization: `Bearer ${config.DEV_PAT}` }, body: initialize,
    });
    assert.equal(authorized.status, 200);
  });

  it('reports that a token is required to connection clients', async t => {
    const { send } = await startServer(t);
    const res = await send('/motion-api/integration');
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).transport.auth.devBypass, false);
  });

  it('allows tokenless access only through an explicit opt-out', async t => {
    const { send } = await startServer(t, { MCP_REQUIRE_BEARER: 'false' });
    assert.equal((await send('/mcp', { method: 'POST', headers, body: initialize })).status, 200);
  });
});

describe('Local request security — preview origin', () => {
  it('cannot reach the app API, even by claiming to be forwarded from the app host', async t => {
    const { send, pgClient } = await startServer(t);
    for (const extra of [{}, { 'X-Forwarded-Host': '127.0.0.1:4173' }, { 'X-Forwarded-Host': 'localhost:4173, x' }] as Record<string, string>[]) {
      const headers = { Host: 'preview.localhost:4173', 'Sec-Fetch-Site': 'same-origin', ...extra };
      for (const path of ['/motion-api/projects', '/api/projects', '/auth/me', '/mcp', '/motion-api/tokens', '/']) {
        const res = await send(path, { headers });
        assert.equal(res.status, 403, `${path} ${JSON.stringify(extra)}`);
        assert.equal(JSON.parse(res.body).code, 'PREVIEW_ORIGIN_ISOLATED');
      }
      const write = await send('/motion-api/projects', {
        method: 'POST', headers: { ...headers, Origin: PREVIEW, 'Content-Type': 'application/json' }, body: createBody,
      });
      assert.equal(write.status, 403);
    }
    assert.equal(pgClient.rows('projects').length, 0);
  });

  it('limits what generated code can contact and who can frame Studio', async t => {
    const { send } = await startServer(t);
    const created = JSON.parse((await send('/motion-api/projects', {
      method: 'POST', headers: { Origin: APP, 'Content-Type': 'application/json' }, body: createBody,
    })).body) as { projectId: string };
    const minted = JSON.parse((await send(`/api/projects/${created.projectId}/preview-token`, {
      method: 'POST', headers: { Origin: APP },
    })).body) as { token: string; previewUrl: string };
    assert.ok(minted.previewUrl.startsWith(`${PREVIEW}/`));
    const preview = await send(`/api/projects/${created.projectId}/preview?pt=${minted.token}`, {
      headers: { Host: 'preview.localhost:4173' },
    });
    assert.equal(preview.status, 200);
    const csp = String(preview.headers['content-security-policy']);
    assert.match(csp, /connect-src [^;]*'self'/);
    assert.doesNotMatch(/connect-src ([^;]*)/.exec(csp)![1], /127\.0\.0\.1:4173|localhost:\*|\*(\s|$)/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'self' http:\/\/127\.0\.0\.1:4173/);
    // Like an export, a preview loads the project's own files and nothing from the internet.
    for (const directive of ['default-src', 'script-src', 'style-src', 'connect-src']) {
      const sources = new RegExp(`(?:^|; )${directive} ([^;]*)`).exec(csp)?.[1].split(' ') ?? [];
      assert.ok(sources.includes("'self'"), directive);
      assert.ok(!sources.some(source => source === '*' || /^(?:https?|wss?):$/.test(source)), `${directive}: ${sources}`);
    }
    assert.match(preview.body, /delete window\.RTCPeerConnection/);

    const studio = await send('/motion');
    const page = String(studio.headers['content-security-policy']);
    assert.match(page, /frame-ancestors 'self'/);
    // The page around a film decides where its frame may go and which addresses its pictures may come from.
    for (const directive of ['frame-src', 'img-src', 'media-src', 'connect-src']) {
      assert.doesNotMatch(new RegExp(`(?:^|; )${directive} ([^;]*)`).exec(page)![1], /https:( |$)|\*/, directive);
    }
  });
});

describe('Local request security — bind address', () => {
  it('listens on loopback in dev mode unless a host is chosen, and leaves OIDC deployments unchanged', () => {
    assert.equal(makeConfig({ ...LOCAL }).BIND_HOST, '127.0.0.1');
    assert.equal(makeConfig({ ...LOCAL, BIND_HOST: '' }).BIND_HOST, '127.0.0.1');
    assert.equal(makeConfig({ ...LOCAL, BIND_HOST: '0.0.0.0' }).BIND_HOST, '0.0.0.0');
    assert.equal(makeConfig({ AUTH_MODE: 'oidc' }).BIND_HOST, '0.0.0.0');
  });

  it('refuses to enable the agent bridge on an unsafe configuration', () => {
    const safe = { ...LOCAL, AGENT_BRIDGE: 'codex' };
    assert.equal(makeConfig({ ...LOCAL }).AGENT_BRIDGE, 'off');
    assert.equal(makeConfig(safe).AGENT_BRIDGE, 'codex');
    const unsafe: Record<string, string | undefined>[] = [
      { AUTH_MODE: 'oidc' },
      { BIND_HOST: '0.0.0.0' },
      { APP_PUBLIC_ORIGIN: 'http://motion.example.test' },
      { PREVIEW_PUBLIC_ORIGIN: undefined },
      { PREVIEW_PUBLIC_ORIGIN: 'http://127.0.0.1:4174' },
      { PREVIEW_PUBLIC_ORIGIN: 'http://localhost:4173' },
      { MCP_REQUIRE_BEARER: 'false' },
      { NODE_ENV: 'production', ALLOW_INSECURE_DEV_AUTH: 'true' },
    ];
    for (const change of unsafe) {
      assert.throws(() => makeConfig({ ...safe, ...change }), /INVALID_CONFIG.*AGENT_BRIDGE/, JSON.stringify(change));
    }
    assert.throws(() => parseConfig({ ...process.env, AGENT_BRIDGE: 'claude' }), /INVALID_CONFIG/);
  });
});

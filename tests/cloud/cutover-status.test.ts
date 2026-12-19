import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import {
  buildCutoverStatus,
  createCutoverWritePauseMiddleware,
  respondCutoverStatus,
} from '../../src/infra/cutover.ts';
import { parseConfig } from '../../src/infra/config.ts';
import {
  CUTOVER_GENERATION_HEADER,
  CUTOVER_PHASE_HEADER,
  MAINTENANCE_MIGRATION_CODE,
  type CutoverPhase,
} from '../../shared/cutover-status.ts';

function makeTestApp(phase: CutoverPhase) {
  let currentPhase: CutoverPhase = phase;
  const app = new Hono();
  const getStatus = () =>
    buildCutoverStatus(
      {
        APP_PUBLIC_ORIGIN: 'https://apps.open-design.ai',
        CUTOVER_PHASE: currentPhase,
        CUTOVER_SCHEDULED_START_AT: '2026-12-12T02:00:00+08:00',
        CUTOVER_ESTIMATED_DURATION_MINUTES: 15,
        CUTOVER_MESSAGE: undefined,
        CUTOVER_TARGET_URL: undefined,
        CUTOVER_RELOAD_JITTER_MAX_SEC: 10,
      },
      'openmotion',
    );

  app.get('/api/health/live', (c) => c.json({ ok: true }));
  app.get('/api/cutover-status', (c) => respondCutoverStatus(c, getStatus()));
  app.use('*', createCutoverWritePauseMiddleware(getStatus));
  app.get('/api/projects', (c) => c.json({ items: [] }));
  app.post('/api/projects', (c) => c.json({ id: 'proj_1' }, 201));
  app.post('/mcp', (c) => c.json({ jsonrpc: '2.0', id: 1, result: { ok: true } }));
  app.get('/mcp', (c) => c.text('sse-stream'));

  return {
    app,
    setPhase(next: CutoverPhase) {
      currentPhase = next;
    },
  };
}

test('parseConfig defaults CUTOVER_PHASE to normal', () => {
  const cfg = parseConfig({
    DATABASE_URL: 'postgres://localhost:5432/test',
    REDIS_URL: 'redis://localhost:6379',
    AUTH_MODE: 'dev',
    MODEL_GATEWAY_MODE: 'mock',
    NODE_ENV: 'test',
  });
  assert.equal(cfg.CUTOVER_PHASE, 'normal');
  assert.equal(cfg.CUTOVER_ESTIMATED_DURATION_MINUTES, 15);
  assert.equal(cfg.CUTOVER_RELOAD_JITTER_MAX_SEC, 10);
});

test('GET /api/cutover-status returns uncached JSON with phase & generation headers', async () => {
  const { app } = makeTestApp('announced');
  const res = await app.request('/api/cutover-status');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate');
  assert.equal(res.headers.get(CUTOVER_PHASE_HEADER), 'announced');
  assert.equal(res.headers.get(CUTOVER_GENERATION_HEADER), 'openmotion');
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.phase, 'announced');
  assert.equal(body.generation, 'openmotion');
  assert.equal(body.estimatedDurationMinutes, 15);
  assert.equal(body.targetUrl, 'https://apps.open-design.ai');
});

test('write-pause switch is transparent when phase is normal or announced', async () => {
  const { app, setPhase } = makeTestApp('normal');
  assert.equal((await app.request('/api/projects', { method: 'POST' })).status, 201);
  assert.equal((await app.request('/mcp', { method: 'POST' })).status, 200);

  setPhase('announced');
  assert.equal((await app.request('/api/projects', { method: 'POST' })).status, 201);
  assert.equal((await app.request('/mcp', { method: 'POST' })).status, 200);
});

test('write-pause switch blocks writes and all /mcp traffic with 503 during migrating while keeping reads & status open', async () => {
  const { app } = makeTestApp('migrating');

  // Health, status, and read-only API calls stay open
  assert.equal((await app.request('/api/health/live')).status, 200);
  assert.equal((await app.request('/api/cutover-status')).status, 200);
  assert.equal((await app.request('/api/projects')).status, 200);

  // Regular API write is blocked with 503 MAINTENANCE_MIGRATION
  const writeRes = await app.request('/api/projects', { method: 'POST' });
  assert.equal(writeRes.status, 503);
  assert.equal(writeRes.headers.get(CUTOVER_PHASE_HEADER), 'migrating');
  assert.equal(writeRes.headers.get('Retry-After'), '900');
  const writeBody = (await writeRes.json()) as Record<string, unknown>;
  assert.equal(writeBody.code, MAINTENANCE_MIGRATION_CODE);
  assert.equal(writeBody.retryable, true);

  // Streamable HTTP MCP POST & GET SSE are both blocked with JSON-RPC 503
  const mcpPostRes = await app.request('/mcp', { method: 'POST' });
  assert.equal(mcpPostRes.status, 503);
  const mcpPostBody = (await mcpPostRes.json()) as {
    jsonrpc: string;
    error: { code: number; data: { code: string } };
  };
  assert.equal(mcpPostBody.jsonrpc, '2.0');
  assert.equal(mcpPostBody.error.code, -32000);
  assert.equal(mcpPostBody.error.data.code, MAINTENANCE_MIGRATION_CODE);

  const mcpSseRes = await app.request('/mcp', { method: 'GET' });
  assert.equal(mcpSseRes.status, 503);
});

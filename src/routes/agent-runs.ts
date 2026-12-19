import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { isFinalAgentRun, type AgentBridgeStatus, type AgentRunEvent } from '../../shared/agent-runs.ts';
import { getAuthContext, type AuthEnv } from '../auth/middleware.ts';
import { CloudError } from '../contracts/errors.ts';
import { browserOnly, readJson } from './browser-only.ts';
import { parseAgentRequest, parseStartAgentRun, type AgentRunService } from '../services/agent-runs/service.ts';

const HEARTBEAT_MS = 15_000;
const NONE = { problem: null, version: null };
const OFF = { enabled: false, ...NONE, agents: { codex: NONE, claude: NONE }, memoryAvailable: false };

/**
 * Browser-only routes. They are deliberately absent from MCP and refuse every token, so an agent
 * cannot start another agent or answer its own approval.
 */
export function createAgentRunRoutes(service: AgentRunService | undefined, reads: Pick<AgentBridgeStatus, 'websiteCapture' | 'videoPages'>): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>();

  app.use('*', browserOnly);
  app.use('*', bodyLimit({ maxSize: 64 * 1024, onError: c => c.json({ code: 'INVALID_ARGUMENT', error: 'Request is too large.' }, 413) }));

  app.get('/status', async c => c.json<AgentBridgeStatus>({ ...service ? await service.status() : OFF, ...reads }));

  const required = (): AgentRunService => {
    if (!service) throw new CloudError('NOT_FOUND', 'The local agent bridge is off.', { status: 404, applied: false });
    return service;
  };
  app.get('/', async c => c.json({ runs: service ? await service.recent(getAuthContext(c)) : [] }));
  app.post('/', async c => c.json(await required().start(getAuthContext(c), parseStartAgentRun(await readJson(c))), 202));
  app.post('/handoff', async c => c.json(await required().handoff(getAuthContext(c), parseAgentRequest(await readJson(c)))));
  app.get('/:id', async c => c.json(await required().get(getAuthContext(c), c.req.param('id'))));
  app.get('/:id/frames/:key', async c => c.body(new Uint8Array(await required().frame(getAuthContext(c), c.req.param('id'), c.req.param('key'))), 200, {
    'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cache-Control': 'private, max-age=3600',
  }));
  app.post('/:id/cancel', async c => c.json(await required().cancel(getAuthContext(c), c.req.param('id')), 202));

  app.post('/:id/approvals/:approvalId', async c => {
    const body = await readJson(c) as { decision?: unknown } | null;
    if (body?.decision !== 'allow' && body?.decision !== 'deny' && body?.decision !== 'allow_for_run') {
      throw new CloudError('INVALID_ARGUMENT', 'decision must be "allow", "allow_for_run" or "deny".', { status: 400, applied: false });
    }
    await required().decide(getAuthContext(c), c.req.param('id'), c.req.param('approvalId'), body.decision !== 'deny', body.decision === 'allow_for_run');
    return c.json({ ok: true });
  });

  app.post('/:id/unsaved', async c => {
    const body = await readJson(c) as { decision?: unknown } | null;
    if (body?.decision !== 'save' && body?.decision !== 'discard') {
      throw new CloudError('INVALID_ARGUMENT', 'decision must be "save" or "discard".', { status: 400, applied: false });
    }
    return c.json(await required().settleUnsaved(getAuthContext(c), c.req.param('id'), body.decision === 'save'));
  });

  app.get('/:id/events', async c => {
    const runs = required();
    const auth = getAuthContext(c);
    const id = c.req.param('id');
    const after = c.req.header('last-event-id') ?? c.req.query('after') ?? '0';
    if (!/^\d{1,9}$/.test(after)) throw new CloudError('INVALID_ARGUMENT', 'Invalid event position.', { status: 400, applied: false });
    await runs.get(auth, id); // Answer 404 before the stream starts.
    return streamSSE(c, async stream => {
      let finish!: () => void;
      const finished = new Promise<void>(resolve => { finish = resolve; });
      let sending = Promise.resolve();
      const deliver = (event: AgentRunEvent) => {
        sending = sending.then(() => stream.writeSSE({ id: String(event.seq), event: 'run', data: JSON.stringify(event) }));
        if (event.type === 'state' && isFinalAgentRun(event.state)) finish();
      };
      const subscription = await runs.subscribe(auth, id, Number(after), deliver);
      stream.onAbort(finish);
      if (subscription.ended) finish();
      const heartbeat = setInterval(() => { void stream.write(': keep-alive\n\n'); }, HEARTBEAT_MS);
      await finished;
      clearInterval(heartbeat);
      subscription.close();
      await sending.catch(() => {});
    });
  });

  return app;
}

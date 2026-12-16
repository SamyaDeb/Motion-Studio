import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { isActiveAgentRun, type AgentBridgeStatus, type AgentRunEvent } from '../../shared/agent-runs.ts';
import { getAuthContext, type AuthEnv } from '../auth/middleware.ts';
import { CloudError } from '../contracts/errors.ts';
import { parseStartAgentRun, type AgentRunService } from '../services/agent-runs/service.ts';

const HEARTBEAT_MS = 15_000;
const OFF: AgentBridgeStatus = { enabled: false, problem: null, version: null, memoryAvailable: false };

/**
 * Browser-only routes. They are deliberately absent from MCP and refuse every token, so an agent
 * cannot start another agent or answer its own approval.
 */
export function createAgentRunRoutes(service: AgentRunService | undefined): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>();

  const browserOnly: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const auth = getAuthContext(c);
    if (auth.entry !== 'web' || c.req.header('authorization') !== undefined) {
      throw new CloudError('FORBIDDEN', 'Use Motion Studio in your browser.', { status: 403, applied: false });
    }
    // The identity check already refuses foreign origins. A write must also prove it comes from a page.
    if (c.req.method !== 'GET' && !c.req.header('origin')) {
      throw new CloudError('FORBIDDEN', 'Use Motion Studio in your browser.', { status: 403, applied: false });
    }
    c.header('Cache-Control', 'no-store');
    await next();
  };
  app.use('*', browserOnly);
  app.use('*', bodyLimit({ maxSize: 64 * 1024, onError: c => c.json({ code: 'INVALID_ARGUMENT', error: 'Request is too large.' }, 413) }));

  app.get('/status', async c => c.json(service ? await service.status() : OFF));

  const required = (): AgentRunService => {
    if (!service) throw new CloudError('NOT_FOUND', 'The local agent bridge is off.', { status: 404, applied: false });
    return service;
  };
  const json = async (c: Context): Promise<unknown> => {
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) {
      throw new CloudError('INVALID_ARGUMENT', 'Send JSON.', { status: 415, applied: false });
    }
    try {
      return await c.req.json();
    } catch {
      throw new CloudError('INVALID_ARGUMENT', 'Invalid JSON body.', { status: 400, applied: false });
    }
  };

  app.get('/', async c => c.json({ runs: service ? await service.recent(getAuthContext(c)) : [] }));
  app.post('/', async c => c.json(await required().start(getAuthContext(c), parseStartAgentRun(await json(c))), 202));
  app.get('/:id', async c => c.json(await required().get(getAuthContext(c), c.req.param('id'))));
  app.post('/:id/cancel', async c => c.json(await required().cancel(getAuthContext(c), c.req.param('id')), 202));

  app.post('/:id/approvals/:approvalId', async c => {
    const body = await json(c) as { decision?: unknown } | null;
    if (body?.decision !== 'allow' && body?.decision !== 'deny') {
      throw new CloudError('INVALID_ARGUMENT', 'decision must be "allow" or "deny".', { status: 400, applied: false });
    }
    await required().decide(getAuthContext(c), c.req.param('id'), c.req.param('approvalId'), body.decision === 'allow');
    return c.json({ ok: true });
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
        if (event.type === 'state' && !isActiveAgentRun(event.state)) finish();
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

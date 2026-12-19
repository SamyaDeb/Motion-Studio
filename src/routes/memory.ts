import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { MemoryView } from '../../shared/memory.ts';
import { getAuthContext, type AuthEnv } from '../auth/middleware.ts';
import { CloudError } from '../contracts/errors.ts';
import type { BriefService } from '../services/briefs/service.ts';
import type { MemoryService } from '../services/memory-service.ts';
import { browserOnly, readJson } from './browser-only.ts';

const fields = async (c: Parameters<typeof readJson>[0], ...names: string[]): Promise<Record<string, unknown>> => {
  const body = await readJson(c);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(name => !names.includes(name))) {
    throw new CloudError('INVALID_ARGUMENT', `Send only ${names.join(', ')}.`, { status: 400, applied: false });
  }
  return body as Record<string, unknown>;
};

/**
 * What the person chose to have remembered. Browser only: an agent can read confirmed sentences through
 * openmotion_get_project, but can never save, correct or forget one, or turn memory on.
 */
export function createMemoryRoutes(memory: MemoryService, briefs: BriefService): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>();
  app.use('*', browserOnly);
  app.use('*', bodyLimit({ maxSize: 16 * 1024, onError: c => c.json({ code: 'INVALID_ARGUMENT', error: 'Request is too large.' }, 413) }));
  type Context = Parameters<typeof getAuthContext>[0];
  const view = async (c: Context): Promise<MemoryView> => {
    const auth = getAuthContext(c);
    const [mine, decisions] = await Promise.all([memory.list(auth.userId), briefs.decisions(auth)]);
    return { ...mine, decisions };
  };

  app.get('/', async c => c.json(await view(c)));
  app.put('/settings', async c => {
    const { enabled, agreed } = await fields(c, 'enabled', 'agreed');
    if (typeof enabled !== 'boolean') throw new CloudError('INVALID_ARGUMENT', 'enabled must be true or false.', { status: 400, applied: false });
    await memory.setEnabled(getAuthContext(c).userId, enabled, agreed === true);
    return c.json(await view(c));
  });
  app.post('/preferences', async c => {
    const { projectId, text } = await fields(c, 'projectId', 'text');
    const auth = getAuthContext(c);
    await briefs.assertProject(auth, projectId);
    await memory.remember({ userId: auth.userId, projectId: projectId as string, text });
    return c.json(await view(c), 202);
  });
  app.put('/preferences/:id', async c => {
    await memory.correct(getAuthContext(c).userId, c.req.param('id'), (await fields(c, 'text')).text);
    return c.json(await view(c), 202);
  });
  app.post('/preferences/:id/retry', async c => {
    await fields(c);
    await memory.retry(getAuthContext(c).userId, c.req.param('id'));
    return c.json(await view(c), 202);
  });
  app.delete('/preferences/:id', async c => {
    await memory.forget(getAuthContext(c).userId, c.req.param('id'));
    return c.json(await view(c));
  });
  app.delete('/preferences', async c => {
    await memory.forgetAll(getAuthContext(c).userId);
    return c.json(await view(c));
  });
  app.post('/decisions', async c => {
    const { projectId, text } = await fields(c, 'projectId', 'text');
    await briefs.addDecision(getAuthContext(c), projectId, text);
    return c.json(await view(c), 201);
  });
  app.delete('/decisions/:id', async c => {
    await briefs.removeDecision(getAuthContext(c), c.req.param('id'));
    return c.json(await view(c));
  });
  return app;
}

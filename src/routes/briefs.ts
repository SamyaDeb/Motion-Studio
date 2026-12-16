import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getAuthContext, type AuthEnv } from '../auth/middleware.ts';
import { CloudError } from '../contracts/errors.ts';
import type { BriefService } from '../services/briefs/service.ts';
import { browserOnly, readJson } from './browser-only.ts';

/**
 * Editing and approving the creative brief. Browser only, like run approvals: an agent reads the approved
 * copy through openmotion_get_project and has no way to change or approve it.
 */
export function createBriefRoutes(briefs: BriefService): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>();
  app.use('/:projectId/brief/*', browserOnly);
  app.use('/:projectId/brief/*', bodyLimit({ maxSize: 512 * 1024, onError: c => c.json({ code: 'INVALID_ARGUMENT', error: 'Request is too large.' }, 413) }));

  const revisionOf = (body: unknown): unknown => {
    const { revision, ...extra } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (!Number.isSafeInteger(revision) || Object.keys(extra).length > 0) {
      throw new CloudError('INVALID_ARGUMENT', 'Send only the brief revision.', { status: 400, applied: false });
    }
    return revision;
  };

  app.get('/:projectId/brief', async c => c.json(await briefs.view(getAuthContext(c), c.req.param('projectId'))));
  app.put('/:projectId/brief', async c => c.json(await briefs.save(getAuthContext(c), c.req.param('projectId'), await readJson(c))));
  app.post('/:projectId/brief/approve', async c =>
    c.json(await briefs.approve(getAuthContext(c), c.req.param('projectId'), revisionOf(await readJson(c)))));
  app.post('/:projectId/brief/discard', async c => {
    await briefs.discard(getAuthContext(c), c.req.param('projectId'));
    return c.json({ ok: true });
  });
  app.post('/:projectId/brief/inputs/:inputId/check', async c =>
    c.json(await briefs.analyze(getAuthContext(c), c.req.param('projectId'), c.req.param('inputId'), revisionOf(await readJson(c))), 202));
  app.post('/:projectId/brief/checks/:id/cancel', async c =>
    c.json(await briefs.cancelAnalysis(getAuthContext(c), c.req.param('projectId'), c.req.param('id'))));
  app.get('/:projectId/brief/checks/:id/images/:name', async c => {
    const image = await briefs.image(getAuthContext(c), c.req.param('projectId'), c.req.param('id'), c.req.param('name'));
    return c.body(new Uint8Array(image.bytes), 200, {
      'Content-Type': image.mimeType, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'",
    });
  });
  return app;
}

/** Unfinished requests, so the person can continue one in any browser. */
export function createOpenBriefRoutes(briefs: BriefService): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>();
  app.use('/*', browserOnly);
  app.get('/templates', async c => c.json({ templates: await briefs.templates() }));
  app.get('/', async c => c.json({ briefs: await briefs.open(getAuthContext(c)) }));
  return app;
}

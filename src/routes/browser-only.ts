import type { Context, MiddlewareHandler } from 'hono';
import { getAuthContext, type AuthEnv } from '../auth/middleware.ts';
import type { AuthContext } from '../contracts/auth.ts';
import { CloudError } from '../contracts/errors.ts';

/** For actions that belong to the person at the screen. Refuses every token and any write that is not from a page. */
export function assertFromBrowser(c: Context, auth: Pick<AuthContext, 'entry'>): void {
  // The identity check already refuses foreign origins. A write must also prove it comes from a page.
  if (auth.entry !== 'web' || c.req.header('authorization') !== undefined || (c.req.method !== 'GET' && !c.req.header('origin'))) {
    throw new CloudError('FORBIDDEN', 'Use Motion Studio in your browser.', { status: 403, applied: false });
  }
}

export const browserOnly: MiddlewareHandler<AuthEnv> = async (c, next) => {
  assertFromBrowser(c, getAuthContext(c));
  c.header('Cache-Control', 'no-store');
  await next();
};

export async function readJson(c: Context): Promise<unknown> {
  if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) {
    throw new CloudError('INVALID_ARGUMENT', 'Send JSON.', { status: 415, applied: false });
  }
  try {
    return await c.req.json();
  } catch {
    throw new CloudError('INVALID_ARGUMENT', 'Invalid JSON body.', { status: 400, applied: false });
  }
}

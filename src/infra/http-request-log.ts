import { matchedRoutes } from 'hono/route';
import type { Context } from 'hono';
import type { AuthMethod } from '../contracts/auth.ts';
import { isSpaRoutePath, SPA_ROUTE_PREFIXES } from '../../shared/spa-routes.ts';
import { RouteLogPath } from './logger.ts';

function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + '/');
}

// This routing vocabulary is independent of the installed Hono router.
function routeNamespace(path: string) {
  if (under(path, '/mcp')) return 'mcp';
  if (under(path, '/oauth') || path.startsWith('/.well-known/oauth-')) return 'oauth';
  if (under(path, '/auth')) return 'auth';
  if (under(path, '/api') || under(path, '/motion-api')) return 'motion_api';
  if (isSpaRoutePath(path) || under(path, '/connect') || under(path, '/games') ||
      path === '/index.html' || path === '/install.md' || path === '/__hyperframes_config') return 'motion_web';
  if (['/favicon.svg', '/preview-browser-export.js', '/manifest.json'].includes(path) ||
      ['/assets', '/editor-assets', '/guide-assets', '/design-system', '/web', '/mcp-ui', '/icons'].some(p => under(path, p))) return 'assets';
  return 'other_unmatched';
}

// ALL also describes Hono middleware. Explicit all-method endpoints are
// allowlisted so a matching auth middleware alone cannot imply a route match.
const ALL_ENDPOINTS = new Set([
  '/mcp',
  ...['design', 'games', 'scenarios', 'brand-kits', 'transcripts', 'review-comments',
    'projects/:id/transcripts', 'projects/:id/review-comments'].flatMap(name => [
    '/motion-api/' + name, '/motion-api/' + name + '/*',
  ]),
]);

// Versioned, independent expectations for critical public entry points.
// Unlisted paths deliberately have no expected route ID.
const EXPECTED_ROUTES: readonly [string, string, RegExp][] = [
  ['*', '/mcp', /^\/mcp$/],
  ['GET', '/auth/me', /^\/auth\/me$/],
  ['GET', '/auth/login', /^\/auth\/login$/],
  ['GET', '/auth/callback', /^\/auth\/callback$/],
  ['POST', '/oauth/token', /^\/oauth\/token$/],
  ['POST', '/motion-api/phase1/call', /^\/motion-api\/phase1\/call$/],
  ['GET', '/api/projects/:id/file-source', /^\/api\/projects\/[^/]+\/file-source$/],
  ['GET', '/api/projects/:id/files/*', /^\/api\/projects\/[^/]+\/files\/.+$/],
  ['POST', '/api/projects/:id/text-edits', /^\/api\/projects\/[^/]+\/text-edits$/],
  ['POST', '/api/projects/:id/text-edits/batch', /^\/api\/projects\/[^/]+\/text-edits\/batch$/],
];

function requestAuthKind(method?: AuthMethod): 'session_cookie' | 'oauth' | 'pat' | 'none' {
  switch (method) {
    case 'session_cookie': return 'session_cookie';
    case 'oauth_bearer':
    case 'oidc_jwt': return 'oauth';
    case 'pat': return 'pat';
    default: return 'none';
  }
}

export function requestLogFields(c: Context, authMethod?: AuthMethod) {
  const { path, method } = c.req;
  const namespace = routeNamespace(path);
  // Match registration even if auth or another middleware short-circuited.
  // Never log c.req.path, query strings, or parameter values.
  const routes = matchedRoutes(c);
  let template = routes.find(route =>
    route.path.startsWith('/') && route.path !== '/*' &&
    (route.method !== 'ALL' || ALL_ENDPOINTS.has(route.path)),
  )?.path ?? null;
  let routeId = template ?? 'unmatched';
  const terminal = routes[c.req.routeIndex];
  if (!template && terminal?.method === 'GET' && ['*', '/*'].includes(terminal.path) &&
      c.res.status >= 200 && c.res.status < 400) {
    // A successful terminal Studio fallback served a document or an existing
    // static file. The same wildcard returns 404 for unknown paths.
    template = terminal.path;
    const document = isSpaRoutePath(path) || path === '/index.html';
    routeId = document ? 'shell.document' : 'shell.asset';
  }
  const expected = EXPECTED_ROUTES.find(([verb, , pattern]) =>
    (verb === '*' || verb === method || (verb === 'GET' && method === 'HEAD')) && pattern.test(path),
  )?.[1] ?? ((method === 'GET' || method === 'HEAD') && SPA_ROUTE_PREFIXES.some(p => p === path) ? 'shell.document' : null);
  const protocolIntent = namespace === 'mcp' ? 'mcp'
    : namespace === 'motion_api' ? 'api'
    : namespace === 'motion_web' || namespace === 'assets' || routeId === 'shell.asset' ? 'web'
    : namespace === 'auth' || namespace === 'oauth' ? namespace : 'unknown';
  const authKind = requestAuthKind(authMethod);
  return {
    schema_version: 1,
    event: 'http_request_completed',
    method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method) ? method : 'other',
    path: new RouteLogPath(template),
    route_id: routeId,
    route_template: template,
    route_namespace: namespace,
    route_matched: template !== null,
    expected_route_id: expected,
    // A missing supported verified credential is not proof of anonymous access.
    auth_kind: authKind,
    auth_state: authKind === 'none' ? 'unknown' : 'authenticated',
    protocol_intent: protocolIntent,
    identity_coverage: 'not_collected',
    status: c.res.status,
  };
}

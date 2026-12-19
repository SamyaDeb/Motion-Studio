import type { Context, MiddlewareHandler } from 'hono';
import {
  CUTOVER_GENERATION_HEADER,
  CUTOVER_PHASE_HEADER,
  MAINTENANCE_MIGRATION_CODE,
  type AppGeneration,
  type CutoverStatusPayload,
} from '../../shared/cutover-status.ts';
import type { AppConfig } from './config.ts';

export const CUTOVER_NO_STORE = 'no-store, no-cache, must-revalidate';

export function buildCutoverStatus(
  config: Pick<
    AppConfig,
    | 'APP_PUBLIC_ORIGIN'
    | 'CUTOVER_PHASE'
    | 'CUTOVER_SCHEDULED_START_AT'
    | 'CUTOVER_ESTIMATED_DURATION_MINUTES'
    | 'CUTOVER_MESSAGE'
    | 'CUTOVER_TARGET_URL'
    | 'CUTOVER_RELOAD_JITTER_MAX_SEC'
  >,
  generation: AppGeneration = 'openmotion',
): CutoverStatusPayload {
  return {
    phase: config.CUTOVER_PHASE,
    generation,
    scheduledStartAt: config.CUTOVER_SCHEDULED_START_AT ?? null,
    estimatedDurationMinutes: config.CUTOVER_ESTIMATED_DURATION_MINUTES,
    message: config.CUTOVER_MESSAGE ?? null,
    targetUrl: config.CUTOVER_TARGET_URL ?? config.APP_PUBLIC_ORIGIN,
    reloadJitterMaxSec: config.CUTOVER_RELOAD_JITTER_MAX_SEC,
  };
}

export function respondCutoverStatus(c: Context, status: CutoverStatusPayload): Response {
  c.header('Cache-Control', CUTOVER_NO_STORE);
  c.header(CUTOVER_PHASE_HEADER, status.phase);
  c.header(CUTOVER_GENERATION_HEADER, status.generation);
  return c.json(status, 200);
}

function isMcpPath(pathname: string): boolean {
  return pathname === '/mcp' || pathname.startsWith('/mcp/');
}

function isReadOnlyMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS';
}

/**
 * Lightweight entry-level write pause switch active only when `CUTOVER_PHASE=migrating`.
 *
 * - Normal operation (`phase !== 'migrating'`): immediate pass-through, zero overhead.
 * - Migration window (`phase === 'migrating'`):
 *   - Health probes and `/api/cutover-status` stay open so ops & clients can track completion.
 *   - All `/mcp` traffic (POST JSON-RPC, GET SSE stream, DELETE) is rejected with HTTP 503 + JSON-RPC error
 *     so external Streamable HTTP MCP agents cannot write to the legacy database during data sync.
 *   - All mutating HTTP methods (POST / PUT / PATCH / DELETE) are rejected with HTTP 503
 *     `MAINTENANCE_MIGRATION` before hitting business logic or PostgreSQL.
 */
export function createCutoverWritePauseMiddleware(
  getStatus: () => CutoverStatusPayload,
): MiddlewareHandler {
  return async (c, next) => {
    const status = getStatus();
    if (status.phase !== 'migrating') {
      await next();
      return;
    }

    const pathname = new URL(c.req.url).pathname;
    if (
      pathname.startsWith('/api/health') ||
      pathname === '/motion-api/health' ||
      pathname === '/api/cutover-status' ||
      pathname === '/motion-api/cutover-status'
    ) {
      await next();
      return;
    }

    const mcp = isMcpPath(pathname);
    if (!mcp && isReadOnlyMethod(c.req.method)) {
      await next();
      return;
    }

    const retryAfterSec = Math.max(60, status.estimatedDurationMinutes * 60);
    const defaultMessage = `OpenDesign Studio is currently upgrading and migrating data (estimated ${status.estimatedDurationMinutes} minutes). Please retry shortly.`;
    const message = status.message ?? defaultMessage;

    c.header('Cache-Control', CUTOVER_NO_STORE);
    c.header('Retry-After', String(retryAfterSec));
    c.header(CUTOVER_PHASE_HEADER, status.phase);
    c.header(CUTOVER_GENERATION_HEADER, status.generation);

    if (mcp) {
      return c.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32000,
            message,
            data: {
              code: MAINTENANCE_MIGRATION_CODE,
              phase: status.phase,
              retryable: true,
              estimatedDurationMinutes: status.estimatedDurationMinutes,
            },
          },
        },
        503,
      );
    }

    return c.json(
      {
        code: MAINTENANCE_MIGRATION_CODE,
        error: message,
        applied: false,
        retryable: true,
        phase: status.phase,
        estimatedDurationMinutes: status.estimatedDurationMinutes,
      },
      503,
    );
  };
}

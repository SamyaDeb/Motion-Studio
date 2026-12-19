import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { CloudError, isCloudError } from '../contracts/errors.ts';
import type { Logger } from '../infra/logger.ts';
import type { GameCatalogService } from '../services/game-catalog-service.ts';

export interface GameCatalogRoutesDeps {
  gameCatalog: GameCatalogService;
  logger?: Logger;
  isIsolatedGamePlayRequest?: (request: Request) => boolean;
}

const CATALOG_LIST_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';
const COVER_CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=604800';
const KIT_FILE_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';

function matchesIfNoneMatch(headerValue: string | null | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;
  const normalizedTarget = etag.replace(/^W\//i, '');
  return trimmed.split(',').some((candidate) => {
    const token = candidate.trim();
    return token === etag || token.replace(/^W\//i, '') === normalizedTarget;
  });
}

function buildPublicJsonResponse(
  payload: unknown,
  ifNoneMatch?: string | null,
  headOnly = false,
): Response {
  const body = JSON.stringify(payload);
  const etag = `"sha256:${createHash('sha256').update(body, 'utf8').digest('hex')}"`;
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': CATALOG_LIST_CACHE_CONTROL,
        Vary: 'Origin',
      },
    });
  }
  return new Response(headOnly ? null : body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      ETag: etag,
      'Cache-Control': CATALOG_LIST_CACHE_CONTROL,
      Vary: 'Origin',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function parseOptionalInt(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new CloudError('INVALID_ARGUMENT', `Query parameter '${name}' must be a non-negative integer`, {
      status: 400,
      applied: false,
    });
  }
  return parsed;
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined || raw === '') return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === '1' || lower === 'true' || lower === 'yes') return true;
  if (lower === '0' || lower === 'false' || lower === 'no') return false;
  return undefined;
}

function extractKitSubpath(requestUrl: string, kitId: string): string {
  const pathname = new URL(requestUrl).pathname;
  const marker = `/kits/${encodeURIComponent(kitId)}/`;
  const rawMarker = `/kits/${kitId}/`;
  const idx = pathname.indexOf(marker) >= 0 ? pathname.indexOf(marker) + marker.length : pathname.indexOf(rawMarker) >= 0 ? pathname.indexOf(rawMarker) + rawMarker.length : -1;
  if (idx < 0 || idx >= pathname.length) {
    throw new CloudError('INVALID_PATH', 'Missing kit file path', { status: 400, applied: false });
  }
  const tail = pathname.slice(idx);
  const parts = tail.split('/');
  const decoded: string[] = [];
  for (const part of parts) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      throw new CloudError('INVALID_PATH', 'Malformed percent-encoding in kit file path', {
        status: 400,
        applied: false,
      });
    }
    if (!segment || segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\')) {
      throw new CloudError('INVALID_PATH', 'Kit file path contains invalid segments or traversal', {
        status: 400,
        applied: false,
      });
    }
    decoded.push(segment);
  }
  return decoded.join('/');
}

function extractPlaySubpath(requestUrl: string): string {
  const pathname = new URL(requestUrl).pathname;
  const match = /\/games\/[^/]+\/play(?:\/(.*))?$/.exec(pathname);
  const rawTail = (match?.[1] ?? '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!rawTail) return 'index.html';
  const parts = rawTail.split('/');
  const decoded: string[] = [];
  for (const part of parts) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      throw new CloudError('INVALID_PATH', 'Malformed percent-encoding in game play path', {
        status: 400,
        applied: false,
      });
    }
    if (!segment || segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\')) {
      throw new CloudError('INVALID_PATH', 'Game play path contains invalid segments or traversal', {
        status: 400,
        applied: false,
      });
    }
    decoded.push(segment);
  }
  return decoded.join('/');
}

/**
 * Guest-accessible, read-only public Game Catalog sub-router (mounted at both `/api/games` and `/motion-api/games`).
 * Zero authentication required for browsing, filtering, cover images, and official kit downloads.
 */
export function createGameCatalogRoutes(deps: GameCatalogRoutesDeps): Hono {
  const app = new Hono();
  const { gameCatalog, logger, isIsolatedGamePlayRequest } = deps;

  app.onError((error, c) => {
    if (isCloudError(error)) {
      return c.json(error.toJSON(), error.status as ContentfulStatusCode);
    }
    logger?.error('Unhandled game catalog route error', { error, path: c.req.path });
    return c.json({ code: 'INTERNAL_ERROR', error: 'Internal server error' }, 500);
  });

  const handleList = async (c: {
    req: {
      method: string;
      query: (key: string) => string | undefined;
      header: (key: string) => string | undefined;
    };
  }) => {
    const q = c.req.query('q') ?? c.req.query('query') ?? undefined;
    const category = c.req.query('category');
    const sort = c.req.query('sort');
    const locale = c.req.query('locale');
    const genre = c.req.query('genre') || undefined;
    const style = c.req.query('style') || undefined;
    const setting = c.req.query('setting') || undefined;
    const orientation = c.req.query('orientation') || undefined;
    const tag = c.req.query('tag') || undefined;
    const topEarning = parseOptionalBool(c.req.query('topEarning'));
    const offset = parseOptionalInt(c.req.query('offset'), 'offset');
    const limit = parseOptionalInt(c.req.query('limit'), 'limit');

    if (category !== undefined || sort !== undefined || locale !== undefined) {
      const page = await gameCatalog.listGalleryPage({
        category,
        tag,
        query: q,
        sort,
        locale,
        offset,
        limit,
      });
      return buildPublicJsonResponse(page, c.req.header('if-none-match'), c.req.method === 'HEAD');
    }

    const payload = await gameCatalog.listTemplates({
      q,
      genre,
      style,
      setting,
      orientation,
      tag,
      topEarning,
      offset,
      limit,
    });
    return buildPublicJsonResponse(payload, c.req.header('if-none-match'), c.req.method === 'HEAD');
  };

  // 1. Public catalog list (`GET /motion-api/games`, `GET /motion-api/games/catalog`, and `/api/games*`)
  app.get('/', handleList);
  app.get('/catalog', handleList);

  // 2. Official 4 kits listing & read-only file download (registered BEFORE `/:id` so `kits` never shadows)
  app.get('/kits', async (c) => {
    const kits = await gameCatalog.listKits();
    return buildPublicJsonResponse(
      { schemaVersion: 1, total: kits.length, kits },
      c.req.header('if-none-match'),
      c.req.method === 'HEAD',
    );
  });

  app.get('/kits/:kitId', async (c) => {
    const kit = await gameCatalog.getKit(c.req.param('kitId'));
    return buildPublicJsonResponse({ kit, ...kit }, c.req.header('if-none-match'), c.req.method === 'HEAD');
  });

  app.get('/kits/:kitId/*', async (c) => {
    const kitId = c.req.param('kitId') ?? '';
    const relativePath = extractKitSubpath(c.req.url, kitId);
    const file = await gameCatalog.readKitFile(kitId, relativePath);
    if (matchesIfNoneMatch(c.req.header('if-none-match'), file.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: file.etag,
          'Cache-Control': KIT_FILE_CACHE_CONTROL,
          Vary: 'Origin',
        },
      });
    }
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(file.bytes), {
      status: 200,
      headers: {
        'Content-Type': file.mimeType,
        'Content-Length': String(file.sizeBytes),
        ETag: file.etag,
        'Cache-Control': KIT_FILE_CACHE_CONTROL,
        Vary: 'Origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // 3. Public official template cover image (+ backwards-compatible `/play/cover.webp` alias)
  const handleCover = async (c: {
    req: {
      method: string;
      param: (key: string) => string;
      header: (key: string) => string | undefined;
    };
  }) => {
    const cover = await gameCatalog.readCover(c.req.param('id'));
    if (matchesIfNoneMatch(c.req.header('if-none-match'), cover.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: cover.etag,
          'Cache-Control': COVER_CACHE_CONTROL,
          Vary: 'Origin',
        },
      });
    }
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(cover.bytes), {
      status: 200,
      headers: {
        'Content-Type': cover.mimeType,
        'Content-Length': String(cover.sizeBytes),
        ETag: cover.etag,
        'Cache-Control': COVER_CACHE_CONTROL,
        Vary: 'Origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };

  app.get('/:id/cover', handleCover);

  // 3b. Official template source ZIP download (version-pinned `/:id/bundles/:sha256.zip` + revalidating `/:id/bundle.zip`)
  const sendBundleResponse = (
    c: {
      req: {
        method: string;
        header: (key: string) => string | undefined;
      };
    },
    id: string,
    bundle: {
      bytes: Buffer;
      mimeType: string;
      etag: string;
      sizeBytes: number;
      cacheControl: string;
    },
  ) => {
    if (matchesIfNoneMatch(c.req.header('if-none-match'), bundle.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: bundle.etag,
          'Cache-Control': bundle.cacheControl,
          Vary: 'Origin',
        },
      });
    }
    const safeFilename = id.replace(/[^a-zA-Z0-9._-]/g, '_') + '.zip';
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(bundle.bytes), {
      status: 200,
      headers: {
        'Content-Type': bundle.mimeType,
        'Content-Length': String(bundle.sizeBytes),
        'Content-Disposition': `attachment; filename="${safeFilename}"`,
        ETag: bundle.etag,
        'Cache-Control': bundle.cacheControl,
        Vary: 'Origin',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  };

  app.get('/:id/bundles/:bundleFile', async (c) => {
    const id = c.req.param('id') ?? '';
    const bundleFile = c.req.param('bundleFile') ?? '';
    const match = /^([a-f0-9]{64})\.zip$/.exec(bundleFile);
    if (!match) {
      throw new CloudError('NOT_FOUND', `Game bundle '${id}/${bundleFile}' not found`, { status: 404, applied: false });
    }
    const bundle = await gameCatalog.readBundleZip(id, match[1]);
    return sendBundleResponse(c, id, bundle);
  });

  app.get('/:id/bundle.zip', async (c) => {
    const id = c.req.param('id') ?? '';
    const bundle = await gameCatalog.readBundleZip(id);
    return sendBundleResponse(c, id, bundle);
  });

  // 3c. Dynamic cookieless game play assets (strictly requires isolated play/preview origin;
  //     retains backwards-compatible `/play/cover.webp` alias on main origin for static catalog mode).
  const handlePlay = async (c: {
    req: {
      raw: Request;
      url: string;
      method: string;
      param: (key: string) => string;
      header: (key: string) => string | undefined;
    };
  }) => {
    const id = c.req.param('id') ?? '';
    const relativePath = extractPlaySubpath(c.req.url);
    const isolated = isIsolatedGamePlayRequest?.(c.req.raw) ?? false;
    if (!isolated) {
      if (!gameCatalog.isPrismBacked && relativePath === 'cover.webp') {
        return handleCover(c);
      }
      throw new CloudError(
        'FORBIDDEN',
        'Game template HTML/assets must be requested from the isolated cookieless play origin.',
        { status: 403, applied: false },
      );
    }
    const file = await gameCatalog.readPlayFile(id, relativePath);
    if (matchesIfNoneMatch(c.req.header('if-none-match'), file.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: file.etag,
          'Cache-Control': file.cacheControl,
          Vary: 'Origin',
        },
      });
    }
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(file.bytes), {
      status: 200,
      headers: {
        'Content-Type': file.mimeType,
        'Content-Length': String(file.sizeBytes),
        ETag: file.etag,
        'Cache-Control': file.cacheControl,
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
  };

  app.get('/:id/play', handlePlay);
  app.get('/:id/play/*', handlePlay);

  // 4. Public official template detail (rejects the 3 withdrawn IDs with 404)
  app.get('/:id', async (c) => {
    const game = await gameCatalog.getTemplate(c.req.param('id'));
    return buildPublicJsonResponse(
      {
        game,
        ...game,
        playOrigin: gameCatalog.playOrigin,
      },
      c.req.header('if-none-match'),
      c.req.method === 'HEAD',
    );
  });

  return app;
}

/**
 * Isolated-host-only legacy static play route (`/games/:id/*`), matching the
 * `${GAME_PLAY_PUBLIC_ORIGIN}/games/<id>/index.html` URL contract used by
 * Studio's bundled fallback and the packaged catalog. On the main app origin
 * this router falls through immediately without serving executable game HTML.
 */
export function createIsolatedLegacyGamePlayRoutes(deps: GameCatalogRoutesDeps): Hono {
  const app = new Hono();
  const { gameCatalog, logger, isIsolatedGamePlayRequest } = deps;

  app.onError((error, c) => {
    if (isCloudError(error)) {
      return c.json(error.toJSON(), error.status as ContentfulStatusCode);
    }
    logger?.error('Unhandled isolated legacy game play route error', { error, path: c.req.path });
    return c.json({ code: 'INTERNAL_ERROR', error: 'Internal server error' }, 500);
  });

  const handleLegacyPlay = async (
    c: {
      req: {
        raw: Request;
        url: string;
        method: string;
        param: (key: string) => string;
        header: (key: string) => string | undefined;
      };
    },
    next: () => Promise<void>,
  ) => {
    if (!isIsolatedGamePlayRequest?.(c.req.raw)) {
      await next();
      return;
    }
    const id = c.req.param('id') ?? '';
    const pathname = new URL(c.req.url).pathname;
    const match = /^\/games\/[^/]+(?:\/(.*))?$/.exec(pathname);
    const relativePath = match?.[1] ? decodeURIComponent(match[1]) : 'index.html';
    const file = await gameCatalog.readPlayFile(id, relativePath);
    if (matchesIfNoneMatch(c.req.header('if-none-match'), file.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: file.etag,
          'Cache-Control': file.cacheControl,
          Vary: 'Origin',
        },
      });
    }
    return new Response(c.req.method === 'HEAD' ? null : new Uint8Array(file.bytes), {
      status: 200,
      headers: {
        'Content-Type': file.mimeType,
        'Content-Length': String(file.sizeBytes),
        ETag: file.etag,
        'Cache-Control': file.cacheControl,
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
  };

  app.get('/:id', handleLegacyPlay);
  app.get('/:id/*', handleLegacyPlay);

  return app;
}

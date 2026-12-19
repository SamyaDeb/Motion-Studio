import {
  FREE_GAME_ASSET_2D_PROVIDERS,
  FREE_GAME_ASSET_3D_PROVIDERS,
  FREE_GAME_ASSET_ALL_PROVIDERS,
  GAME_ASSET_SEARCH_CURSOR_MAX_LENGTH,
  GAME_ASSET_SEARCH_MAX_QUERY_LENGTH,
  type CatalogModel,
  type FreeGameAssetProvider,
  type GameAssetDimension,
  type GameAssetKind,
} from '../../shared/model-catalog.ts';
import { CloudError } from '../contracts/errors.ts';

const UPSTREAM_CATALOG_API = 'https://3d.shep.bot/v1';
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_LIMIT = 48;
const DEFAULT_LIMIT = 24;
const MAX_OFFSET = 1000;

const POLYHAVEN_ID_RE = /^polyhaven:[a-z0-9][a-z0-9_-]{0,100}$/i;
const DIRECT_GLB_ID_RE = /^(polyfork|threedassets|grab3d|blenderkit):([a-z0-9][a-z0-9_-]{0,180})$/;
const OGA_ID_RE = /^opengameart:[a-z0-9][a-z0-9_-]{0,150}$/;
const KENNEY_NATIVE_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const ITCHIO_NATIVE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}\/[a-z0-9][a-z0-9-]*$/;
const GRAB3D_PAGE_RE = /^https:\/\/grab3d\.com\/models\/[a-z0-9_-]+\/[a-z0-9][a-z0-9_-]{0,180}\/$/;

/**
 * Strict HTTPS domain allowlist per provider for free 2D/3D game assets.
 * Every returned `sourceUrl`, `thumbnailUrl`, `downloadUrl`, and `licenseUrl`
 * is verified against this allowlist; zero cloud bandwidth proxying is performed.
 */
export const FREE_ASSET_PROVIDER_HOST_ALLOWLIST: Readonly<
  Record<FreeGameAssetProvider, { pageHosts: readonly string[]; imageHosts: readonly string[]; downloadHosts?: readonly string[] }>
> = {
  polyhaven: {
    pageHosts: ['polyhaven.com'],
    imageHosts: ['cdn.polyhaven.com'],
    downloadHosts: ['dl.polyhaven.org'],
  },
  polyfork: {
    pageHosts: ['polyfork.dev'],
    imageHosts: ['polyfork.dev'],
  },
  threedassets: {
    pageHosts: ['3dassets.dev'],
    imageHosts: ['cdn.3dassets.dev'],
  },
  grab3d: {
    pageHosts: ['grab3d.com'],
    imageHosts: ['grab3d.com'],
  },
  blenderkit: {
    // BlenderKit asset pages now live on www.blendkit.com (www.blenderkit.com answers 301 there),
    // and the upstream catalog returns that host; thumbnails stay on public.blenderkit.com.
    pageHosts: ['www.blendkit.com'],
    imageHosts: ['public.blenderkit.com'],
  },
  gazebofuel: {
    pageHosts: ['app.gazebosim.org'],
    imageHosts: ['fuel.gazebosim.org'],
  },
  wikimediacommons: {
    pageHosts: ['commons.wikimedia.org'],
    imageHosts: ['thumb.wikimedia.org'],
  },
  opengameart: {
    pageHosts: ['opengameart.org'],
    imageHosts: ['opengameart.org'],
    downloadHosts: ['opengameart.org'],
  },
  kenney: {
    pageHosts: ['kenney.nl'],
    imageHosts: ['kenney.nl'],
  },
  itchio: {
    pageHosts: ['*.itch.io'],
    imageHosts: ['img.itch.zone'],
  },
};

const LICENSE_URL_HOSTS = new Set([
  'creativecommons.org',
  'www.gnu.org',
  'opengameart.org',
  'opensource.org',
  'spdx.org',
  'polyhaven.com',
  'kenney.nl',
]);

const MODEL_HOSTS = new Map<string, readonly [string, string]>([
  ['polyhaven', ['polyhaven.com', 'cdn.polyhaven.com']],
  ['gazebofuel', ['app.gazebosim.org', 'fuel.gazebosim.org']],
  ['wikimediacommons', ['commons.wikimedia.org', 'thumb.wikimedia.org']],
  ['opengameart', ['opengameart.org', 'opengameart.org']],
]);

export function validateAllowlistedHttpsUrl(input: unknown, allowedHosts: ReadonlySet<string>): string | undefined {
  if (typeof input !== 'string' || input.length === 0 || input.length > 2048) return undefined;
  try {
    const parsed = new URL(input);
    if (
      parsed.protocol !== 'https:' ||
      parsed.port !== '' ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    if (!allowedHosts.has(host)) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

export function validateFreeAssetListingLinks(
  row: { id?: unknown; provider?: unknown; url?: unknown; thumbnailUrl?: unknown },
  kind: GameAssetKind,
): { sourceUrl: string; thumbnailUrl: string } | null {
  if (typeof row.id !== 'string' || typeof row.provider !== 'string') return null;

  if (kind === 'model' && DIRECT_GLB_ID_RE.test(row.id)) {
    const match = DIRECT_GLB_ID_RE.exec(row.id);
    if (!match) return null;
    const [, provider, slug] = match;
    if (row.provider !== provider) return null;
    let expectedPage: string;
    let imageHost: string;
    if (provider === 'blenderkit') {
      expectedPage = `https://www.blendkit.com/asset-gallery-detail/${slug}/`;
      imageHost = 'public.blenderkit.com';
    } else if (provider === 'polyfork') {
      expectedPage = `https://polyfork.dev/asset/${slug}`;
      imageHost = 'polyfork.dev';
    } else if (provider === 'threedassets') {
      expectedPage = `https://3dassets.dev/assets/${slug}`;
      imageHost = 'cdn.3dassets.dev';
    } else {
      const candidate = validateAllowlistedHttpsUrl(row.url, new Set(['grab3d.com']));
      if (!candidate || !GRAB3D_PAGE_RE.test(candidate) || !candidate.endsWith(`/${slug}/`)) return null;
      expectedPage = candidate;
      imageHost = 'grab3d.com';
    }
    if (row.url !== expectedPage) return null;
    const thumb = validateAllowlistedHttpsUrl(row.thumbnailUrl, new Set([imageHost]));
    return thumb ? { sourceUrl: expectedPage, thumbnailUrl: thumb } : null;
  }

  if (kind === 'model') {
    const hosts = MODEL_HOSTS.get(row.provider);
    if (!hosts || !row.id.startsWith(`${row.provider}:`)) return null;
    if (row.provider === 'polyhaven') {
      if (!POLYHAVEN_ID_RE.test(row.id)) return null;
      const expected = `https://polyhaven.com/a/${row.id.slice('polyhaven:'.length)}`;
      if (row.url !== expected) return null;
    }
    const sourceUrl = validateAllowlistedHttpsUrl(row.url, new Set([hosts[0]]));
    const thumbnailUrl = validateAllowlistedHttpsUrl(row.thumbnailUrl, new Set([hosts[1]]));
    return sourceUrl && thumbnailUrl ? { sourceUrl, thumbnailUrl } : null;
  }

  // 2D sprites & UI packs (opengameart, kenney, itchio)
  const sepIndex = row.id.indexOf(':');
  if (sepIndex <= 0) return null;
  const provider = row.id.slice(0, sepIndex);
  const nativeId = row.id.slice(sepIndex + 1);
  if (provider !== row.provider || row.id !== `${provider}:${nativeId}`) return null;

  let expectedPage: string;
  let imageHosts: Set<string>;
  if (provider === 'opengameart' && OGA_ID_RE.test(row.id)) {
    expectedPage = `https://opengameart.org/content/${nativeId}`;
    imageHosts = new Set(['opengameart.org']);
  } else if (provider === 'kenney' && KENNEY_NATIVE_ID_RE.test(nativeId)) {
    expectedPage = `https://kenney.nl/assets/${nativeId}`;
    imageHosts = new Set(['kenney.nl']);
  } else if (provider === 'itchio' && ITCHIO_NATIVE_ID_RE.test(nativeId)) {
    const [creator, slug] = nativeId.split('/');
    expectedPage = `https://${creator}.itch.io/${slug}`;
    imageHosts = new Set(['img.itch.zone']);
  } else {
    return null;
  }

  if (row.url !== expectedPage) return null;
  const thumbnailUrl = validateAllowlistedHttpsUrl(row.thumbnailUrl, imageHosts);
  return thumbnailUrl ? { sourceUrl: expectedPage, thumbnailUrl } : null;
}

interface StatelessSearchCursor {
  v: 1;
  d: GameAssetDimension;
  q: string;
  k?: GameAssetKind;
  p?: FreeGameAssetProvider;
  o: number;
}

export function encodeAssetSearchCursor(state: StatelessSearchCursor): string {
  return Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
}

export function decodeAssetSearchCursor(raw: string): StatelessSearchCursor {
  if (!raw || raw.length > GAME_ASSET_SEARCH_CURSOR_MAX_LENGTH) {
    throw new CloudError('INVALID_ARGUMENT', 'Invalid asset search cursor', { status: 400, applied: false });
  }
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<StatelessSearchCursor>;
    if (
      parsed.v !== 1 ||
      (parsed.d !== '2d' && parsed.d !== '3d') ||
      typeof parsed.q !== 'string' ||
      parsed.q.length > GAME_ASSET_SEARCH_MAX_QUERY_LENGTH ||
      typeof parsed.o !== 'number' ||
      !Number.isSafeInteger(parsed.o) ||
      parsed.o < 0 ||
      parsed.o > MAX_OFFSET
    ) {
      throw new Error('Malformed cursor payload');
    }
    if (parsed.k !== undefined && !['model', 'sprite', 'ui'].includes(parsed.k)) {
      throw new Error('Invalid cursor kind');
    }
    if (parsed.p !== undefined && !(FREE_GAME_ASSET_ALL_PROVIDERS as readonly string[]).includes(parsed.p)) {
      throw new Error('Invalid cursor provider');
    }
    return {
      v: 1,
      d: parsed.d,
      q: parsed.q,
      ...(parsed.k ? { k: parsed.k } : {}),
      ...(parsed.p ? { p: parsed.p } : {}),
      o: parsed.o,
    };
  } catch {
    throw new CloudError('INVALID_ARGUMENT', 'Invalid or malformed pagination cursor', {
      status: 400,
      applied: false,
    });
  }
}

export interface SearchFreeGameAssetsInput {
  dimension?: unknown;
  query?: unknown;
  kind?: unknown;
  provider?: unknown;
  limit?: unknown;
  offset?: unknown;
  cursor?: unknown;
}

export interface SearchFreeGameAssetsResult {
  dimension: GameAssetDimension;
  query: string;
  kind: GameAssetKind;
  providers: readonly FreeGameAssetProvider[];
  offset: number;
  limit: number;
  totalReturned: number;
  items: CatalogModel[];
  nextCursor: string | null;
  downloadPolicy: string;
}

export interface GameAssetSearchServiceOptions {
  apiBaseUrl?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

function resolveKindForSearch(dimension: GameAssetDimension, query: string, explicitKind?: GameAssetKind): GameAssetKind {
  if (dimension === '3d') return 'model';
  if (explicitKind === 'sprite' || explicitKind === 'ui') return explicitKind;
  if (!query) return 'sprite';
  const ui = /\b(ui|hud|icons?|buttons?|cursors?|interfaces?|menus?)\b/i.test(query);
  const sprite = /\b(sprites?|tiles?(?:sets?)?|effects?|vfx|animations?|characters?)\b/i.test(query);
  if (ui && !sprite) return 'ui';
  return 'sprite';
}

async function readBoundedJson(url: string, fetcher: typeof fetch, timeoutMs: number): Promise<unknown> {
  const response = await fetcher(url, {
    headers: { accept: 'application/json', 'user-agent': 'openmotion-cloud-game-catalog' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new CloudError('SERVICE_UNAVAILABLE', `Free asset catalog search returned HTTP ${response.status}`, {
      status: 502,
      applied: false,
    });
  }
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_METADATA_BYTES) {
    throw new CloudError('SERVICE_UNAVAILABLE', 'Free asset catalog response exceeded size limit', {
      status: 502,
      applied: false,
    });
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_METADATA_BYTES) {
      throw new CloudError('SERVICE_UNAVAILABLE', 'Free asset catalog response exceeded size limit', {
        status: 502,
        applied: false,
      });
    }
    return JSON.parse(text);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_METADATA_BYTES) {
        throw new CloudError('SERVICE_UNAVAILABLE', 'Free asset catalog response exceeded size limit', {
          status: 502,
          applied: false,
        });
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * Stateless, read-only 2D/3D free asset library search across 10 open/free providers.
 * Validates every returned URL against a strict per-provider HTTPS domain allowlist
 * and returns direct publisher links + license metadata with zero cloud proxying.
 */
export class GameAssetSearchService {
  private readonly apiBaseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: GameAssetSearchServiceOptions = {}) {
    this.apiBaseUrl = (options.apiBaseUrl ?? UPSTREAM_CATALOG_API).replace(/\/+$/, '');
    this.fetcher = options.fetcher ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async search(input: SearchFreeGameAssetsInput = {}): Promise<SearchFreeGameAssetsResult> {
    let dimension: GameAssetDimension = '3d';
    if (input.dimension !== undefined && input.dimension !== null) {
      if (input.dimension !== '2d' && input.dimension !== '3d') {
        throw new CloudError('INVALID_ARGUMENT', 'dimension must be "2d" or "3d"', { status: 400, applied: false });
      }
      dimension = input.dimension;
    }

    let query = '';
    if (input.query !== undefined && input.query !== null) {
      if (typeof input.query !== 'string' || input.query.length > GAME_ASSET_SEARCH_MAX_QUERY_LENGTH) {
        throw new CloudError('INVALID_ARGUMENT', `query must be a string up to ${GAME_ASSET_SEARCH_MAX_QUERY_LENGTH} characters`, {
          status: 400,
          applied: false,
        });
      }
      query = input.query.trim();
    }

    let explicitKind: GameAssetKind | undefined;
    if (input.kind !== undefined && input.kind !== null) {
      if (input.kind !== 'model' && input.kind !== 'sprite' && input.kind !== 'ui') {
        throw new CloudError('INVALID_ARGUMENT', 'kind must be "model", "sprite", or "ui"', {
          status: 400,
          applied: false,
        });
      }
      explicitKind = input.kind;
    }

    const supportedProviders: readonly FreeGameAssetProvider[] =
      dimension === '3d' ? FREE_GAME_ASSET_3D_PROVIDERS : FREE_GAME_ASSET_2D_PROVIDERS;

    let providerFilter: FreeGameAssetProvider | undefined;
    if (input.provider !== undefined && input.provider !== null) {
      if (typeof input.provider !== 'string' || !(supportedProviders as readonly string[]).includes(input.provider)) {
        throw new CloudError(
          'INVALID_ARGUMENT',
          `Unsupported provider '${String(input.provider)}' for ${dimension}. Allowed: ${supportedProviders.join(', ')}`,
          { status: 400, applied: false },
        );
      }
      providerFilter = input.provider as FreeGameAssetProvider;
    }

    let limit = DEFAULT_LIMIT;
    if (input.limit !== undefined && input.limit !== null) {
      if (typeof input.limit !== 'number' || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > MAX_LIMIT) {
        throw new CloudError('INVALID_ARGUMENT', `limit must be an integer between 1 and ${MAX_LIMIT}`, {
          status: 400,
          applied: false,
        });
      }
      limit = input.limit;
    }

    let offset = 0;
    if (input.offset !== undefined && input.offset !== null) {
      if (typeof input.offset !== 'number' || !Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > MAX_OFFSET) {
        throw new CloudError('INVALID_ARGUMENT', `offset must be an integer between 0 and ${MAX_OFFSET}`, {
          status: 400,
          applied: false,
        });
      }
      offset = input.offset;
    }

    let kind = resolveKindForSearch(dimension, query, explicitKind);

    if (input.cursor !== undefined && input.cursor !== null) {
      if (typeof input.cursor !== 'string') {
        throw new CloudError('INVALID_ARGUMENT', 'cursor must be a string', { status: 400, applied: false });
      }
      const decoded = decodeAssetSearchCursor(input.cursor);
      if (input.dimension !== undefined && decoded.d !== dimension) {
        throw new CloudError('INVALID_ARGUMENT', 'cursor does not match requested dimension', {
          status: 400,
          applied: false,
        });
      }
      if (input.query !== undefined && decoded.q !== query) {
        throw new CloudError('INVALID_ARGUMENT', 'cursor does not match requested query', {
          status: 400,
          applied: false,
        });
      }
      if (providerFilter !== undefined && decoded.p !== providerFilter) {
        throw new CloudError('INVALID_ARGUMENT', 'cursor does not match requested provider', {
          status: 400,
          applied: false,
        });
      }
      dimension = decoded.d;
      query = decoded.q;
      kind = decoded.k ?? resolveKindForSearch(dimension, query, explicitKind);
      providerFilter = decoded.p;
      offset = decoded.o;
    }

    const activeProviders: readonly FreeGameAssetProvider[] = providerFilter
      ? [providerFilter]
      : dimension === '3d'
        ? FREE_GAME_ASSET_3D_PROVIDERS
        : FREE_GAME_ASSET_2D_PROVIDERS;

    const effectiveQuery = query || (dimension === '3d' ? 'character' : kind === 'ui' ? 'icons' : 'sprite');
    const params = new URLSearchParams({
      q: effectiveQuery,
      type: kind,
      free: 'true',
      limit: String(limit),
      offset: String(offset),
      providers: activeProviders.join(','),
    });
    if (kind === 'model') {
      params.set('downloadable', 'true');
    }

    const rawData = (await readBoundedJson(
      `${this.apiBaseUrl}/search?${params.toString()}`,
      this.fetcher,
      this.timeoutMs,
    )) as {
      results?: unknown[];
      providers?: Array<{ provider?: string; status?: string; count?: number; total?: number }>;
    };

    if (!rawData || !Array.isArray(rawData.results)) {
      throw new CloudError('SERVICE_UNAVAILABLE', 'Invalid free asset catalog search response', {
        status: 502,
        applied: false,
      });
    }

    const providerStatuses = Array.isArray(rawData.providers)
      ? rawData.providers.filter((p) => typeof p?.provider === 'string' && (activeProviders as readonly string[]).includes(p.provider))
      : [];
    if (providerStatuses.length > 0 && providerStatuses.every((p) => p.status === 'error')) {
      throw new CloudError('SERVICE_UNAVAILABLE', 'Free asset catalog providers are temporarily unavailable', {
        status: 502,
        applied: false,
      });
    }

    const items: CatalogModel[] = [];
    const seen = new Set<string>();
    const rawSlice = rawData.results.slice(0, limit);

    for (const entry of rawSlice) {
      if (!entry || typeof entry !== 'object') continue;
      const row = entry as Record<string, unknown>;
      const price = row.price as { free?: unknown } | undefined;
      if (
        row.type !== kind ||
        price?.free !== true ||
        typeof row.id !== 'string' ||
        row.id.length > 256 ||
        typeof row.title !== 'string' ||
        typeof row.provider !== 'string'
      ) {
        continue;
      }
      if (!(activeProviders as readonly string[]).includes(row.provider)) continue;
      if (seen.has(row.id)) continue;

      const links = validateFreeAssetListingLinks(row, kind);
      if (!links) continue;

      const formats = Array.isArray(row.formats)
        ? row.formats.filter((fmt): fmt is string => typeof fmt === 'string' && fmt.length <= 24)
        : [];
      const licenseObj = row.license as { name?: unknown; url?: unknown } | undefined;
      const license = typeof licenseObj?.name === 'string' ? licenseObj.name.slice(0, 120) : undefined;
      const licenseUrl = validateAllowlistedHttpsUrl(licenseObj?.url, LICENSE_URL_HOSTS);
      const allowlist = FREE_ASSET_PROVIDER_HOST_ALLOWLIST[row.provider as FreeGameAssetProvider];
      const downloadUrl = allowlist?.downloadHosts
        ? validateAllowlistedHttpsUrl(row.downloadUrl, new Set(allowlist.downloadHosts))
        : undefined;

      const downloadable =
        kind === 'model' &&
        row.downloadable === true &&
        ((row.provider === 'polyhaven' && POLYHAVEN_ID_RE.test(row.id) && formats.some((fmt) => fmt === 'gltf' || fmt === 'glb')) ||
          (DIRECT_GLB_ID_RE.test(row.id) && formats.includes('glb')));

      seen.add(row.id);
      items.push({
        id: row.id,
        title: row.title.slice(0, 200),
        provider: row.provider.slice(0, 80),
        kind,
        dimension,
        sourceUrl: links.sourceUrl,
        thumbnailUrl: links.thumbnailUrl,
        ...(downloadUrl ? { downloadUrl } : {}),
        ...(typeof row.author === 'string' && row.author.trim() ? { author: row.author.trim().slice(0, 200) } : {}),
        ...(license ? { license } : {}),
        ...(licenseUrl ? { licenseUrl } : {}),
        ...(formats.length > 0 ? { formats } : {}),
        downloadable,
      });
    }

    items.sort((a, b) => Number(b.downloadable) - Number(a.downloadable));

    const nextOffset = offset + limit;
    const hasMore =
      nextOffset <= MAX_OFFSET &&
      (providerStatuses.some(
        (p) =>
          p.status === 'ok' &&
          ((Number.isSafeInteger(p.total) && Number(p.total) > nextOffset) ||
            (Number.isSafeInteger(p.count) && Number(p.count) >= limit)),
      ) ||
        rawData.results.length >= limit);

    const nextCursor = hasMore
      ? encodeAssetSearchCursor({
          v: 1,
          d: dimension,
          q: query,
          k: kind,
          ...(providerFilter ? { p: providerFilter } : {}),
          o: nextOffset,
        })
      : null;

    return {
      dimension,
      query,
      kind,
      providers: activeProviders,
      offset,
      limit,
      totalReturned: items.length,
      items,
      nextCursor,
      downloadPolicy:
        'Direct download only: fetch assets directly from the verified publisher sourceUrl/downloadUrl into the local game workspace and retain attribution/license metadata. Some sources (for example OpenGameArt and itch.io) return no license field: read the license on sourceUrl before use, and do not ship an asset whose license cannot be confirmed. Cloud MCP does not proxy asset binary downloads.',
    };
  }
}

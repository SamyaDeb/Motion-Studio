import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  compareGameCatalogOrder,
  GAME_BUNDLE_OBJECT_PREFIX,
  GAME_TEMPLATE_ID_PATTERN,
  gameCatalogGenre,
  gameCatalogGenres,
  gameGenres,
  gameSettings,
  gameStyles,
  isListedGameTemplate,
  isTopEarningGameTags,
  TOP_EARNING_GAME_TAG,
  WITHDRAWN_GAME_TEMPLATES,
  type GameCard,
  type GameCatalog,
  type GameCatalogGenre,
  type GameGenre,
  type GameKitSummary,
  type GameSetting,
  type GameStatus,
  type GameStyle,
} from '../../shared/game-contract.ts';
import {
  gameGalleryPage,
  type GameGalleryPage,
  type GameGalleryPageOptions,
} from '../../shared/game-gallery.ts';
import {
  buildGameBundleUrl as buildSharedGameBundleUrl,
  contentTypeForStaticGamePath,
  prepareStaticPlayHtml,
} from '../../shared/game-static-play.ts';
import { isPublicCmsFileUrl, mediaOrigin } from '../../shared/repository-media.ts';
import { CloudError } from '../contracts/errors.ts';
import type {
  PrismBundleZipResult,
  PrismGameCatalog,
  PrismGameEntry,
  PrismPlayFileResult,
} from './prism-game-catalog.ts';

export const GAME_BUNDLE_BASE_URL = `${mediaOrigin}/${GAME_BUNDLE_OBJECT_PREFIX.replace(/\/+$/, '')}`;
export const GAME_KIT_IDS = ['arcade-2d', 'coop-3d', 'characters', 'vendor'] as const;
export type GameKitId = typeof GAME_KIT_IDS[number];

const GAME_ID_RE = GAME_TEMPLATE_ID_PATTERN;
const SHA256_RE = /^[a-f0-9]{64}$/;
const GAME_TAG_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const catalogGenreIds = new Set<string>(gameCatalogGenres);
// The original Stickman Race archive stalls at 15% in a local preview.
const BROKEN_STICKMAN_BUNDLE = '0f6952935d1091ead7f32635441eed661f52a6aa29f43cde5cee369d9bbbb34f';
const MAX_KIT_TEXT_BYTES = 512 * 1024;

const KIT_METADATA: Readonly<Record<GameKitId, { title: string; description: string; license: string }>> = {
  'arcade-2d': {
    title: 'Arcade 2D Starter Kit',
    description: 'Lightweight single-player 2D HTML5 Canvas starter with deterministic logic.js, responsive HUD, and touch/keyboard input.',
    license: 'Apache-2.0',
  },
  'coop-3d': {
    title: '3D Starter Kit',
    description: 'Three.js 3D starter scaffold with deterministic logic.js layout, design blueprint files, and responsive mobile/desktop controls.',
    license: 'Apache-2.0',
  },
  characters: {
    title: 'Free 3D Characters Kit (KayKit)',
    description: 'Ready-to-use rigged low-poly 3D GLB character models (Knight.glb, Mage.glb) with CC0 license.',
    license: 'CC0-1.0 (KayKit)',
  },
  vendor: {
    title: 'Offline 3D Vendor & GameFeel Kit',
    description: 'Offline Three.js ESM runtime plus GLTFLoader, SkeletonUtils, BufferGeometryUtils, HumanoidRigController, VisualKit, VfxKit, CollisionProbe, and GameFeel.',
    license: 'MIT (Three.js) / Apache-2.0 (GameFactory-3A)',
  },
};

const ASSET_MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm',
};

const TEXT_EXTENSIONS = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.css', '.json', '.md', '.txt', '.csv', '.svg']);

interface GameDownloadBundle {
  sha256: string;
  bytes: number;
}

interface RawGameJson {
  id?: string;
  title?: string;
  description?: string;
  genre?: string;
  style?: string | null;
  setting?: string | null;
  multiplayer?: boolean;
  maxPlayers?: number;
  orientation?: 'portrait' | 'landscape';
  playableAd?: boolean;
  status?: GameStatus;
  cover?: string | null;
  plays?: number;
  likes?: number;
  dislikes?: number;
  controls?: string;
  tags?: string[];
  genreId?: string;
  tagIds?: string[];
  i18n?: Record<string, { title?: string; description?: string; controls?: string }>;
  createdAt?: string;
  updatedAt?: string;
}

export interface GameTemplateRecord {
  card: GameCard;
  coverFile: string | null;
  hasInRepoIndex: boolean;
}

export interface GameCatalogFilterOptions {
  q?: string;
  query?: string;
  genre?: string;
  style?: string;
  setting?: string;
  orientation?: string;
  tag?: string;
  topEarning?: boolean;
  offset?: number;
  limit?: number;
}

export interface GameCatalogListResponse extends GameCatalog {
  schemaVersion: 1;
  playOrigin: string | null;
  bundleBaseUrl: string;
  total: number;
  topEarningCount: number;
  excludedCount: number;
  offset: number;
  limit: number;
  games: GameCard[];
  kits: GameKitSummary[];
}

export interface GameKitDetail extends GameKitSummary {
  fileEntries: Array<{
    path: string;
    bytes: number;
    mimeType: string;
    url: string;
  }>;
}

export interface ReadGameAssetResult {
  bytes: Buffer;
  mimeType: string;
  etag: string;
  sizeBytes: number;
}

export interface GameCatalogServiceOptions {
  runtimeRoot: string;
  publicOrigin?: string;
  gamePlayPublicOrigin?: string | null;
  previewPublicOrigin?: string | null;
  prismCatalog?: PrismGameCatalog;
}

function normalizeOrigin(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Official templates are only playable from the independent cookieless static play origin.
 * No main-site route serves template HTML, so an unconfigured origin yields `null` rather
 * than a URL that would resolve to an error page.
 */
export function buildStaticGamePlayUrl(id: string, gamePlayPublicOrigin?: string | null): string | null {
  const origin = normalizeOrigin(gamePlayPublicOrigin);
  return origin ? `${origin}/games/${encodeURIComponent(id)}/index.html` : null;
}

export function buildGameBundleUrl(sha256: string): string {
  return buildSharedGameBundleUrl(sha256, mediaOrigin);
}

function isSafeRelativeAssetPath(relative: string): boolean {
  if (!relative || relative.length > 240 || /[\\\x00-\x1f]/.test(relative)) return false;
  const parts = relative.split('/');
  return parts.every((part) => part.length > 0 && part !== '.' && part !== '..' && !part.startsWith('.') && !part.includes(':'));
}

async function resolveContainedFile(rootDir: string, relativePath: string): Promise<string | null> {
  if (!isSafeRelativeAssetPath(relativePath)) return null;
  const resolvedRoot = await realpath(rootDir).catch(() => null);
  if (!resolvedRoot) return null;

  const segments = relativePath.split('/');
  let current = resolvedRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = await lstat(current).catch(() => null);
    if (!stat || stat.isSymbolicLink()) return null;
  }
  const resolvedTarget = await realpath(current).catch(() => null);
  if (!resolvedTarget || !resolvedTarget.startsWith(resolvedRoot + path.sep)) return null;
  const stat = await lstat(resolvedTarget).catch(() => null);
  if (!stat || !stat.isFile()) return null;
  return resolvedTarget;
}

async function listDirectoryFiles(rootDir: string, prefix = ''): Promise<Array<{ path: string; bytes: number }>> {
  const dir = prefix ? path.join(rootDir, prefix) : rootDir;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: Array<{ path: string; bytes: number }> = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(rootDir, rel);
    const stat = await lstat(full).catch(() => null);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      files.push(...(await listDirectoryFiles(rootDir, rel)));
    } else if (stat.isFile()) {
      files.push({ path: rel, bytes: stat.size });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function normalizeGenre(raw: unknown): GameGenre {
  return typeof raw === 'string' && (gameGenres as readonly string[]).includes(raw)
    ? (raw as GameGenre)
    : 'casual';
}

function normalizeStyle(raw: unknown): GameStyle | null {
  return typeof raw === 'string' && (gameStyles as readonly string[]).includes(raw)
    ? (raw as GameStyle)
    : null;
}

function normalizeSetting(raw: unknown): GameSetting | null {
  return typeof raw === 'string' && (gameSettings as readonly string[]).includes(raw)
    ? (raw as GameSetting)
    : null;
}

const MAX_LIST_BUNDLE_ENRICH_COUNT = 4;
const MAX_LIST_BUNDLE_ENRICH_CONCURRENCY = 2;
const LIST_BUNDLE_ENRICH_BUDGET_MS = 2_000;

interface BundleEnrichLimits {
  maxItems: number;
  concurrency: number;
  timeoutMs: number;
}
interface LoadedCatalogSnapshot {
  records: GameTemplateRecord[];
  byId: Map<string, GameTemplateRecord>;
  topEarningCount: number;
  publicationId: string;
  kits: GameKitDetail[];
  kitsById: Map<GameKitId, GameKitDetail>;
}

/**
 * Stateless, read-only Cloud Game Catalog service backed by packaged `templates/games/`,
 * `templates/game-downloads.json`, and `templates/game-kits/`. Zero DB schema changes,
 * zero disk writes, strict 3-template blacklist enforcement.
 */
export class GameCatalogService {
  private readonly runtimeRoot: string;
  private readonly templatesRoot: string;
  private readonly kitsRoot: string;
  private readonly downloadsPath: string;
  private readonly publicOrigin: string | null;
  private readonly gamePlayPublicOrigin: string | null;
  private readonly previewPublicOrigin: string | null;
  private readonly prismCatalog: PrismGameCatalog | null;
  private snapshotPromise: Promise<LoadedCatalogSnapshot> | null = null;
  private prismSnapshotCache: { publicationId: string; snapshot: LoadedCatalogSnapshot } | null = null;
  private kitsPromise: Promise<{ kits: GameKitDetail[]; kitsById: Map<GameKitId, GameKitDetail> }> | null = null;

  constructor(options: GameCatalogServiceOptions) {
    this.runtimeRoot = options.runtimeRoot;
    this.templatesRoot = path.join(options.runtimeRoot, 'templates/games');
    this.kitsRoot = path.join(options.runtimeRoot, 'templates/game-kits');
    this.downloadsPath = path.join(options.runtimeRoot, 'templates/game-downloads.json');
    this.publicOrigin = normalizeOrigin(options.publicOrigin);
    this.gamePlayPublicOrigin = normalizeOrigin(options.gamePlayPublicOrigin);
    this.previewPublicOrigin = normalizeOrigin(options.previewPublicOrigin);
    this.prismCatalog = options.prismCatalog ?? null;
  }

  get isPrismBacked(): boolean {
    return this.prismCatalog !== null;
  }

  get playOrigin(): string | null {
    if (this.prismCatalog) {
      return this.gamePlayPublicOrigin ?? this.previewPublicOrigin;
    }
    return this.gamePlayPublicOrigin;
  }

  private buildPrismPlayUrl(id: string, artifactSha256: string): string | null {
    const origin = this.playOrigin;
    if (!origin) return null;
    return `${origin}/motion-api/games/${encodeURIComponent(id)}/play/v/${artifactSha256}/index.html`;
  }

  private buildPrismBundleUrl(id: string, bundleSha256: string): string {
    const pathPart = `/motion-api/games/${encodeURIComponent(id)}/bundles/${bundleSha256}.zip`;
    return this.publicOrigin ? `${this.publicOrigin}${pathPart}` : pathPart;
  }

  private mapPrismEntryToRecord(entry: PrismGameEntry): GameTemplateRecord {
    const artifact = entry.artifact;
    const cachedMeta = artifact && this.prismCatalog
      ? this.prismCatalog.getCachedBundleMeta(entry.id, artifact.sha256)
      : undefined;
    const knownSha = cachedMeta?.bundleSha256 ?? (artifact?.sourceKind === 'internal' ? artifact.sha256 : null);
    const knownBytes = cachedMeta?.bundleBytes ?? null;
    const card: GameCard = {
      id: entry.id,
      title: entry.title,
      description: entry.description,
      genre: entry.genre,
      style: entry.style,
      setting: null,
      multiplayer: entry.multiplayer,
      maxPlayers: entry.maxPlayers,
      ...(entry.orientation ? { orientation: entry.orientation } : {}),
      ...(entry.playableAd ? { playableAd: true } : {}),
      status: 'published',
      cover: entry.cover,
      playUrl: artifact ? this.buildPrismPlayUrl(entry.id, artifact.sha256) : null,
      ...(artifact === null
        ? { bundleUrl: null, bundleSha256: null, bundleBytes: null }
        : knownSha
          ? {
            bundleUrl: this.buildPrismBundleUrl(entry.id, knownSha),
            bundleSha256: knownSha,
            bundleBytes: knownBytes,
          }
          : {}),
      topEarning: entry.topEarning,
      plays: entry.plays,
      likes: entry.likes,
      dislikes: entry.dislikes,
      reaction: 0,
      favorite: false,
      source: 'template',
      external: null,
      remixOf: null,
      controls: entry.controls,
      ...(entry.i18n ? { i18n: entry.i18n } : {}),
      ...(entry.tags && entry.tags.length > 0 ? { tags: entry.tags } : {}),
      ...(entry.genreId ? { genreId: entry.genreId } : {}),
      ...(entry.tagIds && entry.tagIds.length > 0 ? { tagIds: entry.tagIds } : {}),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    };
    return { card, coverFile: null, hasInRepoIndex: false };
  }

  private async enrichPrismBundleCards(
    cards: GameCard[],
    snapshot: LoadedCatalogSnapshot,
    limits: BundleEnrichLimits = {
      maxItems: MAX_LIST_BUNDLE_ENRICH_COUNT,
      concurrency: MAX_LIST_BUNDLE_ENRICH_CONCURRENCY,
      timeoutMs: LIST_BUNDLE_ENRICH_BUDGET_MS,
    },
  ): Promise<GameCard[]> {
    if (!this.prismCatalog) return cards;
    const pending = cards.filter((card) => Boolean(card.playUrl) && card.bundleUrl !== null && !card.bundleSha256);
    if (pending.length === 0) return cards;

    const resolvedById = new Map<string, { bundleUrl: string; bundleSha256: string; bundleBytes: number }>();
    const toFetch = pending.slice(0, Math.max(0, limits.maxItems));
    const deadline = Date.now() + Math.max(100, limits.timeoutMs);
    let cursor = 0;

    const worker = async () => {
      while (cursor < toFetch.length) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) break;
        const card = toFetch[cursor++];
        if (!card) break;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const meta = await Promise.race([
            this.prismCatalog!.resolveBundleMeta(card.id),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), remainingMs);
            }),
          ]);
          if (!meta) continue;
          const bundleUrl = this.buildPrismBundleUrl(card.id, meta.bundleSha256);
          resolvedById.set(card.id, {
            bundleUrl,
            bundleSha256: meta.bundleSha256,
            bundleBytes: meta.bundleBytes,
          });
          const cachedRecord = snapshot.byId.get(card.id);
          if (cachedRecord) {
            cachedRecord.card = {
              ...cachedRecord.card,
              bundleUrl,
              bundleSha256: meta.bundleSha256,
              bundleBytes: meta.bundleBytes,
            };
          }
        } catch {
          // Leave bundleUrl/bundleSha256 null when upstream artifact fetch fails.
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    };

    const workerCount = Math.min(Math.max(1, limits.concurrency), toFetch.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (resolvedById.size === 0) return cards;
    return cards.map((card) => {
      const patch = resolvedById.get(card.id);
      return patch ? { ...card, ...patch } : card;
    });
  }

  private loadKits(): Promise<{ kits: GameKitDetail[]; kitsById: Map<GameKitId, GameKitDetail> }> {
    if (!this.kitsPromise) {
      this.kitsPromise = this.buildKits().catch((err) => {
        this.kitsPromise = null;
        throw err;
      });
    }
    return this.kitsPromise;
  }

  private async buildKits(): Promise<{ kits: GameKitDetail[]; kitsById: Map<GameKitId, GameKitDetail> }> {
    const kits: GameKitDetail[] = [];
    const kitsById = new Map<GameKitId, GameKitDetail>();
    for (const kitId of GAME_KIT_IDS) {
      const kitDir = path.join(this.kitsRoot, kitId);
      const files = await listDirectoryFiles(kitDir);
      const meta = KIT_METADATA[kitId];
      const basePath = `/api/games/kits/${encodeURIComponent(kitId)}`;
      const baseUrl = this.publicOrigin ? `${this.publicOrigin}${basePath}` : basePath;
      const kitDetail: GameKitDetail = {
        id: kitId,
        title: meta.title,
        description: meta.description,
        license: meta.license,
        files: files.map((file) => file.path),
        baseUrl,
        fileEntries: files.map((file) => {
          const ext = path.extname(file.path).toLowerCase();
          const encodedPath = file.path.split('/').map(encodeURIComponent).join('/');
          return {
            path: file.path,
            bytes: file.bytes,
            mimeType: ASSET_MIME_TYPES[ext] ?? 'application/octet-stream',
            url: `${baseUrl}/${encodedPath}`,
          };
        }),
      };
      kits.push(kitDetail);
      kitsById.set(kitId, kitDetail);
    }
    return { kits, kitsById };
  }

  private async loadSnapshot(): Promise<LoadedCatalogSnapshot> {
    if (this.prismCatalog) {
      const [prism, kitBundle] = await Promise.all([
        this.prismCatalog.getSnapshot({ requirePublication: true }),
        this.loadKits(),
      ]);
      if (this.prismSnapshotCache?.publicationId === prism.publicationId) {
        return this.prismSnapshotCache.snapshot;
      }
      const records: GameTemplateRecord[] = [];
      const byId = new Map<string, GameTemplateRecord>();
      for (const entry of prism.entries) {
        const record = this.mapPrismEntryToRecord(entry);
        records.push(record);
        byId.set(entry.id, record);
      }
      const snapshot: LoadedCatalogSnapshot = {
        records,
        byId,
        topEarningCount: prism.topEarningCount,
        publicationId: prism.publicationId,
        kits: kitBundle.kits,
        kitsById: kitBundle.kitsById,
      };
      this.prismSnapshotCache = { publicationId: prism.publicationId, snapshot };
      return snapshot;
    }
    if (!this.snapshotPromise) {
      this.snapshotPromise = this.buildSnapshot().catch((err) => {
        this.snapshotPromise = null;
        throw err;
      });
    }
    return this.snapshotPromise;
  }

  private async buildSnapshot(): Promise<LoadedCatalogSnapshot> {
    let downloads: Record<string, GameDownloadBundle> = {};
    try {
      const raw = JSON.parse(await readFile(this.downloadsPath, 'utf8')) as {
        schemaVersion?: number;
        games?: Record<string, GameDownloadBundle>;
      };
      if (raw?.schemaVersion === 1 && raw.games && typeof raw.games === 'object') {
        downloads = raw.games;
      }
    } catch {
      downloads = {};
    }

    const dirEntries = await readdir(this.templatesRoot, { withFileTypes: true }).catch(() => []);
    const records: GameTemplateRecord[] = [];
    const byId = new Map<string, GameTemplateRecord>();
    let topEarningCount = 0;

    for (const entry of dirEntries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const id = entry.name;
      if (!GAME_ID_RE.test(id)) continue;
      // Enforce the 3-template withdrawal blacklist unconditionally.
      if (!isListedGameTemplate(id)) continue;

      const templateDir = path.join(this.templatesRoot, id);
      const gameJsonPath = path.join(templateDir, 'game.json');
      let raw: RawGameJson;
      try {
        raw = JSON.parse(await readFile(gameJsonPath, 'utf8')) as RawGameJson;
      } catch {
        continue;
      }

      const rawCover = typeof raw.cover === 'string' && isSafeRelativeAssetPath(raw.cover) ? raw.cover : null;
      const resolvedCover = rawCover ? await resolveContainedFile(templateDir, rawCover) : null;
      const hostedCover = isPublicCmsFileUrl(raw.cover) ? raw.cover : null;
      const hasInRepoIndex = Boolean(await resolveContainedFile(templateDir, 'index.html'));
      const downloadEntry = Object.hasOwn(downloads, id) ? downloads[id] : undefined;
      const validBundle =
        downloadEntry &&
        typeof downloadEntry.sha256 === 'string' &&
        SHA256_RE.test(downloadEntry.sha256) &&
        !(id === 'stickman-race' && downloadEntry.sha256 === BROKEN_STICKMAN_BUNDLE) &&
        typeof downloadEntry.bytes === 'number' &&
        Number.isSafeInteger(downloadEntry.bytes) &&
        downloadEntry.bytes > 0
          ? downloadEntry
          : null;

      const tags = Array.isArray(raw.tags)
        ? raw.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
        : undefined;
      const genreId = typeof raw.genreId === 'string' && catalogGenreIds.has(raw.genreId)
        ? raw.genreId as GameCatalogGenre
        : undefined;
      const tagIds = Array.isArray(raw.tagIds)
        ? [...new Set(raw.tagIds.filter(id => typeof id === 'string' && id.length <= 64 && GAME_TAG_ID_RE.test(id)))]
        : [];
      const topEarning = isTopEarningGameTags(tags);
      if (topEarning) topEarningCount += 1;

      const card: GameCard = {
        id,
        title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : id,
        description: typeof raw.description === 'string' ? raw.description : '',
        genre: normalizeGenre(raw.genre),
        style: normalizeStyle(raw.style),
        setting: normalizeSetting(raw.setting),
        multiplayer: Boolean(raw.multiplayer),
        maxPlayers: typeof raw.maxPlayers === 'number' && raw.maxPlayers >= 1 ? raw.maxPlayers : 1,
        ...(raw.orientation === 'portrait' || raw.orientation === 'landscape' ? { orientation: raw.orientation } : {}),
        ...(raw.playableAd ? { playableAd: true } : {}),
        status: raw.status ?? 'published',
        cover: resolvedCover ? `/motion-api/games/${encodeURIComponent(id)}/cover` : hostedCover,
        playUrl: buildStaticGamePlayUrl(id, this.gamePlayPublicOrigin),
        bundleUrl: validBundle ? buildGameBundleUrl(validBundle.sha256) : null,
        bundleSha256: validBundle ? validBundle.sha256 : null,
        bundleBytes: validBundle ? validBundle.bytes : null,
        topEarning,
        plays: typeof raw.plays === 'number' ? raw.plays : 0,
        likes: typeof raw.likes === 'number' ? raw.likes : 0,
        dislikes: typeof raw.dislikes === 'number' ? raw.dislikes : 0,
        reaction: 0,
        favorite: false,
        source: 'template',
        external: null,
        remixOf: null,
        controls: typeof raw.controls === 'string' ? raw.controls : '',
        ...(raw.i18n && typeof raw.i18n === 'object' ? { i18n: raw.i18n } : {}),
        ...(tags && tags.length > 0 ? { tags } : {}),
        ...(genreId ? { genreId } : {}),
        ...(tagIds.length > 0 ? { tagIds } : {}),
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '2026-11-25T00:00:00.000Z',
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '2026-11-25T00:00:00.000Z',
      };

      const record: GameTemplateRecord = {
        card,
        coverFile: resolvedCover,
        hasInRepoIndex,
      };
      records.push(record);
      byId.set(id, record);
    }

    records.sort((a, b) => compareGameCatalogOrder(a.card, b.card));

    const { kits, kitsById } = await this.loadKits();
    return { records, byId, topEarningCount, publicationId: 'static', kits, kitsById };
  }

  async listGalleryPage(options: GameGalleryPageOptions = {}): Promise<GameGalleryPage> {
    const snapshot = await this.loadSnapshot();
    const cards = snapshot.records.map((record) => record.card);
    let page: GameGalleryPage;
    try {
      page = gameGalleryPage(cards, options);
    } catch (error) {
      if (error instanceof RangeError) {
        throw new CloudError('INVALID_ARGUMENT', error.message, { status: 400, applied: false });
      }
      throw error;
    }
    const enrichedGames = await this.enrichPrismBundleCards(page.games, snapshot);
    const enrichedFallback = page.fallbackGames
      ? await this.enrichPrismBundleCards(page.fallbackGames, snapshot)
      : undefined;
    return {
      schemaVersion: 1,
      playOrigin: this.playOrigin,
      bundleBaseUrl: this.prismCatalog
        ? (this.publicOrigin ? `${this.publicOrigin}/motion-api/games` : '/motion-api/games')
        : GAME_BUNDLE_BASE_URL,
      publicationId: snapshot.publicationId,
      ...page,
      games: enrichedGames,
      ...(enrichedFallback ? { fallbackGames: enrichedFallback } : {}),
    };
  }

  async listTemplates(options: GameCatalogFilterOptions = {}): Promise<GameCatalogListResponse> {
    const snapshot = await this.loadSnapshot();
    const searchQuery = (options.q ?? options.query ?? '').trim().toLowerCase();
    const genre = options.genre?.trim().toLowerCase();
    const style = options.style?.trim().toLowerCase();
    const setting = options.setting?.trim().toLowerCase();
    const orientation = options.orientation?.trim().toLowerCase();
    const tagFilter = options.tag?.trim().toLowerCase();
    const topEarningTag = tagFilter === TOP_EARNING_GAME_TAG.toLowerCase();
    const requireTopEarning = options.topEarning === true || topEarningTag;

    const filtered = snapshot.records.filter(({ card }) => {
      if (genre && genre !== 'all' && gameCatalogGenre(card) !== genre) return false;
      if (style && style !== 'all' && card.style !== style) return false;
      if (setting && setting !== 'all' && card.setting !== setting) return false;
      if (orientation && orientation !== 'all' && card.orientation !== orientation) return false;
      if (requireTopEarning && !card.topEarning) return false;
      if (tagFilter && !topEarningTag && !card.tagIds?.includes(tagFilter)
        && !card.tags?.some(tag => tag.trim().toLowerCase() === tagFilter)) return false;
      if (searchQuery) {
        const zh = card.i18n?.['zh-CN'];
        const haystack = [
          card.id,
          card.title,
          card.description,
          card.genre,
          card.style ?? '',
          card.setting ?? '',
          ...(card.tags ?? []),
          ...(card.tagIds ?? []),
          card.genreId ?? '',
          zh?.title ?? '',
          zh?.description ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(searchQuery)) return false;
      }
      return true;
    });

    const offset = Math.max(0, Number.isSafeInteger(options.offset) ? Number(options.offset) : 0);
    const limit =
      options.limit !== undefined && Number.isSafeInteger(options.limit)
        ? Math.min(1000, Math.max(1, Number(options.limit)))
        : filtered.length || 300;
    const paged = await this.enrichPrismBundleCards(
      filtered.slice(offset, offset + limit).map((record) => record.card),
      snapshot,
    );
    const kitsSummary: GameKitSummary[] = snapshot.kits.map(({ fileEntries: _entries, ...summary }) => summary);

    return {
      schemaVersion: 1,
      playOrigin: this.playOrigin,
      bundleBaseUrl: this.prismCatalog
        ? (this.publicOrigin ? `${this.publicOrigin}/motion-api/games` : '/motion-api/games')
        : GAME_BUNDLE_BASE_URL,
      total: filtered.length,
      topEarningCount: snapshot.topEarningCount,
      excludedCount: WITHDRAWN_GAME_TEMPLATES.size,
      offset,
      limit,
      games: paged,
      kits: kitsSummary,
    };
  }

  async getTemplate(id: string): Promise<GameCard> {
    if (typeof id !== 'string' || !GAME_ID_RE.test(id) || !isListedGameTemplate(id)) {
      throw new CloudError('NOT_FOUND', `Game template '${id}' not found`, { status: 404, applied: false });
    }
    const snapshot = await this.loadSnapshot();
    const record = snapshot.byId.get(id);
    if (!record) {
      throw new CloudError('NOT_FOUND', `Game template '${id}' not found`, { status: 404, applied: false });
    }
    const [enriched] = await this.enrichPrismBundleCards([record.card], snapshot, {
      maxItems: 1,
      concurrency: 1,
      timeoutMs: 15_000,
    });
    const result = enriched ?? record.card;
    if (this.prismCatalog && result.playUrl && !result.bundleSha256) {
      return { ...result, bundleUrl: null, bundleSha256: null, bundleBytes: null };
    }
    return result;
  }

  async readCover(id: string): Promise<ReadGameAssetResult> {
    if (typeof id !== 'string' || !GAME_ID_RE.test(id) || !isListedGameTemplate(id)) {
      throw new CloudError('NOT_FOUND', `Game cover for '${id}' not found`, { status: 404, applied: false });
    }
    const snapshot = await this.loadSnapshot();
    const record = snapshot.byId.get(id);
    if (!record || !record.coverFile) {
      throw new CloudError('NOT_FOUND', `Game cover for '${id}' not found`, { status: 404, applied: false });
    }
    const bytes = await readFile(record.coverFile);
    const ext = path.extname(record.coverFile).toLowerCase();
    const mimeType = ASSET_MIME_TYPES[ext] ?? 'image/webp';
    const etag = `"sha256:${createHash('sha256').update(bytes).digest('hex')}"`;
    return { bytes, mimeType, etag, sizeBytes: bytes.byteLength };
  }

  async listKits(): Promise<GameKitDetail[]> {
    const { kits } = await this.loadKits();
    return kits;
  }

  async getKit(kitId: string): Promise<GameKitDetail> {
    if (!(GAME_KIT_IDS as readonly string[]).includes(kitId)) {
      throw new CloudError('NOT_FOUND', `Game kit '${kitId}' not found. Valid kits: ${GAME_KIT_IDS.join(', ')}`, {
        status: 404,
        applied: false,
      });
    }
    const { kitsById } = await this.loadKits();
    const kit = kitsById.get(kitId as GameKitId);
    if (!kit) {
      throw new CloudError('NOT_FOUND', `Game kit '${kitId}' not found`, { status: 404, applied: false });
    }
    return kit;
  }

  async readKitFile(kitId: string, relativePath: string): Promise<ReadGameAssetResult> {
    if (!(GAME_KIT_IDS as readonly string[]).includes(kitId)) {
      throw new CloudError('NOT_FOUND', `Game kit '${kitId}' not found`, { status: 404, applied: false });
    }
    const kitDir = path.join(this.kitsRoot, kitId);
    const resolved = await resolveContainedFile(kitDir, relativePath);
    if (!resolved) {
      throw new CloudError('NOT_FOUND', `Kit file '${kitId}/${relativePath}' not found`, {
        status: 404,
        applied: false,
      });
    }
    const bytes = await readFile(resolved);
    const ext = path.extname(resolved).toLowerCase();
    const mimeType = ASSET_MIME_TYPES[ext] ?? 'application/octet-stream';
    const etag = `"sha256:${createHash('sha256').update(bytes).digest('hex')}"`;
    return { bytes, mimeType, etag, sizeBytes: bytes.byteLength };
  }

  async readKitTextFile(kitId: string, relativePath: string): Promise<{
    kitId: GameKitId;
    path: string;
    mimeType: string;
    bytes: number;
    url: string;
    content?: string;
    binary?: boolean;
  }> {
    const kit = await this.getKit(kitId);
    const entry = kit.fileEntries.find((item) => item.path === relativePath);
    if (!entry) {
      throw new CloudError('NOT_FOUND', `Kit file '${kitId}/${relativePath}' not found`, {
        status: 404,
        applied: false,
      });
    }
    const ext = path.extname(relativePath).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext) || entry.bytes > MAX_KIT_TEXT_BYTES) {
      return {
        kitId: kit.id,
        path: entry.path,
        mimeType: entry.mimeType,
        bytes: entry.bytes,
        url: entry.url,
        binary: true,
      };
    }
    const file = await this.readKitFile(kitId, relativePath);
    return {
      kitId: kit.id,
      path: entry.path,
      mimeType: file.mimeType,
      bytes: file.sizeBytes,
      url: entry.url,
      content: file.bytes.toString('utf8'),
    };
  }

  async readPlayFile(id: string, relativePath: string): Promise<PrismPlayFileResult> {
    if (this.prismCatalog) {
      return this.prismCatalog.readPlayFile(id, relativePath);
    }
    if (typeof id !== 'string' || !GAME_ID_RE.test(id) || !isListedGameTemplate(id)) {
      throw new CloudError('NOT_FOUND', `Game template '${id}' not found`, { status: 404, applied: false });
    }
    const cleanPath = relativePath.replace(/^\/+/, '').replace(/\/+$/, '') || 'index.html';
    const resolved = await resolveContainedFile(path.join(this.templatesRoot, id), cleanPath);
    if (!resolved) {
      throw new CloudError('NOT_FOUND', `Game play asset '${id}/${cleanPath}' not found`, {
        status: 404,
        applied: false,
      });
    }
    const rawBytes = await readFile(resolved);
    const bytes = cleanPath.toLowerCase() === 'index.html'
      ? prepareStaticPlayHtml(rawBytes, id).html
      : rawBytes;
    const etag = `"sha256:${createHash('sha256').update(bytes).digest('hex')}"`;
    return {
      bytes,
      mimeType: contentTypeForStaticGamePath(cleanPath),
      etag,
      sizeBytes: bytes.byteLength,
      cacheControl: 'public, max-age=0, must-revalidate',
    };
  }

  async readBundleZip(id: string, expectedBundleSha?: string): Promise<PrismBundleZipResult> {
    if (!this.prismCatalog) {
      throw new CloudError('NOT_FOUND', `Bundle download proxy is not enabled for '${id}'`, {
        status: 404,
        applied: false,
      });
    }
    return this.prismCatalog.readBundleZip(id, expectedBundleSha);
  }
}

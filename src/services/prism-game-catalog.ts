import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  compareGameCatalogOrder,
  GAME_TEMPLATE_ID_PATTERN,
  gameCatalogGenres,
  gameGenres,
  gameStyles,
  isListedGameTemplate,
  isTopEarningGameTags,
  TOP_EARNING_GAME_TAG,
  type GameCatalogGenre,
  type GameGenre,
  type GameStyle,
} from '../../shared/game-contract.ts';
import {
  contentTypeForStaticGamePath,
  deflateZip,
  includedGameBundlePath,
  MAX_GAME_BUNDLE_BYTES,
  prepareStaticPlayHtml,
} from '../../shared/game-static-play.ts';
import { isSha256Hex, isUuid } from '../../shared/project-validation.ts';
import { readProjectZip } from '../../shared/project-zip.ts';
import { boundedMediaBody, mediaDigest, publicCmsOrigin } from '../../shared/repository-media.ts';
import { CloudError } from '../contracts/errors.ts';
import type { PrismEnvironment } from './prism-motion-catalog.ts';

export const PRISM_GAME_RESOURCE_ID = 'b298833a-6acd-4353-8244-1b9353648f67';
export const DEFAULT_PRISM_PROD_PUBLIC_ORIGIN = publicCmsOrigin;
export const DEFAULT_PRISM_GAME_CACHE_DIR = path.join(tmpdir(), 'openmotion-prism-games');

const MAX_PUBLICATION_BYTES = 64 * 1024 * 1024;
const ARCHIVE_TIMEOUT_MS = 60_000;
const RETIREMENT_GRACE_MS = 60 * 60 * 1000;
const DEFAULT_MAX_CACHE_BYTES = Math.floor(2.5 * 1024 * 1024 * 1024);
const MAX_CONCURRENT_MATERIALIZATIONS = 4;
const IMMUTABLE_PLAY_CACHE_CONTROL = 'public, max-age=86400, immutable';
const REVALIDATE_PLAY_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
const IMMUTABLE_BUNDLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const REVALIDATE_BUNDLE_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
const PINNED_PLAY_PATH_RE = /^v\/([a-f0-9]{64})(?:\/(.*))?$/;
const GAME_TAG_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const localeName = z.string().max(63).regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/);
const catalogGenreSet = new Set<string>(gameCatalogGenres);
const legacyGenreSet = new Set<string>(gameGenres);
const styleSet = new Set<string>(gameStyles);

const manifestIdentitySchema = z.object({
  resourceId: z.literal(PRISM_GAME_RESOURCE_ID),
  channel: z.literal('default'),
  environment: z.enum(['dev', 'prod']),
  publicationId: z.string().refine(isUuid),
  versionId: z.string().regex(/^ver_[0-9a-f]{32}$/),
  version: z.string().min(1),
  generation: z.number().int().positive(),
  defaultLocale: localeName,
});

const manifestSchema = manifestIdentitySchema.extend({
  manifestVersion: z.literal('v4'),
  mainUrl: z.string(),
  contentPublicationId: z.string().refine(isUuid),
  contents: z.array(z.object({
    locale: localeName,
    contentUrl: z.string(),
    byteLength: z.number().int().positive().max(MAX_PUBLICATION_BYTES),
    sha256: z.string().refine(isSha256Hex),
  })).min(1).max(64),
});

interface RawPrismGameRow {
  id?: unknown;
  name?: unknown;
  summary?: unknown;
  controls?: unknown;
  isVisible?: unknown;
  source?: unknown;
  url?: unknown;
  coverImageUrl?: unknown;
  creationPrompt?: unknown;
  genre?: unknown;
  genreId?: unknown;
  style?: unknown;
  orientation?: unknown;
  playerCount?: unknown;
  tagIds?: unknown;
  tags?: unknown;
  badges?: unknown;
  plays?: unknown;
  likes?: unknown;
  dislikes?: unknown;
  playableAd?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PrismGameArtifact {
  readonly url: string;
  readonly sha256: string;
  readonly sourceKind: 'internal' | 'public';
}

export interface PrismGameEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly controls: string;
  readonly genre: GameGenre;
  readonly genreId?: GameCatalogGenre;
  readonly style: GameStyle | null;
  readonly orientation?: 'portrait' | 'landscape';
  readonly multiplayer: boolean;
  readonly maxPlayers: number;
  readonly playableAd?: boolean;
  readonly cover: string | null;
  readonly tags?: string[];
  readonly tagIds?: string[];
  readonly topEarning: boolean;
  readonly plays: number;
  readonly likes: number;
  readonly dislikes: number;
  readonly i18n?: Record<string, { title?: string; description?: string; controls?: string }>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly artifact: PrismGameArtifact | null;
}

export interface PrismGamePublicationSnapshot {
  readonly environment: PrismEnvironment;
  readonly publicationId: string;
  readonly version: string;
  readonly generation: number;
  readonly catalogVersion: string;
  readonly entries: readonly PrismGameEntry[];
  readonly byId: ReadonlyMap<string, PrismGameEntry>;
  readonly topEarningCount: number;
}

export interface PrismPlayFileResult {
  readonly bytes: Buffer;
  readonly mimeType: string;
  readonly etag: string;
  readonly sizeBytes: number;
  readonly cacheControl: string;
}

export interface PrismBundleZipResult {
  readonly bytes: Buffer;
  readonly mimeType: string;
  readonly etag: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly cacheControl: string;
}

export interface PrismBundleMeta {
  readonly bundleSha256: string;
  readonly bundleBytes: number;
}

export interface PrismGameCatalogOptions {
  publicOrigin?: string;
  internalOrigin?: string;
  cacheDir?: string;
  maxCacheBytes?: number;
  retirementGraceMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
  retryMs?: number;
  firstLoadWaitMs?: number;
  onRefreshError?: (error: unknown) => void;
  onPublicationChanged?: (snapshot: PrismGamePublicationSnapshot) => unknown;
}

interface MaterializedGame {
  readonly id: string;
  readonly sha256: string;
  readonly bundleSha256: string;
  readonly bundleBytes: number;
  readonly unpackedDir: string;
  readonly unpackedDirName: string;
  readonly bundleZipPath: string;
  readonly bundleZipName: string;
}

interface ReadyMarker {
  artifactSha256: string;
  bundleSha256: string;
  bundleBytes: number;
}

function parseReadyMarker(raw: string): ReadyMarker | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<ReadyMarker>;
      if (
        typeof parsed.artifactSha256 === 'string' && isSha256Hex(parsed.artifactSha256)
        && typeof parsed.bundleSha256 === 'string' && isSha256Hex(parsed.bundleSha256)
        && typeof parsed.bundleBytes === 'number' && Number.isSafeInteger(parsed.bundleBytes) && parsed.bundleBytes > 0
      ) {
        return {
          artifactSha256: parsed.artifactSha256,
          bundleSha256: parsed.bundleSha256,
          bundleBytes: parsed.bundleBytes,
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

async function computeDirectoryBytes(dir: string): Promise<number> {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await computeDirectoryBytes(full);
    } else if (entry.isFile()) {
      const info = await lstat(full).catch(() => null);
      if (info) total += info.size;
    }
  }
  return total;
}

function normalizeOriginUrl(raw: string, label: string): string {
  const url = new URL(raw.trim());
  assert(
    url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
    `${label} must be an HTTPS origin without path, credentials, query, or hash`,
  );
  return url.origin;
}

export function normalizePrismLocaleKey(locale: string): string {
  const trimmed = locale.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'pt-br') return 'pt-BR';
  if (lower === 'zh-cn') return 'zh-CN';
  if (lower === 'zh-tw') return 'zh-TW';
  if (lower === 'zh-hk') return 'zh-HK';
  return trimmed;
}

function parseContentAddressedFileUrl(raw: unknown, allowedOrigins: ReadonlySet<string>): { url: string; sha256: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!allowedOrigins.has(parsed.origin) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  const match = /^\/files\/([a-f0-9]{64})$/.exec(parsed.pathname);
  if (!match) return null;
  const canonical = `${parsed.origin}/files/${match[1]}`;
  return trimmed === canonical ? { url: canonical, sha256: match[1] } : null;
}

function extractPublicPromptFilePins(text: unknown, allowedOrigins: ReadonlySet<string>): Array<{ url: string; sha256: string }> {
  if (typeof text !== 'string' || !text) return [];
  const pins: Array<{ url: string; sha256: string }> = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/https:\/\/[^\s"'<>)]+\/files\/([a-f0-9]{64})\b/g)) {
    const parsed = parseContentAddressedFileUrl(match[0], allowedOrigins);
    if (parsed && !seen.has(parsed.sha256)) {
      seen.add(parsed.sha256);
      pins.push(parsed);
    }
  }
  return pins;
}

const GENRE_MAP: Readonly<Record<string, { genre: GameGenre; genreId?: GameCatalogGenre }>> = {
  shooter: { genre: 'shooter', genreId: 'shooter' },
  '射击': { genre: 'shooter', genreId: 'shooter' },
  platformer: { genre: 'platformer', genreId: 'platformer' },
  '平台跳跃': { genre: 'platformer', genreId: 'platformer' },
  story: { genre: 'story', genreId: 'story' },
  'visual novel': { genre: 'story', genreId: 'story' },
  'interactive story': { genre: 'story', genreId: 'story' },
  '互动故事': { genre: 'story', genreId: 'story' },
  casual: { genre: 'casual', genreId: 'casual' },
  'casual & puzzle': { genre: 'casual', genreId: 'casual' },
  '休闲与益智': { genre: 'casual', genreId: 'casual' },
  puzzle: { genre: 'casual', genreId: 'puzzle' },
  racing: { genre: 'racing', genreId: 'racing' },
  '竞速': { genre: 'racing', genreId: 'racing' },
  horror: { genre: 'horror', genreId: 'horror' },
  '恐怖': { genre: 'horror', genreId: 'horror' },
  strategy: { genre: 'strategy', genreId: 'strategy' },
  '策略': { genre: 'strategy', genreId: 'strategy' },
  simulation: { genre: 'casual', genreId: 'simulation' },
  '模拟经营': { genre: 'casual', genreId: 'simulation' },
  arcade: { genre: 'casual', genreId: 'arcade' },
  '街机': { genre: 'casual', genreId: 'arcade' },
  rpg: { genre: 'strategy', genreId: 'rpg' },
  roguelike: { genre: 'strategy', genreId: 'roguelike' },
  'roguelike games': { genre: 'strategy', genreId: 'roguelike' },
};

const STYLE_MAP: Readonly<Record<string, GameStyle>> = {
  pixel: 'pixel',
  'pixel art': 'pixel',
  '像素': 'pixel',
  minimal: 'minimal',
  minimalist: 'minimal',
  '极简': 'minimal',
  ascii: 'ascii',
  'ascii art': 'ascii',
  '字符画': 'ascii',
  voxel: 'voxel',
  '体素': 'voxel',
  anime: 'anime',
  '动漫': 'anime',
  '3d': '3d',
};

function resolveGenre(rawGenreId: unknown, rawGenre: unknown): { genre: GameGenre; genreId?: GameCatalogGenre } {
  const normalizedGenreId = typeof rawGenreId === 'string' ? rawGenreId.trim().toLowerCase() : '';
  if (normalizedGenreId && catalogGenreSet.has(normalizedGenreId)) {
    const mapped = GENRE_MAP[normalizedGenreId];
    return {
      genre: mapped?.genre ?? (legacyGenreSet.has(normalizedGenreId) ? (normalizedGenreId as GameGenre) : 'casual'),
      genreId: normalizedGenreId as GameCatalogGenre,
    };
  }
  const normalizedLabel = typeof rawGenre === 'string' ? rawGenre.trim().toLowerCase() : '';
  if (normalizedLabel && Object.hasOwn(GENRE_MAP, normalizedLabel)) {
    return GENRE_MAP[normalizedLabel];
  }
  return { genre: 'casual' };
}

function resolveStyle(rawStyle: unknown): GameStyle | null {
  if (typeof rawStyle !== 'string') return null;
  const normalized = rawStyle.trim().toLowerCase();
  if (!normalized) return null;
  if (styleSet.has(normalized)) return normalized as GameStyle;
  return Object.hasOwn(STYLE_MAP, normalized) ? STYLE_MAP[normalized] : null;
}

function isZipBuffer(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

async function pathExists(target: string): Promise<boolean> {
  return access(target).then(() => true, (error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  });
}

function isSafeRelativePlayPath(relative: string): boolean {
  if (!relative || relative.length > 320 || /[\\\x00-\x1f]/.test(relative)) return false;
  const parts = relative.split('/');
  return parts.every((part) => part.length > 0 && part !== '.' && part !== '..' && !part.startsWith('.') && !part.includes(':'));
}

async function resolveContainedFile(rootDir: string, relativePath: string): Promise<string | null> {
  if (!isSafeRelativePlayPath(relativePath)) return null;
  const resolvedRoot = await realpath(rootDir).catch(() => null);
  if (!resolvedRoot) return null;
  let current = resolvedRoot;
  for (const segment of relativePath.split('/')) {
    current = path.join(current, segment);
    const info = await lstat(current).catch(() => null);
    if (!info || info.isSymbolicLink()) return null;
  }
  const resolvedTarget = await realpath(current).catch(() => null);
  if (!resolvedTarget || !resolvedTarget.startsWith(resolvedRoot + path.sep)) return null;
  const info = await lstat(resolvedTarget).catch(() => null);
  if (!info || !info.isFile()) return null;
  return resolvedTarget;
}

export function parsePrismGamePublication(
  value: unknown,
  environment: PrismEnvironment,
  options: { publicOrigin?: string; internalOrigin?: string } = {},
): PrismGamePublicationSnapshot {
  const pubSchema = manifestIdentitySchema.extend({
    mainVersion: z.literal('v2').optional(),
    content: z.record(localeName, z.object({
      pageId: z.literal('templates.game').optional(),
      games: z.array(z.record(z.string(), z.unknown())),
    })),
  });

  const data = pubSchema.parse(value);
  assert.equal(data.environment, environment, 'Unexpected Prism game publication environment');

  const allowedPublicOrigins = new Set<string>([DEFAULT_PRISM_PROD_PUBLIC_ORIGIN]);
  if (options.publicOrigin) allowedPublicOrigins.add(normalizeOriginUrl(options.publicOrigin, 'PRISM_PUBLIC_ORIGIN'));

  const allowedInternalOrigins = new Set<string>();
  if (options.internalOrigin) allowedInternalOrigins.add(normalizeOriginUrl(options.internalOrigin, 'PRISM_INTERNAL_ORIGIN'));

  const localeKeys = Object.keys(data.content);
  assert(localeKeys.length > 0, 'Prism game publication contains no locales');
  const primaryLocale = localeKeys.includes('en')
    ? 'en'
    : localeKeys.includes(data.defaultLocale)
      ? data.defaultLocale
      : localeKeys[0];

  const translationsById = new Map<string, Map<string, RawPrismGameRow>>();
  const orderedIds: string[] = [];
  const seenOrdered = new Set<string>();

  for (const rawLocale of [primaryLocale, ...localeKeys.filter((loc) => loc !== primaryLocale)]) {
    const page = data.content[rawLocale];
    const normalizedLocale = normalizePrismLocaleKey(rawLocale);
    for (const rawItem of page.games) {
      const row = rawItem as RawPrismGameRow;
      if (typeof row.id !== 'string' || !GAME_TEMPLATE_ID_PATTERN.test(row.id)) continue;
      if (!isListedGameTemplate(row.id)) continue;
      let perLocale = translationsById.get(row.id);
      if (!perLocale) {
        perLocale = new Map();
        translationsById.set(row.id, perLocale);
      }
      if (!perLocale.has(normalizedLocale)) {
        perLocale.set(normalizedLocale, row);
      }
      if (!seenOrdered.has(row.id)) {
        seenOrdered.add(row.id);
        orderedIds.push(row.id);
      }
    }
  }

  const entries: PrismGameEntry[] = [];
  const byId = new Map<string, PrismGameEntry>();
  let topEarningCount = 0;
  const normalizedPrimaryLocale = normalizePrismLocaleKey(primaryLocale);

  for (const id of orderedIds) {
    const perLocale = translationsById.get(id);
    if (!perLocale) continue;
    const primary = perLocale.get(normalizedPrimaryLocale) ?? perLocale.values().next().value;
    if (!primary) continue;

    // Respect visibility from primary locale (or hide if every locale marks it hidden).
    if (primary.isVisible === false) continue;

    const i18n: Record<string, { title?: string; description?: string; controls?: string }> = {};
    let internalArtifact: PrismGameArtifact | null = null;
    let promptPublicArtifact: PrismGameArtifact | null = null;
    let directPublicArtifact: PrismGameArtifact | null = null;
    let cover: string | null = null;
    let genreCandidate: { genreId?: unknown; genre?: unknown } = { genreId: primary.genreId, genre: primary.genre };
    let styleCandidate: unknown = primary.style;
    let orientationCandidate: 'portrait' | 'landscape' | undefined =
      primary.orientation === 'portrait' || primary.orientation === 'landscape' ? primary.orientation : undefined;
    const tagIdSet = new Set<string>();
    const tagSet = new Set<string>();
    let topEarning = false;

    for (const [locale, row] of perLocale) {
      if (row.isVisible !== false) {
        const title = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : undefined;
        const description = typeof row.summary === 'string' && row.summary.trim() ? row.summary.trim() : undefined;
        const controls = typeof row.controls === 'string' && row.controls.trim() ? row.controls.trim() : undefined;
        if (title || description || controls) {
          i18n[locale] = {
            ...(title ? { title } : {}),
            ...(description ? { description } : {}),
            ...(controls ? { controls } : {}),
          };
        }
      }

      if (!cover) {
        const coverPin = parseContentAddressedFileUrl(row.coverImageUrl, allowedPublicOrigins);
        if (coverPin) cover = coverPin.url;
      }

      if (!genreCandidate.genreId && row.genreId) genreCandidate = { ...genreCandidate, genreId: row.genreId };
      if (!genreCandidate.genre && row.genre) genreCandidate = { ...genreCandidate, genre: row.genre };
      if (!styleCandidate && row.style) styleCandidate = row.style;
      if (!orientationCandidate && (row.orientation === 'portrait' || row.orientation === 'landscape')) {
        orientationCandidate = row.orientation;
      }

      if (Array.isArray(row.tagIds)) {
        for (const tagId of row.tagIds) {
          if (typeof tagId === 'string' && tagId.length <= 64 && GAME_TAG_ID_RE.test(tagId)) {
            tagIdSet.add(tagId);
          }
        }
      }

      if (Array.isArray(row.tags)) {
        for (const tag of row.tags) {
          if (typeof tag === 'string' && tag.trim()) {
            tagSet.add(tag.trim());
          }
        }
      }

      if (Array.isArray(row.badges)) {
        for (const badge of row.badges) {
          if (typeof badge === 'string' && badge.trim().toLowerCase() === 'top-earning') {
            topEarning = true;
          }
        }
      }

      if (!internalArtifact && allowedInternalOrigins.size > 0) {
        const pin = parseContentAddressedFileUrl(row.source, allowedInternalOrigins);
        if (pin) internalArtifact = { url: pin.url, sha256: pin.sha256, sourceKind: 'internal' };
      }

      if (!promptPublicArtifact) {
        const promptPins = extractPublicPromptFilePins(row.creationPrompt, allowedPublicOrigins);
        if (promptPins.length > 0) {
          promptPublicArtifact = { url: promptPins[0].url, sha256: promptPins[0].sha256, sourceKind: 'public' };
        }
      }

      if (!directPublicArtifact) {
        const urlPin = parseContentAddressedFileUrl(row.url, allowedPublicOrigins);
        if (urlPin) directPublicArtifact = { url: urlPin.url, sha256: urlPin.sha256, sourceKind: 'public' };
      }
    }

    const tags = [...tagSet];
    if (topEarning || isTopEarningGameTags(tags)) {
      topEarning = true;
      if (!isTopEarningGameTags(tags)) tags.push(TOP_EARNING_GAME_TAG);
    }
    if (topEarning) topEarningCount += 1;

    const { genre, genreId } = resolveGenre(genreCandidate.genreId, genreCandidate.genre);
    const style = resolveStyle(styleCandidate);
    const maxPlayers = typeof primary.playerCount === 'number' && Number.isSafeInteger(primary.playerCount) && primary.playerCount >= 1
      ? primary.playerCount
      : 1;

    const title = typeof primary.name === 'string' && primary.name.trim() ? primary.name.trim() : id;
    const description = typeof primary.summary === 'string' ? primary.summary : '';
    const controls = typeof primary.controls === 'string' ? primary.controls : '';
    const artifact = internalArtifact ?? promptPublicArtifact ?? directPublicArtifact;

    const entry: PrismGameEntry = {
      id,
      title,
      description,
      controls,
      genre,
      ...(genreId ? { genreId } : {}),
      style,
      ...(orientationCandidate ? { orientation: orientationCandidate } : {}),
      multiplayer: maxPlayers > 1,
      maxPlayers,
      ...(primary.playableAd === true ? { playableAd: true } : {}),
      cover,
      ...(tags.length > 0 ? { tags } : {}),
      ...(tagIdSet.size > 0 ? { tagIds: [...tagIdSet] } : {}),
      topEarning,
      plays: typeof primary.plays === 'number' && Number.isFinite(primary.plays) ? primary.plays : 0,
      likes: typeof primary.likes === 'number' && Number.isFinite(primary.likes) ? primary.likes : 0,
      dislikes: typeof primary.dislikes === 'number' && Number.isFinite(primary.dislikes) ? primary.dislikes : 0,
      ...(Object.keys(i18n).length > 0 ? { i18n } : {}),
      createdAt: typeof primary.createdAt === 'string' ? primary.createdAt : '2026-11-25T00:00:00.000Z',
      updatedAt: typeof primary.updatedAt === 'string' ? primary.updatedAt : '2026-11-25T00:00:00.000Z',
      artifact,
    };

    entries.push(entry);
    byId.set(id, entry);
  }

  entries.sort((a, b) => compareGameCatalogOrder(
    { id: a.id, plays: a.plays },
    { id: b.id, plays: b.plays },
  ));

  return {
    environment,
    publicationId: data.publicationId,
    version: data.version,
    generation: data.generation,
    catalogVersion: `prism-game:${environment}:${data.publicationId}`,
    entries,
    byId,
    topEarningCount,
  };
}

async function readGamePublication(
  environment: PrismEnvironment,
  publicOrigin: string,
  internalOrigin: string | undefined,
  fetchImpl: typeof fetch,
  cached?: PrismGamePublicationSnapshot,
): Promise<PrismGamePublicationSnapshot> {
  const channelPath = `/resources/${PRISM_GAME_RESOURCE_ID}/channels/default`;
  const controller = new AbortController();
  const requestOptions = {
    redirect: 'error',
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
  } as const;

  try {
    const manifestResponse = await fetchImpl(publicOrigin + channelPath + '/manifest.json', requestOptions);
    const manifestBytes = await boundedMediaBody(manifestResponse, 128 * 1024);
    const manifest = manifestSchema.parse(JSON.parse(manifestBytes.toString('utf8')));
    assert.equal(manifest.environment, environment, 'Unexpected Prism game manifest environment');

    const versionPrefix = channelPath + '/versions/';
    const address = decodeURIComponent(manifest.mainUrl.split('/')[6] ?? '');
    assert(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,511}$/.test(address), 'Invalid Prism game version address');
    const versionPath = versionPrefix + encodeURIComponent(address);
    assert.equal(manifest.mainUrl, versionPath + '/main.json', 'Invalid Prism game version path');

    const seenLocales = new Set<string>();
    let totalBytes = 0;
    for (const entry of manifest.contents) {
      const lower = entry.locale.toLowerCase();
      assert(!seenLocales.has(lower), 'Duplicate Prism game manifest locale');
      seenLocales.add(lower);
      assert.equal(entry.contentUrl, `${versionPath}/${entry.locale}.json`, 'Invalid Prism game locale path');
      totalBytes += entry.byteLength;
    }
    assert(manifest.contents.some((entry) => entry.locale === manifest.defaultLocale), 'Default locale missing from Prism game manifest');
    assert(totalBytes <= MAX_PUBLICATION_BYTES, 'Prism game publication exceeds maximum bytes');

    if (cached && cached.publicationId === manifest.publicationId && cached.generation === manifest.generation) {
      return cached;
    }

    // Fetch the canonical atomic publication JSON (`channels/default/main.json`), matching
    // `opengame/shared/prism-game-templates.ts`, while pinning identity against `manifest.json`.
    const mainResponse = await fetchImpl(publicOrigin + channelPath + '/main.json', requestOptions);
    const mainBytes = await boundedMediaBody(mainResponse, MAX_PUBLICATION_BYTES);
    const mainPayload = JSON.parse(mainBytes.toString('utf8')) as Record<string, unknown>;
    assert.equal(mainPayload.publicationId, manifest.publicationId, 'Prism game main.json publicationId mismatch');
    return parsePrismGamePublication(mainPayload, environment, { publicOrigin, internalOrigin });
  } finally {
    controller.abort();
  }
}

function synthesizeGameJson(entry: PrismGameEntry): Buffer {
  const payload = {
    id: entry.id,
    title: entry.title,
    description: entry.description,
    genre: entry.genre,
    ...(entry.genreId ? { genreId: entry.genreId } : {}),
    style: entry.style,
    setting: null,
    multiplayer: entry.multiplayer,
    maxPlayers: entry.maxPlayers,
    ...(entry.orientation ? { orientation: entry.orientation } : {}),
    status: 'published',
    cover: entry.cover,
    entry: 'index.html',
    controls: entry.controls,
    ...(entry.tags ? { tags: entry.tags } : {}),
    ...(entry.tagIds ? { tagIds: entry.tagIds } : {}),
    ...(entry.i18n ? { i18n: entry.i18n } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * Dynamic Prism-backed game template catalog with on-demand archive materialization
 * into a pod-local cache directory. Follows the same non-blocking refresh contract
 * as `PrismMotionCatalog`.
 */
export class PrismGameCatalog {
  private readonly environment: PrismEnvironment;
  private readonly publicOrigin: string;
  private readonly internalOrigin?: string;
  private readonly cacheDir: string;
  private readonly maxCacheBytes: number;
  private readonly retirementGraceMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly retryMs: number;
  private readonly firstLoadWaitMs: number;
  private readonly onRefreshError?: (error: unknown) => void;
  private readonly onPublicationChanged?: (snapshot: PrismGamePublicationSnapshot) => unknown;

  private cached?: PrismGamePublicationSnapshot;
  private pending?: Promise<void>;
  private checkAfter = 0;
  private readonly inflightMaterializations = new Map<string, Promise<MaterializedGame>>();
  private readonly bundleMetaCache = new Map<string, PrismBundleMeta>();
  private readonly activeCacheKeys = new Map<string, number>();
  private readonly evictingCacheKeys = new Set<string>();
  private activeMaterializations = 0;
  private readonly materializationWaiters: Array<() => void> = [];
  private cleanupPromise: Promise<void> | null = null;

  constructor(environment: PrismEnvironment, options: PrismGameCatalogOptions = {}) {
    assert(environment === 'dev' || environment === 'prod', 'Unknown Prism environment');
    const configuredPublic = options.publicOrigin
      ?? (environment === 'prod' ? DEFAULT_PRISM_PROD_PUBLIC_ORIGIN : undefined);
    assert(configuredPublic, 'Set PRISM_PUBLIC_ORIGIN for the dev catalog');
    this.environment = environment;
    this.publicOrigin = normalizeOriginUrl(configuredPublic, 'PRISM_PUBLIC_ORIGIN');
    this.internalOrigin = options.internalOrigin
      ? normalizeOriginUrl(options.internalOrigin, 'PRISM_INTERNAL_ORIGIN')
      : undefined;
    this.cacheDir = path.resolve(options.cacheDir?.trim() || DEFAULT_PRISM_GAME_CACHE_DIR);
    this.maxCacheBytes = options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
    this.retirementGraceMs = options.retirementGraceMs ?? RETIREMENT_GRACE_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? 5 * 60_000;
    this.retryMs = options.retryMs ?? 30_000;
    this.firstLoadWaitMs = options.firstLoadWaitMs ?? 15_000;
    this.onRefreshError = options.onRefreshError;
    this.onPublicationChanged = options.onPublicationChanged;
  }

  getPublication(): PrismGamePublicationSnapshot | undefined {
    if (!this.pending && this.now() >= this.checkAfter) {
      this.pending = this.refresh();
    }
    return this.cached;
  }

  async getSnapshot({ requirePublication = true } = {}): Promise<PrismGamePublicationSnapshot> {
    const existing = this.getPublication();
    if (existing) return existing;

    if (this.pending) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.pending,
        new Promise<void>((resolve) => { timer = setTimeout(resolve, this.firstLoadWaitMs); }),
      ]);
      if (timer) clearTimeout(timer);
    }

    if (this.cached) return this.cached;
    if (requirePublication) {
      throw new CloudError('SERVICE_UNAVAILABLE', 'Game template catalog is not ready yet. Retry shortly.', {
        status: 503,
        applied: false,
      });
    }
    return {
      environment: this.environment,
      publicationId: '00000000-0000-0000-0000-000000000000',
      version: '0.0.0',
      generation: 0,
      catalogVersion: `prism-game:${this.environment}:pending`,
      entries: [],
      byId: new Map(),
      topEarningCount: 0,
    };
  }

  private async refresh(): Promise<void> {
    try {
      const prev = this.cached;
      const next = await readGamePublication(
        this.environment,
        this.publicOrigin,
        this.internalOrigin,
        this.fetchImpl,
        prev,
      );
      this.cached = next;
      this.checkAfter = this.now() + this.ttlMs;
      if (next !== prev && next.entries.length > 0 && this.onPublicationChanged) {
        void Promise.resolve(this.onPublicationChanged(next)).catch((error) => {
          this.onRefreshError?.(error);
        });
      }
      void this.enforceCacheBudget(next).catch((error) => {
        this.onRefreshError?.(error);
      });
    } catch (error) {
      this.checkAfter = this.now() + this.retryMs;
      this.onRefreshError?.(error);
    } finally {
      this.pending = undefined;
    }
  }

  getCachedBundleMeta(id: string, artifactSha256: string): PrismBundleMeta | undefined {
    return this.bundleMetaCache.get(`${id}:${artifactSha256}`);
  }

  async resolveBundleMeta(id: string): Promise<PrismBundleMeta | null> {
    if (typeof id !== 'string' || !GAME_TEMPLATE_ID_PATTERN.test(id) || !isListedGameTemplate(id)) {
      return null;
    }
    const snapshot = await this.getSnapshot({ requirePublication: true });
    const entry = snapshot.byId.get(id);
    if (!entry?.artifact) return null;
    const cacheKey = `${entry.id}:${entry.artifact.sha256}`;
    const cached = this.bundleMetaCache.get(cacheKey);
    if (cached) return cached;
    const materialized = await this.materializeGame(entry.id);
    return {
      bundleSha256: materialized.bundleSha256,
      bundleBytes: materialized.bundleBytes,
    };
  }

  private async withMaterializationSlot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.activeMaterializations >= MAX_CONCURRENT_MATERIALIZATIONS) {
      await new Promise<void>((resolve) => {
        this.materializationWaiters.push(resolve);
      });
    }
    this.activeMaterializations += 1;
    try {
      return await fn();
    } finally {
      this.activeMaterializations -= 1;
      const next = this.materializationWaiters.shift();
      next?.();
    }
  }

  /**
   * Synchronously acquires active read pins for `keys` iff none of them are currently
   * selected for eviction. Because JS executes the check + increment without awaiting,
   * an entry can never both be evicted and acquired by a concurrent reader.
   */
  private tryAcquireCachePin(keys: readonly string[]): (() => void) | null {
    for (const key of keys) {
      if (this.evictingCacheKeys.has(key)) return null;
    }
    for (const key of keys) {
      this.activeCacheKeys.set(key, (this.activeCacheKeys.get(key) ?? 0) + 1);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const key of keys) {
        const next = (this.activeCacheKeys.get(key) ?? 1) - 1;
        if (next <= 0) this.activeCacheKeys.delete(key);
        else this.activeCacheKeys.set(key, next);
      }
    };
  }

  private async acquireCachePinAfterEviction(keys: readonly string[]): Promise<() => void> {
    while (true) {
      const release = this.tryAcquireCachePin(keys);
      if (release) return release;
      if (this.cleanupPromise) {
        await this.cleanupPromise;
      } else {
        await Promise.resolve();
      }
    }
  }

  private async findCachedMaterialization(id: string, pinnedArtifactSha: string): Promise<MaterializedGame | null> {
    const objectsDir = path.join(this.cacheDir, 'objects');
    const unpackedRoot = path.join(this.cacheDir, 'unpacked');
    const unpackedDirName = `${id}-${pinnedArtifactSha.slice(0, 16)}`;
    const unpackedDir = path.join(unpackedRoot, unpackedDirName);
    const readyPath = path.join(unpackedDir, '.ready');
    const bundleZipName = `${pinnedArtifactSha}.zip`;
    const bundleZipPath = path.join(objectsDir, bundleZipName);

    const release = this.tryAcquireCachePin([unpackedDirName, bundleZipName]);
    if (!release) return null;
    try {
      if (!(await pathExists(readyPath)) || !(await pathExists(bundleZipPath))) return null;
      const marker = parseReadyMarker(await readFile(readyPath, 'utf8').catch(() => ''));
      if (!marker || marker.artifactSha256 !== pinnedArtifactSha) return null;
      if (!(await pathExists(path.join(unpackedDir, 'index.html')))) return null;

      const nowDate = new Date(this.now());
      void utimes(unpackedDir, nowDate, nowDate).catch(() => undefined);
      void utimes(bundleZipPath, nowDate, nowDate).catch(() => undefined);
      this.bundleMetaCache.set(`${id}:${pinnedArtifactSha}`, {
        bundleSha256: marker.bundleSha256,
        bundleBytes: marker.bundleBytes,
      });
      return {
        id,
        sha256: pinnedArtifactSha,
        bundleSha256: marker.bundleSha256,
        bundleBytes: marker.bundleBytes,
        unpackedDir,
        unpackedDirName,
        bundleZipPath,
        bundleZipName,
      };
    } finally {
      release();
    }
  }

  private async materializeEntry(entry: PrismGameEntry, artifact: PrismGameArtifact): Promise<MaterializedGame> {
    // Fast-path warm disk cache hit BEFORE acquiring a cold-download slot so 4 slow cold fetches
    // can never stall reads for already-cached games.
    const cached = await this.findCachedMaterialization(entry.id, artifact.sha256);
    if (cached) return cached;

    const key = `${entry.id}:${artifact.sha256}`;
    const existing = this.inflightMaterializations.get(key);
    if (existing) return existing;

    const promise = this.withMaterializationSlot(() => this.ensureMaterialized(entry, artifact)).finally(() => {
      this.inflightMaterializations.delete(key);
    });
    this.inflightMaterializations.set(key, promise);
    return promise;
  }

  async materializeGame(id: string): Promise<MaterializedGame> {
    if (typeof id !== 'string' || !GAME_TEMPLATE_ID_PATTERN.test(id) || !isListedGameTemplate(id)) {
      throw new CloudError('NOT_FOUND', `Game template '${id}' not found`, { status: 404, applied: false });
    }
    const snapshot = await this.getSnapshot({ requirePublication: true });
    const entry = snapshot.byId.get(id);
    if (!entry || !entry.artifact) {
      throw new CloudError('NOT_FOUND', `Playable source for game template '${id}' is unavailable`, {
        status: 404,
        applied: false,
      });
    }
    return this.materializeEntry(entry, entry.artifact);
  }

  private async ensureMaterialized(entry: PrismGameEntry, artifact: PrismGameArtifact): Promise<MaterializedGame> {
    const existing = await this.findCachedMaterialization(entry.id, artifact.sha256);
    if (existing) return existing;

    const objectsDir = path.join(this.cacheDir, 'objects');
    const unpackedRoot = path.join(this.cacheDir, 'unpacked');
    const bundleZipName = `${artifact.sha256}.zip`;
    const bundleZipPath = path.join(objectsDir, bundleZipName);
    const unpackedDirName = `${entry.id}-${artifact.sha256.slice(0, 16)}`;
    const unpackedDir = path.join(unpackedRoot, unpackedDirName);

    const releaseWritePin = await this.acquireCachePinAfterEviction([unpackedDirName, bundleZipName]);
    let materialized: MaterializedGame;
    try {
      const rechecked = await this.findCachedMaterialization(entry.id, artifact.sha256);
      if (rechecked) return rechecked;

      await mkdir(objectsDir, { recursive: true });
      await mkdir(unpackedRoot, { recursive: true });

      let rawBytes: Buffer;
      try {
        const response = await this.fetchImpl(artifact.url, {
          redirect: 'error',
          signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS),
        });
        rawBytes = await boundedMediaBody(response, MAX_GAME_BUNDLE_BYTES);
      } catch (error) {
        throw new CloudError(
          'TEMPLATE_MEDIA_UNAVAILABLE',
          `Failed to fetch game template '${entry.id}' from Prism storage`,
          { status: 502, applied: false, details: { reason: error instanceof Error ? error.message : String(error) } },
        );
      }

      const actualDigest = mediaDigest(rawBytes);
      if (actualDigest !== artifact.sha256) {
        throw new CloudError('TEMPLATE_MEDIA_UNAVAILABLE', `Integrity check failed for game template '${entry.id}'`, {
          status: 502,
          applied: false,
        });
      }

      let fileMap: Map<string, Buffer>;
      let zipBytes: Buffer;

      if (isZipBuffer(rawBytes)) {
        const unzipped = readProjectZip(rawBytes);
        fileMap = new Map();
        for (const [relative, data] of unzipped) {
          if (!includedGameBundlePath(relative)) continue;
          fileMap.set(relative, data);
        }
        const rawIndex = fileMap.get('index.html');
        if (!rawIndex) {
          throw new CloudError('TEMPLATE_MEDIA_UNAVAILABLE', `Game template archive '${entry.id}' is missing index.html`, {
            status: 502,
            applied: false,
          });
        }
        const prepared = prepareStaticPlayHtml(rawIndex, entry.id);
        fileMap.set('index.html', prepared.html);
        if (!fileMap.has('game.json')) {
          fileMap.set('game.json', synthesizeGameJson(entry));
        }
        zipBytes = rawBytes;
      } else {
        const prepared = prepareStaticPlayHtml(rawBytes, entry.id);
        const gameJson = synthesizeGameJson(entry);
        fileMap = new Map<string, Buffer>([
          ['index.html', prepared.html],
          ['game.json', gameJson],
        ]);
        zipBytes = deflateZip([
          { name: 'index.html', data: rawBytes },
          { name: 'game.json', data: gameJson },
        ]);
      }

      const bundleSha256 = isZipBuffer(rawBytes) ? artifact.sha256 : mediaDigest(zipBytes);
      const bundleBytes = zipBytes.byteLength;

      const tmpZip = `${bundleZipPath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
      try {
        await writeFile(tmpZip, zipBytes);
        await rename(tmpZip, bundleZipPath);
      } finally {
        await rm(tmpZip, { force: true }).catch(() => undefined);
      }

      const tmpDir = path.join(unpackedRoot, `.stage-${entry.id}-${process.pid}-${Math.random().toString(16).slice(2)}`);
      try {
        await mkdir(tmpDir, { recursive: true });
        for (const [relative, data] of fileMap) {
          if (!isSafeRelativePlayPath(relative)) continue;
          const dest = path.join(tmpDir, relative);
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, data);
        }
        const readyPayload: ReadyMarker = {
          artifactSha256: artifact.sha256,
          bundleSha256,
          bundleBytes,
        };
        await writeFile(path.join(tmpDir, '.ready'), `${JSON.stringify(readyPayload)}\n`, 'utf8');
        await rm(unpackedDir, { recursive: true, force: true });
        await rename(tmpDir, unpackedDir);
        const nowDate = new Date(this.now());
        await utimes(unpackedDir, nowDate, nowDate).catch(() => undefined);
        await utimes(bundleZipPath, nowDate, nowDate).catch(() => undefined);
      } finally {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      }

      this.bundleMetaCache.set(`${entry.id}:${artifact.sha256}`, { bundleSha256, bundleBytes });

      materialized = {
        id: entry.id,
        sha256: artifact.sha256,
        bundleSha256,
        bundleBytes,
        unpackedDir,
        unpackedDirName,
        bundleZipPath,
        bundleZipName,
      };
    } finally {
      releaseWritePin();
    }

    await this.enforceCacheBudget(this.cached, new Set([unpackedDirName, bundleZipName])).catch((error) => {
      this.onRefreshError?.(error);
    });

    return materialized;
  }

  async readPlayFile(id: string, rawRelativePath: string): Promise<PrismPlayFileResult> {
    const trimmed = rawRelativePath.replace(/^\/+/, '').replace(/\/+$/, '');
    const pinnedMatch = PINNED_PLAY_PATH_RE.exec(trimmed);
    const pinnedSha = pinnedMatch?.[1];
    const cleanPath = (pinnedMatch ? (pinnedMatch[2] ?? '') : trimmed).replace(/^\/+/, '') || 'index.html';

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let materialized: MaterializedGame;
      if (pinnedSha) {
        if (typeof id !== 'string' || !GAME_TEMPLATE_ID_PATTERN.test(id) || !isListedGameTemplate(id)) {
          throw new CloudError('NOT_FOUND', `Game template '${id}' not found`, { status: 404, applied: false });
        }
        const snapshot = await this.getSnapshot({ requirePublication: true });
        const entry = snapshot.byId.get(id);
        if (entry?.artifact?.sha256 === pinnedSha) {
          // Materialize the exact checked entry/artifact directly so an interleaved publication
          // refresh can never serve a new artifact under an older immutable pinned URL.
          materialized = await this.materializeEntry(entry, entry.artifact);
        } else {
          const cached = await this.findCachedMaterialization(id, pinnedSha);
          if (!cached) {
            throw new CloudError('NOT_FOUND', `Pinned game asset '${id}@${pinnedSha.slice(0, 12)}' not found`, {
              status: 404,
              applied: false,
            });
          }
          materialized = cached;
        }
        if (materialized.sha256 !== pinnedSha) {
          throw new CloudError('NOT_FOUND', `Pinned game asset '${id}@${pinnedSha.slice(0, 12)}' not found`, {
            status: 404,
            applied: false,
          });
        }
      } else {
        materialized = await this.materializeGame(id);
      }

      const releasePin = this.tryAcquireCachePin([materialized.unpackedDirName, materialized.bundleZipName]);
      if (!releasePin) {
        if (this.cleanupPromise) await this.cleanupPromise;
        continue;
      }
      try {
        if (!(await pathExists(path.join(materialized.unpackedDir, '.ready')))) {
          if (attempt === 0) continue;
          throw new CloudError('NOT_FOUND', `Game play asset '${id}/${cleanPath}' not found`, {
            status: 404,
            applied: false,
          });
        }
        const resolved = await resolveContainedFile(materialized.unpackedDir, cleanPath);
        if (!resolved) {
          throw new CloudError('NOT_FOUND', `Game play asset '${id}/${cleanPath}' not found`, {
            status: 404,
            applied: false,
          });
        }
        const bytes = await readFile(resolved);
        const nowDate = new Date(this.now());
        void utimes(materialized.unpackedDir, nowDate, nowDate).catch(() => undefined);
        const etag = `"sha256:${createHash('sha256').update(bytes).digest('hex')}"`;
        return {
          bytes,
          mimeType: contentTypeForStaticGamePath(cleanPath),
          etag,
          sizeBytes: bytes.byteLength,
          cacheControl: pinnedSha ? IMMUTABLE_PLAY_CACHE_CONTROL : REVALIDATE_PLAY_CACHE_CONTROL,
        };
      } finally {
        releasePin();
      }
    }

    throw new CloudError('NOT_FOUND', `Game play asset '${id}/${cleanPath}' not found`, {
      status: 404,
      applied: false,
    });
  }

  async readBundleZip(id: string, expectedBundleSha?: string): Promise<PrismBundleZipResult> {
    if (expectedBundleSha !== undefined && !isSha256Hex(expectedBundleSha)) {
      throw new CloudError('NOT_FOUND', `Invalid game bundle version for '${id}'`, { status: 404, applied: false });
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const materialized = await this.materializeGame(id);
      const releasePin = this.tryAcquireCachePin([materialized.unpackedDirName, materialized.bundleZipName]);
      if (!releasePin) {
        if (this.cleanupPromise) await this.cleanupPromise;
        continue;
      }
      try {
        if (expectedBundleSha && materialized.bundleSha256 !== expectedBundleSha) {
          const unpackedRoot = path.join(this.cacheDir, 'unpacked');
          const entries = await readdir(unpackedRoot, { withFileTypes: true }).catch(() => []);
          const prefix = `${id}-`;
          for (const item of entries) {
            if (!item.isDirectory() || !item.name.startsWith(prefix)) continue;
            const releaseFallbackDir = this.tryAcquireCachePin([item.name]);
            if (!releaseFallbackDir) continue;
            try {
              const marker = parseReadyMarker(await readFile(path.join(unpackedRoot, item.name, '.ready'), 'utf8').catch(() => ''));
              if (marker?.bundleSha256 !== expectedBundleSha) continue;
              const zipName = `${marker.artifactSha256}.zip`;
              const releaseFallbackZip = this.tryAcquireCachePin([zipName]);
              if (!releaseFallbackZip) continue;
              try {
                const candidateZip = path.join(this.cacheDir, 'objects', zipName);
                if (!(await pathExists(candidateZip))) continue;
                const bytes = await readFile(candidateZip);
                const actualSha = mediaDigest(bytes);
                if (actualSha !== expectedBundleSha) continue;
                return {
                  bytes,
                  mimeType: 'application/zip',
                  etag: `"sha256:${actualSha}"`,
                  sizeBytes: bytes.byteLength,
                  sha256: actualSha,
                  cacheControl: IMMUTABLE_BUNDLE_CACHE_CONTROL,
                };
              } finally {
                releaseFallbackZip();
              }
            } finally {
              releaseFallbackDir();
            }
          }
          throw new CloudError('NOT_FOUND', `Pinned game bundle '${id}@${expectedBundleSha.slice(0, 12)}' not found`, {
            status: 404,
            applied: false,
          });
        }
        if (!(await pathExists(materialized.bundleZipPath))) {
          if (attempt === 0) continue;
          throw new CloudError('NOT_FOUND', `Game bundle for '${id}' not found`, { status: 404, applied: false });
        }
        const bytes = await readFile(materialized.bundleZipPath);
        const nowDate = new Date(this.now());
        void utimes(materialized.bundleZipPath, nowDate, nowDate).catch(() => undefined);
        const sha256 = mediaDigest(bytes);
        if (expectedBundleSha && sha256 !== expectedBundleSha) {
          throw new CloudError('NOT_FOUND', `Pinned game bundle '${id}@${expectedBundleSha.slice(0, 12)}' not found`, {
            status: 404,
            applied: false,
          });
        }
        return {
          bytes,
          mimeType: 'application/zip',
          etag: `"sha256:${sha256}"`,
          sizeBytes: bytes.byteLength,
          sha256,
          cacheControl: expectedBundleSha ? IMMUTABLE_BUNDLE_CACHE_CONTROL : REVALIDATE_BUNDLE_CACHE_CONTROL,
        };
      } finally {
        releasePin();
      }
    }

    throw new CloudError('NOT_FOUND', `Game bundle for '${id}' not found`, { status: 404, applied: false });
  }

  /**
   * Bounds pod-local disk usage independently of Prism publication changes:
   * 1. Sweeps superseded entries older than `retirementGraceMs` whenever inactive.
   * 2. Enforces `maxCacheBytes` across ALL cached games (including current publication) via LRU eviction,
   *    re-checking live read pins synchronously before marking any entry as evicting.
   */
  async enforceCacheBudget(
    current?: PrismGamePublicationSnapshot,
    protectedKeys: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    if (this.cleanupPromise) {
      await this.cleanupPromise;
    }
    const run = this.runCacheCleanup(current, protectedKeys).finally(() => {
      if (this.cleanupPromise === run) this.cleanupPromise = null;
    });
    this.cleanupPromise = run;
    await run;
  }

  private async tryEvictCacheEntry(
    key: string,
    targetPath: string,
    kind: 'dir' | 'file',
    protectedKeys: ReadonlySet<string>,
  ): Promise<boolean> {
    if (protectedKeys.has(key) || (this.activeCacheKeys.get(key) ?? 0) > 0 || this.evictingCacheKeys.has(key)) {
      return false;
    }
    this.evictingCacheKeys.add(key);
    try {
      await rm(targetPath, { recursive: kind === 'dir', force: true }).catch(() => undefined);
      return true;
    } finally {
      this.evictingCacheKeys.delete(key);
    }
  }

  private async runCacheCleanup(
    current?: PrismGamePublicationSnapshot,
    protectedKeys: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    const cutoff = this.now() - this.retirementGraceMs;
    const retainedHashes = new Set<string>();
    const retainedDirs = new Set<string>();
    if (current) {
      for (const entry of current.entries) {
        if (!entry.artifact) continue;
        retainedHashes.add(entry.artifact.sha256);
        retainedDirs.add(`${entry.id}-${entry.artifact.sha256.slice(0, 16)}`);
      }
    }

    const unpackedRoot = path.join(this.cacheDir, 'unpacked');
    const objectsDir = path.join(this.cacheDir, 'objects');

    type CacheUnit = {
      key: string;
      kind: 'dir' | 'file';
      targetPath: string;
      bytes: number;
      mtimeMs: number;
      superseded: boolean;
    };

    const units: CacheUnit[] = [];
    const unpackedEntries = await readdir(unpackedRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of unpackedEntries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const targetPath = path.join(unpackedRoot, entry.name);
      const info = await stat(targetPath).catch(() => null);
      if (!info) continue;
      const superseded = Boolean(current) && !retainedDirs.has(entry.name);
      if (superseded && info.mtimeMs < cutoff) {
        if (await this.tryEvictCacheEntry(entry.name, targetPath, 'dir', protectedKeys)) continue;
      }
      const bytes = await computeDirectoryBytes(targetPath);
      units.push({
        key: entry.name,
        kind: 'dir',
        targetPath,
        bytes,
        mtimeMs: info.mtimeMs,
        superseded,
      });
    }

    const objectEntries = await readdir(objectsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of objectEntries) {
      if (!entry.isFile()) continue;
      const digest = /^([a-f0-9]{64})\.zip$/.exec(entry.name)?.[1];
      if (!digest) continue;
      const targetPath = path.join(objectsDir, entry.name);
      const info = await stat(targetPath).catch(() => null);
      if (!info) continue;
      const superseded = Boolean(current) && !retainedHashes.has(digest);
      if (superseded && info.mtimeMs < cutoff) {
        if (await this.tryEvictCacheEntry(entry.name, targetPath, 'file', protectedKeys)) continue;
      }
      units.push({
        key: entry.name,
        kind: 'file',
        targetPath,
        bytes: info.size,
        mtimeMs: info.mtimeMs,
        superseded,
      });
    }

    let totalBytes = units.reduce((sum, unit) => sum + unit.bytes, 0);
    if (totalBytes <= this.maxCacheBytes) return;

    // Evict superseded inactive units first, then oldest-accessed (LRU) inactive units until within budget.
    const evictable = [...units]
      .sort((a, b) => Number(b.superseded) - Number(a.superseded) || a.mtimeMs - b.mtimeMs);

    for (const unit of evictable) {
      if (totalBytes <= this.maxCacheBytes) break;
      if (await this.tryEvictCacheEntry(unit.key, unit.targetPath, unit.kind, protectedKeys)) {
        totalBytes -= unit.bytes;
      }
    }
  }
}

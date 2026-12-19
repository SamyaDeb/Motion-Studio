import { rankSearchResults, type SearchDocumentInput } from './fuzzy-search.ts';
import {
  compareGameCatalogOrder,
  gameCatalogGenre,
  gameCatalogGenres,
  isTopEarningGameTags,
  TOP_EARNING_GAME_TAG,
  type GameCard,
} from './game-contract.ts';

export type GameGallerySort = 'relevance' | 'plays' | 'newest';
export type GameGalleryFallbackKind = 'none' | 'cross-category' | 'popular';

export interface GameGalleryPageOptions {
  category?: string;
  tag?: string;
  query?: string;
  sort?: string;
  locale?: string;
  offset?: number;
  limit?: number;
}

export interface GameGalleryPage {
  schemaVersion?: 1;
  playOrigin?: string | null;
  bundleBaseUrl?: string;
  publicationId?: string;
  games: GameCard[];
  counts: Record<string, number>;
  availableTags: string[];
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  fallbackKind?: GameGalleryFallbackKind;
  fallbackGames?: GameCard[];
}

export const DEFAULT_GAME_GALLERY_PAGE_SIZE = 24;
export const MAX_GAME_GALLERY_PAGE_SIZE = 100;

/** Spreads portrait games through the list (one after every two landscape games) so both orientations show up together. */
export function interleavePortrait<T extends Pick<GameCard, 'orientation'>>(list: readonly T[]): T[] {
  const portrait = list.filter((game) => game.orientation === 'portrait');
  const others = list.filter((game) => game.orientation !== 'portrait');
  if (!portrait.length || !others.length) return [...list];
  const mixed: T[] = [];
  others.forEach((game, index) => {
    mixed.push(game);
    if (index % 2 === 1 && portrait.length) mixed.push(portrait.shift()!);
  });
  return [...mixed, ...portrait];
}

function isTopEarningCard(game: Pick<GameCard, 'topEarning' | 'tags'>): boolean {
  return Boolean(game.topEarning || isTopEarningGameTags(game.tags));
}

function normalizeCategory(raw?: string): string {
  const trimmed = raw?.trim().toLowerCase() ?? '';
  if (!trimmed || trimmed === 'all') return 'all';
  if (trimmed.startsWith('genre:')) return trimmed.slice('genre:'.length);
  return trimmed;
}

function normalizeSort(raw?: string): GameGallerySort {
  if (raw === 'plays' || raw === 'newest') return raw;
  return 'relevance';
}

function normalizeLocale(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === 'pt-br') return 'pt-BR';
  if (lower === 'zh-cn' || lower === 'zh') return 'zh-CN';
  if (lower === 'zh-tw' || lower === 'zh-hk') return 'zh-TW';
  return trimmed;
}

/** Keep only the requested locale translation on each card (English fields live on the card itself). */
export function stripCardI18nForLocale<T extends GameCard>(card: T, locale?: string): T {
  if (!locale || !card.i18n) return card;
  const { i18n, ...rest } = card;
  if (locale.toLowerCase() === 'en') return rest as T;
  const translation = i18n[locale] ?? i18n[locale.toLowerCase()];
  if (!translation) return rest as T;
  return { ...rest, i18n: { [locale]: translation } } as T;
}

function buildGallerySearchDoc(game: GameCard, locale?: string): SearchDocumentInput {
  const localized = locale ? game.i18n?.[locale] : undefined;
  const genre = gameCatalogGenre(game);
  return {
    id: game.id,
    title: localized?.title ?? game.title,
    subtitle: genre,
    description: localized?.description ?? game.description,
    tags: [
      game.genre,
      genre,
      ...(game.style ? [game.style] : []),
      ...(game.setting ? [game.setting] : []),
      ...(game.tags ?? []),
      ...(game.tagIds ?? []),
      ...(isTopEarningCard(game) ? [TOP_EARNING_GAME_TAG] : []),
    ],
    aliases: [
      game.title,
      game.description,
      ...Object.values(game.i18n ?? {}).flatMap((entry) => [entry?.title ?? '', entry?.description ?? '']),
    ],
  };
}

function matchesCategory(game: GameCard, category: string): boolean {
  if (category === 'all') return true;
  if (category === 'top-earning') return isTopEarningCard(game);
  if (category === 'portrait') return game.orientation === 'portrait';
  if (category === 'mine') return game.source === 'mine';
  return gameCatalogGenre(game) === category;
}

/**
 * Server-side paginated gallery slice ported from OpenGame's `gameGalleryPage`:
 * - Computes full category counts & available tag list without sending the entire catalog.
 * - Filters by tag, category, and fuzzy query, applies requested sort / portrait interleaving.
 * - Slices `offset..offset+limit` and strips unused i18n locales so first-paint payloads stay ~10-15 KB gzip.
 */
export function gameGalleryPage(games: readonly GameCard[], options: GameGalleryPageOptions = {}): GameGalleryPage {
  const category = normalizeCategory(options.category);
  const tag = options.tag?.trim() || '';
  const query = options.query?.trim() || '';
  const sort = normalizeSort(options.sort);
  const locale = normalizeLocale(options.locale);
  const offset = options.offset ?? 0;
  const limit = options.limit ?? DEFAULT_GAME_GALLERY_PAGE_SIZE;

  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_GAME_GALLERY_PAGE_SIZE) {
    throw new RangeError('Invalid game gallery pagination');
  }

  const published = games.filter((game) => game.source !== 'mine' && game.status === 'published');
  const tagSet = new Set<string>();
  for (const game of published) {
    for (const tagId of game.tagIds ?? []) {
      if (tagId && !tagId.startsWith('genre-')) tagSet.add(tagId);
    }
  }
  const availableTags = [...tagSet].sort();

  const taggedPublished = tag
    ? published.filter((game) => game.tagIds?.includes(tag))
    : published;

  const counts: Record<string, number> = {
    all: 0,
    mine: 0,
    portrait: 0,
    'top-earning': 0,
  };
  for (const genre of gameCatalogGenres) {
    counts[genre] = 0;
  }

  for (const game of games) {
    if (game.source === 'mine') {
      counts.mine = (counts.mine || 0) + 1;
    }
  }

  const scoped: GameCard[] = [];
  for (const game of taggedPublished) {
    counts.all += 1;
    const genre = gameCatalogGenre(game);
    counts[genre] = (counts[genre] || 0) + 1;
    if (isTopEarningCard(game)) counts['top-earning'] += 1;
    if (game.orientation === 'portrait') counts.portrait += 1;
    if (matchesCategory(game, category)) scoped.push(game);
  }

  const categoryMatches = category === 'mine'
    ? games.filter((game) => game.source === 'mine').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    : scoped;

  let ranked = query
    ? rankSearchResults(categoryMatches, query, (game) => buildGallerySearchDoc(game, locale)).map((hit) => hit.item)
    : categoryMatches;

  if (category !== 'mine') {
    if (sort === 'plays') {
      ranked = [...ranked].sort((a, b) => b.plays - a.plays || compareGameCatalogOrder(a, b));
    } else if (sort === 'newest') {
      ranked = [...ranked].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || compareGameCatalogOrder(a, b));
    } else if (!query) {
      ranked = interleavePortrait(ranked);
    }
  }

  let fallbackKind: GameGalleryFallbackKind = 'none';
  let fallbackGames: GameCard[] = [];
  if (query && ranked.length === 0 && offset === 0) {
    if (category !== 'all' && category !== 'mine') {
      const cross = rankSearchResults(taggedPublished, query, (game) => buildGallerySearchDoc(game, locale))
        .map((hit) => hit.item)
        .slice(0, 8);
      if (cross.length > 0) {
        fallbackKind = 'cross-category';
        fallbackGames = cross.map((card) => stripCardI18nForLocale(card, locale));
      }
    }
    if (fallbackGames.length === 0 && taggedPublished.length > 0) {
      fallbackKind = 'popular';
      fallbackGames = [...taggedPublished]
        .sort((a, b) => Number(isTopEarningCard(b)) - Number(isTopEarningCard(a)) || b.plays - a.plays || compareGameCatalogOrder(a, b))
        .slice(0, 6)
        .map((card) => stripCardI18nForLocale(card, locale));
    }
  }

  const pageItems = ranked
    .slice(offset, offset + limit)
    .map((card) => stripCardI18nForLocale(card, locale));

  return {
    games: pageItems,
    counts,
    availableTags,
    total: ranked.length,
    offset,
    limit,
    nextOffset: offset + limit < ranked.length ? offset + limit : null,
    fallbackKind,
    ...(fallbackGames.length > 0 ? { fallbackGames } : {}),
  };
}

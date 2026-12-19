import { useCallback, useEffect, useRef, useState } from 'react';
import {
  compareGameCatalogOrder,
  isListedGameTemplate,
  type GameCard,
} from '../../../../shared/game-contract';
import {
  DEFAULT_GAME_GALLERY_PAGE_SIZE,
  type GameGalleryFallbackKind,
  type GameGalleryPage,
} from '../../../../shared/game-gallery';
import { motionApi } from '../useWorkspace';
import { setRuntimeGamePlayOrigin, type GameCardWithMeta } from './gameCatalog';

export interface GameGalleryState {
  games: GameCardWithMeta[];
  counts: Record<string, number>;
  availableTags: string[];
  total: number;
  nextOffset: number | null;
  publicationId?: string;
  playOrigin?: string | null;
  fallbackKind: GameGalleryFallbackKind;
  fallbackGames: GameCardWithMeta[];
}

export interface UseGameGalleryOptions {
  category: string;
  tag: string;
  query: string;
  sort: string;
  locale: string;
  pageSize?: number;
}

const emptyPage: GameGalleryState = {
  games: [],
  counts: {},
  availableTags: [],
  total: 0,
  nextOffset: null,
  fallbackKind: 'none',
  fallbackGames: [],
};

type RawGalleryPayload = Partial<GameGalleryPage> & {
  items?: GameCard[];
};

function isPagedGalleryPayload(payload: RawGalleryPayload): boolean {
  return typeof payload.counts === 'object' && payload.counts !== null && payload.nextOffset !== undefined;
}

function filterListedTemplates(cards: readonly GameCard[] | undefined): GameCardWithMeta[] {
  return (cards ?? []).filter((game) => game.source !== 'template' || isListedGameTemplate(game.id));
}

/**
 * Server-driven paginated game gallery hook ported from OpenGame's `useGameGallery`:
 * - Fetches single-locale 24-card pages (`/motion-api/games?category=...&sort=...&locale=...&limit=24&offset=...`).
 * - Receives full category counts & tag list on page 0 without downloading the entire catalog.
 * - Restarts cleanly from offset=0 if a new Prism `publicationId` arrives between scrolls.
 * - Gracefully degrades to legacy client-side filtering when talking to an unpaged response.
 */
export function useGameGallery(enabled: boolean, options: UseGameGalleryOptions) {
  const { category, tag, query, sort, locale, pageSize = DEFAULT_GAME_GALLERY_PAGE_SIZE } = options;
  const trimmedQuery = query.trim();
  const params = new URLSearchParams({
    category,
    sort,
    locale,
    limit: String(pageSize),
  });
  if (tag) params.set('tag', tag);
  if (trimmedQuery) params.set('query', trimmedQuery);
  const key = params.toString();

  const [state, setState] = useState<{
    key: string;
    page: GameGalleryState;
    paged: boolean;
    pending: boolean;
    error: boolean;
    settled: boolean;
    initialFailed: boolean;
  }>({
    key: '',
    page: emptyPage,
    paged: false,
    pending: false,
    error: false,
    settled: false,
    initialFailed: false,
  });
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [availableTags, setAvailableTags] = useState<string[]>([]);
  const [playOrigin, setPlayOrigin] = useState<string | null>(null);
  const [supportsPaging, setSupportsPaging] = useState(false);
  const legacySnapshot = useRef<GameGalleryState | null>(null);

  const current = useRef<{
    controller: AbortController;
    busy: boolean;
    next: number | null;
    page: GameGalleryState;
  } | null>(null);

  const fetchPage = useCallback(async (): Promise<void> => {
    const session = current.current;
    if (!session || session.busy || session.next === null) return;
    const offset = session.next;
    session.busy = true;
    setState((prev) => ({ ...prev, pending: true, error: false }));
    try {
      const result = await motionApi<RawGalleryPayload>(`/games?${key}&offset=${offset}`, {
        signal: session.controller.signal,
        suppressAuthRecovery: true,
      });
      if (session.controller.signal.aborted) return;

      if (result.playOrigin) {
        setRuntimeGamePlayOrigin(result.playOrigin);
        setPlayOrigin(result.playOrigin);
      }

      // Compatibility path for legacy/mock responses that return a plain `{ games }` or `{ items }` list.
      if (!isPagedGalleryPayload(result)) {
        const legacyGames = filterListedTemplates(result.games ?? result.items).sort(compareGameCatalogOrder);
        session.page = {
          games: legacyGames,
          counts: {},
          availableTags: [],
          total: legacyGames.length,
          nextOffset: null,
          playOrigin: result.playOrigin,
          fallbackKind: 'none',
          fallbackGames: [],
        };
        session.next = null;
        legacySnapshot.current = session.page;
        setState({
          key,
          page: session.page,
          paged: false,
          pending: false,
          error: false,
          settled: true,
          initialFailed: false,
        });
        return;
      }

      // A Prism release may change between scrolls. Restart from offset=0 rather than mixing offsets.
      if (offset > 0 && session.page.publicationId && result.publicationId && session.page.publicationId !== result.publicationId) {
        session.next = 0;
        session.busy = false;
        return await fetchPage();
      }

      const nextCounts = result.counts ?? {};
      const nextTags = Array.isArray(result.availableTags) ? result.availableTags : [];
      setCounts(nextCounts);
      setAvailableTags(nextTags);
      setSupportsPaging(true);

      const previous = offset === 0 ? [] : session.page.games;
      const seen = new Set(previous.map((game) => game.id));
      const added = filterListedTemplates(result.games).filter((game) => !seen.has(game.id));
      const fallbackGames = offset === 0 ? filterListedTemplates(result.fallbackGames) : session.page.fallbackGames;
      const fallbackKind = offset === 0 ? (result.fallbackKind ?? 'none') : session.page.fallbackKind;

      session.page = {
        games: [...previous, ...added],
        counts: nextCounts,
        availableTags: nextTags,
        total: typeof result.total === 'number' ? result.total : previous.length + added.length,
        nextOffset: typeof result.nextOffset === 'number' ? result.nextOffset : null,
        publicationId: result.publicationId,
        playOrigin: result.playOrigin,
        fallbackKind,
        fallbackGames,
      };
      session.next = session.page.nextOffset;
      setState({
        key,
        page: session.page,
        paged: true,
        pending: false,
        error: false,
        settled: true,
        initialFailed: false,
      });
    } catch {
      if (!session.controller.signal.aborted) {
        setState((prev) => ({
          ...prev,
          key,
          pending: false,
          error: true,
          settled: true,
          initialFailed: offset === 0,
        }));
      }
    } finally {
      session.busy = false;
    }
  }, [key]);

  useEffect(() => {
    if (!enabled) return;
    if (legacySnapshot.current) return;
    const controller = new AbortController();
    current.current = { controller, busy: false, next: 0, page: emptyPage };
    setState((prev) => ({
      ...prev,
      key,
      page: prev.key === key ? prev.page : emptyPage,
      pending: true,
      error: false,
      settled: false,
      initialFailed: false,
    }));
    const timer = trimmedQuery
      ? window.setTimeout(() => { void fetchPage(); }, 160)
      : undefined;
    if (!trimmedQuery) void fetchPage();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
      current.current = null;
    };
  }, [enabled, key, fetchPage, trimmedQuery]);

  if (legacySnapshot.current) {
    return {
      counts: {},
      availableTags: [],
      playOrigin,
      fetchPage,
      page: legacySnapshot.current,
      paged: false,
      supportsPaging: false,
      isLegacyCatalog: true,
      pending: false,
      error: false,
      settled: true,
      initialFailed: false,
    };
  }

  const matches = enabled && state.key === key;
  return {
    counts,
    availableTags,
    playOrigin,
    fetchPage,
    page: matches ? state.page : emptyPage,
    paged: matches && state.paged,
    supportsPaging,
    isLegacyCatalog: false,
    pending: enabled && (!matches || state.pending),
    error: matches && state.error,
    settled: matches && state.settled,
    initialFailed: matches && state.initialFailed,
  };
}

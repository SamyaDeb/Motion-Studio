import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { gameCatalogGenre, gameCatalogGenres, gameGenres, gameSettings, gameStyles, type GameCard, type GameCreated, type GameGenre, type GameSetting, type GameStyle } from '../../../../shared/game-contract';
import { interleavePortrait, type GameGalleryPage } from '../../../../shared/game-gallery';
import { preservePresentation } from '../../../../shared/workspace-url';
import { StudioToastViewport } from '../../components/StudioToastViewport';
import { Popover } from '../../components/ui/Popover';
import { Tooltip } from '../../components/ui/Tooltip';
import { useToast } from '../../hooks/useToast';
import { useI18n, useRouteDocumentTitle } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { useCloudFeatureEnabled } from '../../utils/cloudFeatures';
import { copyTextToClipboard } from '../../utils/clipboard';
import { MotionIcon } from '../icons';
import { isDeferredP2Error } from '../p2Deferred';
import { motionApi } from '../useWorkspace';
import { projectHref } from '../workspaceRouting';
import { GameAgentLaunchModal, type GameAgentLaunchTarget } from './GameAgentLaunchModal';
import { GameLandingHero, type GameHeroTheme } from './GameLandingHero';
import { GameLeaderboards, type OpportunitySelection } from './GameLeaderboards';
import { GameMarketBar, type MarketCategory, type MarketSort } from './GameMarketBar';
import { GameSearchRecovery } from './GameSearchRecovery';
import { buildGameSearchCreatePrompt, popularGameSearchTopics, searchGamesWithFallback } from './gameSearch';
import { GameTilePreview } from './GameTilePreview';
import { useGameGallery } from './useGameGallery';
import {
  bundledGames,
  communityBriefFor,
  communityGames,
  communityRemixPrompt,
  canRemixGame,
  composeBrief,
  coverUrl,
  formatPlays,
  gameApi,
  gameSource,
  genreCovers,
  genreFigures,
  genreLabels,
  catalogGenreLabels,
  genrePlaceholders,
  getRuntimeGamePlayOrigin,
  isCrossOriginPlayableUrl,
  isLocalOnly,
  isTopEarningGame,
  playableUrl,
  rememberInstruction,
  settingCovers,
  settingLabels,
  storedInstruction,
  styleCovers,
  styleLabels,
  type GameCardWithMeta,
} from './gameCatalog';
import {
  reportGameActionResult,
  reportGameCollectionBannerClick,
  reportGameCollectionBannerView,
  reportGameDetailRemixClick,
  reportGameDetailView,
  reportGameMarketCardClick,
  reportGameSearchResult,
  reportOpenGameMcpGuideClick,
} from './gameTracking';
import { FableCollectionSpotlight } from '../FableShowcasePrimitives';
import { FABLE_5_2_HUB_ID } from '../model-hubs/fableCollection';
import './gameStudio.css';
import './gameComposer.css';

const reportGameFableBannerView = () => reportGameCollectionBannerView(FABLE_5_2_HUB_ID);

/** Composer option pickers, as in OpenGame's game composer top bar. */
type ComposerMenu = 'game-genre' | 'game-style' | 'game-setting' | 'game-orientation';

const pending = (game: GameCard) => game.source === 'mine' && (game.status === 'draft' || game.status === 'building');

/**
 * Game Studio.
 * - Stage 1 Cloud mode (`cloudHostedGames === false`): opens the game market (375 official
 *   templates on an independent cookieless static playable domain + community showcases), provides a
 *   standalone "Connect Cloud MCP" header entry, and routes New Game & Remix directly into the unified
 *   multi-client local Agent launch modal with zero login/401/501 errors for guests.
 * - Stage 2 / Local mode (`cloudHostedGames === true`): restores My Games sidebar, reactions, favorites,
 *   and cloud/local draft creation behind a single feature flag.
 */
export function GameStudio({
  requestedGameId,
  onConsumeRequestedGame,
  onOpenMcp,
  onOpenAccountTokens,
  onOpenSuperAgent,
  onOpenModelHub,
}: {
  requestedGameId?: string | null;
  onConsumeRequestedGame?: () => void;
  onExplore?: () => void;
  onOpenMcp: () => void;
  onOpenAccountTokens?: () => void;
  onOpenSuperAgent?: () => void;
  onOpenModelHub?: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const cloudHostedGames = useCloudFeatureEnabled('cloudHostedGames');
  // New briefs start without a genre, as in OpenGame; the landing figures or the Genre picker set one.
  const [genre, setGenre] = useState<GameGenre | null>(null);
  const [style, setStyle] = useState<GameStyle | null>(null);
  const [setting, setSetting] = useState<GameSetting | null>(null);
  const [multiplayer, setMultiplayer] = useState(false);
  // New briefs start on the landing's money-making mode: a portrait playable ad, as in OpenGame.
  const [orientation, setOrientation] = useState<'landscape' | 'portrait'>('portrait');
  // Portrait games default to a playable ad; it is single-player, so it and Multiplayer switch each other off.
  const [playableAd, setPlayableAd] = useState(true);
  const adBuild = orientation === 'portrait' && playableAd;
  // The landing's "Money games | Viral game" switch follows (and sets) the playable-ad build.
  const heroTheme: GameHeroTheme = adBuild ? 'money' : 'epic';
  const switchHeroTheme = (next: GameHeroTheme) => {
    if (next === heroTheme) return;
    if (next === 'money') { setOrientation('portrait'); setPlayableAd(true); setMultiplayer(false); }
    else setPlayableAd(false);
  };
  const [prompt, setPrompt] = useState('');
  // Keyed by composer (`hero` / `dock`) so only the picker that was clicked opens.
  const [openMenu, setOpenMenu] = useState<`${'hero' | 'dock'}:${ComposerMenu}` | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [games, setGames] = useState<GameCardWithMeta[]>(bundledGames);
  const [playOrigin, setPlayOrigin] = useState<string | null>(() => getRuntimeGamePlayOrigin());
  const [offline, setOffline] = useState(false);
  const [deferred, setDeferred] = useState(false);
  const deferredRef = useRef(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<MarketCategory>('all');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState<MarketSort>('relevance');
  const [launchModal, setLaunchModal] = useState<GameAgentLaunchTarget | null>(null);
  const [lookedUpGame, setLookedUpGame] = useState<GameCardWithMeta | null>(null);
  const [leaderboardGames, setLeaderboardGames] = useState<{ locale: string; games: GameCardWithMeta[] } | null>(null);
  const loadMoreSentinel = useRef<HTMLDivElement>(null);

  const marketCategory = category === 'mine' && !cloudHostedGames ? 'all' : category;
  const usePagedCatalog = !cloudHostedGames;
  const gallery = useGameGallery(usePagedCatalog && marketCategory !== 'leaderboard', {
    category: marketCategory,
    tag,
    query,
    sort,
    locale,
  });
  const effectivePlayOrigin = gallery.playOrigin ?? playOrigin;
  const pagedBackendActive = usePagedCatalog && gallery.supportsPaging;

  // ?game=<id> or a requested game from Fable Hub opens that game's detail page directly.
  const [openId, setOpenIdState] = useState<string | null>(() => requestedGameId ?? new URLSearchParams(location.search).get('game'));
  const consumeRequestedGameRef = useRef(onConsumeRequestedGame);
  consumeRequestedGameRef.current = onConsumeRequestedGame;
  const setOpenId = (id: string | null) => {
    setOpenIdState(id);
    const url = new URL(location.href);
    if (id) url.searchParams.set('game', id); else url.searchParams.delete('game');
    history.replaceState(history.state, '', url);
  };
  useEffect(() => {
    if (!requestedGameId) return;
    setOpenId(requestedGameId);
    consumeRequestedGameRef.current?.();
  }, [requestedGameId]);

  const [heroVisible, setHeroVisible] = useState(true);
  const hero = useRef<HTMLElement>(null);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [focused, setFocused] = useState(false);
  const root = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const dockInput = useRef<HTMLTextAreaElement>(null);
  const expanded = toggled ?? focused;
  const notify = (message: string, tone: 'info' | 'error') => toast.showToast(message, tone);

  const statuses = useRef(new Map<string, GameCard['status']>());
  const loaded = useRef(false), openRef = useRef(openId);
  openRef.current = openId;

  const load = () => gameApi.catalog().then(catalog => {
    if (catalog.playOrigin) setPlayOrigin(catalog.playOrigin);
    if (cloudHostedGames && loaded.current) {
      const fresh = catalog.games.find(game => game.source === 'mine' && pending(game) && !statuses.current.has(game.id));
      if (fresh) {
        if (!openRef.current) setOpenId(fresh.id);
        else notify(t('Your Agent started {title}. Find it in My games.', { title: fresh.title }), 'info');
      }
    }
    loaded.current = true;
    if (cloudHostedGames) {
      for (const game of catalog.games) {
        const before = statuses.current.get(game.id);
        if (before && before !== game.status && game.source === 'mine') {
          if (game.status === 'published' || game.status === 'ready') notify(t('{title} is ready to play.', { title: game.title }), 'info');
          if (game.status === 'failed') notify(t('{title} could not be finished. Hand it to your Agent again.', { title: game.title }), 'error');
        }
        statuses.current.set(game.id, game.status);
      }
    }
    setGames(catalog.games);
    setOffline(false);
    setDeferred(false);
    deferredRef.current = false;
  }).catch((error: unknown) => {
    setGames(current => current.some(game => game.source === 'mine') ? current : bundledGames);
    if (isDeferredP2Error(error)) {
      deferredRef.current = true;
      // In Stage 1 (`!cloudHostedGames`), stay silently usable on bundled + community catalog with zero 501 banners.
      if (cloudHostedGames) setDeferred(true);
      setOffline(false);
      return;
    }
    if (cloudHostedGames) setOffline(true);
  });

  useEffect(() => {
    if (!cloudHostedGames) return;
    void load();
  }, [cloudHostedGames]);

  // Lazily fetch top played single-locale templates when entering Leaderboards in hosted mode
  // (independent of whether the initial gallery page finished or was aborted on tab switch).
  useEffect(() => {
    if (!usePagedCatalog || gallery.isLegacyCatalog || marketCategory !== 'leaderboard') return;
    if (leaderboardGames?.locale === locale) return;
    const controller = new AbortController();
    const qs = new URLSearchParams({ category: 'all', sort: 'plays', locale, limit: '100', offset: '0' }).toString();
    void motionApi<Partial<GameGalleryPage> & { items?: GameCardWithMeta[] }>(`/games?${qs}`, {
      signal: controller.signal,
      suppressAuthRecovery: true,
    })
      .then((page) => {
        if (controller.signal.aborted) return;
        if (page.playOrigin) setPlayOrigin(page.playOrigin);
        const list = Array.isArray(page.games) ? page.games : Array.isArray(page.items) ? page.items : null;
        if (list) setLeaderboardGames({ locale, games: list });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [usePagedCatalog, gallery.isLegacyCatalog, marketCategory, locale, leaderboardGames?.locale]);

  // Only poll every 4 s when cloud/local hosted drafts are active; Stage 1 catalog is read-only static.
  useEffect(() => {
    if (!cloudHostedGames || deferred) return;
    const tick = () => { if (!deferredRef.current && document.visibilityState === 'visible') void load(); };
    const timer = setInterval(tick, 4000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [cloudHostedGames, deferred]);

  useEffect(() => {
    const scroller = root.current;
    if (!scroller) return;
    let last = scroller.scrollTop, settledAt = 0;
    const onScroll = () => {
      const top = scroller.scrollTop;
      if (performance.now() - settledAt < 250) { last = top; return; }
      if (Math.abs(top - last) <= 24) return;
      // Downward browsing still releases a manual expansion; scrolling back up never opens the dock.
      if (top > last) setToggled(null);
      settledAt = performance.now();
      last = top;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const observer = new IntersectionObserver(([entry]) => { setHeroVisible(entry.isIntersecting); if (entry.isIntersecting) { setFocused(false); setToggled(null); } }, { root: scroller, threshold: 0.15 });
    if (hero.current) observer.observe(hero.current);
    return () => { scroller.removeEventListener('scroll', onScroll); observer.disconnect(); };
  }, []);

  const update = (card: GameCardWithMeta) => setGames(list => list.map(game => game.id === card.id ? card : game));

  const brief = composeBrief({ prompt, genre, style, setting, multiplayer: cloudHostedGames ? multiplayer : false });
  const failure = (error: unknown) => isDeferredP2Error(error) || deferred
    ? t('Game Studio is coming in Phase 2.')
    : error instanceof TypeError || offline
      ? t('The local game service is not available. Update OpenMotion and try again.')
      : t('The game could not be created: {reason}', { reason: (error as Error).message });

  const started = (created: GameCreated) => {
    rememberInstruction(created.game.id, created.agentInstruction);
    statuses.current.set(created.game.id, created.game.status);
    setGames(list => [created.game, ...list.filter(game => game.id !== created.game.id)]);
    setOpenId(created.game.id);
  };

  const openStandaloneMcpModal = () => {
    reportOpenGameMcpGuideClick('studio_header');
    setLaunchModal({ kind: 'connect', entrySource: 'studio_header' });
  };

  const submit = async () => {
    if (!brief || submitting) return;
    // Stage 1: never call unlaunched cloud project creation API -> open unified multi-client launch modal directly.
    if (!cloudHostedGames) {
      setLaunchModal({
        kind: 'new-game',
        brief: prompt.trim() || brief,
        genre,
        style,
        setting,
        orientation,
        playableAd: adBuild,
      });
      return;
    }
    if (deferred) { notify(t('Game Studio is coming in Phase 2.'), 'info'); return; }
    setSubmitting(true);
    try { started(await gameApi.create({ prompt: prompt.trim() || brief, genre, style, setting, multiplayer, orientation, playableAd: adBuild })); setPrompt(''); }
    catch (error) {
      if (isDeferredP2Error(error)) { deferredRef.current = true; setDeferred(true); notify(t('Game Studio is coming in Phase 2.'), 'info'); }
      else notify(failure(error), 'error');
    }
    finally { setSubmitting(false); }
  };

  const remix = async (game: GameCardWithMeta) => {
    if (!canRemixGame(game)) return;
    // Stage 1: open unified multi-client modal with official template ID or community inspiration remake prompt.
    if (!cloudHostedGames) {
      if (game.external) {
        setLaunchModal({
          kind: 'community-remix',
          game,
          structuredBrief: communityBriefFor(game),
        });
      } else {
        let resolvedGame = game;
        if (
          usePagedCatalog
          && !gallery.isLegacyCatalog
          && !gallery.initialFailed
          && game.source === 'template'
          && game.bundleUrl === undefined
        ) {
          try {
            const detail = await gameApi.lookup(game.id);
            if (detail) {
              resolvedGame = detail;
              if (openRef.current === detail.id) setLookedUpGame(detail);
            }
          } catch {
            // Fall back to existing card metadata if detail enrichment fails.
          }
        }
        if (!canRemixGame(resolvedGame)) return;
        setLaunchModal({
          kind: 'official-remix',
          game: resolvedGame,
          isTopEarning: isTopEarningGame(resolvedGame),
        });
      }
      return;
    }
    if (deferred) { notify(t('Game Studio is coming in Phase 2.'), 'info'); return; }
    try { started(game.external
      ? await gameApi.create({ prompt: communityRemixPrompt(game), genre: game.genre, style: game.style, setting: game.setting, multiplayer: game.multiplayer, orientation: game.orientation ?? 'landscape' })
      : await gameApi.remix(game.id)); }
    catch (error) {
      if (isDeferredP2Error(error)) { deferredRef.current = true; setDeferred(true); notify(t('Game Studio is coming in Phase 2.'), 'info'); }
      else notify(failure(error), 'error');
    }
  };

  const open = (game: GameCardWithMeta) => {
    reportGameMarketCardClick(game);
    setOpenId(game.id);
  };

  const sourceGames = useMemo(() => {
    if (!usePagedCatalog) return games;
    if (gallery.initialFailed) return bundledGames;
    if (gallery.settled) return gallery.page.games;
    return bundledGames;
  }, [usePagedCatalog, games, gallery.initialFailed, gallery.settled, gallery.page.games]);

  const all = useMemo(() => {
    const officialAndMine = sourceGames.filter(game => game.source !== 'community');
    return [...officialAndMine, ...communityGames];
  }, [sourceGames]);

  // Deep-link lookup (`?game=<id>`) or lazy detail enrichment when an un-enriched template card
  // (bundleUrl === undefined) is opened from a paginated list or leaderboard.
  const listOpened = openId ? (all.find(game => game.id === openId) ?? null) : null;
  const needsDetailLookup = Boolean(
    openId
    && lookedUpGame?.id !== openId
    && (!listOpened || (usePagedCatalog && !gallery.isLegacyCatalog && !gallery.initialFailed && listOpened.source === 'template' && listOpened.bundleUrl === undefined)),
  );
  useEffect(() => {
    if (!openId) {
      setLookedUpGame(null);
      return;
    }
    if (!needsDetailLookup) return;
    const controller = new AbortController();
    void gameApi.lookup(openId, controller.signal)
      .then((card) => {
        if (!controller.signal.aborted && card) setLookedUpGame(card);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [openId, needsDetailLookup]);

  const opened = openId
    ? (lookedUpGame?.id === openId ? lookedUpGame : listOpened)
    : null;
  const openedTitle = opened ? (opened.i18n?.[locale]?.title ?? opened.title) : null;
  useRouteDocumentTitle(openedTitle ? `${openedTitle} · ${t('Game Studio')} — OpenDesign` : `${t('Game Studio')} — OpenDesign`);
  const published = useMemo(() => all.filter(game => game.source !== 'mine' && game.status === 'published'), [all]);
  const taggedPublished = useMemo(() => tag ? published.filter(game => game.tagIds?.includes(tag)) : published, [published, tag]);
  const mine = useMemo(() => games.filter(game => game.source === 'mine').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [games]);

  const pagedMode = usePagedCatalog && gallery.paged;
  const communityPublished = useMemo(() => communityGames.filter(game => game.status === 'published'), []);
  const communityTagged = useMemo(
    () => tag ? communityPublished.filter(game => game.tagIds?.includes(tag)) : communityPublished,
    [communityPublished, tag],
  );
  const pagedCategoryCounts = useMemo<Record<string, number> | undefined>(() => {
    if (!pagedBackendActive) return undefined;
    const counts: Record<string, number> = {
      all: (gallery.counts.all ?? 0) + communityTagged.length,
      'top-earning': (gallery.counts['top-earning'] ?? 0) + communityTagged.filter(isTopEarningGame).length,
      portrait: (gallery.counts.portrait ?? 0) + communityTagged.filter(game => game.orientation === 'portrait').length,
    };
    for (const genreId of gameCatalogGenres) {
      counts[genreId] = (gallery.counts[genreId] ?? 0) + communityTagged.filter(game => gameCatalogGenre(game) === genreId).length;
    }
    return counts;
  }, [pagedBackendActive, gallery.counts, communityTagged]);

  const pagedAvailableTags = useMemo<readonly string[] | undefined>(() => {
    if (!pagedBackendActive) return undefined;
    return [...new Set([
      ...gallery.availableTags,
      ...communityPublished.flatMap(game => game.tagIds ?? []),
    ])].filter(id => !id.startsWith('genre-')).sort();
  }, [pagedBackendActive, gallery.availableTags, communityPublished]);

  const searchOutcome = useMemo(() => {
    if (pagedMode) {
      const communityScoped = marketCategory === 'all'
        ? communityTagged
        : communityTagged.filter(game => marketCategory === 'top-earning' ? isTopEarningGame(game)
          : marketCategory === 'portrait' ? game.orientation === 'portrait' : gameCatalogGenre(game) === marketCategory);
      const communitySearch = searchGamesWithFallback(communityScoped, communityTagged, query, {
        locale, t, isFilteredCategory: marketCategory !== 'all',
      });
      const communityMatches = sort === 'plays' ? [...communitySearch.matches].sort((a, b) => b.plays - a.plays)
        : sort === 'newest' ? [...communitySearch.matches].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          : communitySearch.matches;
      const officialGames = gallery.page.games;
      const seenIds = new Set(officialGames.map(game => game.id));
      const appendCommunity = gallery.page.nextOffset === null || officialGames.length === 0;
      const combinedMatches = appendCommunity
        ? [...officialGames, ...communityMatches.filter(game => !seenIds.has(game.id))]
        : officialGames;

      if (combinedMatches.length > 0 || !query.trim()) {
        return {
          matches: combinedMatches,
          fallbackKind: 'none' as const,
          fallbackGames: [] as GameCardWithMeta[],
        };
      }
      if (gallery.page.fallbackGames.length > 0) {
        return {
          matches: [] as GameCardWithMeta[],
          fallbackKind: gallery.page.fallbackKind,
          fallbackGames: gallery.page.fallbackGames,
        };
      }
      return {
        matches: [] as GameCardWithMeta[],
        fallbackKind: communitySearch.fallbackKind,
        fallbackGames: communitySearch.fallbackGames,
      };
    }

    const scoped = marketCategory === 'mine' ? mine
      : marketCategory === 'all' ? taggedPublished
        : taggedPublished.filter(game => marketCategory === 'top-earning' ? isTopEarningGame(game)
          : marketCategory === 'portrait' ? game.orientation === 'portrait' : gameCatalogGenre(game) === marketCategory);
    const result = searchGamesWithFallback(scoped, taggedPublished, query, {
      locale, t, isFilteredCategory: marketCategory !== 'all' && marketCategory !== 'mine',
    });
    const matches = marketCategory === 'mine' ? result.matches
      : sort === 'plays' ? [...result.matches].sort((a, b) => b.plays - a.plays)
        : sort === 'newest' ? [...result.matches].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          : query.trim() ? result.matches : interleavePortrait(result.matches);
    return { ...result, matches };
  }, [pagedMode, gallery.page, communityTagged, taggedPublished, mine, marketCategory, query, sort, t, locale]);

  const hasMorePages = pagedMode && marketCategory !== 'leaderboard' && (gallery.page.nextOffset !== null || gallery.error);

  // Automatic continuous scrolling via IntersectionObserver (ported from OpenGame ModeResourceShowcase).
  useEffect(() => {
    const node = loadMoreSentinel.current;
    if (!node || !hasMorePages || gallery.error || gallery.pending || typeof IntersectionObserver === 'undefined') return;
    const scroller = root.current;
    const ahead = scroller?.clientHeight || window.innerHeight;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void gallery.fetchPage();
        }
      },
      { root: scroller, rootMargin: `0px 0px ${Math.max(280, ahead)}px 0px` },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMorePages, gallery.error, gallery.pending, gallery.page.nextOffset, gallery.fetchPage]);

  // Report settled search queries (debounced 400ms, never per keystroke) for #supply zero-result analytics.
  const lastReportedSearch = useRef<string>('');
  const visibleCountRef = useRef<number>(searchOutcome.matches.length);
  visibleCountRef.current = searchOutcome.matches.length;
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      lastReportedSearch.current = '';
      return;
    }
    const timer = setTimeout(() => {
      if (lastReportedSearch.current === trimmed) return;
      lastReportedSearch.current = trimmed;
      reportGameSearchResult(trimmed, visibleCountRef.current);
    }, 400);
    return () => clearTimeout(timer);
  }, [query]);
  const createFromSearch = () => {
    const draft = buildGameSearchCreatePrompt(query, t);
    if (!draft) return;
    if (!cloudHostedGames) {
      setLaunchModal({ kind: 'new-game', brief: draft, genre: null, style: null, setting: null, orientation, playableAd: adBuild });
      return;
    }
    setPrompt(draft);
    hero.current?.scrollIntoView({ block: 'center' });
    input.current?.focus({ preventScroll: true });
  };
  // Leaderboards (OpenGame's 排行榜 tab): a ranked game opens its detail page like a tile, Remix takes the same path as
  // the detail page's Remix, and a blue-ocean opportunity starts a new game from its brief like the composer does.
  const gameTitle = useGameTitle();
  const createFromTrend = (opportunity: OpportunitySelection) => {
    if (!cloudHostedGames) {
      setLaunchModal({
        kind: 'new-game', brief: opportunity.prompt, genre: opportunity.gameGenre, style: null, setting: null,
        orientation: opportunity.orientation, playableAd: opportunity.orientation === 'portrait' && playableAd,
      });
      return;
    }
    setPrompt(opportunity.prompt);
    setGenre(opportunity.gameGenre);
    pickOrientation(opportunity.orientation);
    hero.current?.scrollIntoView({ block: 'center' });
    input.current?.focus({ preventScroll: true });
  };
  const renderMarketTile = (game: GameCardWithMeta) => <GameTile key={game.id} game={game} locale={locale}
    previewsEnabled={!opened && !launchModal} onOpen={() => open(game)} />;

  const pickOrientation = (next: 'landscape' | 'portrait') => {
    // As in OpenGame: Landscape turns the playable-ad build off; Portrait keeps the current choice.
    if (next === 'landscape') setPlayableAd(false);
    else setMultiplayer(false);
    setOrientation(next);
  };

  const renderArtPicker = (mode: 'hero' | 'dock', {
    menuKey, fallbackIcon, label, clearLabel, selectedId, items, labels, covers, onSelect,
  }: {
    menuKey: Exclude<ComposerMenu, 'game-orientation'>;
    fallbackIcon: string;
    label: string;
    clearLabel: string;
    selectedId: string | null;
    items: readonly string[];
    labels: Record<string, string>;
    covers: Record<string, string | null>;
    onSelect: (id: string | null) => void;
  }) => {
    const key = `${mode}:${menuKey}` as const;
    const open = openMenu === key;
    const selectedCover = selectedId ? covers[selectedId] : null;
    const figure = menuKey === 'game-genre' || undefined;
    return (
      <Popover
        open={open}
        onOpenChange={next => setOpenMenu(next ? key : null)}
        side="top"
        align="start"
        aria-label={t(label)}
        className="om-sa-mode-popover"
        trigger={
          <Button variant="plain" type="button" className="om-sa-composer-top-pill" data-menu={menuKey}
            data-active={Boolean(selectedId) || open || undefined} data-open={open || undefined}>
            <span key={selectedId ?? 'any'} className="om-sa-pill-swap">
              {selectedCover
                ? <img className="om-sa-game-pill-thumb" data-genre-figure={figure} src={selectedCover} alt="" />
                : <RemixIcon name={fallbackIcon} size={13} />}
              <span className="om-sa-composer-top-pill-label">{selectedId ? t(labels[selectedId]) : t(label)}</span>
            </span>
            <RemixIcon name="arrow-down-s-line" size={14} className="om-sa-pill-chevron" />
          </Button>
        }
      >
        <div className="om-sa-mode-menu">
          <div className="om-sa-mode-menu-head">
            <span className="om-sa-popover-label">{t(label)}</span>
            {selectedId && (
              <Button variant="plain" type="button" className="om-sa-popover-pill" onClick={() => { onSelect(null); setOpenMenu(null); }}>
                {t(clearLabel)}
              </Button>
            )}
          </div>
          <div className="om-sa-game-art-grid" role="group" aria-label={t(label)}>
            {items.map(id => {
              const active = selectedId === id;
              const cover = covers[id];
              return (
                <Button key={id} variant="plain" type="button" className="om-sa-game-art-option" aria-pressed={active} data-active={active || undefined}
                  onClick={() => { onSelect(active ? null : id); setOpenMenu(null); }}>
                  {cover
                    ? <img src={cover} data-genre-figure={figure} alt="" />
                    : <span className="om-sa-game-art-fallback" aria-hidden="true"><RemixIcon name={fallbackIcon} size={18} /></span>}
                  <span>{t(labels[id])}</span>
                </Button>
              );
            })}
          </div>
        </div>
      </Popover>
    );
  };

  const renderOrientationPicker = (mode: 'hero' | 'dock') => {
    const key = `${mode}:game-orientation` as const;
    const open = openMenu === key;
    return (
      <Popover
        open={open}
        onOpenChange={next => setOpenMenu(next ? key : null)}
        side="top"
        align="start"
        aria-label={t('Screen layout')}
        className="om-sa-mode-popover om-sa-game-choice-popover"
        trigger={
          <Button variant="plain" type="button" className="om-sa-composer-top-pill" data-menu="game-orientation" data-active data-open={open || undefined}
            aria-haspopup="listbox" aria-expanded={open}>
            <span key={orientation} className="om-sa-pill-swap">
              <RemixIcon name={orientation === 'portrait' ? 'smartphone-line' : 'computer-line'} size={13} />
              <span className="om-sa-composer-top-pill-label">{t(orientation === 'portrait' ? 'Portrait' : 'Landscape')}</span>
            </span>
            <RemixIcon name="arrow-down-s-line" size={14} className="om-sa-pill-chevron" />
          </Button>
        }
      >
        <div className="om-sa-mode-menu">
          <div className="om-sa-mode-menu-head">
            <span className="om-sa-popover-label">{t('Screen layout')}</span>
          </div>
          <div className="om-sa-game-choice-list" role="listbox" aria-label={t('Screen layout')}>
            {([
              { id: 'landscape' as const, label: 'Landscape', ratio: '16:9', description: 'Desktop & widescreen browser play' },
              { id: 'portrait' as const, label: 'Portrait', ratio: '9:16', description: 'Mobile & one-thumb vertical play' },
            ]).map(item => {
              const selected = orientation === item.id;
              return (
                <Button key={item.id} variant="plain" type="button" role="option" aria-selected={selected} data-active={selected || undefined}
                  className="om-sa-game-choice-row" onClick={() => { pickOrientation(item.id); setOpenMenu(null); }}>
                  <span className="om-sa-game-choice-visual" aria-hidden="true"><span className="om-sa-ratio-glyph" data-ratio={item.ratio} /></span>
                  <span className="om-sa-game-choice-copy">
                    <span className="om-sa-game-choice-title"><strong>{t(item.label)}</strong><small>{item.ratio}</small></span>
                    <span>{t(item.description)}</span>
                  </span>
                  <span className="om-sa-game-choice-check" aria-hidden="true">{selected && <RemixIcon name="check-line" size={15} />}</span>
                </Button>
              );
            })}
          </div>
        </div>
      </Popover>
    );
  };

  const renderComposer = (mode: 'hero' | 'dock') =>
    <div className="om-game-composer" data-mode={mode} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }}>
      {mode === 'dock' && <IconButton variant="ghost" className="motion-icon-button om-game-dock-toggle" aria-expanded={expanded} aria-label={expanded ? t('Collapse') : t('Expand')}
        onClick={() => { setToggled(!expanded); if (expanded) { setFocused(false); setOpenMenu(null); dockInput.current?.blur(); } }} icon={<RemixIcon name="arrow-down-s-line" className={expanded ? undefined : 'rotate-180'} size={18} />} />}
      <div className="om-game-input" onFocus={() => {
        if (mode !== 'dock') return;
        setFocused(true);
        setToggled(current => current === false ? null : current);
      }}>
        <div className="om-sa-composer-top-bar" role="group" aria-label={t('Game studio options')} data-collapsed={mode === 'dock' && !expanded}>
          {renderArtPicker(mode, { menuKey: 'game-genre', fallbackIcon: 'gamepad-line', label: 'Genre', clearLabel: 'Any genre', selectedId: genre, items: gameGenres, labels: genreLabels, covers: genreFigures, onSelect: id => setGenre(id as GameGenre | null) })}
          {renderArtPicker(mode, { menuKey: 'game-style', fallbackIcon: 'brush-line', label: 'Art style', clearLabel: 'Any style', selectedId: style, items: gameStyles, labels: styleLabels, covers: styleCovers, onSelect: id => setStyle(id as GameStyle | null) })}
          {renderArtPicker(mode, { menuKey: 'game-setting', fallbackIcon: 'landscape-line', label: 'Setting', clearLabel: 'Any setting', selectedId: setting, items: gameSettings, labels: settingLabels, covers: settingCovers, onSelect: id => setSetting(id as GameSetting | null) })}
          {renderOrientationPicker(mode)}
          {/* The landing switch picks the money-making mode while the hero is on screen, as in OpenGame. */}
          {mode === 'dock' && orientation === 'portrait' && <label className="om-sa-composer-top-pill om-game-switch" data-active={adBuild || undefined}><input type="checkbox" role="switch" checked={playableAd} onChange={event => { setPlayableAd(event.target.checked); if (event.target.checked) setMultiplayer(false); }} /><span aria-hidden="true" />{t('Playable ad', undefined, 'game mode')}</label>}
          {cloudHostedGames && <label className="om-sa-composer-top-pill om-game-switch" data-active={(multiplayer && !adBuild) || undefined}><input type="checkbox" role="switch" checked={multiplayer && !adBuild} onChange={event => { setMultiplayer(event.target.checked); if (event.target.checked) setPlayableAd(false); }} /><span aria-hidden="true" />{t('Multiplayer')}</label>}
        </div>
        <textarea ref={mode === 'hero' ? input : dockInput} rows={3} maxLength={5000} value={prompt} placeholder={t(genrePlaceholders[genre ?? 'none'])} aria-label={t('Describe your game')}
          onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
        <div className="om-game-input-bar">
          <IconButton variant="ghost" className="om-game-send" aria-label={t('Start building')} disabled={!brief || submitting} onClick={() => void submit()}
            icon={<RemixIcon name={submitting ? 'loader-4-line' : 'arrow-up-line'} size={18} />} />
        </div>
      </div>
    </div>;

  return <div className="om-game-studio">
    {cloudHostedGames && <GameSidebar games={mine} openId={openId} onOpen={open} />}
    <div className="om-game-main">
    <div ref={root} className="om-game-scroll">
    <div className="om-game-page">
      <div className="om-game-studio-topbar">
        <div className="om-game-studio-topbar-actions">
          {onOpenSuperAgent && (
            <Button
              type="button"
              variant="plain"
              className="om-game-mcp"
              data-testid="game-studio-superagent-entry"
              onClick={onOpenSuperAgent}
            >
              <RemixIcon name="robot-line" size={15} />
              <span>{t('Super Agent')}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            className="om-button h-auto"
            data-testid="game-studio-connect-mcp"
            onClick={openStandaloneMcpModal}
          >
            <RemixIcon name="plug-line" size={15} />
            <span>{t('Connect Cloud MCP')}</span>
          </Button>
        </div>
      </div>

      <GameLandingHero theme={heroTheme} onThemeChange={switchHeroTheme} genre={genre} onGenreChange={setGenre} />

      <section ref={hero} className="om-game-hero" aria-label={t('Describe your game')}>
        {cloudHostedGames && deferred ? (
          <div className="om-card" role="status" data-deferred-p2="true" style={{ padding: 24, textAlign: 'center' }}>
            <p className="om-subtitle">{t('Game Studio is coming in Phase 2.')}</p>
            <p className="om-muted">{t('Game Studio requires local game runtime tools and is scheduled for Phase 2 in OpenMotion Cloud.')}</p>
          </div>
        ) : renderComposer('hero')}
      </section>

      <section className="om-game-market" aria-label={t('Game market')}>
        <h2 className="om-title om-game-explore-title">{t('Explore templates')}</h2>
        <GameMarketBar
          published={published}
          taggedPublished={taggedPublished}
          mine={cloudHostedGames ? mine : undefined}
          category={marketCategory}
          onCategoryChange={setCategory}
          tag={tag}
          onTagChange={setTag}
          query={query}
          onQueryChange={setQuery}
          sort={sort}
          onSortChange={setSort}
          categoryCounts={pagedCategoryCounts}
          availableTagsOverride={pagedAvailableTags}
          hasRandomTarget={pagedMode ? (pagedCategoryCounts?.all ?? 0) > 0 : taggedPublished.length > 0}
          onRandom={() => {
            const pool = pagedMode ? [...gallery.page.games, ...communityTagged] : taggedPublished;
            const game = pool[Math.floor(Math.random() * pool.length)];
            if (game) open(game);
          }}
          scrollRoot={root}
        />
        {cloudHostedGames && offline && <p className="om-muted om-game-note">{t('Showing the built-in games. Your games appear once the local game service is running.')}</p>}
        {onOpenModelHub && marketCategory === 'all' && !tag && !query.trim() && (
          <FableCollectionSpotlight
            variant="banner"
            onImpression={reportGameFableBannerView}
            onOpen={() => {
              reportGameCollectionBannerClick(FABLE_5_2_HUB_ID);
              onOpenModelHub(FABLE_5_2_HUB_ID);
            }}
          />
        )}
        {marketCategory === 'leaderboard' ? (
          <GameLeaderboards
            games={usePagedCatalog && !gallery.isLegacyCatalog && leaderboardGames?.locale === locale ? [...leaderboardGames.games, ...communityPublished] : published}
            getTitle={game => gameTitle(game as GameCardWithMeta)}
            onOpen={game => open(game as GameCardWithMeta)}
            onRemix={game => void remix(game as GameCardWithMeta)}
            onCreateFromTrend={createFromTrend}
          />
        ) : searchOutcome.matches.length > 0 ? (
          <>
            <GameMasonry games={searchOutcome.matches} render={renderMarketTile} />
            {hasMorePages && (
              <div className="om-game-load-more">
                <div ref={loadMoreSentinel} className="om-game-load-more-sentinel" aria-hidden="true" />
                <Button
                  type="button"
                  variant="ghost"
                  className="om-button om-game-load-more-btn"
                  disabled={gallery.pending}
                  onClick={() => void gallery.fetchPage()}
                >
                  {gallery.pending ? t('Loading more…') : gallery.error ? t('Retry') : t('Load more')}
                </Button>
              </div>
            )}
          </>
        ) : query.trim() ? (
          <div className="om-game-search-recovery" data-fallback-kind={searchOutcome.fallbackKind}>
            <GameSearchRecovery
              fallbackKind={searchOutcome.fallbackKind}
              query={query}
              topics={popularGameSearchTopics(t)}
              showAllCategories={marketCategory !== 'all'}
              onCreateWithAi={createFromSearch}
              onShowAllCategories={() => setCategory('all')}
              onClear={() => setQuery('')}
              onPickTopic={topic => { setCategory('all'); setQuery(topic); }}
            />
            {searchOutcome.fallbackGames.length > 0 && <GameMasonry games={searchOutcome.fallbackGames} render={renderMarketTile} />}
          </div>
        ) : (
          <div className="om-discovery-empty om-game-empty-state">
            <p className="om-muted">{t('No matching games')}</p>
          </div>
        )}
      </section>
    </div>

    </div>
    {!(cloudHostedGames && deferred) && <div className="om-game-dock" data-visible={!heroVisible} data-expanded={expanded} inert={heroVisible || undefined} aria-hidden={heroVisible || undefined}>{renderComposer('dock')}</div>}
    </div>

    {opened && createPortal(
      <GameProject
        key={opened.id}
        game={opened}
        playOrigin={effectivePlayOrigin}
        cloudHostedGames={cloudHostedGames}
        offline={offline || deferred}
        suspendPreview={Boolean(launchModal)}
        onClose={() => setOpenId(null)}
        onRemix={() => void remix(opened)}
        onChange={update}
        onOpenMcp={onOpenMcp}
        notify={notify}
      />,
      document.body,
    )}

    {launchModal && (
      <GameAgentLaunchModal
        target={launchModal}
        onClose={() => setLaunchModal(null)}
        onOpenAccountTokens={onOpenAccountTokens ? () => {
          setLaunchModal(null);
          onOpenAccountTokens();
        } : undefined}
        onNotify={notify}
      />
    )}

    <StudioToastViewport toasts={toast.toasts} dismissToast={toast.dismissToast} />
  </div>;
}

/** A game's own translation of a text field, falling back to the English original. */
const localized = (game: GameCardWithMeta, field: 'description' | 'controls', locale: string) => game.i18n?.[locale]?.[field] ?? game[field];

/** Drafts started from options alone carry the composed English brief as their title; show the picked options instead. */
export function useGameTitle() {
  const { t, locale } = useI18n();
  return (game: GameCardWithMeta) => game.i18n?.[locale]?.title ? game.i18n[locale]!.title!
    : game.source === 'mine' && /^Make an original game in the spirit of "([^"]+)"/.test(game.title) ? t('Make one like this') + ' · ' + /"([^"]+)"/.exec(game.title)![1]
    : game.source === 'mine' && /\b(style|setting)\b|with multiplayer/.test(game.title)
    ? [game.setting && t(settingLabels[game.setting] ?? game.setting), game.style && t(styleLabels[game.style] ?? game.style), t(catalogGenreLabels[gameCatalogGenre(game)]), game.multiplayer && t('Multiplayer')].filter(Boolean).join(' · ')
    : game.title;
}

/** Canonical editor URL for opening a game's rendered trailer project in Motion. */
export function trailerProjectHref(projectId: string, currentSearch = ''): string {
  return preservePresentation(projectHref(projectId), currentSearch);
}

// One-click trailers stay hidden in Stage 1; gated behind cloudHostedGames for Stage 2 switch-back.
const trailersEnabled = false;

const trailerSteps: Record<'recording' | 'composing' | 'rendering' | 'ready' | 'failed', string> = {
  recording: 'Recording gameplay…', composing: 'Cutting the trailer…', rendering: 'Rendering video…', ready: 'Watch the trailer', failed: 'Make a trailer' };

const statusLabels: Partial<Record<GameCard['status'], string>> = { draft: 'Waiting for your Agent', building: 'Agent is running', ready: 'Ready to publish', failed: 'Not finished' };

function GameTile({ game, locale, onOpen, previewsEnabled }: { game: GameCardWithMeta; locale: string; onOpen: () => void; previewsEnabled: boolean }) {
  const { t } = useI18n();
  const title = useGameTitle()(game);
  const cover = coverUrl(game) ?? (game.source === 'mine' ? genreCovers[game.genre] : null);
  const status = game.source === 'mine' ? statusLabels[game.status] : undefined;
  const topEarning = isTopEarningGame(game);
  const label = pending(game) || game.status === 'failed' ? t('Show the Agent instruction for {title}', { title }) : t('Play {title}', { title });
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const coverButton = useRef<HTMLButtonElement>(null);
  return <article className="om-game-tile" data-game-id={game.id} data-status={game.status} data-orientation={game.orientation ?? 'landscape'}>
    <Button ref={coverButton} variant="plain" type="button" className="om-game-tile-cover" aria-label={label}
      onPointerEnter={event => { if (event.pointerType !== 'touch') setHovered(true); }}
      onPointerLeave={() => setHovered(false)} onPointerCancel={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onClick={() => { setHovered(false); setFocused(false); onOpen(); }}>
      {cover ? <img src={cover} alt="" loading="lazy" decoding="async" /> : <span className="om-game-tile-placeholder">{title}</span>}
      {previewsEnabled && game.source !== 'mine' && (hovered || focused) && <GameTilePreview gameId={game.id} anchor={coverButton} />}
      {topEarning && !status && !game.multiplayer && !(game.external && !game.external.embeddable) && <span className="om-game-tag-featured"><RemixIcon name="sparkling-fill" size={12} />{t('Top Earning')}</span>}
      {status && <span className="om-game-status" data-tone={game.status}>{game.status === 'building' && <RemixIcon name="loader-4-line" size={13} />}{t(status)}</span>}
      {game.external && !game.external.embeddable && <span className="om-game-status"><RemixIcon name="external-link-line" size={13} />{t('External link')}</span>}
      {game.multiplayer && <span className="om-game-badge"><RemixIcon name="group-line" size={13} />{t('{count} players', { count: game.maxPlayers })}</span>}
    </Button>
    <div className="om-game-tile-meta">
      {cover && <span className="om-game-tile-icon"><img src={cover} alt="" loading="lazy" decoding="async" /></span>}
      <strong>{title}</strong>
      {game.external ? <a className="om-muted" href={game.external.postUrl} target="_blank" rel="noopener noreferrer">{game.external.author}</a>
        : game.plays > 0 && <span className="om-muted"><RemixIcon name="play-circle-line" size={14} />{formatPlays(game.plays, locale)}</span>}
    </div>
  </article>;
}

/**
 * Playable template detail view:
 * - Desktop iframe & direct mobile touch link point to the independent cookieless static playable domain.
 * - Single merged Remix + Share bar (zero duplicate buttons).
 * - Social reactions, favorites, trailer generation, and comments stay hidden in Stage 1 (`!cloudHostedGames`)
 *   to prevent 501/401 errors while remaining 1-flag ready for Stage 2.
 */
function GameProject({
  game,
  playOrigin,
  cloudHostedGames,
  offline,
  suspendPreview,
  onClose,
  onRemix,
  onChange,
  notify,
}: {
  game: GameCardWithMeta;
  playOrigin: string | null;
  cloudHostedGames: boolean;
  offline: boolean;
  suspendPreview?: boolean;
  onClose: () => void;
  onRemix: () => void;
  onChange: (game: GameCardWithMeta) => void;
  onOpenMcp: () => void;
  notify: (message: string, tone: 'info' | 'error') => void;
}) {
  const { t, locale } = useI18n();
  const [view, setView] = useState<'preview' | 'code' | 'trailer'>('preview');
  const [url, setUrl] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null), close = useRef<HTMLButtonElement>(null), stage = useRef<HTMLDivElement>(null);
  const reportedPlayNavKey = useRef<string | null>(null);
  const reportedPlayReadyKey = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const gameTitle = useGameTitle();
  const mine = game.source === 'mine';
  const playable = !pending(game) && game.status !== 'failed';
  const hasCode = cloudHostedGames && playable && !game.external;
  const trailer = game.trailer;
  const trailerBusy = cloudHostedGames && trailer && ['recording', 'composing', 'rendering'].includes(trailer.status);
  const trailerReady = cloudHostedGames && trailersEnabled && trailer?.status === 'ready' && Boolean(trailer.videoUrl);
  const canTrailer = cloudHostedGames && trailersEnabled && playable && !game.external && !offline;
  const status = mine ? statusLabels[game.status] : undefined;

  useEffect(() => {
    reportGameDetailView(game);
  }, [game.id]);

  // Gate cross-origin play success on a verified ready signal from the exact iframe window and origin.
  useEffect(() => {
    if (!url || url.startsWith('blob:')) return;
    let expectedOrigin: string;
    try {
      expectedOrigin = new URL(url, location.href).origin;
    } catch {
      return;
    }
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== expectedOrigin) return;
      if (!frame.current?.contentWindow || event.source !== frame.current.contentWindow) return;
      const data = event.data as { type?: unknown } | null;
      if (!data || typeof data !== 'object' || data.type !== 'openmotion:game-ready') return;
      const key = `${game.id}:${reload}`;
      if (reportedPlayReadyKey.current === key) return;
      reportedPlayReadyKey.current = key;
      reportGameActionResult({ action: 'play', outcome: 'success', game });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [game.id, reload, url]);

  useEffect(() => {
    if (!playable) { setUrl(null); return; }
    let revoked: string | null = null, cancelled = false;
    const withRoom = (value: string) => {
      if (!game.multiplayer || value.startsWith('blob:') || game.external) return value;
      const target = new URL(value, location.href);
      if (!target.searchParams.has('room')) target.searchParams.set('room', 'play-' + Math.random().toString(36).slice(2, 8));
      return target.origin === location.origin ? target.pathname + target.search : target.href;
    };
    void playableUrl(game, playOrigin).then(withRoom).then(next => {
      if (cancelled) { if (next.startsWith('blob:')) URL.revokeObjectURL(next); return; }
      if (next.startsWith('blob:')) revoked = next;
      setUrl(next);
    }).catch(() => {
      reportGameActionResult({ action: 'play', outcome: 'failure', game });
      notify(t('This game could not be loaded.'), 'error');
    });
    return () => { cancelled = true; if (revoked) URL.revokeObjectURL(revoked); };
  }, [game.id, game.playUrl, playOrigin, playable, reload]);

  useEffect(() => {
    if (cloudHostedGames && playable && !offline && !game.external) {
      gameApi.play(game.id).then(onChange).catch(() => {});
    }
  }, [cloudHostedGames, game.id, playable, offline]);

  useEffect(() => {
    if (!hasCode || view !== 'code' || !playable || source !== null) return;
    let live = true;
    void gameSource(game).then(text => { if (live) setSource(text); }).catch(() => { if (live) setSource(''); });
    return () => { live = false; };
  }, [hasCode, view, playable, source, reload]);

  useEffect(() => {
    if (!trailerBusy) return;
    const timer = setInterval(() => { void gameApi.trailer(game.id).then(next => onChange({ ...game, trailer: next })).catch(() => {}); }, 3000);
    return () => clearInterval(timer);
  }, [game.id, trailerBusy]);

  const startTrailer = async () => {
    try { onChange({ ...game, trailer: await gameApi.startTrailer(game.id) }); notify(t('Making the trailer. It takes a few minutes; you can keep playing.'), 'info'); }
    catch (error) { notify(t('The trailer could not be started: {reason}', { reason: (error as Error).message }), 'error'); }
  };
  const openTrailerProject = () => { if (trailer?.projectId) window.location.assign(trailerProjectHref(trailer.projectId, location.search)); };

  useEffect(() => {
    close.current?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && document.activeElement !== frame.current) onClose(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  const act = (request: () => Promise<GameCard>) => offline
    ? notify(t('Start the local game service to save reactions.'), 'info')
    : void request().then(onChange).catch(() => notify(t('Could not save. Try again.'), 'error'));

  const directPlayHref = url ? (url.startsWith('blob:') ? url : new URL(url, location.href).href) : null;
  const share = async () => {
    if (!directPlayHref || directPlayHref.startsWith('blob:')) {
      notify(t('This game has no shareable link yet. Publishing to the web is not available.'), 'info');
      return;
    }
    const ok = await copyTextToClipboard(directPlayHref);
    reportGameActionResult({ action: 'share_link', outcome: ok ? 'success' : 'failure', game });
    if (ok) {
      notify(isLocalOnly(directPlayHref) ? t('Link copied. It only opens on this computer; publishing to the web is not available yet.') : t('Game link copied.'), 'info');
    } else {
      notify(t('Could not copy the link.'), 'error');
    }
  };

  const iframeSandbox = game.external || isCrossOriginPlayableUrl(url)
    ? 'allow-scripts allow-same-origin allow-pointer-lock allow-popups allow-forms'
    : 'allow-scripts allow-pointer-lock allow-forms';

  return <div className="om-game-project" role="dialog" aria-modal="true" aria-label={game.title} data-testid="game-detail-dialog">
    <header className="om-game-project-top">
      <IconButton ref={close} variant="ghost" className="motion-icon-button" aria-label={t('Back to the game market')} onClick={onClose} icon={<RemixIcon name="arrow-left-line" size={18} />} />
      <h1 className="om-subtitle">{gameTitle(game)}</h1>
      {isTopEarningGame(game) && <span className="om-game-tag-pill"><RemixIcon name="sparkling-fill" size={13} />{t('Top Earning')}</span>}
    </header>
    <aside className="om-game-project-side">
      <div className="om-game-project-body">
        {status && <p className="om-game-status-line" data-tone={game.status}>{game.status === 'building' && <RemixIcon name="loader-4-line" size={14} />}{t(status)}</p>}
        {(gameTitle(game) === game.title || game.i18n?.[locale]?.title) && <p>{localized(game, 'description', locale)}</p>}
        <dl className="om-game-facts">
          <div><dt>{t('Genre')}</dt><dd>{t(catalogGenreLabels[gameCatalogGenre(game)])}</dd></div>
          {game.style && <div><dt>{t('Style')}</dt><dd>{t(styleLabels[game.style] ?? game.style)}</dd></div>}
          {game.setting && <div><dt>{t('Setting')}</dt><dd>{t(settingLabels[game.setting] ?? game.setting)}</dd></div>}
          <div><dt>{t('Players')}</dt><dd>{game.multiplayer ? t('{count} players', { count: game.maxPlayers }) : t('Single player')}</dd></div>
          {game.controls && <div><dt>{t('Controls')}</dt><dd>{localized(game, 'controls', locale)}</dd></div>}
        </dl>
      </div>
      {canTrailer && <div className="om-game-trailer">
        {trailerBusy ? <Button variant="ghost" className="om-button h-auto om-game-trailer-cta" disabled><RemixIcon name="loader-4-line" size={16} />{t(trailerSteps[trailer!.status])}{typeof trailer!.progress === 'number' ? ` · ${Math.round(trailer!.progress * 100)}%` : ''}</Button>
          : trailerReady ? <>
            <Button variant="ghost" className="om-button h-auto om-game-trailer-cta" onClick={() => setView('trailer')}><RemixIcon name="film-line" size={16} />{t('Watch the trailer')}</Button>
            <span className="om-game-actions">
              {trailer!.projectId && <Button variant="ghost" className="om-button h-auto" onClick={openTrailerProject}><RemixIcon name="edit-line" size={15} />{t('Edit in Motion')}</Button>}
              <Button variant="ghost" className="om-button h-auto" onClick={() => void startTrailer()}><RemixIcon name="refresh-line" size={15} />{t('Make again')}</Button>
            </span></>
          : <Button variant="ghost" className="om-button h-auto om-game-trailer-cta" onClick={() => void startTrailer()}><RemixIcon name="film-line" size={16} />{t('Make a trailer')}</Button>}
        {trailer?.status === 'failed' && <p className="om-game-trailer-error">{t('The trailer could not be made: {reason}', { reason: trailer.error ?? '' })}</p>}
      </div>}

      {/* Single consolidated Remix / Share footer (zero duplicate buttons). Social reactions gated behind cloudHostedGames. */}
      {playable && !mine && (
        <footer className="om-game-actions" role="toolbar" aria-label={t('Game actions')}>
          {canRemixGame(game) && <Button
            variant="ghost"
            className="om-button h-auto"
            data-primary
            data-testid="game-detail-remix-btn"
            onClick={() => {
              reportGameDetailRemixClick(game);
              onRemix();
            }}
          >
            <RemixIcon name="add-line" size={16} />
            {t('Make one like this')}
          </Button>}
          {cloudHostedGames && !game.external && (
            <>
              <IconButton variant="ghost" className="motion-icon-button" aria-pressed={game.favorite} aria-label={game.favorite ? t('Remove from favorites') : t('Add to favorites')} onClick={() => act(() => gameApi.favorite(game.id, !game.favorite))} icon={<RemixIcon name={game.favorite ? 'bookmark-fill' : 'bookmark-line'} size={17} />} />
              <IconButton variant="ghost" className="motion-icon-button" aria-pressed={game.reaction === 1} aria-label={t('Like')} onClick={() => act(() => gameApi.react(game.id, game.reaction === 1 ? 0 : 1))} icon={<RemixIcon name={game.reaction === 1 ? 'thumb-up-fill' : 'thumb-up-line'} size={17} />} />
              <IconButton variant="ghost" className="motion-icon-button" aria-pressed={game.reaction === -1} aria-label={t('Dislike')} onClick={() => act(() => gameApi.react(game.id, game.reaction === -1 ? 0 : -1))} icon={<RemixIcon name={game.reaction === -1 ? 'thumb-down-fill' : 'thumb-down-line'} size={17} />} />
            </>
          )}
          <IconButton
            variant="ghost"
            className="motion-icon-button"
            data-testid="game-detail-share-btn"
            aria-label={t('Copy link')}
            onClick={() => void share()}
            icon={<RemixIcon name="share-forward-line" size={17} />}
          />
          {game.external && (
            <a className="om-button h-auto om-game-external-credit" href={game.external.postUrl} target="_blank" rel="noopener noreferrer">
              <RemixIcon name="external-link-line" size={15} />
              <span>{t('Made by {author} · {model}', { author: game.external.author, model: game.external.model })}</span>
            </a>
          )}
        </footer>
      )}
    </aside>

    <section className="om-game-preview" aria-label={t('Preview')}>
      <header>
        {hasCode || trailerReady ? <div className="om-segmented" role="tablist">
          <Button variant="plain" role="tab" className="om-nav-item" aria-selected={view === 'preview'} onClick={() => setView('preview')}><RemixIcon name="play-fill" size={15} />{t('Preview')}</Button>
          {hasCode && <Button variant="plain" role="tab" className="om-nav-item" aria-selected={view === 'code'} onClick={() => setView('code')}><RemixIcon name="code-s-slash-line" size={15} />{t('Code')}</Button>}
          {trailerReady && <Button variant="plain" role="tab" className="om-nav-item" aria-selected={view === 'trailer'} onClick={() => setView('trailer')}><RemixIcon name="film-line" size={15} />{t('Trailer')}</Button>}
        </div> : <span />}
        <span className="om-game-preview-tools">
          <IconButton variant="ghost" className="motion-icon-button" aria-label={t('Reload game')} disabled={!playable} onClick={() => { setSource(null); setReload(value => value + 1); }} icon={<RemixIcon name="refresh-line" size={17} />} />
          <IconButton variant="ghost" className="motion-icon-button" aria-label={t('Full screen')} disabled={!url} onClick={() => void (view === 'preview' ? frame.current : stage.current)?.requestFullscreen?.()} icon={<RemixIcon name="fullscreen-line" size={17} />} />
          {directPlayHref && (
            <a
              className="om-button h-auto om-game-mobile-play-link"
              data-testid="game-detail-open-playable-link"
              href={directPlayHref}
              target="_blank"
              rel="noopener noreferrer"
            >
              <RemixIcon name="external-link-line" size={15} />
              {t('Open in new window')}
            </a>
          )}
        </span>
      </header>
      <div ref={stage} className="om-game-stage" data-orientation={game.orientation === 'portrait' && playable && view === 'preview' ? 'portrait' : undefined}>
        {!playable && game.status !== 'building' ? <GameHandoff game={game} notify={notify} />
          : !playable ? <div className="om-game-waiting"><RemixIcon name="loader-4-line" size={28} />
            <strong>{t('Agent is running…')}</strong>
            <span className="om-muted">{t('The game will load here when it is ready.')}</span></div>
          : view === 'code' ? <pre className="om-game-code" tabIndex={0}>{source ?? t('Loading game…')}</pre>
          : view === 'trailer' && trailerReady ? <video className="om-game-trailer-video" src={trailer!.videoUrl!.replace(/^\/api\//, '/motion-api/')} controls autoPlay playsInline />
          : game.external && !game.external.embeddable ? <div className="om-game-external">
              {coverUrl(game) && <img src={coverUrl(game)!} alt="" />}
              <div><strong>{t('This game only runs on the creator’s site.')}</strong>
                {directPlayHref && (
                  <a
                    className="om-button h-auto om-game-mobile-play-link"
                    data-primary
                    href={directPlayHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => reportGameActionResult({ action: 'play', outcome: 'unknown', game })}
                  >
                    <RemixIcon name="external-link-line" size={15} />{t('Play on the creator’s page')}
                  </a>
                )}
              </div>
            </div>
          : url ? <>
              {suspendPreview && (
                <div className="om-game-external" data-testid="game-stage-suspended" aria-hidden="true">
                  {coverUrl(game) && <img src={coverUrl(game)!} alt="" />}
                </div>
              )}
              <iframe
                key={reload}
                ref={frame}
                src={url}
                title={game.title}
                sandbox={iframeSandbox}
                allow="fullscreen; gamepad; autoplay; clipboard-write"
                hidden={suspendPreview}
                aria-hidden={suspendPreview || undefined}
                data-suspended={suspendPreview ? 'true' : undefined}
                onLoad={() => {
                  const key = `${game.id}:${reload}`;
                  if (reportedPlayNavKey.current === key) return;
                  reportedPlayNavKey.current = key;
                  if (url.startsWith('blob:')) {
                    reportedPlayReadyKey.current = key;
                    reportGameActionResult({ action: 'play', outcome: 'success', game });
                    return;
                  }
                  if (isCrossOriginPlayableUrl(url)) {
                    if (reportedPlayReadyKey.current === key) return;
                    // Cross-origin iframe load fires even on HTTP 404/500 error pages; record navigation
                    // as 'unknown' and reserve 'success' for a verified game-ready postMessage signal.
                    reportGameActionResult({ action: 'play', outcome: 'unknown', game });
                    return;
                  }
                  // Same-origin playable URLs can verify HTTP status without CORS noise.
                  void (async () => {
                    try {
                      let res = await fetch(url, { method: 'HEAD', credentials: 'same-origin' });
                      if (res.status === 405) {
                        res = await fetch(url, { method: 'GET', credentials: 'same-origin' });
                        void res.body?.cancel?.();
                      }
                      if (!mountedRef.current || reportedPlayNavKey.current !== key) return;
                      if (res.ok) {
                        if (reportedPlayReadyKey.current === key) return;
                        reportedPlayReadyKey.current = key;
                        reportGameActionResult({ action: 'play', outcome: 'success', game });
                      } else {
                        reportGameActionResult({ action: 'play', outcome: 'failure', game });
                      }
                    } catch {
                      if (!mountedRef.current || reportedPlayNavKey.current !== key) return;
                      reportGameActionResult({ action: 'play', outcome: 'failure', game });
                    }
                  })();
                }}
              />
            </>
          : <span className="om-muted">{t('Loading game…')}</span>}
      </div>
    </section>
  </div>;
}

const masonryGap = 12, masonryMinColumn = 248;

function GameMasonry({ games, render }: { games: GameCardWithMeta[]; render: (game: GameCardWithMeta) => React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = box.current; if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  const count = Math.max(1, Math.floor((width + masonryGap) / (masonryMinColumn + masonryGap)));
  const columns = useMemo(() => {
    const column = width ? (width - masonryGap * (count - 1)) / count : masonryMinColumn;
    const lists: GameCardWithMeta[][] = Array.from({ length: count }, () => []), heights = Array(count).fill(0) as number[];
    for (const game of games) {
      const shortest = heights.indexOf(Math.min(...heights));
      lists[shortest].push(game);
      heights[shortest] += column / (game.orientation === 'portrait' ? 3 / 4 : 16 / 9) + masonryGap;
    }
    return lists;
  }, [games, count, width]);
  return <div ref={box} className="om-game-masonry">{columns.map((list, index) => <div key={index} className="om-game-masonry-column">{list.map(render)}</div>)}</div>;
}

function GameSidebar({ games, openId, onOpen }: { games: GameCardWithMeta[]; openId: string | null; onOpen: (game: GameCardWithMeta) => void }) {
  const { t } = useI18n();
  const title = useGameTitle();
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsedState] = useState(() => { try { return localStorage.getItem('om-game-sidebar') === 'collapsed'; } catch { return false; } });
  const setCollapsed = (value: boolean) => { setCollapsedState(value); try { localStorage.setItem('om-game-sidebar', value ? 'collapsed' : 'open'); } catch { /* storage unavailable */ } };
  const toggleLabel = t(collapsed ? 'Show my games' : 'Hide my games');
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle ? games.filter(game => title(game).toLocaleLowerCase().includes(needle)) : games;
  return <aside className="om-game-sidebar" data-collapsed={collapsed} aria-label={t('My games')}>
    <div className="om-game-sidebar-head">
      {!collapsed && <h2 className="om-game-sidebar-title">{t('My games')}</h2>}
      <Tooltip label={toggleLabel} wrap><IconButton variant="ghost" type="button" className="motion-icon-button" aria-expanded={!collapsed} aria-label={toggleLabel} onClick={() => setCollapsed(!collapsed)} icon={<MotionIcon name="sidebar" size={16} />} /></Tooltip>
    </div>
    {!collapsed && games.length > 0 && <span className="om-field om-game-sidebar-search"><RemixIcon name="search-line" size={15} /><input value={query} placeholder={t('Search my games')} aria-label={t('Search my games')} onChange={event => setQuery(event.target.value)} /></span>}
    <nav className="om-game-sidebar-list">
      {shown.map(game => {
        const cover = coverUrl(game) ?? genreCovers[game.genre];
        const status = game.status === 'draft' ? t('Waiting for your Agent') : game.status === 'building' ? t('Agent is running') : game.status === 'failed' ? t('Not finished') : game.status === 'ready' ? t('Ready to publish') : t('Finished');
        return <Button key={game.id} variant="plain" className="om-game-sidebar-row" aria-label={collapsed ? `${title(game)} · ${status}` : undefined} aria-current={openId === game.id ? 'page' : undefined} onClick={() => onOpen(game)}>
          <span className="om-game-sidebar-thumb">{cover && <img src={cover} alt="" />}{collapsed && pending(game) && <RemixIcon name="loader-4-line" size={12} />}</span>
          {!collapsed && <span className="om-game-sidebar-text"><strong>{title(game)}</strong>
            <span className="om-muted" data-tone={game.status}>{game.status === 'building' && <RemixIcon name="loader-4-line" size={12} />}{status}</span></span>}
        </Button>;
      })}
      {!games.length && !collapsed && <p className="om-muted om-game-sidebar-empty">{t('Games you make appear here.')}</p>}
    </nav>
  </aside>;
}

function GameHandoff({ game, notify }: { game: GameCardWithMeta; notify: (message: string, tone: 'info' | 'error') => void }) {
  const { t } = useI18n();
  const [instruction, setInstruction] = useState<string | null>(() => storedInstruction(game.id));
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    void gameApi.handoff(game.id).then(handoff => { if (!live) return; setInstruction(handoff.agentInstruction); rememberInstruction(game.id, handoff.agentInstruction); }).catch(() => {});
    return () => { live = false; };
  }, [game.id]);
  const copy = async () => {
    if (!instruction) return;
    if (await copyTextToClipboard(instruction)) { setCopied(true); notify(t('Instruction copied'), 'info'); }
    else notify(t('Could not copy. Select the instruction and copy it.'), 'error');
  };
  const stopped = game.status === 'failed';
  return <div className="om-game-handoff" data-tone={game.status}>
    <RemixIcon name={stopped ? 'error-warning-line' : 'robot-line'} size={26} />
    <strong>{stopped ? t('The Agent stopped before finishing this game.') : t('Hand this game to your Agent')}</strong>
    <ol className="om-game-handoff-steps">
      <li>{t('Open Codex, Claude Code or another Agent connected to OpenMotion MCP.')}</li>
      <li>{t('Send the instruction below. It names this game, the brief and the steps.')}</li>
      <li>{t('This page shows “Agent is running” once the Agent starts, and the game when it is ready.')}</li>
    </ol>
    <div className="om-game-handoff-actions">
      <Button variant="ghost" className="om-button h-auto" data-primary disabled={!instruction} onClick={() => void copy()}><RemixIcon name={copied ? 'check-line' : 'file-copy-line'} size={15} />{copied ? t('Instruction copied') : t('Copy instruction')}</Button>
      <a className="om-button om-game-handoff-link" title={t('Needs the Codex desktop app. Opens a new chat with the instruction filled in; press send yourself.')} aria-disabled={!instruction || undefined} href={instruction ? `codex://new?prompt=${encodeURIComponent(instruction)}` : undefined}><RemixIcon name="external-link-line" size={15} />{t('Open in Codex')}</a>
    </div>
    <pre className="om-game-handoff-text" tabIndex={0} aria-label={t('Agent instruction')}>{instruction ?? t('Loading instruction…')}</pre>
  </div>;
}

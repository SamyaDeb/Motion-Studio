// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18n';
import { setCloudFeatureOverridesForTest } from '../../utils/cloudFeatures';
import { setCachedCloudDisklessMode } from '../../utils/cloudRuntime';
import { GameStudio } from './GameStudio';
import { bundledGames, communityGames, type GameCardWithMeta } from './gameCatalog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const baseTemplate = bundledGames[0]!;
const pageOneCards: GameCardWithMeta[] = [
  {
    ...baseTemplate,
    id: 'paged-racer-1',
    title: 'Paged Racer One',
    genre: 'racing',
    genreId: 'racing',
    orientation: 'portrait',
    tags: ['TOP赚钱'],
    topEarning: true,
    tagIds: ['genre-racing', 'platform-wechat'],
    i18n: { 'zh-CN': { title: '极速分页 1', description: '第一页赛车' } },
  },
  {
    ...baseTemplate,
    id: 'paged-puzzle-2',
    title: 'Paged Puzzle Two',
    genre: 'casual',
    genreId: 'puzzle',
    orientation: 'landscape',
    tags: [],
    topEarning: false,
    tagIds: ['genre-puzzle'],
    i18n: { 'zh-CN': { title: '益智分页 2', description: '第一页益智' } },
  },
];
const pageTwoCards: GameCardWithMeta[] = [
  {
    ...baseTemplate,
    id: 'paged-puzzle-3',
    title: 'Paged Puzzle Three',
    genre: 'casual',
    genreId: 'puzzle',
    orientation: 'landscape',
    tags: [],
    topEarning: false,
    tagIds: ['genre-puzzle'],
    i18n: { 'zh-CN': { title: '益智分页 3', description: '第二页益智' } },
  },
];
const deepLinkCard: GameCardWithMeta = {
  ...baseTemplate,
  id: 'deep-linked-game-99',
  title: 'Deep Linked Game 99',
  genre: 'arcade',
  genreId: 'arcade',
  playUrl: 'https://play.example.test/motion-api/games/deep-linked-game-99/play/index.html',
};

const flush = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

describe('GameStudio server-side gallery pagination', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    setCachedCloudDisklessMode(true);
    setCloudFeatureOverridesForTest({ gameStudio: true, cloudHostedGames: false });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    history.replaceState(null, '', '/');
    setCloudFeatureOverridesForTest(null);
    setCachedCloudDisklessMode(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('fetches single-locale pages, triggers infinite scroll via IntersectionObserver while preserving DOM nodes, and switches categories via server queries', async () => {
    const requestedUrls: URL[] = [];
    const ioCallbacks: Array<{ target: Element; callback: IntersectionObserverCallback }> = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { ioCallbacks.push({ target, callback: this.callback }); }
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'https://studio.example.test');
      if (url.pathname === '/motion-api/games') {
        requestedUrls.push(url);
        const category = url.searchParams.get('category') ?? 'all';
        const offset = Number(url.searchParams.get('offset') ?? '0');
        const counts = { all: 3, 'top-earning': 1, portrait: 1, racing: 1, puzzle: 2 };
        if (category === 'puzzle') {
          return Response.json({
            schemaVersion: 1,
            playOrigin: 'https://play.example.test',
            publicationId: 'pub-v1',
            counts,
            availableTags: ['platform-wechat'],
            total: 2,
            offset: 0,
            limit: 24,
            nextOffset: null,
            games: [pageOneCards[1], pageTwoCards[0]],
          });
        }
        return Response.json({
          schemaVersion: 1,
          playOrigin: 'https://play.example.test',
          publicationId: 'pub-v1',
          counts,
          availableTags: ['platform-wechat'],
          total: 3,
          offset,
          limit: 24,
          nextOffset: offset === 0 ? 24 : null,
          games: offset === 0 ? pageOneCards : pageTwoCards,
        });
      }
      return Response.json({}, { status: 404 });
    }));

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    // First request asks for page 0 in zh-CN with explicit limit=24.
    expect(requestedUrls[0]?.searchParams.get('category')).toBe('all');
    expect(requestedUrls[0]?.searchParams.get('locale')).toBe('zh-CN');
    expect(requestedUrls[0]?.searchParams.get('limit')).toBe('24');
    expect(requestedUrls[0]?.searchParams.get('offset')).toBe('0');

    // Full category count includes server count + community count immediately on page 0.
    const communityPublishedCount = communityGames.filter((g) => g.status === 'published').length;
    const allCount = Number(document.querySelector('[role="tab"][data-category="all"] .om-game-tab-count')?.textContent);
    expect(allCount).toBe(3 + communityPublishedCount);

    const firstCardNode = document.querySelector<HTMLElement>('[data-game-id="paged-racer-1"]');
    expect(firstCardNode).not.toBeNull();
    expect(document.querySelector('[data-game-id="paged-puzzle-3"]')).toBeNull();

    // Trigger infinite scroll sentinel via IntersectionObserver and assert page-1 DOM node identity is preserved.
    const sentinel = document.querySelector<HTMLElement>('.om-game-load-more-sentinel')!;
    expect(sentinel).not.toBeNull();
    const sentinelObserver = ioCallbacks.find((entry) => entry.target === sentinel);
    expect(sentinelObserver).toBeDefined();
    await act(async () => {
      sentinelObserver!.callback(
        [{ isIntersecting: true, target: sentinel } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    await flush();

    expect(requestedUrls.some((url) => url.searchParams.get('offset') === '24')).toBe(true);
    expect(document.querySelector('[data-game-id="paged-racer-1"]')).toBe(firstCardNode);
    expect(document.querySelector('[data-game-id="paged-puzzle-3"]')).not.toBeNull();
    expect(document.querySelector('.om-game-load-more-btn')).toBeNull();

    // Switching category sends server query for that category at offset=0.
    const puzzleTab = document.querySelector<HTMLButtonElement>('[role="tab"][data-category="puzzle"]')!;
    await act(async () => puzzleTab.click());
    await flush();

    expect(requestedUrls.some((url) =>
      url.searchParams.get('category') === 'puzzle'
      && url.searchParams.get('locale') === 'zh-CN'
      && url.searchParams.get('offset') === '0',
    )).toBe(true);
  });

  it('restarts cleanly from offset=0 if publicationId changes mid-scroll and supports ?game= deep-link lookup', async () => {
    const requestedUrls: URL[] = [];
    let releaseSwitched = false;
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'https://studio.example.test');
      requestedUrls.push(url);
      if (url.pathname === '/motion-api/games/deep-linked-game-99') {
        return Response.json({ game: deepLinkCard, playOrigin: 'https://play.example.test' });
      }
      if (url.pathname === '/motion-api/games') {
        const offset = Number(url.searchParams.get('offset') ?? '0');
        if (offset === 24 && !releaseSwitched) {
          releaseSwitched = true;
          return Response.json({
            schemaVersion: 1,
            playOrigin: 'https://play.example.test',
            publicationId: 'pub-v2',
            counts: { all: 1 },
            availableTags: [],
            total: 1,
            offset: 24,
            limit: 24,
            nextOffset: null,
            games: pageTwoCards,
          });
        }
        return Response.json({
          schemaVersion: 1,
          playOrigin: 'https://play.example.test',
          publicationId: releaseSwitched ? 'pub-v2' : 'pub-v1',
          counts: { all: 3 },
          availableTags: [],
          total: 3,
          offset: 0,
          limit: 24,
          nextOffset: releaseSwitched ? null : 24,
          games: releaseSwitched ? pageTwoCards : pageOneCards,
        });
      }
      return Response.json({}, { status: 404 });
    }));

    history.replaceState(null, '', '/?game=deep-linked-game-99');
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    // Deep-linked game not present on page 0 is fetched directly via GET /motion-api/games/:id.
    expect(requestedUrls.some((url) => url.pathname === '/motion-api/games/deep-linked-game-99')).toBe(true);
    expect(document.querySelector('iframe[title="Deep Linked Game 99"]')).not.toBeNull();

    // Close modal and click Load more -> publicationId changes from pub-v1 to pub-v2 -> restarts from offset=0.
    const closeBtn = document.querySelector<HTMLButtonElement>('.om-game-project-head [aria-label="Close"]');
    if (closeBtn) {
      await act(async () => closeBtn.click());
    }
    const loadMoreBtn = document.querySelector<HTMLButtonElement>('.om-game-load-more-btn')!;
    await act(async () => loadMoreBtn.click());
    await flush();

    const offsets = requestedUrls
      .filter((url) => url.pathname === '/motion-api/games')
      .map((url) => url.searchParams.get('offset'));
    expect(offsets).toEqual(['0', '24', '0']);
    expect(document.querySelector('[data-game-id="paged-puzzle-3"]')).not.toBeNull();
  });

  it('loads and renders live server games when switching from the paged gallery to Leaderboards', async () => {
    const requestedUrls: URL[] = [];
    const liveTopGame: GameCardWithMeta = {
      ...baseTemplate,
      id: 'prism-live-leaderboard-hit',
      title: 'Prism Live Leaderboard Hit',
      genre: 'arcade',
      genreId: 'arcade',
      plays: 999999,
      createdAt: '2026-12-08T00:00:00Z',
    };
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'https://studio.example.test');
      if (url.pathname === '/motion-api/games') {
        requestedUrls.push(url);
        const sort = url.searchParams.get('sort');
        if (sort === 'plays' && url.searchParams.get('limit') === '100') {
          return Response.json({
            schemaVersion: 1,
            playOrigin: 'https://play.example.test',
            publicationId: 'pub-v1',
            counts: { all: 3, arcade: 1 },
            availableTags: [],
            total: 3,
            offset: 0,
            limit: 100,
            nextOffset: null,
            games: [liveTopGame, ...pageOneCards],
          });
        }
        return Response.json({
          schemaVersion: 1,
          playOrigin: 'https://play.example.test',
          publicationId: 'pub-v1',
          counts: { all: 3, arcade: 1 },
          availableTags: [],
          total: 3,
          offset: 0,
          limit: 24,
          nextOffset: 24,
          games: pageOneCards,
        });
      }
      return Response.json({}, { status: 404 });
    }));

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    const leaderboardTab = document.querySelector<HTMLButtonElement>('[role="tab"][data-category="leaderboard"]')!;
    expect(leaderboardTab).not.toBeNull();
    await act(async () => leaderboardTab.click());
    await flush();

    expect(requestedUrls.some((url) =>
      url.searchParams.get('category') === 'all'
      && url.searchParams.get('sort') === 'plays'
      && url.searchParams.get('limit') === '100',
    )).toBe(true);
    expect(document.querySelector('.om-game-boards')?.textContent).toContain('Prism Live Leaderboard Hit');
  });

  it('still loads live server leaderboard games when switching to Leaderboards before page 0 finishes', async () => {
    const requestedUrls: URL[] = [];
    const pendingFirstPage = Promise.withResolvers<Response>();
    const liveTopGame: GameCardWithMeta = {
      ...baseTemplate,
      id: 'prism-pending-leaderboard-hit',
      title: 'Prism Pending Leaderboard Hit',
      genre: 'arcade',
      genreId: 'arcade',
      plays: 888888,
      createdAt: '2026-12-08T00:00:00Z',
    };
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'https://studio.example.test');
      if (url.pathname === '/motion-api/games') {
        requestedUrls.push(url);
        if (url.searchParams.get('sort') === 'plays' && url.searchParams.get('limit') === '100') {
          return Response.json({
            schemaVersion: 1,
            playOrigin: 'https://play.example.test',
            publicationId: 'pub-v1',
            counts: { all: 1, arcade: 1 },
            availableTags: [],
            total: 1,
            offset: 0,
            limit: 100,
            nextOffset: null,
            games: [liveTopGame],
          });
        }
        return pendingFirstPage.promise;
      }
      return Response.json({}, { status: 404 });
    }));

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });

    // Click Leaderboards immediately while page 0 is still in-flight (aborted on tab switch).
    const leaderboardTab = document.querySelector<HTMLButtonElement>('[role="tab"][data-category="leaderboard"]')!;
    expect(leaderboardTab).not.toBeNull();
    await act(async () => leaderboardTab.click());
    await flush();

    expect(requestedUrls.some((url) =>
      url.searchParams.get('category') === 'all'
      && url.searchParams.get('sort') === 'plays'
      && url.searchParams.get('limit') === '100',
    )).toBe(true);
    expect(document.querySelector('.om-game-boards')?.textContent).toContain('Prism Pending Leaderboard Hit');
  });

  it('keeps Remix available for un-enriched single-file list cards and resolves their digest on detail open', async () => {
    const requestedUrls: URL[] = [];
    const digest = 'a'.repeat(64);
    const unenrichedListCard: GameCardWithMeta = {
      ...baseTemplate,
      id: 'single-file-tail-card',
      title: 'Single File Tail Card',
      genre: 'arcade',
      genreId: 'arcade',
      playUrl: 'https://play.example.test/motion-api/games/single-file-tail-card/play/v/' + 'b'.repeat(64) + '/index.html',
      bundleUrl: undefined,
      bundleSha256: undefined,
      bundleBytes: undefined,
    };
    const enrichedDetailCard: GameCardWithMeta = {
      ...unenrichedListCard,
      bundleUrl: `https://studio.example.test/motion-api/games/single-file-tail-card/bundles/${digest}.zip`,
      bundleSha256: digest,
      bundleBytes: 2048,
    };

    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input, 'https://studio.example.test');
      requestedUrls.push(url);
      if (url.pathname === '/motion-api/games/single-file-tail-card') {
        return Response.json({ game: enrichedDetailCard, playOrigin: 'https://play.example.test' });
      }
      if (url.pathname === '/motion-api/games') {
        return Response.json({
          schemaVersion: 1,
          playOrigin: 'https://play.example.test',
          publicationId: 'pub-v1',
          counts: { all: 1, arcade: 1 },
          availableTags: [],
          total: 1,
          offset: 0,
          limit: 24,
          nextOffset: null,
          games: [unenrichedListCard],
        });
      }
      return Response.json({}, { status: 404 });
    }));

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    const tileButton = document.querySelector<HTMLButtonElement>('[data-game-id="single-file-tail-card"] .om-game-tile-cover')!;
    expect(tileButton).not.toBeNull();
    await act(async () => tileButton.click());
    await flush();

    // Opening the un-enriched card fetches GET /motion-api/games/:id and exposes Remix with the detail card.
    expect(requestedUrls.some((url) => url.pathname === '/motion-api/games/single-file-tail-card')).toBe(true);
    const remixBtn = document.querySelector<HTMLButtonElement>('[data-testid="game-detail-remix-btn"]');
    expect(remixBtn).not.toBeNull();
    await act(async () => remixBtn!.click());
    await flush();

    expect(document.body.textContent).toContain('Remix official template');
    expect(document.body.textContent).toContain('single-file-tail-card');
  });
});

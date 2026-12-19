// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gameCatalogGenre, gameCatalogGenres } from '../../../../shared/game-contract';
import { I18nProvider } from '../../i18n/I18n';
import { setCloudFeatureOverridesForTest } from '../../utils/cloudFeatures';
import { setCachedCloudDisklessMode } from '../../utils/cloudRuntime';
import { GameStudio } from './GameStudio';
import { bundledGames, communityGames, isTopEarningGame, type GameCardWithMeta } from './gameCatalog';
import { gamePreviewUrl } from './gamePreviewUrl';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const animalTower = bundledGames.find(game => game.id === 'animal-tower-stack')!;
const railway: GameCardWithMeta = {
  ...animalTower, id: 'test-railway', title: 'Railway Dash', description: 'Jump on a train.', i18n: {},
  genre: 'platformer', orientation: 'landscape', tags: [], topEarning: false,
  plays: 15, createdAt: '2026-06-14T00:00:00Z',
};
const portrait: GameCardWithMeta = { ...animalTower, orientation: 'portrait', playableAd: false, plays: 1200 };
const draft: GameCardWithMeta = { ...animalTower, id: 'my-draft', source: 'mine', status: 'draft' };
const catalog = [portrait, railway, draft];
const published = [portrait, railway, ...communityGames].filter(game => game.status === 'published');

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setCachedCloudDisklessMode(true);
  setCloudFeatureOverridesForTest({ gameStudio: true, cloudHostedGames: false });
  fetchMock = vi.fn(async (input: string) => {
    if (new URL(input, location.origin).pathname === '/motion-api/games') return Response.json({ games: catalog, playOrigin: 'https://play.example.test' });
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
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

async function mount(locale: 'en' | 'zh-CN' = 'en') {
  await act(async () => {
    root.render(<I18nProvider initialLocale={locale}><GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} /></I18nProvider>);
  });
}
const tab = (id: string) => document.querySelector<HTMLButtonElement>(`[role="tab"][data-category="${id}"]`)!;
const count = (id: string) => Number(tab(id).querySelector('.om-game-tab-count')?.textContent);
const tiles = () => [...document.querySelectorAll<HTMLElement>('.om-game-tile')].map(el => el.dataset.gameId);
const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Search games"]')!;
const click = (button: HTMLElement) => act(async () => button.click());
const enterQuery = (query: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), query);
  search().dispatchEvent(new Event('input', { bubbles: true }));
});
const sortedIds = (games: readonly GameCardWithMeta[]) => games.map(game => game.id).sort();

describe('Game Studio market', () => {
  it('counts every published category and filters portrait, genre and top-earning tabs', async () => {
    await mount();
    expect(tab('all').textContent).toContain('All games');
    for (const genre of ['puzzle', 'rpg', 'roguelike']) expect(count(genre)).toBe(0);
    expect(gameCatalogGenres.map(count).reduce((sum, value) => sum + value, 0)).toBe(count('all'));
    expect(count('all')).toBe(published.length);
    expect(count('top-earning')).toBe(published.filter(isTopEarningGame).length);
    for (const genre of gameCatalogGenres) expect(count(genre)).toBe(published.filter(game => gameCatalogGenre(game) === genre).length);
    expect(tab('portrait').textContent).toContain('Playable ads');
    expect(count('portrait')).toBe(published.filter(game => game.orientation === 'portrait').length);
    expect(tab('mine')).toBeNull();
    await click(tab('portrait'));
    expect(tiles().sort()).toEqual(sortedIds(published.filter(game => game.orientation === 'portrait')));
    expect(tiles()).toContain(portrait.id); // Portrait counts even with playableAd=false.
    await click(tab('platformer'));
    expect(tiles().sort()).toEqual(sortedIds(published.filter(game => gameCatalogGenre(game) === 'platformer')));
    await click(tab('top-earning'));
    expect(tiles().sort()).toEqual(sortedIds(published.filter(isTopEarningGame)));
    expect(document.querySelector('.om-game-tag-featured')?.textContent).toContain('Top Earning');
    expect(document.querySelector(`[data-game-id="${portrait.id}"] .om-game-tile-meta`)?.textContent).toContain('1,200');
  });

  it('uses imported catalog genres and intersects them with the selected tag', async () => {
    const arcade = { ...railway, id: 'test-arcade', genre: 'casual', genreId: 'arcade', tagIds: ['genre-arcade', 'platform-wechat'] } satisfies GameCardWithMeta;
    const cooking = { ...railway, id: 'test-cooking', genre: 'casual', genreId: 'simulation', tagIds: ['genre-simulation', 'platform-douyin'] } satisfies GameCardWithMeta;
    fetchMock.mockImplementation(async (input: string) => new URL(input, location.origin).pathname === '/motion-api/games'
      ? Response.json({ games: [...catalog, arcade, cooking] })
      : Response.json({}, { status: 404 }));
    await mount();
    expect(count('arcade')).toBe(1);
    expect(count('simulation')).toBe(1);
    const genreCounts = gameCatalogGenres.map(count);
    expect(genreCounts.reduce((sum, value) => sum + value, 0)).toBe(count('all'));
    await click(tab('arcade'));
    expect(tiles()).toEqual([arcade.id]);

    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Game tags"]')!;
    const options = [...select.options];
    const genreTabLabels = gameCatalogGenres.map(id => tab(id).querySelector('span')!.textContent);
    expect(options.map(option => option.text)).toContain('WeChat Mini Games');
    expect(options.filter(option => genreTabLabels.includes(option.text)).map(option => option.text)).toEqual([]);
    await act(async () => {
      select.value = 'platform-douyin';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(count('arcade')).toBe(0);
    expect(tiles()).toEqual([]);
    await click(tab('all'));
    expect(count('all')).toBe(1);
    expect(tiles()).toEqual([cooking.id]);
    await enterQuery(arcade.id);
    expect(tiles()).not.toContain(arcade.id);
  });

  it('exposes My games only behind the cloudHostedGames flag', async () => {
    setCloudFeatureOverridesForTest({ gameStudio: true, cloudHostedGames: true });
    await mount();
    expect(count('mine')).toBe(1);
    await click(tab('mine'));
    expect(tiles()).toEqual([draft.id]);
    expect(document.querySelector('.om-game-sort')).toBeNull();
  });

  it('recalls a synonym, shows cross-category recovery, and clears the query without changing the active tab', async () => {
    await mount();
    await enterQuery('鐵路');
    expect(tiles()).toContain(railway.id);
    expect(document.querySelector('[data-fallback-kind]')).toBeNull();
    await click(tab('horror'));
    // Use an exact id to exercise cross-category even when related horror games exist.
    await enterQuery(railway.id);
    expect(document.querySelector('[data-fallback-kind="cross-category"]')).not.toBeNull();
    expect(tiles()).toContain(railway.id);
    await click(document.querySelector<HTMLButtonElement>('.om-game-search-tonal-btn')!);
    expect(tab('all').getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[data-fallback-kind]')).toBeNull();
    await click(tab('horror'));
    const clear = document.querySelector<HTMLButtonElement>('.om-game-search button[aria-label="Clear"]')!;
    await click(clear);
    expect(search().value).toBe('');
    expect(tab('horror').getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[data-fallback-kind]')).toBeNull();
    await enterQuery('qxvzlkj-blorf');
    expect(document.querySelector('[data-fallback-kind="popular"]')).not.toBeNull();
    expect(tiles().length).toBeGreaterThan(0);
    const create = document.querySelector<HTMLButtonElement>('.om-game-search-fallback-actions button')!;
    await click(create);
    expect(document.querySelector('[data-testid="game-agent-launch-modal"]')).not.toBeNull();
    expect(fetchMock.mock.calls.every(([, init]: unknown[]) => !init || (init as RequestInit).method !== 'POST')).toBe(true);
  });

  it('uses the same game detail URL as a tile click for random published games', async () => {
    await mount();
    await click(tab('horror'));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await click(document.querySelector<HTMLButtonElement>('.om-game-random')!);
    expect(new URLSearchParams(location.search).get('game')).toBe(portrait.id);
    expect(document.querySelector('[data-testid="game-detail-dialog"]')).not.toBeNull();
    expect(fetchMock.mock.calls.every(([, init]: unknown[]) => !init || (init as RequestInit).method !== 'POST')).toBe(true);
  });

  it('uses the reference sort labels and sorts the primary matches', async () => {
    await mount();
    const sort = document.querySelector<HTMLSelectElement>('.om-game-sort select')!;
    expect([...sort.options].map(option => option.text)).toEqual(['Default sort', 'Most played', 'Newest']);
    await act(async () => {
      sort.value = 'plays';
      sort.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(tiles()[0]).toBe(portrait.id);
    await act(async () => {
      sort.value = 'newest';
      sort.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(tiles()[0]).toBe([...published].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0].id);
  });

  it('requests a preview only after focus and removes it on blur', async () => {
    await mount();
    expect(document.querySelector('.om-game-tile video')).toBeNull();
    expect(gamePreviewUrl(portrait.id)).toMatch(/^https:\/\/releases\.open-design\.ai\/open-game\/media\/sha256\/[a-f0-9]{64}\.mp4$/);
    expect(gamePreviewUrl('not-a-game')).toBeUndefined();
    const tile = document.querySelector<HTMLButtonElement>(`[data-game-id="${portrait.id}"] .om-game-tile-cover`)!;
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => tile.focus());
      expect(document.querySelector('.om-game-tile video')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(150));
      const video = document.querySelector<HTMLVideoElement>('.om-game-tile video');
      expect(video?.getAttribute('src')).toBe(gamePreviewUrl(portrait.id));
      expect(video?.muted).toBe(true);
      await act(async () => tile.blur());
      expect(document.querySelector('.om-game-tile video')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('matches the OpenGame zh-CN tab labels', async () => {
    await mount('zh-CN');
    expect(tab('all').textContent).toContain('全部游戏');
    expect(tab('top-earning').textContent).toContain('TOP赚钱');
    expect(tab('portrait').textContent).toContain('广告游戏');
    expect(tab('story').textContent).toContain('视觉小说');
    expect(tab('leaderboard').textContent).toBe('排行榜');
  });

  it('places the Leaderboards tab after All games, as in OpenGame, and swaps the masonry for the boards', async () => {
    await mount();
    const ids = [...document.querySelectorAll<HTMLElement>('[role="tab"][data-category]')].map(el => el.dataset.category);
    expect(ids.slice(0, 3)).toEqual(['all', 'leaderboard', 'top-earning']);
    expect(tab('leaderboard').textContent).toBe('Leaderboards');
    expect(tab('leaderboard').querySelector('.om-game-tab-count')).toBeNull();
    expect(tab('leaderboard').hasAttribute('data-featured')).toBe(true);
    expect(tab('leaderboard').querySelector('svg[data-remix-icon="bar-chart-fill"]')).not.toBeNull();
    await click(tab('leaderboard'));
    expect(tab('leaderboard').getAttribute('aria-selected')).toBe('true');
    expect(tiles()).toEqual([]);
    expect([...document.querySelectorAll('[data-leaderboard-id]')].map(el => el.getAttribute('data-leaderboard-id')))
      .toEqual(['market_trends', 'opportunities', 'monetize', 'social', 'new']);
    expect(document.querySelector('[data-board="h5_playable"]')).toBeNull();
    // Searching from the Leaderboards tab goes back to All games, as in OpenGame.
    await enterQuery('railway');
    expect(tab('all').getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.om-game-boards')).toBeNull();
    expect(tiles()).toContain(railway.id);
    // So does changing the sort.
    await click(tab('leaderboard'));
    const sort = document.querySelector<HTMLSelectElement>('.om-game-sort select')!;
    await act(async () => {
      sort.value = 'plays';
      sort.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(tab('all').getAttribute('aria-selected')).toBe('true');
  });

  it('opens a board entry at ?game= and sends Remix and opportunities to the launch modal without POSTing', async () => {
    await mount();
    await click(tab('leaderboard'));
    // A template entry, so the detail stage loads the test play origin rather than a community site.
    const entry = document.querySelector<HTMLButtonElement>('[data-board="market_trends"] .om-game-board-main')!;
    const ranked = [portrait, railway].find(game => entry.getAttribute('aria-label')!.includes(game.title))!;
    expect(ranked).toBeDefined();
    await click(entry);
    expect(new URLSearchParams(location.search).get('game')).toBe(ranked.id);
    expect(document.querySelector('[data-testid="game-detail-dialog"]')).not.toBeNull();
    await click(document.querySelector<HTMLButtonElement>('[aria-label="Back to the game market"]')!);
    expect(new URLSearchParams(location.search).get('game')).toBeNull();

    const remix = document.querySelector<HTMLButtonElement>('[data-board="market_trends"] .om-game-board-action[data-action="remix"]')!;
    await click(remix);
    const modal = () => document.querySelector('[data-testid="game-agent-launch-modal"]');
    expect(modal()).not.toBeNull();
    expect(modal()!.textContent).toContain('Remix official template in a local Agent');
    expect(document.querySelector('.om-game-boards')).not.toBeNull();
    await click(document.querySelector<HTMLButtonElement>('[data-testid="game-agent-launch-modal"] button[aria-label="Close"]')!);
    expect(modal()).toBeNull();

    await click(document.querySelector<HTMLButtonElement>('[data-board="opportunities"] .om-game-board-action')!);
    expect(modal()).not.toBeNull();
    expect(new URLSearchParams(location.search).get('game')).toBeNull();
    expect(fetchMock.mock.calls.every(([, init]: unknown[]) => !init || (init as RequestInit).method !== 'POST')).toBe(true);
  });
});

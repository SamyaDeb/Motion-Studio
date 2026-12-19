// @vitest-environment happy-dom
// Ported from OpenGame's GameLeaderboards.test.tsx. OpenMotion has no external H5 feed, so the play-only H5 board is
// exercised with two synthetic `ext-` entries passed as `externalGames`; tracking uses the dedicated OpenGame events.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../../shared/game-contract';
import { CLOUD_ALLOWED_STUDIO_EVENTS } from '../../../../shared/tracking-runtime-config';
import { validProperties } from '../../../../tracking/core';
import { studioEvents } from '../../../../tracking/events';
import { loadReportingTransport } from '../reporting';
import { trackMotion } from '../tracking';
import { bundledGames, communityGames, isMarketGame } from './gameCatalog';
import { GameLeaderboards, type OpportunitySelection } from './GameLeaderboards';
import { bundledMarketTrendsSnapshot } from './gameMarketTrends';
import { reportLeaderboardRegionChange } from './gameTracking';

vi.mock('../tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
vi.mock('../../i18n/I18n', () => ({
  useI18n: () => ({
    t: (text: string, values?: Record<string, string | number>) =>
      values
        ? text.replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match))
        : text,
    locale: 'en',
  }),
}));

const externalGame = (id: string, url: string): GameCard => ({
  id, title: id, description: '', genre: 'casual', style: null, setting: null, multiplayer: false, maxPlayers: 1,
  orientation: 'portrait', status: 'published', cover: null, playUrl: url, plays: 0, likes: 0, dislikes: 0, reaction: 0,
  favorite: false, source: 'community', remixOf: null, controls: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  external: { url, author: 'H5 portal', postUrl: url, model: 'Unknown', embeddable: true },
});
const externalGames = [
  externalGame('ext-playgama-demo', 'https://playgama.com/export/game/demo'),
  externalGame('ext-og-demo', 'https://www.onlinegames.io/games/demo/index.html'),
];

const observed = new Map<Element, (ratio: number) => void>();
let hidden = false;
const packets = () => vi.mocked(trackMotion).mock.calls.map(([event, properties]) => ({ event, properties: properties as Record<string, unknown> }));
const boardViews = () => packets().filter(row => row.event === 'opengame_leaderboard_view' && row.properties.element === 'leaderboard');
const clicks = () => packets().filter(row => row.event === 'opengame_leaderboard_click');
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const header = (id: string) => document.querySelector(`[data-leaderboard-id="${id}"]`)!;
const intersect = (id: string, ratio: number) => act(() => { observed.get(header(id))!(ratio); });
const expectValidPackets = () => {
  for (const row of packets()) {
    expect(validProperties(studioEvents, row.event, row.properties)).toBe(true);
    expect(CLOUD_ALLOWED_STUDIO_EVENTS.has(row.event)).toBe(true);
  }
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const openedGames: GameCard[] = [];
const remixedGames: GameCard[] = [];
const createdOpportunities: OpportunitySelection[] = [];
const games = () => [...communityGames, ...bundledGames].filter(isMarketGame);

beforeEach(async () => {
  observed.clear();
  hidden = false;
  openedGames.length = 0;
  remixedGames.length = 0;
  createdOpportunities.length = 0;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) { observed.set(target, ratio => this.callback([{ target, isIntersecting: ratio > 0, intersectionRatio: ratio }])); }
    disconnect() {}
  });
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.useFakeTimers();
  await loadReportingTransport();
  vi.mocked(trackMotion).mockClear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(
    <GameLeaderboards
      games={games()}
      externalGames={externalGames}
      getTitle={game => game.title}
      onOpen={game => openedGames.push(game)}
      onRemix={game => remixedGames.push(game)}
      onCreateFromTrend={opp => createdOpportunities.push(opp)}
    />,
  ));
});

afterEach(async () => {
  await act(async () => root.render(null));
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('reports the tab view once and shows live/curated boards in order without mock columns', () => {
  expect(packets().filter(row => row.properties.element === 'library')).toHaveLength(1);
  expect([...document.querySelectorAll('[data-leaderboard-id]')].map(node => node.getAttribute('data-leaderboard-id')))
    .toEqual(['h5_playable', 'market_trends', 'opportunities', 'monetize', 'social', 'new']);
  expectValidPackets();
});

it('hides the H5 board when no external games are passed, as in OpenMotion Stage 1', async () => {
  await act(async () => root.render(<GameLeaderboards games={games()} getTitle={game => game.title} onOpen={game => openedGames.push(game)} />));
  expect([...document.querySelectorAll('[data-leaderboard-id]')].map(node => node.getAttribute('data-leaderboard-id')))
    .toEqual(['market_trends', 'opportunities', 'monetize', 'social', 'new']);
});

it('counts a board only after its header stays at least half visible for one second', () => {
  intersect('social', 0.49); advance(1500);
  expect(boardViews()).toHaveLength(0);
  intersect('social', 0.5); advance(999);
  expect(boardViews()).toHaveLength(0);
  advance(1);
  expect(boardViews()).toEqual([{ event: 'opengame_leaderboard_view', properties: expect.objectContaining({ product_surface: 'opengame', studio_id: 'game', leaderboard_id: 'social', leaderboard_data: 'live' }) }]);
  intersect('social', 0); intersect('social', 1); advance(2000);
  expect(boardViews()).toHaveLength(1);
  expectValidPackets();
});

it('does not count a board while the page is hidden', () => {
  hidden = true;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  intersect('market_trends', 1); advance(1500);
  expect(boardViews()).toHaveLength(0);
  hidden = false;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  advance(1000);
  expect(boardViews()).toEqual([{ event: 'opengame_leaderboard_view', properties: expect.objectContaining({ leaderboard_id: 'market_trends', leaderboard_data: 'live' }) }]);
});

it('opens external H5 games with Play now and never exposes Remix on any H5 row', async () => {
  const h5Actions = [...document.querySelectorAll<HTMLButtonElement>('[data-board="h5_playable"] .om-game-board-action')];
  expect(h5Actions).toHaveLength(externalGames.length);
  for (const btn of h5Actions) {
    expect(btn.getAttribute('data-action')).toBe('play');
    expect(btn.textContent).toContain('Play now');
  }
  expect(document.querySelector('[data-board="h5_playable"] .om-game-board-action[data-action="remix"]')).toBeNull();

  await act(async () => h5Actions[0].click());
  expect(openedGames.map(game => game.id)).toEqual(['ext-playgama-demo']);
  expect(remixedGames).toHaveLength(0);
  expect(clicks()).toEqual([
    { event: 'opengame_leaderboard_click', properties: expect.objectContaining({ element: 'open_game', leaderboard_id: 'h5_playable', position: 1, game_id: 'ext-playgama-demo', game_source: 'external' }) },
  ]);
  expectValidPackets();
});

it('reports chip presses, game opens, inline Remix and original opportunity creation within the tracking contract', async () => {
  const chips = [...document.querySelectorAll<HTMLButtonElement>('.om-game-boards-chip')];
  expect(chips.map(chip => chip.textContent)).toEqual(['Global H5 playable', 'Regional gameplay trends', 'Blue-ocean opportunities', 'WeChat Mini Game earners', 'Viral on social', 'New games']);
  await act(async () => chips[4].click());

  const secondPlay = document.querySelectorAll<HTMLButtonElement>('[data-board="social"] .om-game-board-main')[1];
  await act(async () => secondPlay.click());
  expect(openedGames).toHaveLength(1);

  const firstRemix = document.querySelectorAll<HTMLButtonElement>('[data-board="market_trends"] .om-game-board-action')[0];
  expect(firstRemix.getAttribute('data-action')).toBe('remix');
  await act(async () => firstRemix.click());
  expect(remixedGames).toHaveLength(1);
  expect(openedGames).toHaveLength(1);

  const firstOppCta = document.querySelectorAll<HTMLButtonElement>('[data-board="opportunities"] .om-game-board-action')[0];
  expect(firstOppCta.textContent).toContain('Create original');
  await act(async () => firstOppCta.click());
  expect(createdOpportunities).toHaveLength(1);
  expect(createdOpportunities[0].mechanicId).toBe('stone-gacha');
  expect(createdOpportunities[0].prompt).toContain('original');

  expect(clicks()).toEqual([
    { event: 'opengame_leaderboard_click', properties: expect.objectContaining({ element: 'collection_tab', leaderboard_id: 'social' }) },
    { event: 'opengame_leaderboard_click', properties: expect.objectContaining({ element: 'open_game', leaderboard_id: 'social', position: 2, game_source: 'community' }) },
    { event: 'opengame_leaderboard_click', properties: expect.objectContaining({ element: 'remix_game', leaderboard_id: 'market_trends', position: 1, game_source: 'template' }) },
    { event: 'opengame_leaderboard_click', properties: expect.objectContaining({ element: 'try_prompt', leaderboard_id: 'opportunities', position: 1, filter_value: 'stone-gacha' }) },
  ]);
  // Never titles or prompts.
  expect(JSON.stringify(packets())).not.toContain(createdOpportunities[0].prompt);
  expect(JSON.stringify(packets())).not.toContain(openedGames[0].title);
  expectValidPackets();
});

it('shows the trend region picker and reports a region change by region slug only', async () => {
  const trigger = document.querySelector<HTMLElement>('.om-game-region-select')!;
  expect(trigger.getAttribute('aria-label')).toBe('Trend region');
  expect(trigger.textContent).toContain('All regions');
  reportLeaderboardRegionChange('jp-kr');
  reportLeaderboardRegionChange('not a slug');
  await act(async () => {});
  expect(clicks()).toEqual([
    { event: 'opengame_leaderboard_click', properties: { product_surface: 'opengame', studio_id: 'game', element: 'filter_option', filter_value: 'jp-kr' } },
    { event: 'opengame_leaderboard_click', properties: { product_surface: 'opengame', studio_id: 'game', element: 'filter_option' } },
  ]);
  expectValidPackets();
});

it('prevents duplicate Remix triggers on rapid double clicks and avoids dead opportunity CTAs when onCreateFromTrend is omitted', async () => {
  const firstRemix = document.querySelectorAll<HTMLButtonElement>('[data-board="market_trends"] .om-game-board-action')[0];
  await act(async () => {
    firstRemix.click();
    firstRemix.click();
  });
  expect(remixedGames).toHaveLength(1);
  expect(clicks().filter(row => row.properties.element === 'remix_game')).toHaveLength(1);

  vi.mocked(trackMotion).mockClear();
  await act(async () => root.render(
    <GameLeaderboards games={games()} externalGames={externalGames} getTitle={game => game.title} onOpen={game => openedGames.push(game)} />,
  ));
  expect(document.querySelector('[data-opportunity="stone-gacha"]')).toBeNull();
  const oppAction = document.querySelector<HTMLButtonElement>('[data-board="opportunities"] .om-game-board-action')!;
  expect(oppAction.textContent).toContain('Play now');
  await act(async () => oppAction.click());
  expect(openedGames).toHaveLength(1);
  expect(clicks()).toEqual([
    { event: 'opengame_leaderboard_click', properties: expect.objectContaining({ element: 'open_game', leaderboard_id: 'opportunities', position: 1 }) },
  ]);
  expectValidPackets();
});

it('shows one pointing-hand cue on a random top-3 CTA once scrolled into view and dismisses automatically', () => {
  expect(document.querySelector('.om-game-board-guide-hand')).toBeNull();
  const boardsRoot = document.querySelector('.om-game-boards')!;
  act(() => { observed.get(boardsRoot)!(0.35); });
  const hands = document.querySelectorAll('.om-game-board-guide-hand');
  expect(hands).toHaveLength(1);
  expect(hands[0].querySelector('img')?.getAttribute('src')).toBeTruthy();
  const guidedRow = hands[0].closest('.om-game-board-row')!;
  expect(guidedRow.getAttribute('data-top')).toBe('true');
  advance(5000);
  expect(document.querySelector('.om-game-board-guide-hand')).toBeNull();
});

it('keeps region select labels clean and renders the public-sample footnote below boards only when samples exist', async () => {
  const trigger = document.querySelector<HTMLButtonElement>('.om-game-region-select')!;
  expect(trigger).toBeTruthy();
  expect(trigger.textContent?.trim()).toBe('All regions');
  expect(trigger.textContent).not.toMatch(/\(\d/);

  await act(async () => trigger.click());
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map(option => option.textContent?.trim())).toEqual([
    'All regions',
    'China',
    'United States',
    'Japan & Korea',
    'Global H5',
  ]);
  for (const option of options) {
    expect(option.textContent).not.toMatch(/\(\d/);
  }

  const scroller = document.querySelector('.om-game-boards-scroll')!;
  expect(document.querySelectorAll('.om-game-board-formula')).toHaveLength(0);
  const globalFootnote = document.querySelector('.om-game-boards-footnote')!;
  expect(globalFootnote).toBeTruthy();
  expect(scroller.nextElementSibling).toBe(globalFootnote);
  expect(globalFootnote.textContent).toBe('Based on public chart samples');

  // Switch to China via the dropdown and verify clean trigger copy and footnote.
  const chinaOption = options.find(option => option.textContent?.trim() === 'China')!;
  await act(async () => chinaOption.click());
  expect(trigger.textContent?.trim()).toBe('China');
  expect(trigger.textContent).not.toContain('(394)');
  expect(document.querySelector('.om-game-boards-footnote')?.textContent).toBe('Based on public chart samples');

  // Zero samples for the active region omits the footnote entirely.
  await act(async () => root.render(
    <GameLeaderboards
      key="zero-samples"
      games={games()}
      externalGames={externalGames}
      getTitle={game => game.title}
      onOpen={game => openedGames.push(game)}
      trendsSnapshot={{
        ...bundledMarketTrendsSnapshot,
        regionSamples: { ...bundledMarketTrendsSnapshot.regionSamples, global: 0, cn: 0 },
      }}
    />,
  ));
  expect(document.querySelector('.om-game-boards-footnote')).toBeNull();

  // Switching to a region with samples restores the footnote, and a zero-sample region hides it again.
  const nextTrigger = document.querySelector<HTMLButtonElement>('.om-game-region-select')!;
  await act(async () => nextTrigger.click());
  const usOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find(option => option.textContent?.trim() === 'United States')!;
  await act(async () => usOption.click());
  expect(document.querySelector('.om-game-boards-footnote')?.textContent).toBe('Based on public chart samples');

  await act(async () => nextTrigger.click());
  const zeroChinaOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find(option => option.textContent?.trim() === 'China')!;
  await act(async () => zeroChinaOption.click());
  expect(document.querySelector('.om-game-boards-footnote')).toBeNull();
});

it('omits the chart-sample footnote when no trend-backed board is visible', async () => {
  await act(async () => root.render(
    <GameLeaderboards
      key="no-trend-boards"
      games={games()}
      externalGames={externalGames}
      getTitle={game => game.title}
      onOpen={game => openedGames.push(game)}
      trendsSnapshot={{
        ...bundledMarketTrendsSnapshot,
        regions: { global: [], cn: [], us: [], 'jp-kr': [], h5: [] },
        opportunities: [],
        regionSamples: { ...bundledMarketTrendsSnapshot.regionSamples, global: 1017, cn: 394 },
      }}
    />,
  ));
  const boardIds = [...document.querySelectorAll('[data-leaderboard-id]')]
    .map(node => node.getAttribute('data-leaderboard-id'));
  // Live/curated non-trend columns still render, so the section itself is on screen.
  expect(boardIds.length).toBeGreaterThan(0);
  expect(boardIds).not.toContain('market_trends');
  expect(boardIds).not.toContain('opportunities');
  // Region samples exist, but no chart-sample column is shown, so the note must not claim anything.
  expect(document.querySelector('.om-game-boards-footnote')).toBeNull();
});

it('keeps the chart-sample footnote when an empty regional trend list falls back to global samples', async () => {
  await act(async () => root.render(
    <GameLeaderboards
      key="global-trend-fallback"
      games={games()}
      externalGames={externalGames}
      getTitle={game => game.title}
      onOpen={game => openedGames.push(game)}
      trendsSnapshot={{
        ...bundledMarketTrendsSnapshot,
        regions: { ...bundledMarketTrendsSnapshot.regions, cn: [] },
        regionSamples: { ...bundledMarketTrendsSnapshot.regionSamples, cn: 0 },
      }}
    />,
  ));
  expect(document.querySelector('.om-game-boards-footnote')?.textContent).toBe('Based on public chart samples');

  // China has no regional list and no regional samples, but the board still renders global trend entries.
  const trigger = document.querySelector<HTMLButtonElement>('.om-game-region-select')!;
  await act(async () => trigger.click());
  const chinaOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find(option => option.textContent?.trim() === 'China')!;
  await act(async () => chinaOption.click());
  expect(trigger.textContent?.trim()).toBe('China');
  const trendRows = document.querySelectorAll('[data-board="market_trends"] .om-game-board-row');
  expect(trendRows.length).toBeGreaterThan(0);
  expect(document.querySelector('.om-game-boards-footnote')?.textContent).toBe('Based on public chart samples');
});

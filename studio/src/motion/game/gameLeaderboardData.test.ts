// Ported from OpenGame's gameLeaderboardData.test.ts. OpenMotion has no external H5 feed client, so the feed parser
// and loader cases are not ported; the H5 board is checked with synthetic `ext-` entries passed as `externalGames`.
import { expect, it } from 'vitest';
import type { GameCard } from '../../../../shared/game-contract';
import { isExternalEmbedRemixBlocked } from './externalPlayableGames';
import { bundledGames, communityGames, communityPostViews } from './gameCatalog';
import {
  buildGameLeaderboards,
  buildOpportunityBoard,
  LEADERBOARD_IP_EXCLUDED,
  LEADERBOARD_SIZE,
  leaderboardAuthor,
  leaderboardIds,
} from './gameLeaderboardData';
import { bundledMarketTrendsSnapshot, MECHANIC_DESCRIPTORS, parseMarketTrendsSnapshot } from './gameMarketTrends';

const all = [...communityGames, ...bundledGames];
const externalGames: GameCard[] = ['ext-playgama-one', 'ext-og-two'].map(id => ({
  ...communityGames[0], id, title: id, external: { ...communityGames[0].external!, url: `https://playgama.com/export/game/${id}`, embeddable: true },
}));

const boardsFor = (games: GameCard[] = all) => buildGameLeaderboards(games, { externalGames });
const board = (id: string, games: GameCard[] = all) => boardsFor(games).find(item => item.id === id)!;

it('builds every game leaderboard dimension with at most ten consecutive ranks', () => {
  const boards = boardsFor();
  expect(boards.map(item => item.id)).toEqual(leaderboardIds.filter(id => id !== 'opportunities'));
  for (const item of boards) {
    expect(item.entries.length).toBeLessThanOrEqual(LEADERBOARD_SIZE);
    expect(item.entries.map(entry => entry.rank)).toEqual(item.entries.map((_, index) => index + 1));
  }
});

it('marks external H5, regional trends, new and social boards live, monetize curated, and legacy placeholders mock', () => {
  expect(Object.fromEntries(boardsFor().map(item => [item.id, item.data]))).toEqual({
    h5_playable: 'live',
    market_trends: 'live',
    monetize: 'curated',
    new: 'live',
    social: 'live',
    origin_earn: 'mock',
    hot: 'mock',
    remix: 'mock',
  });
});

it('lists only the external H5 games it is given, all play-only, and stays empty without a feed', () => {
  const h5 = board('h5_playable');
  expect(h5.entries.map(entry => entry.game.id)).toEqual(['ext-playgama-one', 'ext-og-two']);
  for (const entry of h5.entries) {
    expect(entry.metric.unit).toBe('h5_source');
    expect(isExternalEmbedRemixBlocked(entry.game.id)).toBe(true);
  }
  expect(buildGameLeaderboards(all).find(item => item.id === 'h5_playable')!.entries).toEqual([]);
  expect(isExternalEmbedRemixBlocked(bundledGames[0].id)).toBe(false);
  expect(isExternalEmbedRemixBlocked(communityGames[0].id)).toBe(false);
});

it('ranks regional gameplay trends differently per region using compliant templates only', () => {
  const cn = buildGameLeaderboards(all, { region: 'cn' }).find(item => item.id === 'market_trends')!;
  const us = buildGameLeaderboards(all, { region: 'us' }).find(item => item.id === 'market_trends')!;
  expect(cn.entries.length).toBe(LEADERBOARD_SIZE);
  expect(us.entries.length).toBe(LEADERBOARD_SIZE);
  expect(cn.entries[0].trendMeta?.mechanicId).toBe('match-merge');
  expect(us.entries[0].trendMeta?.mechanicId).toBe('simulation');
  expect(new Set(cn.entries.map(entry => entry.game.id)).size).toBe(LEADERBOARD_SIZE);
  for (const entry of [...cn.entries, ...us.entries]) {
    expect(LEADERBOARD_IP_EXCLUDED.has(entry.game.id)).toBe(false);
    expect(entry.game.external).toBeFalsy();
    expect(entry.metric.unit).toBe('trend_heat');
  }
});

it('builds the blue-ocean opportunity board prioritized by supply gaps with zero third-party URLs or spam keywords', () => {
  const opp = buildOpportunityBoard('global');
  expect(opp.id).toBe('opportunities');
  expect(opp.data).toBe('live');
  expect(opp.entries.length).toBeGreaterThanOrEqual(5);
  expect(opp.entries[0].templateCount).toBe(0);
  expect(opp.entries[0].mechanicId).toBe('stone-gacha');
  for (const entry of opp.entries) expect(MECHANIC_DESCRIPTORS[entry.mechanicId]).toBeDefined();
  const serialized = JSON.stringify(bundledMarketTrendsSnapshot);
  expect(serialized).not.toMatch(/https?:\/\/|www\.|\.(?:com|cn|net|org|io)\b/i);
  expect(serialized).not.toMatch(/自攻螺丝|小游戏下载|大全免费|甄嬛传/);
});

it('validates trend snapshots strictly and drops unknown mechanics', () => {
  expect(parseMarketTrendsSnapshot(bundledMarketTrendsSnapshot)).not.toBeNull();
  const missingRegionSamples = parseMarketTrendsSnapshot({
    schemaVersion: 1,
    regions: { global: [{ mechanicId: 'match-merge', heat: 90 }] },
    opportunities: [],
  });
  expect(missingRegionSamples).toBeNull();

  const withUnknownMechanic = parseMarketTrendsSnapshot({
    schemaVersion: 1,
    generatedAt: '2026-12-01T00:00:00.000Z',
    sampleSize: 10,
    activeSources: 1,
    regionSamples: { global: 10 },
    regions: {
      global: [
        { mechanicId: 'future-unknown-mechanic', heat: 99 },
        { mechanicId: 'match-merge', gameGenre: 'casual', orientation: 'portrait', heat: 88, marketHits: 10, templateCount: 2, crowdingLevel: 'opportunity', opportunityScore: 80, platformCount: 2, seoKeywords: ['match-3'], recommendedTemplateIds: ['candy-match'] },
      ],
    },
    opportunities: [{ mechanicId: 'future-unknown-mechanic', opportunityScore: 99 }],
  });
  expect(withUnknownMechanic).not.toBeNull();
  expect(withUnknownMechanic!.regions.global.map(item => item.mechanicId)).toEqual(['match-merge']);
  expect(withUnknownMechanic!.opportunities).toEqual([]);
});

it('falls back to genre-matched templates when a small catalog lacks curated mechanic ids', () => {
  const customOnly = [{ ...bundledGames[0], id: 'custom-unmapped-casual', genre: 'casual' as const }];
  const trendBoard = buildGameLeaderboards(customOnly).find(item => item.id === 'market_trends')!;
  expect(trendBoard.entries).toHaveLength(1);
  expect(trendBoard.entries[0].game.id).toBe('custom-unmapped-casual');
});

it('ranks the social board by views on the original post, never by likes', () => {
  const views = board('social').entries.map(entry => entry.metric.value as number);
  expect(views.length).toBeGreaterThan(0);
  expect(views).toEqual([...views].sort((a, b) => b - a));
  for (const entry of board('social').entries) expect(entry.metric).toEqual({ value: communityPostViews.get(entry.game.id), unit: 'views' });
});

it('ranks the new board by the date a game was added without leaking external H5 games', () => {
  const entries = board('new', [...externalGames, ...all]).entries;
  const dates = entries.map(entry => entry.game.createdAt);
  expect(dates).toEqual([...dates].sort((a, b) => b.localeCompare(a)));
  expect(entries.some(entry => isExternalEmbedRemixBlocked(entry.game.id))).toBe(false);
});

it('lists only published market games and is stable across builds', () => {
  const mine = { ...bundledGames[0], id: 'mine-1', source: 'mine' as const, createdAt: '2099-01-01T00:00:00.000Z' };
  const rebuilt = boardsFor([mine, ...all]);
  for (const item of rebuilt) expect(item.entries.some(entry => entry.game.source === 'mine')).toBe(false);
  expect(rebuilt.map(item => item.entries.map(entry => entry.game.id))).toEqual(boardsFor().map(item => item.entries.map(entry => entry.game.id)));
});

it('keeps games that imitate commercial IP off every board', () => {
  const excluded = all.filter(game => LEADERBOARD_IP_EXCLUDED.has(game.id));
  expect(excluded.length).toBeGreaterThan(0);
  for (const item of boardsFor([...excluded, ...all])) {
    expect(item.entries.some(entry => LEADERBOARD_IP_EXCLUDED.has(entry.game.id))).toBe(false);
  }
});

it('lists only portrait money-making templates on the WeChat Mini Game board', () => {
  const entries = board('monetize').entries;
  expect(entries.length).toBe(LEADERBOARD_SIZE);
  for (const entry of entries) {
    expect(entry.game.orientation).toBe('portrait');
    expect(entry.game.external).toBeFalsy();
    expect(entry.metric).toEqual({ value: entry.game.genre, unit: 'genre' });
  }
});

it('uses the real creator for community games and marks template creators as sample handles', () => {
  const community = communityGames[0];
  expect(leaderboardAuthor(community)).toEqual({ handle: community.external!.author, mock: false });
  const template = bundledGames[0];
  const first = leaderboardAuthor(template);
  expect(first.mock).toBe(true);
  expect(leaderboardAuthor(template)).toEqual(first);
});

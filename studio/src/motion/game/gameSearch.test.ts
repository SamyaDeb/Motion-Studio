import { describe, expect, it } from 'vitest';
import { bundledGames, communityBriefFor, communityGames } from './gameCatalog';
import { buildGameSearchCreatePrompt, popularGameSearchTopics, searchGamesWithFallback } from './gameSearch';

const zhLabels: Record<string, string> = {
  Shooter: '射击',
  Platformer: '平台跳跃',
  'Visual novel': '视觉小说',
  Casual: '超休闲',
  Racing: '竞速',
  Horror: '恐怖',
  'Tower Defense': '策略塔防',
  'Create a playable "{query}" game with crisp controls, clear goals, and polished visuals.': '帮我做一款「{query}」主题的可玩小游戏，玩法流畅、上手简单、画面精致。',
};

const tZh = (key: string, values?: Record<string, string | number>) => (zhLabels[key] ?? key).replace(/\{(\w+)\}/g, (match, name) => String(values?.[name] ?? match));

describe('searchGamesWithFallback', () => {
  const allPublished = [...communityGames, ...bundledGames].filter(g => g.status === 'published');

  it.each([
    ['community-cinderwatch', 'Cinderwatch 塔防', '@kevin_t_ngo'],
    ['community-xiyou-x', '西游水墨塔防', '@PhyrexNi'],
  ])('finds %s in Strategy with its credited playable and remix brief', (id, query, author) => {
    const strategy = allPublished.filter(game => game.genre === 'strategy');
    const result = searchGamesWithFallback(strategy, allPublished, query, { locale: 'zh-CN', t: tZh, isFilteredCategory: true });
    const game = result.matches.find(candidate => candidate.id === id);
    expect(game).toMatchObject({ source: 'community', cover: expect.any(String), external: { author, embeddable: true } });
    expect(communityBriefFor({ id })).toMatchObject({
      goal: expect.stringMatching(/\S/),
      controls: expect.stringMatching(/\S/),
      camera: expect.stringMatching(/\S/),
      rules: expect.stringMatching(/\S/),
      art: expect.stringMatching(/\S/),
      assets: expect.stringMatching(/\S/),
      audio: expect.stringMatching(/\S/),
      acceptance: expect.arrayContaining([expect.stringMatching(/\S/)]),
      originality: expect.stringMatching(/\S/),
      sourceNotes: expect.arrayContaining([expect.stringMatching(/\S/)]),
    });
  });

  it('matches real user queries that previously produced zero results (Traditional Chinese, mini-game, TD, racing)', () => {
    for (const query of ['鐵路', '迷你', '塔防', '策略塔防', '3D 赛车', '肉鸽', '螺丝', '地铁']) {
      const res = searchGamesWithFallback(allPublished, allPublished, query, {
        locale: 'zh-CN',
        t: tZh,
        isFilteredCategory: false,
      });
      expect(res.matches.length, `expected matches for "${query}"`).toBeGreaterThan(0);
      expect(res.fallbackKind).toBe('none');
    }
  });

  it('falls back to cross-category matches when searching inside a mismatched genre tab', () => {
    const racingOnly = allPublished.filter(g => g.genre === 'racing');
    const res = searchGamesWithFallback(racingOnly, allPublished, '塔防', {
      locale: 'zh-CN',
      t: tZh,
      isFilteredCategory: true,
    });
    expect(res.matches).toHaveLength(0);
    expect(res.fallbackKind).toBe('cross-category');
    expect(res.fallbackGames.length).toBeGreaterThan(0);
    expect(res.fallbackGames.every(g => g.genre !== 'racing')).toBe(true);
  });

  it('falls back to similar games for non-exact compound queries', () => {
    const res = searchGamesWithFallback(allPublished, allPublished, '太空机甲防线守卫战', {
      locale: 'zh-CN',
      t: tZh,
      isFilteredCategory: false,
    });
    expect(res.matches.length + res.fallbackGames.length).toBeGreaterThan(0);
    if (res.matches.length === 0) {
      expect(['similar', 'popular']).toContain(res.fallbackKind);
      expect(res.fallbackGames.length).toBeGreaterThan(0);
    }
  });

  it('returns similar games when only one concept in a compound query matches', () => {
    const game = { ...allPublished[0], id: 'test-railway', title: 'Railway Dash', description: 'Ride a train.', i18n: {} };
    const result = searchGamesWithFallback([game], [game], 'railway qxvzlkj', {
      locale: 'en', t: key => key, isFilteredCategory: false,
    });
    expect(result.matches).toEqual([]);
    expect(result.fallbackKind).toBe('similar');
    expect(result.fallbackGames).toEqual([game]);
  });

  it('falls back to diverse popular games for completely unseen queries and builds an AI prompt', () => {
    const res = searchGamesWithFallback(allPublished, allPublished, 'qxvzlkj-blorf', {
      locale: 'zh-CN',
      t: tZh,
      isFilteredCategory: false,
    });
    expect(res.matches).toHaveLength(0);
    expect(res.fallbackKind).toBe('popular');
    expect(res.fallbackGames.length).toBe(6);
    expect(new Set(res.fallbackGames.map(g => g.genre)).size).toBeGreaterThanOrEqual(3);
    expect(popularGameSearchTopics(tZh)).toContain('策略塔防');
    expect(popularGameSearchTopics(key => key)).toContain('Tower Defense');
    expect(buildGameSearchCreatePrompt('修仙开奶茶店', tZh)).toContain('修仙开奶茶店');
  });
});

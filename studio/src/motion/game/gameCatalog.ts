import { CURATED_TOP_EARNING_ORDER, TOP_EARNING_GAME_TAG, compareGameCatalogOrder, gameGenres, gameSettings, gameStyles, isListedGameTemplate, isTopEarningGameTags, type GameBrief, type GameCard, type GameCatalog, type GameCatalogGenre, type GameCreated, type GameGenre, type GameSetting, type GameStyle, type GameTrailer, type GameHandoff } from '../../../../shared/game-contract';
import { motionApi } from '../useWorkspace';

export type GameCardWithMeta = GameCard & {
  tags?: string[];
  topEarning?: boolean;
  bundleUrl?: string | null;
  bundleSha256?: string | null;
  bundleBytes?: number | null;
};

export type GameCatalogResponse = Omit<GameCatalog, 'games'> & {
  games: GameCardWithMeta[];
  playOrigin?: string | null;
  total?: number;
  topEarningCount?: number;
};

// Older catalog responses omit bundleUrl; null explicitly means no download.
export function canRemixGame(game: GameCard): boolean {
  return game.source !== 'template' || game.bundleUrl !== null;
}

// Withdrawal list, TOP赚钱 tag, curated order and comparator have one source: the shared game contract.
export { CURATED_TOP_EARNING_ORDER, compareGameCatalogOrder, isListedGameTemplate };

/** Prominent curated badge/filter tag for high-grossing mini-game templates (243 official templates). */
export const TOP_EARNING_TAG = TOP_EARNING_GAME_TAG;

/** Match canonical `TOP赚钱`, legacy lowercase `top赚钱`, and the boolean `topEarning` flag. */
export function isTopEarningGame(game: Pick<GameCardWithMeta, 'tags' | 'topEarning'>): boolean {
  return game.topEarning === true || isTopEarningGameTags(game.tags);
}

export const genreLabels: Record<GameGenre, string> = { shooter: 'Shooter', platformer: 'Platformer', story: 'Visual novel', casual: 'Casual', racing: 'Racing', horror: 'Horror', strategy: 'Strategy' };

export const catalogGenreLabels: Record<GameCatalogGenre, string> = {
  ...genreLabels,
  puzzle: 'Puzzle',
  simulation: 'Simulation',
  arcade: 'Arcade',
  rpg: 'RPG',
  roguelike: 'Roguelike games',
};

const catalogTagLabels = new Map([
  ['platform-wechat', 'WeChat Mini Games'],
  ['platform-douyin', 'Douyin Mini Games'],
  ['format-2d', '2D'],
  ['format-3d', '3D'],
  ['format-anime', 'Anime'],
  ['format-portrait', 'Portrait'],
  ['format-landscape', 'Landscape'],
  ['mechanic-action-arcade', 'Arcade Drift & Dash'],
  ...Object.entries(catalogGenreLabels).map(([id, label]) => ['genre-' + id, label] as const),
]);

export function catalogTagLabel(id: string): string {
  return catalogTagLabels.get(id) ?? id;
}
export const styleLabels: Record<GameStyle, string> = { pixel: 'Pixel art', minimal: 'Minimalist', ascii: 'ASCII art', voxel: 'Voxel', anime: 'Anime', '3d': '3D' };
export const settingLabels: Record<GameSetting, string> = { medieval: 'Medieval', cyberpunk: 'Cyberpunk', retro: 'Retro', modern: 'Modern', space: 'Outer space', fantasy: 'Fantasy' };
/** Example briefs shown as the input placeholder for each genre. */
export const genrePlaceholders: Record<GameGenre | 'none', string> = {
  none: 'Describe the game you want to make',
  shooter: 'A wave shooter where you defend a space station',
  platformer: 'A pixel platformer with a boss fight at the end',
  story: 'A branching mystery told through letters',
  casual: 'A one-tap game you can play with one thumb',
  racing: 'A night-time street race with drifting',
  horror: 'A dark maze where something follows your torch',
  strategy: 'A tower defense game where you place turrets to stop enemy waves',
};

/** The brief sent to the Agent: chosen options first, then the user's words. */
export function composeBrief({ prompt, genre, style, setting, multiplayer }: GameBrief) {
  const parts = [style && `${styleLabels[style]} style`, multiplayer && 'with multiplayer', genre && genreLabels[genre], setting && `${settingLabels[setting]} setting`].filter(Boolean);
  return [parts.join(', '), prompt.trim()].filter(Boolean).join('. ');
}

// Bundled templates keep Explore usable as a fallback if catalog HTTP is unavailable.
const bundledMeta = import.meta.glob('../../../../templates/games/*/game.json', { eager: true, import: 'default' }) as Record<string, Omit<GameCardWithMeta, 'playUrl' | 'cover' | 'reaction' | 'favorite' | 'source' | 'remixOf'> & { cover: string }>;
const bundledPages = import.meta.glob('../../../../templates/games/*/index.html', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;
const folder = (path: string) => path.split('/').slice(-2, -1)[0];

// Original browser games shared publicly by their creators. They open on the creator's page and are not
// copied into OpenMotion; covers are frames from the creators' own posts, credited on each card.
const communityCovers = import.meta.glob('./community/*.jpg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const curatedZh: Record<string, [string, string]> = {"saltline": ["Saltline 盐线", "夜雨船厂里的 3D 射击，对抗机器狗和无人机；模型、音效和贴图都由 AI 从零生成。"], "shipwreck": ["安提基特拉沉船", "潜入沉船寻找安提基特拉机械，画面和声音都由一个网页文件里的代码实时生成。"], "sky-reach": ["Sky Reach 天际之旅", "驾驶飞船降落到星球表面，下船步行探索。"], "little-prince": ["小王子：星辰之旅", "把小王子的每个星球做成可探索的水彩 3D 场景，需要浏览器开启硬件加速。"], "voxel-musou": ["方块三国无双", "一个英雄对战 300 个体素士兵，有连招、闪避和无双大招。"], "turbo-kart": ["Turbo Kart 卡丁车", "卡丁车漂移竞速，可以捡道具，作者称一次生成。"]};
const community = (id: string, title: string, description: string, genre: GameGenre, external: NonNullable<GameCard['external']>, createdAt: string): GameCardWithMeta => ({
  id: 'community-' + id, title, description, genre, style: '3d', setting: null, multiplayer: false, maxPlayers: 1, status: 'published',
  cover: communityCovers[`./community/${id}.jpg`] ?? null, playUrl: external.url, plays: 0, likes: 0, dislikes: 0, reaction: 0, favorite: false,
  source: 'community', external, remixOf: null, controls: '', createdAt, updatedAt: createdAt,
  i18n: curatedZh[id] ? { 'zh-CN': { title: curatedZh[id][0], description: curatedZh[id][1] } } : undefined,
});
const viralOrder = ['saltline', 'little-prince', 'sky-reach', 'shipwreck', 'turbo-kart', 'voxel-musou'];
export const communityGames: GameCardWithMeta[] = [
  community('saltline', 'Saltline', 'A 3D shooter in a shipyard against robot dogs and drones; models, sound and textures generated from scratch.', 'shooter',
    { url: 'https://claude.ai/artifact/BGY1SztrAYcJQHSsnHHGmp', author: '@felixrieseberg', postUrl: 'https://x.com/felixrieseberg/status/2119925633564463609', model: 'Fable 5.2', embeddable: false }, '2026-11-09T00:00:00.000Z'),
  community('shipwreck', 'Antikythera Dive', 'Dive into a wreck to find the Antikythera mechanism. Graphics and sound are generated by code in one HTML file.', 'story',
    { url: 'https://claude.ai/artifact/ReCBQGZ4EirKSiEmT8XXfs', author: '@edwinarbus', postUrl: 'https://x.com/edwinarbus/status/2102463453176979794', model: 'Opus 5.5', embeddable: false }, '2026-09-22T00:00:00.000Z'),
  community('sky-reach', 'Sky Reach', 'Fly a ship down to a planet surface, land and explore on foot.', 'casual',
    { url: 'https://tesana.com/game/sky-reach', author: '@jonesiller', postUrl: 'https://x.com/Rubzem/status/2104253584737230926', model: 'Opus 5.5', embeddable: false }, '2026-09-27T00:00:00.000Z'),
  community('little-prince', 'The Little Prince: Star Journey', 'Explore each planet of The Little Prince as a watercolour 3D scene. Needs hardware acceleration in the browser.', 'story',
    { url: 'https://littleprince.dev/', author: '@Saccc_c', postUrl: 'https://x.com/Saccc_c/status/2109962425512734739', model: 'Opus 5.5', embeddable: true }, '2026-10-13T00:00:00.000Z'),
  community('voxel-musou', 'Voxel Musou', 'One hero against 300 voxel soldiers, with combos, dodges and a special attack.', 'shooter',
    { url: 'https://voxel-musou.vercel.app', author: '@BubuStd', postUrl: 'https://x.com/BubuStd/status/2102991290568954264', model: 'Opus 5.5', embeddable: true }, '2026-09-24T00:00:00.000Z'),
  community('turbo-kart', 'Turbo Kart Rally', 'Kart racing with drifting and item pickups, generated in one pass.', 'racing',
    { url: 'https://bridge-mind.github.io/turbo-kart-rally/', author: '@bridgemindai', postUrl: 'https://x.com/bridgemindai/status/2102451997395866021', model: 'Opus 5.5', embeddable: true }, '2026-09-22T00:00:00.000Z'),
].sort((a, b) => viralOrder.indexOf(a.id.replace('community-', '')) - viralOrder.indexOf(b.id.replace('community-', '')));

type MoreGame = { id: string; title: string; description: string; genre: GameGenre; style: GameStyle | null; url: string; author: string; postUrl: string; model: string;
  embeddable: boolean; views?: { value: number; label: string }; ipRisk?: string; zh?: { title?: string; description?: string } };
const moreGameFiles = import.meta.glob('./community/more-games.json', { eager: true, import: 'default' }) as Record<string, MoreGame[]>;
const genreIds = new Set<string>(gameGenres);
const moreViews = new Map<string, number>([['community-saltline', 4_470_000], ['community-little-prince', 3_920_000], ['community-sky-reach', 424_000],
  ['community-shipwreck', 400_000], ['community-turbo-kart', 380_000], ['community-voxel-musou', 170_000]]);
for (const item of (Object.values(moreGameFiles)[0] ?? []).filter(item => item.url && genreIds.has(item.genre)).sort((a, b) => (b.views?.value ?? 0) - (a.views?.value ?? 0))) {
  if (communityGames.some(game => game.id === 'community-' + item.id)) continue;
  const game = community(item.id, item.title, item.description, item.genre,
    { url: item.url, author: item.author, postUrl: item.postUrl, model: item.model || 'Unknown', embeddable: item.embeddable }, '2026-11-20T00:00:00.000Z');
  communityGames.push({ ...game, plays: 0, style: item.style ?? game.style, i18n: item.zh ? { 'zh-CN': { title: item.zh.title, description: item.zh.description } } : undefined });
  moreViews.set(game.id, item.views?.value ?? 0);
}
communityGames.sort((a, b) => (moreViews.get(b.id) ?? 0) - (moreViews.get(a.id) ?? 0));
/** Views on each social-media game's original X post (2026-11-20), read by the leaderboards. */
export const communityPostViews: ReadonlyMap<string, number> = moreViews;
/** A game listed in the market (and on the leaderboards): published and not the player's own. */
export const isMarketGame = (game: Pick<GameCard, 'source' | 'status'>) => game.source !== 'mine' && game.status === 'published';
for (let index = communityGames.length - 1; index >= 0; index--) if (!communityGames[index].external?.embeddable) communityGames.splice(index, 1);

import communityBriefs from './community/briefs.json';

/** Look up the optional structured inspiration brief for a community game (never copies source code). */
export function communityBriefFor(game: Pick<GameCard, 'id'>): unknown {
  return (communityBriefs as Record<string, unknown>)[game.id.replace(/^community-/, '')];
}

export function localizedGameTitle(game: Pick<GameCard, 'title' | 'i18n'>, locale: string): string {
  return game.i18n?.[locale]?.title || game.title;
}

export function localizedGameDescription(game: Pick<GameCard, 'description' | 'i18n'>, locale: string): string {
  return game.i18n?.[locale]?.description || game.description;
}

/** 做同款 for a community game: an original game built from a detailed brief (goal, controls, rules, art, assets, acceptance), never a copy. */
export function communityRemixPrompt(game: GameCard) {
  const brief = communityBriefFor(game);
  const lead = `Make an original game in the spirit of "${game.title}". Use original characters, names, story and art; do not copy its code or assets.`;
  return brief ? `${lead}\nFollow this brief, including every acceptance check:\n${JSON.stringify(brief, null, 2)}` : `${lead} ${game.description}`;
}

/** Agent instructions are returned once at creation; keep them so a draft or failed game can be handed over again. */
const instructionKey = 'om-game-instructions';
export function rememberInstruction(id: string, instruction: string) {
  try { const all = JSON.parse(localStorage.getItem(instructionKey) || '{}'); all[id] = instruction; localStorage.setItem(instructionKey, JSON.stringify(all)); } catch { /* storage may be unavailable */ }
}
export function storedInstruction(id: string): string | null {
  try { return JSON.parse(localStorage.getItem(instructionKey) || '{}')[id] ?? null; } catch { return null; }
}

/** Links that only open on this computer must not be presented as shareable. */
export const isLocalOnly = (url: string) => url.startsWith('blob:') || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/)/.test(new URL(url, location.href).href);

/** Dynamic independent cookieless static playable domain injected via meta tag or catalog API response (zero hardcoded domains). */
let runtimeGamePlayOrigin: string | null = null;

export function setRuntimeGamePlayOrigin(origin: string | null | undefined): void {
  const trimmed = typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';
  runtimeGamePlayOrigin = trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export function getRuntimeGamePlayOrigin(): string | null {
  if (runtimeGamePlayOrigin) return runtimeGamePlayOrigin;
  if (typeof document !== 'undefined') {
    const meta = document.head?.querySelector<HTMLMetaElement>('meta[name="openmotion-game-play-origin"]');
    const content = meta?.content?.trim().replace(/\/+$/, '');
    if (content && /^https?:\/\//i.test(content)) return content;
  }
  return null;
}

/** Canonical static playable URL on the independent cookieless domain: `${origin}/games/${id}/index.html`. */
export function buildStaticPlayableUrl(id: string, playOrigin: string): string {
  return `${playOrigin.replace(/\/+$/, '')}/games/${encodeURIComponent(id)}/index.html`;
}

/** True when a playable URL lives on an independent origin distinct from the main Studio app origin. */
export function isCrossOriginPlayableUrl(url: string | null | undefined): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  try {
    return typeof window !== 'undefined' && new URL(url).origin !== window.location.origin;
  } catch {
    return false;
  }
}

// Option artwork generated for OpenMotion (one consistent set for genres, styles and settings).
const optionArt = import.meta.glob('./art/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const art = (name: string) => optionArt[`./art/${name}.webp`] ?? null;
export const genreCovers = Object.fromEntries(gameGenres.map(genre => [genre, art('genre-' + genre)])) as Record<GameGenre, string | null>;
/** Transparent character figures for the Game Studio landing's genre strip (see art/SOURCES.md). */
export const genreFigures = Object.fromEntries(gameGenres.map(genre => [genre, art('genre-figure-' + genre)])) as Record<GameGenre, string | null>;
export const styleCovers = Object.fromEntries(gameStyles.map(style => [style, art('style-' + style)])) as Record<GameStyle, string | null>;
export const settingCovers = Object.fromEntries(gameSettings.map(setting => [setting, art('setting-' + setting)])) as Record<GameSetting, string | null>;

export const bundledGames: GameCardWithMeta[] = Object.entries(bundledMeta)
  .map(([path, meta]): GameCardWithMeta => {
    const id = folder(path);
    return { ...meta, id, cover: genreCovers[meta.genre] ?? null, playUrl: `bundled:${id}`, reaction: 0, favorite: false, source: 'template', remixOf: null };
  })
  .filter(game => isListedGameTemplate(game.id))
  .sort(compareGameCatalogOrder);

/** A bundled page that loads sibling files (./assets/...) cannot run from a blob URL. */
export const needsGameService = (html: string) => /["'(]\.?\/?assets\//.test(html);

/** Resolve a playable URL. Official templates use the independent cookieless static play domain when configured. */
export async function playableUrl(game: GameCardWithMeta, explicitPlayOrigin?: string | null) {
  if (game.external) return game.external.url;
  if (game.playUrl && /^https?:\/\//i.test(game.playUrl)) return game.playUrl;
  const playOrigin = explicitPlayOrigin ?? getRuntimeGamePlayOrigin();
  if (playOrigin && game.source === 'template') {
    return buildStaticPlayableUrl(game.id, playOrigin);
  }
  // A catalog without a static play origin sends no play URL; in-repo templates still play from the bundle.
  if (!game.playUrl || game.playUrl.startsWith('bundled:')) {
    const load = Object.entries(bundledPages).find(([path]) => folder(path) === game.id)?.[1];
    if (!load) throw new Error('Game file is missing.');
    const html = await load();
    if (needsGameService(html)) throw new Error('Start the local game service to play this template.');
    return URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  }
  return game.playUrl.replace(/^\/api\//, '/motion-api/');
}

/** The game's entry HTML, shown in the project view's code tab. */
export async function gameSource(game: GameCardWithMeta) {
  if (!game.playUrl || game.playUrl.startsWith('bundled:')) {
    const load = Object.entries(bundledPages).find(([path]) => folder(path) === game.id)?.[1];
    return load ? load() : '';
  }
  const response = await fetch(game.playUrl.replace(/^\/api\//, '/motion-api/'));
  if (!response.ok) throw new Error(String(response.status));
  return response.text();
}

// A relative cover is a file inside the game folder, served next to the game.
export const coverUrl = (game: GameCardWithMeta) => game.cover && !game.cover.startsWith('/') && !/^(blob|data|https?):/.test(game.cover)
  ? `/motion-api/games/${encodeURIComponent(game.id)}/play/${game.cover}` : game.cover?.replace(/^\/api\//, '/motion-api/') ?? null;

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const gameApi = {
  catalog: async (): Promise<GameCatalogResponse> => {
    const catalog = await motionApi<GameCatalogResponse>('/games', { suppressAuthRecovery: true });
    if (catalog.playOrigin) setRuntimeGamePlayOrigin(catalog.playOrigin);
    return {
      ...catalog,
      games: (catalog.games ?? [])
        .filter(game => game.source !== 'template' || isListedGameTemplate(game.id))
        .sort(compareGameCatalogOrder),
    };
  },
  lookup: async (id: string, signal?: AbortSignal): Promise<GameCardWithMeta | null> => {
    const detail = await motionApi<{ game?: GameCardWithMeta; playOrigin?: string | null } & Partial<GameCardWithMeta>>(
      `/games/${encodeURIComponent(id)}`,
      { signal, suppressAuthRecovery: true },
    );
    if (detail.playOrigin) setRuntimeGamePlayOrigin(detail.playOrigin);
    const card = detail.game ?? (detail.id ? (detail as GameCardWithMeta) : null);
    return card && (card.source !== 'template' || isListedGameTemplate(card.id)) ? card : null;
  },
  create: (brief: GameBrief) => motionApi<GameCreated>('/games', json(brief)),
  remix: (id: string) => motionApi<GameCreated>(`/games/${encodeURIComponent(id)}/remix`, json({})),
  play: (id: string) => motionApi<GameCard>(`/games/${encodeURIComponent(id)}/play`, json({})),
  react: (id: string, value: -1 | 0 | 1) => motionApi<GameCard>(`/games/${encodeURIComponent(id)}/reaction`, json({ value })),
  favorite: (id: string, favorite: boolean) => motionApi<GameCard>(`/games/${encodeURIComponent(id)}/favorite`, json({ favorite })),
  startTrailer: (id: string) => motionApi<GameTrailer>(`/games/${encodeURIComponent(id)}/trailer`, json({})),
  trailer: (id: string) => motionApi<GameTrailer>(`/games/${encodeURIComponent(id)}/trailer`),
  handoff: (id: string) => motionApi<GameHandoff>(`/games/${encodeURIComponent(id)}/handoff`),
};

export function formatPlays(value: number, locale: string) {
  return new Intl.NumberFormat(locale, { notation: value >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value);
}

import type { GameCard, GameGenre } from '../../../../shared/game-contract';
import { communityGames, coverUrl } from '../game/gameCatalog';
import { gamePreviewUrl } from '../game/gamePreviewUrl';

/** Canonical route slug and attribution id for the Fable 5.2 curated showcase hub. */
export const FABLE_5_2_HUB_ID = 'fable-5-2' as const;

/**
 * Curated embeddable community creations made with Claude Fable 5.2 (32 works; lumina-zombies excluded).
 * All entries come from the verified CC0 `awesome-fable-5.2` catalog and existing
 * OpenGame Fable 5.2 showcase works with explicit `@author` and `postUrl` credits.
 */
export const FABLE_5_2_GAME_IDS = [
  'community-omw-castle-valley',
  'community-mist-locked-mountain-gate',
  'community-crosstown',
  'community-lanternfall',
  'community-sr-71-teardown',
  'community-brushwild',
  'community-thunder-valley',
  'community-cayley-flight',
  'community-indiranagar',
  'community-cozy-lisbon',
  'community-windblown',
  'community-lanterntown',
  'community-voidlight-depths',
  'community-er-6-terrain-explorer',
  'community-cinderwatch',
  'community-red-clay-chase',
  'community-little-city',
  'community-ship-42-catch',
  'community-fire-in-ice',
  'community-cloud-stunt-3d',
  'community-dread-and-district',
  'community-fall-line',
  'community-lumenwake',
  'community-hidden-layers',
  'community-market-order',
  'community-code-planet',
  'community-sky-islands',
  'community-tachyon-sprint',
  'community-firefly-jar',
  'community-feed-the-backrooms',
  'community-xiyou-x',
  'community-hitofude',
] as const;

export const FABLE_HERO_GAME_IDS = [
  'community-omw-castle-valley',
  'community-mist-locked-mountain-gate',
  'community-lanternfall',
] as const;

export interface FableSpotlightItem {
  game: GameCard;
  cover: string;
  previewUrl?: string;
}

export type FableCategoryId = 'all' | 'story' | 'casual' | 'racing' | 'shooter' | 'horror';

export const FABLE_CATEGORY_LABELS: Readonly<Record<FableCategoryId, string>> = {
  all: 'All',
  story: '3D Worlds & Story',
  casual: 'Sims & Casual',
  racing: 'Racing & Flight',
  shooter: 'Action & Shooter',
  horror: 'Horror',
};

/** Resolve curated Fable 5.2 playable games in showcase display order. */
export function getFableCollectionGames(): GameCard[] {
  const byId = new Map(communityGames.map(game => [game.id, game]));
  return FABLE_5_2_GAME_IDS
    .map(id => byId.get(id))
    .filter((game): game is GameCard => Boolean(game?.external?.embeddable));
}

/** Resolve cover images and optional hosted MP4 previews for the stacked collection preview deck. */
export function getFableSpotlightCovers(games: readonly GameCard[] = getFableCollectionGames()): FableSpotlightItem[] {
  const byId = new Map(games.map(game => [game.id, game]));
  const picked = FABLE_HERO_GAME_IDS
    .map(id => byId.get(id))
    .filter((game): game is GameCard => Boolean(game && coverUrl(game)));
  const fallback = games.filter(game => coverUrl(game));
  const ordered = picked.length === 3 ? picked : fallback.slice(0, 3);
  return ordered.map(game => ({
    game,
    cover: coverUrl(game)!,
    previewUrl: gamePreviewUrl(game.id),
  }));
}

export function fableCategoryForGenre(genre: GameGenre): Exclude<FableCategoryId, 'all'> {
  switch (genre) {
    case 'shooter':
    case 'platformer':
      return 'shooter';
    case 'racing':
      return 'racing';
    case 'horror':
      return 'horror';
    case 'story':
      return 'story';
    case 'casual':
    default:
      return 'casual';
  }
}

export function fableDisplayModel(game: GameCard): string {
  const raw = game.external?.model?.trim();
  if (!raw || raw === 'Unknown') return 'Claude Fable 5.2';
  return raw;
}

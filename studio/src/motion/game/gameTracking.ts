// OpenGame Stage 1 dedicated Wednesday analytics reporters (PRD S10).
// Every event carries strict OpenGame attribution (`product_surface: 'opengame'`, `studio_id: 'game'`),
// never mixes into OpenMotion/skills funnels, and NEVER transmits raw prompts, custom notes, game titles, or tokens.
import type { GameCard } from '../../../../shared/game-contract';
import { newTrackingId, searchKeyword, send, slugField, type Fields } from '../reporting';
import type { GameMcpClientId } from '../mcpClients';

export type OpenGameMcpGuideEntrySource =
  | 'studio_header'
  | 'super_agent_prompt'
  | 'mcp_page'
  | 'empty_state';

export type OpenGameMcpConnectEntrySource =
  | 'studio_header'
  | 'super_agent_prompt'
  | 'mcp_page'
  | 'modal';

export type OpenGameMcpConnectAction = 'copy' | 'copy_and_open' | 'cursor_install';
export type OpenGameRemixAction = 'copy' | 'copy_and_open';
export type OpenGameCopyOutcome = 'success' | 'fallback_manual' | 'failure';
export type OpenGameRemixSource = 'template' | 'community' | 'new_brief';

const OPENGAME_ATTRIBUTION = {
  product_surface: 'opengame',
  studio_id: 'game',
} as const;

/** Event 1 (PRD S10): MCP 引导点击 — standalone MCP guide/modal entry click. */
export function reportOpenGameMcpGuideClick(
  entrySource: OpenGameMcpGuideEntrySource,
  mcpClient?: GameMcpClientId,
): void {
  send('opengame_mcp_guide_click', {
    ...OPENGAME_ATTRIBUTION,
    entry_source: entrySource,
    ...(mcpClient ? { mcp_client: mcpClient } : {}),
  });
}

/** Event 2 (PRD S10): 接入指令复制 — copying/launching a standalone Cloud MCP connection instruction or Cursor HTTP install. */
export function reportOpenGameMcpConnectCopy(params: {
  mcpClient: GameMcpClientId;
  action: OpenGameMcpConnectAction;
  entrySource: OpenGameMcpConnectEntrySource;
  outcome: OpenGameCopyOutcome;
}): void {
  send('opengame_mcp_connect_copy', {
    ...OPENGAME_ATTRIBUTION,
    mcp_client: params.mcpClient,
    action: params.action,
    entry_source: params.entrySource,
    outcome: params.outcome,
  });
}

/** Event 3 (PRD S10): Remix 指令复制 — copying/launching a New Game brief, Official Template Remix, or Community Inspiration instruction. */
export function reportOpenGameRemixPromptCopy(params: {
  gameSource: OpenGameRemixSource;
  mcpClient: GameMcpClientId;
  action: OpenGameRemixAction;
  hasCustomNotes: boolean;
  outcome: OpenGameCopyOutcome;
  templateId?: string | null;
  isTopEarning?: boolean;
  genre?: string | null;
  orientation?: 'landscape' | 'portrait';
  playableAd?: boolean;
}): void {
  send('opengame_remix_prompt_copy', {
    ...OPENGAME_ATTRIBUTION,
    game_source: params.gameSource,
    mcp_client: params.mcpClient,
    action: params.action,
    has_custom_notes: Boolean(params.hasCustomNotes),
    outcome: params.outcome,
    ...slugField('template_id', params.templateId ?? undefined),
    ...(typeof params.isTopEarning === 'boolean' ? { is_top_earning: params.isTopEarning } : {}),
    ...slugField('game_genre', params.genre ?? undefined),
    ...(params.orientation ? { game_orientation: params.orientation } : {}),
    ...(typeof params.playableAd === 'boolean' ? { playable_ad: params.playableAd } : {}),
  });
}

export type GameSurfaceSource = 'template' | 'community' | 'external' | 'mine';
export type GameTrackableCard = {
  id?: string;
  source?: string;
  external?: unknown;
  genre?: string | null;
};

const GAME_ID_CODE_RE = /^[A-Za-z0-9_.-]{1,128}$/;

function gameIdField(id: string | undefined): { game_id?: string } {
  return id && GAME_ID_CODE_RE.test(id) ? { game_id: id } : {};
}

export function resolveGameSurfaceSource(game: Pick<GameTrackableCard, 'source' | 'external'>): GameSurfaceSource {
  if (game.source === 'mine') return 'mine';
  if (game.source === 'community') return 'community';
  if (game.external) return 'external';
  return 'template';
}

/** Market card / fan card click opening a game detail dialog (`#supply` click-through funnel). */
export function reportGameMarketCardClick(game: GameTrackableCard): void {
  send('ui_click', {
    page_name: 'creative_studio',
    area: 'game_market',
    element: 'open_game',
    ...OPENGAME_ATTRIBUTION,
    ...gameIdField(game.id),
    game_source: resolveGameSurfaceSource(game),
    ...slugField('game_genre', game.genre ?? undefined),
  });
}

/** Game detail dialog impression (`#supply` detail view funnel). */
export function reportGameDetailView(game: GameTrackableCard): void {
  send('surface_view', {
    page_name: 'creative_studio',
    area: 'game_detail',
    element: 'detail',
    ...OPENGAME_ATTRIBUTION,
    ...gameIdField(game.id),
    game_source: resolveGameSurfaceSource(game),
    ...slugField('game_genre', game.genre ?? undefined),
  });
}

/** Remix CTA click inside the game detail dialog (`#supply` detail -> remix conversion). */
export function reportGameDetailRemixClick(game: GameTrackableCard): void {
  send('ui_click', {
    page_name: 'creative_studio',
    area: 'game_detail',
    element: 'remix_game',
    ...OPENGAME_ATTRIBUTION,
    ...gameIdField(game.id),
    game_source: resolveGameSurfaceSource(game),
    ...slugField('game_genre', game.genre ?? undefined),
  });
}

/** Settled Game Studio search query (never per keystroke) for `#supply` zero-result analysis. */
export function reportGameSearchResult(rawQuery: string, resultCount: number): void {
  const keyword = searchKeyword(rawQuery);
  if (!keyword) return;
  send('game_search_result', {
    ...OPENGAME_ATTRIBUTION,
    search_id: newTrackingId(),
    search_keyword: keyword,
    query_length: keyword.length,
    result_count: Math.max(0, Math.floor(resultCount)),
    outcome: 'success',
  });
}

/** Game action result (play, copy_instruction, share_link, like, favorite) for `#supply` template engagement. */
export function reportGameActionResult(params: {
  action: 'play' | 'copy_instruction' | 'share_link' | 'like' | 'favorite';
  outcome: 'success' | 'failure' | 'fallback_manual' | 'unknown';
  game?: GameTrackableCard;
}): void {
  send('game_action_result', {
    ...OPENGAME_ATTRIBUTION,
    action: params.action,
    outcome: params.outcome,
    ...(params.game ? {
      ...gameIdField(params.game.id),
      game_source: resolveGameSurfaceSource(params.game),
      ...slugField('game_genre', params.game.genre ?? undefined),
    } : {}),
  });
}

export function gameFields(game: Pick<GameCard, 'id' | 'source' | 'genre' | 'orientation' | 'multiplayer'>) {
  return {
    ...slugField('game_id', game.id),
    game_source: game.source,
    ...slugField('game_genre', game.genre),
    game_orientation: game.orientation === 'portrait' ? 'portrait' as const : 'landscape' as const,
    multiplayer: Boolean(game.multiplayer),
  };
}

/** Curated collection banner shown in Game Studio's Discover templates view (once per page load). */
export function reportGameCollectionBannerView(collectionId: string): void {
  send('surface_view', {
    page_name: 'creative_studio',
    area: 'game_market',
    element: 'banner',
    studio_id: 'game',
    ...slugField('collection_id', collectionId),
    ...slugField('hub_id', collectionId),
  });
}

/** Curated collection banner clicked in Game Studio's Discover templates view. */
export function reportGameCollectionBannerClick(collectionId: string): void {
  send('ui_click', {
    page_name: 'creative_studio',
    area: 'game_market',
    element: 'open_collection',
    studio_id: 'game',
    ...slugField('collection_id', collectionId),
    ...slugField('hub_id', collectionId),
  });
}

// Leaderboards tab (ported from OpenGame's `reportLeaderboard*` reporters). OpenGame reports them as `surface_view` /
// `ui_click` with `area: 'game_leaderboard'`; here they use the dedicated OpenGame events with the same element names.
type Leaderboard = { id: NonNullable<Fields<'opengame_leaderboard_click'>['leaderboard_id']>; data: NonNullable<Fields<'opengame_leaderboard_click'>['leaderboard_data']> };

function leaderboardGameFields(game: Pick<GameCard, 'id' | 'source' | 'genre' | 'orientation' | 'external'>) {
  return {
    ...slugField('game_id', game.id),
    game_source: game.id.startsWith('ext-') ? 'external' as const : game.source === 'community' ? 'community' as const : 'template' as const,
    ...slugField('game_genre', game.genre),
    game_orientation: game.orientation === 'portrait' ? 'portrait' as const : 'landscape' as const,
  };
}

/** The Leaderboards tab was opened; reported once each time the tab is shown. */
export function reportLeaderboardTabShown(): void {
  send('opengame_leaderboard_view', { ...OPENGAME_ATTRIBUTION, element: 'library' });
}

/** One board header stayed at least half visible for a second; reported once per board per visit. */
export function reportLeaderboardShown(board: Leaderboard): void {
  send('opengame_leaderboard_view', { ...OPENGAME_ATTRIBUTION, element: 'leaderboard', leaderboard_id: board.id, leaderboard_data: board.data });
}

/** A game opened from a leaderboard; `position` is its 1-based rank in that board. */
export function reportLeaderboardClick(board: Leaderboard, rank: number, game: GameCard): void {
  send('opengame_leaderboard_click', {
    ...OPENGAME_ATTRIBUTION, element: 'open_game', leaderboard_id: board.id, leaderboard_data: board.data, position: rank, ...leaderboardGameFields(game),
  });
}

/** A board chip above the leaderboards was pressed to jump to that board. */
export function reportLeaderboardChipClick(board: Leaderboard): void {
  send('opengame_leaderboard_click', { ...OPENGAME_ATTRIBUTION, element: 'collection_tab', leaderboard_id: board.id, leaderboard_data: board.data });
}

/** Inline Remix pressed on a leaderboard row. */
export function reportLeaderboardRemix(board: Leaderboard, rank: number, game: GameCard): void {
  send('opengame_leaderboard_click', {
    ...OPENGAME_ATTRIBUTION, element: 'remix_game', leaderboard_id: board.id, leaderboard_data: board.data, position: rank, ...leaderboardGameFields(game),
  });
}

/** The trend region changed (region slug only). */
export function reportLeaderboardRegionChange(region: string): void {
  send('opengame_leaderboard_click', { ...OPENGAME_ATTRIBUTION, element: 'filter_option', ...slugField('filter_value', region) });
}

/** A blue-ocean opportunity row started an original game (mechanic slug only, never the prompt). */
export function reportLeaderboardOpportunityClick(mechanicId: string, rank: number): void {
  send('opengame_leaderboard_click', {
    ...OPENGAME_ATTRIBUTION, element: 'try_prompt', leaderboard_id: 'opportunities', leaderboard_data: 'live', position: rank,
    ...slugField('filter_value', mechanicId),
  });
}

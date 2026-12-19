// The parts of OpenGame's external H5 client that the Leaderboards tab needs.
//
// OpenGame loads a feed of verified single-game H5 embeds from `GET /motion-api/games/external-feed` and plays them
// inline. OpenMotion Stage 1 has no such feed and no inline play, so nothing here fetches or stores a feed: the
// `h5_playable` board only appears when a caller passes `externalGames` to the leaderboards. These helpers keep the
// play-only rule and the connection warm-up identical to OpenGame for when a feed is added.
import { preconnect } from 'react-dom';

/**
 * External H5 embeds are strictly play-only and must never expose a "Remix" action that implies copying third-party
 * art or code. Fails closed on the `ext-` id prefix that every external feed entry carries.
 */
export function isExternalEmbedRemixBlocked(gameId: string): boolean {
  return gameId.startsWith('ext-');
}

/** Warm DNS + TLS connections to external H5 game hosts (and known companion asset CDNs) before navigation. */
export function warmExternalGameOrigins(embedUrl: string | null | undefined): void {
  if (!embedUrl) return;
  try {
    const parsed = new URL(embedUrl);
    if (parsed.protocol !== 'https:') return;
    preconnect(parsed.origin);
    if (parsed.hostname === 'playgama.com' || parsed.hostname.endsWith('.playgama.com')) {
      preconnect('https://static.playgama.com');
      preconnect('https://api.playgama.com');
    }
  } catch {
    /* ignore malformed external urls */
  }
}

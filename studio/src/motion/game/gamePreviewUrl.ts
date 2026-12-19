import gamePreviewUrls from './gamePreviewUrls.json';

// Generated from OpenGame repository-media.json (library/game-previews/*.mp4).
// These clips stay on the OpenGame release CDN; no media bytes are bundled.
const previews = new Map(Object.entries(gamePreviewUrls));

export function gamePreviewUrl(id: string): string | undefined {
  return previews.get(id);
}

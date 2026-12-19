import { useEffect, useState, type RefObject } from 'react';
import { AssetHoverVideo } from '../AssetHoverVideo';
import { gamePreviewUrl } from './gamePreviewUrl';

/** Mounted only on hover/focus. Keep the poster until playback starts, and release the clip offscreen. */
export function GameTilePreview({ gameId, anchor }: { gameId: string; anchor: RefObject<HTMLButtonElement | null> }) {
  const url = gamePreviewUrl(gameId);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!url || !anchor.current || document.hidden) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (motion.matches) return;
    const timer = window.setTimeout(() => setReady(true), 150);
    const stop = () => { window.clearTimeout(timer); setReady(false); };
    const observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) stop(); });
    observer.observe(anchor.current);
    document.addEventListener('visibilitychange', stop);
    window.addEventListener('blur', stop);
    motion.addEventListener('change', stop);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', stop);
      window.removeEventListener('blur', stop);
      motion.removeEventListener('change', stop);
    };
  }, [url, anchor]);

  return ready && url ? <AssetHoverVideo src={url} className="om-game-tile-preview" /> : null;
}

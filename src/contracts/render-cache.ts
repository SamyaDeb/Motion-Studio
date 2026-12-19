import { createHash } from 'node:crypto';

export function buildCompThumbCacheKey(
  revision: string, compositionPath: string, timeSec: number, width: number, height: number,
): string {
  return createHash('sha256')
    .update(JSON.stringify({ revision, compositionPath, timeSec, width, height }))
    .digest('hex')
    .slice(0, 32);
}

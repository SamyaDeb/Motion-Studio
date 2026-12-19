/**
 * Normalize a project preview URL after the caller has checked its source
 * origin. The accepted manifest can reference paths without a lease; direct
 * media reads may only rewrite an actual isolated asset lease.
 */
export function canonicalProjectPreviewUrl(
  url: URL,
  previewPath: string,
  studioOrigin: string,
  requireLease: boolean,
): string | undefined {
  if (!url.pathname.startsWith(previewPath)) return undefined;
  const tail = url.pathname.slice(previewPath.length);
  const lease = /^~assets\/[^/]+\//.exec(tail);
  const path = lease ? tail.slice(lease[0].length) : tail;
  if (requireLease && (!lease || !path)) return undefined;
  const local = new URL(previewPath + path, studioOrigin);
  local.search = url.search;
  local.searchParams.delete("pt");
  local.hash = url.hash;
  return local.href;
}

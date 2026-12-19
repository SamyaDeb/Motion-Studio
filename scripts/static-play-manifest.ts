import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  isValidGameTemplateId,
  sha256Hex,
  serializeStaticGameDeployManifest,
  type StaticGameDeployManifest,
  type StaticGameManifestEntry,
} from '../shared/game-static-play.ts';
import { boundedMediaBody } from '../shared/repository-media.ts';

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

export type TargetedManifestSummary = {
  previousTotal: number;
  nextTotal: number;
  preservedCount: number;
  changedIds: string[];
};

function entryHash(entry: StaticGameManifestEntry): string {
  return sha256Hex(Buffer.from(JSON.stringify(entry, null, 2)));
}

function counts(games: readonly StaticGameManifestEntry[]) {
  return {
    totalTemplates: games.length,
    inRepoCount: games.filter(entry => entry.source === 'in-repo').length,
    hostedCount: games.filter(entry => entry.source === 'r2-hosted').length,
    topEarningCount: games.filter(entry => entry.topEarning).length,
  };
}

function validateManifest(manifest: StaticGameDeployManifest): void {
  assert(manifest && manifest.schemaVersion === 1 && Array.isArray(manifest.games), 'Invalid static play manifest schema');
  assert(typeof manifest.generatedAt === 'string' && typeof manifest.playPathPrefix === 'string'
    && (manifest.playOrigin === null || typeof manifest.playOrigin === 'string')
    && typeof manifest.bundleOrigin === 'string', 'Invalid static play manifest metadata');
  assert(Array.isArray(manifest.withdrawnExcluded) && manifest.withdrawnExcluded.every(isValidGameTemplateId)
    && new Set(manifest.withdrawnExcluded).size === manifest.withdrawnExcluded.length, 'Invalid static play manifest withdrawals');
  const ids = new Set<string>();
  for (const entry of manifest.games) {
    assert(entry && isValidGameTemplateId(entry.id) && !ids.has(entry.id), 'Invalid or duplicate static play manifest game ID');
    assert(entry.source === 'in-repo' || entry.source === 'r2-hosted', `Invalid manifest source: ${entry.id}`);
    assert(typeof entry.topEarning === 'boolean' && typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256), `Invalid manifest entry: ${entry.id}`);
    ids.add(entry.id);
  }
  for (const [key, count] of Object.entries(counts(manifest.games))) {
    assert.equal(manifest[key as keyof StaticGameDeployManifest], count, `Inconsistent static play manifest ${key}`);
  }
}

/** The public root manifest is the baseline for a targeted stage or upload. */
export async function readLiveStaticPlayManifest(playOrigin: string, fetcher: typeof fetch): Promise<{
  manifest: StaticGameDeployManifest;
  etag: string;
}> {
  const response = await fetcher(new URL('/manifest.json', playOrigin), {
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(30_000),
  });
  const bytes = await boundedMediaBody(response, MAX_MANIFEST_BYTES);
  const manifest = JSON.parse(bytes.toString('utf8')) as StaticGameDeployManifest;
  validateManifest(manifest);
  // The publisher writes this canonical format. Reject other representations
  // rather than silently changing the serialized bytes of unselected entries.
  assert(bytes.equals(serializeStaticGameDeployManifest(manifest)), 'Live static play manifest is not in the publisher JSON format');
  const etag = `"${createHash('md5').update(bytes).digest('hex')}"`;
  assert.equal(response.headers.get('etag'), etag, 'Live static play manifest requires a matching strong object ETag');
  return { manifest, etag };
}

/** Preserve the published catalog, replacing or adding only selected entries. */
export function mergeTargetedStaticPlayManifest(
  live: StaticGameDeployManifest,
  selected: StaticGameDeployManifest,
): { manifest: StaticGameDeployManifest; summary: TargetedManifestSummary } {
  validateManifest(live);
  validateManifest(selected);
  for (const key of ['playOrigin', 'playPathPrefix', 'bundleOrigin'] as const) {
    assert.equal(selected[key], live[key], `Targeted static play manifest ${key} mismatch`);
  }
  const replacements = new Map(selected.games.map(entry => [entry.id, entry]));
  assert(replacements.size > 0, 'No templates selected for targeted static play');
  const liveIds = new Set(live.games.map(entry => entry.id));
  for (const id of replacements.keys()) {
    assert(!live.withdrawnExcluded.includes(id), `Targeted static play cannot restore withdrawn game ${id}; perform a full deployment`);
  }

  const games = live.games.map(entry => replacements.get(entry.id) ?? entry);
  for (const entry of selected.games) {
    if (!liveIds.has(entry.id)) games.push(entry);
  }
  const manifest = { ...live, generatedAt: selected.generatedAt, ...counts(games), games };
  // Verify the exact representation that will be written, not only the
  // in-memory objects. Canonical formatting preserves the original entry bytes.
  const verified = JSON.parse(serializeStaticGameDeployManifest(manifest).toString('utf8')) as StaticGameDeployManifest;
  validateManifest(verified);
  assert(verified.games.length >= live.games.length, 'Targeted static play manifest would lose entries');
  const verifiedHashes = new Map(verified.games.map(entry => [entry.id, entryHash(entry)]));
  const liveHashes = new Map(live.games.map(entry => [entry.id, entryHash(entry)]));
  let preservedCount = 0;
  for (const [id, hash] of liveHashes) {
    if (replacements.has(id)) continue;
    assert.equal(verifiedHashes.get(id), hash, `Targeted static play changed unselected manifest entry ${id}`);
    preservedCount += 1;
  }
  for (const [id, entry] of replacements) {
    assert.equal(verifiedHashes.get(id), entryHash(entry), `Targeted static play did not write selected manifest entry ${id}`);
  }
  const changedIds = [...replacements.keys()].filter(id => verifiedHashes.get(id) !== liveHashes.get(id));
  return {
    manifest,
    summary: {
      previousTotal: live.games.length,
      nextTotal: verified.games.length,
      preservedCount,
      changedIds,
    },
  };
}

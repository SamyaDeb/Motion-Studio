import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { isMain } from '../shared/entry.ts';
import {
  auditStaticGameFiles,
  buildGameBundleObjectKey,
  buildGameBundleUrl,
  deflateZip,
  includedGameBundlePath,
  isListedStaticGameTemplate,
  isValidGameTemplateId,
  MAX_GAME_BUNDLE_BYTES,
  OFFLINE_STARTER_GAME_ID,
  parseLfsPointer,
  resolveGameBundleOriginFromEnv,
  sha256Hex,
  WITHDRAWN_GAME_TEMPLATE_IDS,
  type GameBundleLock,
  type GameDownloadManifest,
} from '../shared/game-static-play.ts';
import { readProjectZip } from '../shared/project-zip.ts';
import { boundedMediaBody } from '../shared/repository-media.ts';

const runExecFile = promisify(execFile);

export type PackagedInRepoTemplate = {
  id: string;
  sha256: string;
  bytes: number;
  fileCount: number;
  unpackedBytes: number;
  hydratedLfsFiles: number;
  bundleKey: string;
  bundleUrl: string;
  action: 'dry-run' | 'staged' | 'uploaded' | 'already-on-cdn';
};

export type PackageInRepoOptions = {
  templatesDir: string;
  downloadsIndexPath: string;
  fallbackSourceDir?: string;
  outputDir?: string;
  bundleOrigin?: string;
  publish?: boolean;
  includeOfflineStarter?: boolean;
  includeWithdrawnInUnifiedManifest?: boolean;
  r2Endpoint?: string;
  r2Bucket?: string;
  fetcher?: typeof fetch;
  uploadObject?: (params: {
    key: string;
    bytes: Buffer;
    endpoint: string;
    bucket: string;
  }) => Promise<void>;
};

export type PackageInRepoResult = {
  dryRun: boolean;
  totalCatalogDirs: number;
  listedCount: number;
  withdrawnCount: number;
  inRepoCount: number;
  hostedListedCount: number;
  unifiedListedCount: number;
  packaged: PackagedInRepoTemplate[];
  unifiedManifest: GameDownloadManifest;
};

async function pathExists(target: string): Promise<boolean> {
  return access(target).then(() => true, error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  });
}

export async function readGameDownloadsManifest(indexPath: string): Promise<Record<string, GameBundleLock>> {
  let text: string;
  try {
    text = await readFile(indexPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null);
    throw error;
  }
  const parsed = JSON.parse(text) as GameDownloadManifest;
  assert(
    parsed.schemaVersion === 1 && parsed.games && typeof parsed.games === 'object' && !Array.isArray(parsed.games),
    `Invalid game-downloads manifest: ${indexPath}`,
  );
  const games: Record<string, GameBundleLock> = Object.create(null);
  for (const [id, lock] of Object.entries(parsed.games)) {
    assert(isValidGameTemplateId(id), `Invalid template id in downloads index: ${id}`);
    assert(
      lock && typeof lock === 'object' && typeof lock.sha256 === 'string' && /^[a-f0-9]{64}$/.test(lock.sha256),
      `Invalid sha256 for hosted template: ${id}`,
    );
    assert(
      Number.isSafeInteger(lock.bytes) && lock.bytes > 0 && lock.bytes <= MAX_GAME_BUNDLE_BYTES,
      `Invalid byte size for hosted template: ${id}`,
    );
    games[id] = { sha256: lock.sha256, bytes: lock.bytes };
  }
  return games;
}

export async function collectInRepoTemplateFiles(
  templateDir: string,
  id: string,
  fallbackTemplateDir?: string,
): Promise<{ entries: { name: string; data: Buffer }[]; unpackedBytes: number; hydratedLfsFiles: number }> {
  const entries: { name: string; data: Buffer }[] = [];
  let unpackedBytes = 0;
  let hydratedLfsFiles = 0;

  async function walk(prefix: string): Promise<void> {
    const names = (await readdir(path.join(templateDir, prefix))).sort();
    for (const name of names) {
      const relative = prefix ? `${prefix}/${name}` : name;
      if (!includedGameBundlePath(relative)) continue;
      const fullPath = path.join(templateDir, relative);
      const stat = await lstat(fullPath);
      if (stat.isDirectory()) {
        await walk(relative);
        continue;
      }
      assert(stat.isFile(), `Unsupported non-file entry in template ${id}: ${relative}`);
      let data = await readFile(fullPath);
      const pointer = parseLfsPointer(data);
      if (pointer) {
        if (!fallbackTemplateDir) {
          throw new Error(
            `Unhydrated Git LFS pointer in ${id}/${relative} (sha256=${pointer.sha256}). Run "git lfs pull" or pass --fallback-source-dir.`,
          );
        }
        const fallbackFile = path.join(fallbackTemplateDir, relative);
        assert(
          await pathExists(fallbackFile),
          `Unhydrated Git LFS pointer in ${id}/${relative} and no fallback copy found at ${fallbackFile}`,
        );
        const fallbackBytes = await readFile(fallbackFile);
        assert(
          fallbackBytes.length === pointer.bytes && sha256Hex(fallbackBytes) === pointer.sha256,
          `Fallback file integrity mismatch for ${id}/${relative}: expected ${pointer.sha256} (${pointer.bytes}B)`,
        );
        data = fallbackBytes;
        hydratedLfsFiles += 1;
      }
      unpackedBytes += data.length;
      assert(
        unpackedBytes <= MAX_GAME_BUNDLE_BYTES && entries.length < 5000,
        `Template ${id} exceeds bundle limits (${unpackedBytes} bytes, ${entries.length} files)`,
      );
      entries.push({ name: relative, data });
    }
  }

  await walk('');
  return { entries, unpackedBytes, hydratedLfsFiles };
}

function assertValidR2Config(endpointRaw: string | undefined, bucketRaw: string | undefined): { endpoint: string; bucket: string } {
  const endpoint = new URL(endpointRaw ?? '');
  assert(
    endpoint.protocol === 'https:' && endpoint.hostname.endsWith('.r2.cloudflarestorage.com') && endpoint.href === `${endpoint.origin}/`,
    'MOTION_R2_ENDPOINT must be a valid https://*.r2.cloudflarestorage.com origin',
  );
  const bucket = bucketRaw ?? '';
  assert(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket), `Invalid R2 bucket name: ${bucket}`);
  return { endpoint: endpoint.origin, bucket };
}

async function defaultUploadToR2(params: {
  key: string;
  bytes: Buffer;
  endpoint: string;
  bucket: string;
}): Promise<void> {
  const workDir = await mkdtemp(path.join(tmpdir(), 'opengame-r2-pack-'));
  try {
    const file = path.join(workDir, 'template.zip');
    await writeFile(file, params.bytes);
    await runExecFile('aws', [
      '--endpoint-url', params.endpoint,
      '--region', 'auto',
      's3api', 'put-object',
      '--bucket', params.bucket,
      '--key', params.key,
      '--body', file,
      '--if-none-match', '*',
      '--content-type', 'application/zip',
      '--cache-control', 'public, max-age=31536000, immutable',
    ]).catch((error: { stderr?: string }) => {
      if (!/PreconditionFailed|\(412\)/.test(error.stderr ?? '')) throw error;
    });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export async function packageInRepoGameTemplates(options: PackageInRepoOptions): Promise<PackageInRepoResult> {
  const publish = Boolean(options.publish);
  const includeOfflineStarter = options.includeOfflineStarter ?? true;
  const includeWithdrawn = options.includeWithdrawnInUnifiedManifest ?? false;
  const bundleOrigin = options.bundleOrigin ?? resolveGameBundleOriginFromEnv();
  const fetcher = options.fetcher ?? globalThis.fetch;
  const hosted = await readGameDownloadsManifest(options.downloadsIndexPath);

  const dirNames = (await readdir(options.templatesDir))
    .filter(name => !name.startsWith('.'))
    .sort();

  const hostedIds = new Set(Object.keys(hosted));
  const listedDirs: string[] = [];
  const withdrawnDirs: string[] = [];
  const inRepoIds: string[] = [];
  const hostedListedIds: string[] = [];

  for (const id of dirNames) {
    assert(isValidGameTemplateId(id), `Invalid game template directory name: ${id}`);
    const fullDir = path.join(options.templatesDir, id);
    assert((await lstat(fullDir)).isDirectory(), `Expected directory under templates/games: ${id}`);
    if (WITHDRAWN_GAME_TEMPLATE_IDS.has(id)) {
      withdrawnDirs.push(id);
      continue;
    }
    listedDirs.push(id);
    const hasLocalIndex = await pathExists(path.join(fullDir, 'index.html'));
    if (hasLocalIndex && !hostedIds.has(id)) {
      if (id === OFFLINE_STARTER_GAME_ID && !includeOfflineStarter) continue;
      inRepoIds.push(id);
    } else if (hostedIds.has(id)) {
      hostedListedIds.push(id);
    } else {
      throw new Error(`Template ${id} has neither local index.html nor an entry in ${options.downloadsIndexPath}`);
    }
  }

  let r2Config: { endpoint: string; bucket: string } | null = null;
  if (publish) {
    r2Config = assertValidR2Config(
      options.r2Endpoint ?? process.env.MOTION_R2_ENDPOINT,
      options.r2Bucket ?? process.env.MOTION_R2_BUCKET,
    );
  }

  const objectsDir = options.outputDir ? path.join(options.outputDir, 'objects') : null;
  if (objectsDir) {
    await mkdir(objectsDir, { recursive: true });
  }

  const unifiedGames: Record<string, GameBundleLock> = Object.create(null);
  for (const id of Object.keys(hosted).sort()) {
    if (!includeWithdrawn && !isListedStaticGameTemplate(id)) continue;
    unifiedGames[id] = hosted[id];
  }

  const packaged: PackagedInRepoTemplate[] = [];
  const uploadObject = options.uploadObject ?? defaultUploadToR2;

  for (const id of inRepoIds) {
    const templateDir = path.join(options.templatesDir, id);
    const fallbackDir = options.fallbackSourceDir ? path.join(options.fallbackSourceDir, id) : undefined;
    const { entries, unpackedBytes, hydratedLfsFiles } = await collectInRepoTemplateFiles(templateDir, id, fallbackDir);

    const fileMap = new Map(entries.map(entry => [entry.name, entry.data]));
    const audit = auditStaticGameFiles(id, fileMap, { checkCover: true, requireViewport: true });
    assert(audit.ok, `In-repo template ${id} failed static audit: ${audit.errors.join('; ')}`);

    const archive = deflateZip(entries, { deflate: true });
    assert(archive.length <= MAX_GAME_BUNDLE_BYTES, `Packaged zip exceeds max bundle size for ${id}`);

    // Round-trip integrity verification using shared/project-zip.ts
    const roundTripped = readProjectZip(archive);
    assert.equal(roundTripped.size, entries.length, `ZIP entry count mismatch on round-trip for ${id}`);
    assert(roundTripped.has('index.html') && roundTripped.has('game.json'), `ZIP missing entrypoint/card for ${id}`);

    const sha256 = sha256Hex(archive);
    const bytes = archive.length;
    const bundleKey = buildGameBundleObjectKey(sha256);
    const bundleUrl = buildGameBundleUrl(sha256, bundleOrigin);

    let action: PackagedInRepoTemplate['action'] = 'dry-run';
    if (objectsDir) {
      await writeFile(path.join(objectsDir, `${sha256}.zip`), archive);
      action = 'staged';
    }

    if (publish && r2Config) {
      const head = await fetcher(bundleUrl, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(30_000) });
      if (head.status === 404) {
        await uploadObject({
          key: bundleKey,
          bytes: archive,
          endpoint: r2Config.endpoint,
          bucket: r2Config.bucket,
        });
        const verifyRes = await fetcher(bundleUrl, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
        const stored = await boundedMediaBody(verifyRes, bytes);
        assert.equal(sha256Hex(stored), sha256, `Published bundle verification failed for ${id}: ${bundleUrl}`);
        action = 'uploaded';
      } else {
        assert.equal(head.status, 200, `Unexpected CDN HEAD status (${head.status}) for ${id}: ${bundleUrl}`);
        const contentLength = head.headers.get('content-length');
        if (contentLength !== null) {
          assert.equal(Number(contentLength), bytes, `Existing CDN bundle byte length mismatch for ${id}: ${bundleUrl}`);
        }
        action = 'already-on-cdn';
      }
    }

    unifiedGames[id] = { sha256, bytes };
    packaged.push({
      id,
      sha256,
      bytes,
      fileCount: entries.length,
      unpackedBytes,
      hydratedLfsFiles,
      bundleKey,
      bundleUrl,
      action,
    });
  }

  // Produce deterministic key-sorted unified manifest.
  const sortedGames: Record<string, GameBundleLock> = Object.create(null);
  for (const id of Object.keys(unifiedGames).sort()) {
    sortedGames[id] = unifiedGames[id];
  }
  const unifiedManifest: GameDownloadManifest = {
    schemaVersion: 1,
    games: sortedGames,
  };

  const result: PackageInRepoResult = {
    dryRun: !publish,
    totalCatalogDirs: dirNames.length,
    listedCount: listedDirs.length,
    withdrawnCount: withdrawnDirs.length,
    inRepoCount: packaged.length,
    hostedListedCount: hostedListedIds.length,
    unifiedListedCount: Object.keys(sortedGames).filter(id => isListedStaticGameTemplate(id)).length,
    packaged,
    unifiedManifest,
  };

  if (options.outputDir) {
    await mkdir(options.outputDir, { recursive: true });
    await writeFile(
      path.join(options.outputDir, 'game-downloads.unified.json'),
      `${JSON.stringify(unifiedManifest, null, 2)}\n`,
      'utf8',
    );
    await writeFile(
      path.join(options.outputDir, 'in-repo-package-report.json'),
      `${JSON.stringify({ ...result, unifiedManifest: undefined }, null, 2)}\n`,
      'utf8',
    );
  }

  return result;
}

function parseCliArgs(argv: string[]): {
  templatesDir: string;
  downloadsIndexPath: string;
  fallbackSourceDir?: string;
  outputDir?: string;
  bundleOrigin?: string;
  publish: boolean;
  includeOfflineStarter: boolean;
  includeWithdrawnInUnifiedManifest: boolean;
  json: boolean;
} {
  let templatesDir = path.resolve('templates/games');
  let downloadsIndexPath = path.resolve('templates/game-downloads.json');
  let fallbackSourceDir: string | undefined;
  let outputDir: string | undefined;
  let bundleOrigin: string | undefined;
  let publish = false;
  let includeOfflineStarter = true;
  let includeWithdrawnInUnifiedManifest = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--templates-dir') templatesDir = path.resolve(argv[++i]);
    else if (arg === '--downloads-index') downloadsIndexPath = path.resolve(argv[++i]);
    else if (arg === '--fallback-source-dir') fallbackSourceDir = path.resolve(argv[++i]);
    else if (arg === '--output') outputDir = path.resolve(argv[++i]);
    else if (arg === '--bundle-origin') bundleOrigin = argv[++i];
    else if (arg === '--publish') publish = true;
    else if (arg === '--dry-run') publish = false;
    else if (arg === '--preserve-offline-exclusion') includeOfflineStarter = false;
    else if (arg === '--keep-withdrawn') includeWithdrawnInUnifiedManifest = true;
    else if (arg === '--json') json = true;
    else throw new Error(`Unknown option: ${arg}`);
  }

  return {
    templatesDir,
    downloadsIndexPath,
    fallbackSourceDir,
    outputDir,
    bundleOrigin,
    publish,
    includeOfflineStarter,
    includeWithdrawnInUnifiedManifest,
    json,
  };
}

if (isMain(import.meta.url)) {
  const cli = parseCliArgs(process.argv.slice(2));
  const result = await packageInRepoGameTemplates(cli);
  if (cli.json) {
    console.log(JSON.stringify({ ...result, unifiedManifest: undefined }, null, 2));
  } else {
    const mode = result.dryRun ? 'DRY-RUN' : 'PUBLISH';
    console.log(
      `[${mode}] Packaged ${result.inRepoCount} in-repo templates + ${result.hostedListedCount} R2-hosted = ${result.unifiedListedCount}/${result.listedCount} listed templates (${result.withdrawnCount} withdrawn excluded)`,
    );
    const totalZipKB = Math.round(result.packaged.reduce((sum, item) => sum + item.bytes, 0) / 1024);
    console.log(`In-repo zip payload total: ${totalZipKB} KB`);
    if (cli.outputDir) {
      console.log(`Staged output: ${cli.outputDir}`);
    }
  }
}

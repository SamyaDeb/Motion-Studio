import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { InMemoryAuthCache, InMemoryAuthStore } from '../../src/auth/index.ts';
import { createApiApp } from '../../src/entrypoints/api.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { InMemoryMcpSessionStore } from '../../src/mcp/http-transport.ts';
import {
  PRISM_GAME_RESOURCE_ID,
  PrismGameCatalog,
  normalizePrismLocaleKey,
  parsePrismGamePublication,
} from '../../src/services/prism-game-catalog.ts';
import { deflateZip } from '../../shared/game-static-play.ts';
import { readProjectZip } from '../../shared/project-zip.ts';
import { TOP_EARNING_GAME_TAG } from '../../shared/game-contract.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PUBLIC_ORIGIN = 'https://r.open-design.ai';
const INTERNAL_ORIGIN = 'https://internal-cms.example.test';
const PUBLICATION_ID = '4f7d3a96-0b11-47e5-8aba-f067ade4fd1c';
const COVER_SHA = '1'.repeat(64);
const COVER_URL = `${PUBLIC_ORIGIN}/files/${COVER_SHA}`;

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function buildGameArchiveFixture() {
  const indexHtml = Buffer.from(
    '<!doctype html><html><head><title>Neon Racer</title></head><body><script src="./app.js"></script></body></html>',
    'utf8',
  );
  const appJs = Buffer.from('console.log("neon racer ok");', 'utf8');
  const gameJson = Buffer.from(JSON.stringify({ id: 'neon-racer', title: 'Neon Racer' }), 'utf8');
  const zipBytes = deflateZip([
    { name: 'index.html', data: indexHtml },
    { name: 'app.js', data: appJs },
    { name: 'game.json', data: gameJson },
  ]);
  const zipSha = sha256(zipBytes);

  const singleFileHtml = Buffer.from(
    '<!doctype html><html><head><title>Single File</title><link rel="manifest" href="app.webmanifest"></head><body><script data-single-file-assets="1">window.top.location = "https://evil.example";</script></body></html>',
    'utf8',
  );
  const singleFileSha = sha256(singleFileHtml);

  return { zipBytes, zipSha, appJs, singleFileHtml, singleFileSha };
}

function buildPrismDeliveryFixture(
  environment: 'dev' | 'prod',
  artifacts: ReturnType<typeof buildGameArchiveFixture>,
  publicationId = PUBLICATION_ID,
) {
  const enGames = [
    {
      id: 'neon-racer',
      name: 'Neon Racer',
      summary: 'High-speed neon track racer.',
      controls: 'Tap to steer.',
      genre: 'Racing',
      genreId: 'racing',
      style: 'Minimalist',
      orientation: 'portrait',
      playerCount: 1,
      isVisible: true,
      coverImageUrl: COVER_URL,
      source: `${INTERNAL_ORIGIN}/files/${artifacts.zipSha}`,
      tagIds: ['platform-wechat', 'format-2d'],
      badges: ['top-earning'],
    },
    {
      id: 'solo-html-game',
      name: 'Solo HTML Game',
      summary: 'Single-file HTML export hosted on public CMS.',
      controls: 'Click to play.',
      genre: 'Arcade',
      genreId: 'arcade',
      style: '3D',
      orientation: 'landscape',
      playerCount: 2,
      isVisible: true,
      coverImageUrl: COVER_URL,
      source: 'https://poki.com/en/g/solo-html-game',
      url: `${PUBLIC_ORIGIN}/files/${artifacts.singleFileSha}`,
      tagIds: ['format-3d'],
    },
    {
      id: 'hidden-game',
      name: 'Hidden Game',
      summary: 'Should not appear.',
      controls: 'None',
      genre: 'Casual',
      isVisible: false,
      coverImageUrl: COVER_URL,
      source: `${INTERNAL_ORIGIN}/files/${artifacts.zipSha}`,
    },
    {
      id: 'school-tycoon-3d',
      name: 'Withdrawn Game',
      summary: 'Must always stay excluded.',
      controls: 'None',
      genre: 'Casual',
      isVisible: true,
      coverImageUrl: COVER_URL,
      source: `${INTERNAL_ORIGIN}/files/${artifacts.zipSha}`,
    },
  ];

  const zhGames = [
    {
      id: 'neon-racer',
      name: '霓虹竞速',
      summary: '高速霓虹赛道竞速。',
      controls: '点击转向。',
      genre: '竞速',
      style: '极简',
      isVisible: true,
      coverImageUrl: COVER_URL,
      source: `${INTERNAL_ORIGIN}/files/${artifacts.zipSha}`,
    },
    {
      id: 'solo-html-game',
      name: '单文件小游戏',
      summary: '公网单文件导出。',
      controls: '点击开始。',
      genre: '街机',
      style: '3D',
      isVisible: true,
      coverImageUrl: COVER_URL,
      source: 'https://poki.com/en/g/solo-html-game',
      url: `${PUBLIC_ORIGIN}/files/${artifacts.singleFileSha}`,
    },
  ];

  const ptBrGames = [
    {
      id: 'neon-racer',
      name: 'Corrida Neon',
      summary: 'Corrida em pista neon.',
      controls: 'Toque para virar.',
      isVisible: true,
    },
  ];

  const version = environment === 'dev' ? '0.20261208.27' : '0.3.3';
  const prefix = `/resources/${PRISM_GAME_RESOURCE_ID}/channels/default/versions/${version}`;
  const locales = {
    'zh-CN': { pageId: 'templates.game', games: zhGames },
    en: { pageId: 'templates.game', games: enGames },
    'pt-br': { pageId: 'templates.game', games: ptBrGames },
  };
  const payloads = new Map<string, Buffer>();
  const contents = Object.entries(locales).map(([locale, value]) => {
    const contentUrl = `${prefix}/${locale}.json`;
    const bytes = Buffer.from(JSON.stringify(value), 'utf8');
    payloads.set(contentUrl, bytes);
    return {
      locale,
      contentUrl,
      byteLength: bytes.length,
      sha256: sha256(bytes),
    };
  });

  const manifest = {
    manifestVersion: 'v4',
    resourceId: PRISM_GAME_RESOURCE_ID,
    channel: 'default',
    environment,
    publicationId,
    contentPublicationId: publicationId,
    versionId: 'ver_' + 'a'.repeat(32),
    version,
    generation: 4,
    defaultLocale: 'zh-CN',
    mainUrl: `${prefix}/main.json`,
    contents,
  };

  return { manifest, payloads, locales };
}

function createMockPrismFetcher(
  delivery: ReturnType<typeof buildPrismDeliveryFixture>,
  artifacts: ReturnType<typeof buildGameArchiveFixture>,
  requests: string[],
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requests.push(rawUrl);
    assert.equal(init?.redirect, 'error');
    const parsed = new URL(rawUrl);
    if (parsed.pathname.endsWith('/manifest.json')) {
      return Response.json(delivery.manifest);
    }
    if (parsed.pathname.endsWith('/main.json')) {
      return Response.json({
        ...delivery.manifest,
        mainVersion: 'v2',
        content: delivery.locales,
      });
    }
    const localeBody = delivery.payloads.get(parsed.pathname);
    if (localeBody) {
      return new Response(new Uint8Array(localeBody), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (rawUrl === `${INTERNAL_ORIGIN}/files/${artifacts.zipSha}`) {
      return new Response(new Uint8Array(artifacts.zipBytes), {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      });
    }
    if (rawUrl === `${PUBLIC_ORIGIN}/files/${artifacts.singleFileSha}`) {
      return new Response(new Uint8Array(artifacts.singleFileHtml), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;
}

describe('PrismGameCatalog — parsing, caching, and dynamic play/bundle isolation', () => {
  it('normalizes canonical locales, filters hidden & withdrawn cards, and maps badges/genres', () => {
    assert.equal(normalizePrismLocaleKey('pt-br'), 'pt-BR');
    assert.equal(normalizePrismLocaleKey('zh-cn'), 'zh-CN');

    const artifacts = buildGameArchiveFixture();
    const delivery = buildPrismDeliveryFixture('prod', artifacts);
    const parsed = parsePrismGamePublication(
      { ...delivery.manifest, content: delivery.locales },
      'prod',
      { publicOrigin: PUBLIC_ORIGIN, internalOrigin: INTERNAL_ORIGIN },
    );

    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.byId.has('hidden-game'), false);
    assert.equal(parsed.byId.has('school-tycoon-3d'), false);
    assert.equal(parsed.topEarningCount, 1);

    const racer = parsed.byId.get('neon-racer');
    assert.ok(racer);
    assert.equal(racer.title, 'Neon Racer');
    assert.equal(racer.genre, 'racing');
    assert.equal(racer.genreId, 'racing');
    assert.equal(racer.style, 'minimal');
    assert.equal(racer.topEarning, true);
    assert.ok(racer.tags?.includes(TOP_EARNING_GAME_TAG));
    assert.equal(racer.i18n?.['pt-BR']?.title, 'Corrida Neon');
    assert.equal(racer.i18n?.['zh-CN']?.title, '霓虹竞速');
    assert.equal(racer.artifact?.sourceKind, 'internal');
    assert.equal(racer.artifact?.sha256, artifacts.zipSha);

    const solo = parsed.byId.get('solo-html-game');
    assert.ok(solo);
    assert.equal(solo.genre, 'casual');
    assert.equal(solo.genreId, 'arcade');
    assert.equal(solo.multiplayer, true);
    assert.equal(solo.maxPlayers, 2);
    assert.equal(solo.artifact?.sourceKind, 'public');
    assert.equal(solo.artifact?.sha256, artifacts.singleFileSha);
  });

  it('caches unchanged publications, materializes ZIP and single-file HTML on demand, and strips frame-busting', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'om-prism-games-test-'));
    try {
      const artifacts = buildGameArchiveFixture();
      const delivery = buildPrismDeliveryFixture('prod', artifacts);
      const requests: string[] = [];
      let clock = 1_000_000;

      const catalog = new PrismGameCatalog('prod', {
        publicOrigin: PUBLIC_ORIGIN,
        internalOrigin: INTERNAL_ORIGIN,
        cacheDir,
        fetchImpl: createMockPrismFetcher(delivery, artifacts, requests),
        now: () => clock,
        ttlMs: 60_000,
      });

      const snap1 = await catalog.getSnapshot();
      assert.equal(snap1.entries.length, 2);
      const initialFetchCount = requests.length;
      assert.equal(initialFetchCount, 2); // manifest + main.json

      // Advance past TTL: manifest is re-checked, unchanged publicationId skips re-downloading main.json.
      clock += 120_000;
      catalog.getPublication();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(requests.length, initialFetchCount + 1);

      // Materialize internal ZIP game & serve both index.html and relative app.js
      const racerHtml = await catalog.readPlayFile('neon-racer', 'index.html');
      assert.match(racerHtml.mimeType, /^text\/html/);
      const htmlText = racerHtml.bytes.toString('utf8');
      assert.match(htmlText, /data-om-static-viewport="1"/);
      assert.match(htmlText, /data-om-game-ready-signal="1"/);

      const racerJs = await catalog.readPlayFile('neon-racer', 'app.js');
      assert.equal(racerJs.bytes.toString('utf8'), artifacts.appJs.toString('utf8'));

      // Second read hits disk cache without another archive fetch.
      const archiveFetchesBefore = requests.filter((u) => u.includes(artifacts.zipSha)).length;
      assert.equal(archiveFetchesBefore, 1);
      await catalog.readPlayFile('neon-racer', 'index.html');
      assert.equal(requests.filter((u) => u.includes(artifacts.zipSha)).length, 1);

      // Materialize single-file HTML game: confines frame-busting, omits broken manifest link, synthesizes valid bundle.zip
      const soloHtml = await catalog.readPlayFile('solo-html-game', 'index.html');
      const soloText = soloHtml.bytes.toString('utf8');
      assert.doesNotMatch(soloText, /window\.top\.location\s*=/);
      assert.match(soloText, /window\.location\s*=/);
      assert.doesNotMatch(soloText, /app\.webmanifest/);

      const soloBundle = await catalog.readBundleZip('solo-html-game');
      const unpackedBundle = readProjectZip(soloBundle.bytes);
      assert.ok(unpackedBundle.has('index.html'));
      assert.ok(unpackedBundle.has('game.json'));

      // Traversal rejected
      await assert.rejects(() => catalog.readPlayFile('neon-racer', '../.ready'));
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('enforces config validation for PRISM_GAME_CATALOG_ENABLED and PRISM_INTERNAL_ORIGIN', () => {
    const baseEnv = {
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
      REDIS_URL: 'redis://127.0.0.1:6379',
    };

    assert.throws(
      () => parseConfig({ ...baseEnv, PRISM_GAME_CATALOG_ENABLED: 'true' }),
      /PRISM_CONTENT_ENV/,
    );
    assert.throws(
      () => parseConfig({
        ...baseEnv,
        PRISM_CONTENT_ENV: 'prod',
        PRISM_GAME_CATALOG_ENABLED: 'true',
        PRISM_INTERNAL_ORIGIN: 'http://internal-cms.example.test',
      }),
      /PRISM_INTERNAL_ORIGIN/,
    );
    const valid = parseConfig({
      ...baseEnv,
      PRISM_CONTENT_ENV: 'prod',
      PRISM_GAME_CATALOG_ENABLED: 'true',
      PRISM_INTERNAL_ORIGIN: INTERNAL_ORIGIN,
      GAME_PLAY_PUBLIC_ORIGIN: 'https://play-api.open-design.app',
    });
    assert.equal(valid.PRISM_GAME_CATALOG_ENABLED, true);
    assert.equal(valid.PRISM_INTERNAL_ORIGIN, INTERNAL_ORIGIN);
  });

  it('serves dynamic play strictly on isolated GAME_PLAY_PUBLIC_ORIGIN and blocks main origin & non-play routes', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'om-prism-api-test-'));
    try {
      const artifacts = buildGameArchiveFixture();
      const delivery = buildPrismDeliveryFixture('prod', artifacts);
      const requests: string[] = [];

      const config = parseConfig({
        NODE_ENV: 'test',
        APP_PUBLIC_ORIGIN: 'https://apps.open-design.ai',
        PREVIEW_PUBLIC_ORIGIN: 'https://preview.open-design.ai',
        GAME_PLAY_PUBLIC_ORIGIN: 'https://play-api.open-design.app',
        PRISM_CONTENT_ENV: 'prod',
        PRISM_PUBLIC_ORIGIN: PUBLIC_ORIGIN,
        PRISM_INTERNAL_ORIGIN: INTERNAL_ORIGIN,
        PRISM_GAME_CATALOG_ENABLED: 'true',
        PRISM_GAME_CACHE_DIR: cacheDir,
        DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
        REDIS_URL: 'redis://127.0.0.1:6379',
        AUTH_MODE: 'dev',
        MODEL_GATEWAY_MODE: 'mock',
      });

      const authStore = new InMemoryAuthStore();
      await authStore.ensureDevTenant({ workspaceId: config.DEV_WORKSPACE_ID, userId: config.DEV_USER_ID });
      const { app } = createApiApp({
        config,
        db: {} as any,
        storage: {
          headObject: async () => null,
          getObject: async () => null,
          putObject: async () => ({ sha256: '0'.repeat(64), sizeBytes: 0, etag: 'e' }),
          presignGet: async () => 'https://storage.example.test/obj',
          presignPut: async () => 'https://storage.example.test/put',
          deleteObject: async () => {},
        } as any,
        queues: {
          enqueueMediaIngest: async () => 'job-1',
          enqueueMediaGenerate: async () => 'job-2',
          enqueueRenderExport: async () => 'job-3',
          renderExport: {},
        } as any,
        eventBus: {
          publish: async () => 0,
          subscribe: async () => async () => {},
          getRenderWorkersHealth: async () => [],
        },
        authStore,
        authCache: new InMemoryAuthCache(),
        mcpSessionStore: new InMemoryMcpSessionStore(),
        disableWelcomeBootstrap: true,
        runtimeRoot: REPO_ROOT,
        prismGameFetcher: createMockPrismFetcher(delivery, artifacts, requests),
      });

      // 1. Main origin returns Prism catalog with pinned playUrl & bundleUrl (including synthesized single-file ZIP digest)
      const listRes = await app.request('https://apps.open-design.ai/motion-api/games', {
        headers: { Host: 'apps.open-design.ai' },
      });
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json() as { total: number; playOrigin: string; games: Array<Record<string, unknown>> };
      assert.equal(listBody.total, 2);
      assert.equal(listBody.playOrigin, 'https://play-api.open-design.app');
      const racerCard = listBody.games.find((g) => g.id === 'neon-racer');
      assert.ok(racerCard);
      assert.equal(
        racerCard.playUrl,
        `https://play-api.open-design.app/motion-api/games/neon-racer/play/v/${artifacts.zipSha}/index.html`,
      );
      assert.equal(
        racerCard.bundleUrl,
        `https://apps.open-design.ai/motion-api/games/neon-racer/bundles/${artifacts.zipSha}.zip`,
      );
      assert.equal(racerCard.bundleSha256, artifacts.zipSha);
      assert.doesNotMatch(JSON.stringify(listBody), /internal-cms\.example\.test/);

      // Single-file HTML template exposes deterministic synthesized ZIP digest matching downloaded bundle.zip
      const soloCard = listBody.games.find((g) => g.id === 'solo-html-game');
      assert.ok(soloCard);
      assert.equal(typeof soloCard.bundleSha256, 'string');
      assert.notEqual(soloCard.bundleSha256, artifacts.singleFileSha);
      assert.equal(
        soloCard.bundleUrl,
        `https://apps.open-design.ai/motion-api/games/solo-html-game/bundles/${soloCard.bundleSha256}.zip`,
      );
      assert.equal(typeof soloCard.bundleBytes, 'number');
      const soloZipRes = await app.request(String(soloCard.bundleUrl), {
        headers: { Host: 'apps.open-design.ai' },
      });
      assert.equal(soloZipRes.status, 200);
      assert.equal(soloZipRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      const soloZipBytes = Buffer.from(await soloZipRes.arrayBuffer());
      assert.equal(sha256(soloZipBytes), soloCard.bundleSha256);
      assert.equal(soloZipBytes.byteLength, soloCard.bundleBytes);

      // 2. Main origin MUST refuse to execute game HTML directly
      const mainPlayRes = await app.request('https://apps.open-design.ai/motion-api/games/neon-racer/play/index.html', {
        headers: { Host: 'apps.open-design.ai' },
      });
      assert.equal(mainPlayRes.status, 403);
      const mainPlayBody = await mainPlayRes.json() as { code: string };
      assert.equal(mainPlayBody.code, 'FORBIDDEN');

      // 3. Isolated GAME_PLAY_PUBLIC_ORIGIN serves version-pinned & legacy play HTML/JS with cookieless isolation headers
      const isolatedPlayRes = await app.request(
        `https://play-api.open-design.app/motion-api/games/neon-racer/play/v/${artifacts.zipSha}/index.html`,
        { headers: { Host: 'play-api.open-design.app', Origin: 'https://apps.open-design.ai' } },
      );
      assert.equal(isolatedPlayRes.status, 200);
      assert.equal(isolatedPlayRes.headers.get('set-cookie'), null);
      assert.equal(isolatedPlayRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(isolatedPlayRes.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(isolatedPlayRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.equal(isolatedPlayRes.headers.get('origin-agent-cluster'), '?1');
      assert.equal(isolatedPlayRes.headers.get('cache-control'), 'public, max-age=86400, immutable');
      assert.match(await isolatedPlayRes.text(), /Neon Racer/);

      const isolatedPinnedJsRes = await app.request(
        `https://play-api.open-design.app/motion-api/games/neon-racer/play/v/${artifacts.zipSha}/app.js`,
        { headers: { Host: 'play-api.open-design.app' } },
      );
      assert.equal(isolatedPinnedJsRes.status, 200);
      assert.equal(isolatedPinnedJsRes.headers.get('cache-control'), 'public, max-age=86400, immutable');
      assert.match(await isolatedPinnedJsRes.text(), /neon racer ok/);

      // Mismatched artifact pin returns 404 (never silently serves another version under an immutable URL)
      const stalePinRes = await app.request(
        `https://play-api.open-design.app/motion-api/games/neon-racer/play/v/${'9'.repeat(64)}/app.js`,
        { headers: { Host: 'play-api.open-design.app' } },
      );
      assert.equal(stalePinRes.status, 404);

      // Unpinned mutable play URLs must require revalidation
      const isolatedUnpinnedJsRes = await app.request(
        'https://play-api.open-design.app/motion-api/games/neon-racer/play/app.js',
        { headers: { Host: 'play-api.open-design.app' } },
      );
      assert.equal(isolatedUnpinnedJsRes.status, 200);
      assert.equal(isolatedUnpinnedJsRes.headers.get('cache-control'), 'public, max-age=0, must-revalidate');

      // Legacy `/games/:id/*` contract works on the repointed isolated play host (and not on main origin)
      const legacyPlayRes = await app.request(
        'https://play-api.open-design.app/games/neon-racer/index.html',
        { headers: { Host: 'play-api.open-design.app' } },
      );
      assert.equal(legacyPlayRes.status, 200);
      assert.equal(legacyPlayRes.headers.get('origin-agent-cluster'), '?1');
      assert.equal(legacyPlayRes.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
      assert.match(await legacyPlayRes.text(), /Neon Racer/);

      const mainLegacyRes = await app.request(
        'https://apps.open-design.ai/games/neon-racer/index.html',
        { headers: { Host: 'apps.open-design.ai' } },
      );
      assert.doesNotMatch(await mainLegacyRes.text(), /Neon Racer/);

      // 4. Isolated GAME_PLAY_PUBLIC_ORIGIN MUST block non-play API routes and mutations
      const blockedListRes = await app.request('https://play-api.open-design.app/motion-api/games', {
        headers: { Host: 'play-api.open-design.app' },
      });
      assert.equal(blockedListRes.status, 403);
      const blockedPostRes = await app.request('https://play-api.open-design.app/motion-api/games/neon-racer/play/index.html', {
        method: 'POST',
        headers: { Host: 'play-api.open-design.app' },
      });
      assert.equal(blockedPostRes.status, 403);

      // 5. Main origin serves verified pinned & unpinned bundles with proper caching and ETag 304 support
      const pinnedBundleRes = await app.request(
        `https://apps.open-design.ai/motion-api/games/neon-racer/bundles/${artifacts.zipSha}.zip`,
        { headers: { Host: 'apps.open-design.ai' } },
      );
      assert.equal(pinnedBundleRes.status, 200);
      assert.equal(pinnedBundleRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.equal(sha256(Buffer.from(await pinnedBundleRes.arrayBuffer())), artifacts.zipSha);

      const wrongBundlePinRes = await app.request(
        `https://apps.open-design.ai/motion-api/games/neon-racer/bundles/${'8'.repeat(64)}.zip`,
        { headers: { Host: 'apps.open-design.ai' } },
      );
      assert.equal(wrongBundlePinRes.status, 404);

      const bundleRes = await app.request('https://apps.open-design.ai/motion-api/games/neon-racer/bundle.zip', {
        headers: { Host: 'apps.open-design.ai' },
      });
      assert.equal(bundleRes.status, 200);
      assert.equal(bundleRes.headers.get('content-type'), 'application/zip');
      assert.equal(bundleRes.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
      const bundleEtag = bundleRes.headers.get('etag');
      assert.ok(bundleEtag);
      const bundleBytes = Buffer.from(await bundleRes.arrayBuffer());
      assert.equal(sha256(bundleBytes), artifacts.zipSha);

      const notModifiedRes = await app.request('https://apps.open-design.ai/motion-api/games/neon-racer/bundle.zip', {
        headers: { Host: 'apps.open-design.ai', 'If-None-Match': bundleEtag },
      });
      assert.equal(notModifiedRes.status, 304);

      // 6. Paginated single-locale gallery API returns counts, availableTags, nextOffset, and strips unused locales
      const page1Res = await app.request(
        'https://apps.open-design.ai/motion-api/games?category=all&sort=relevance&locale=zh-CN&offset=0&limit=1',
        { headers: { Host: 'apps.open-design.ai' } },
      );
      assert.equal(page1Res.status, 200);
      const page1 = await page1Res.json() as {
        publicationId: string;
        total: number;
        offset: number;
        limit: number;
        nextOffset: number | null;
        counts: Record<string, number>;
        availableTags: string[];
        games: Array<{ id: string; i18n?: Record<string, unknown> }>;
      };
      assert.equal(page1.publicationId, PUBLICATION_ID);
      assert.equal(page1.total, 2);
      assert.equal(page1.offset, 0);
      assert.equal(page1.limit, 1);
      assert.equal(page1.nextOffset, 1);
      assert.equal(page1.games.length, 1);
      assert.equal(page1.counts.all, 2);
      assert.equal(page1.counts['top-earning'], 1);
      assert.equal(page1.counts.portrait, 1);
      assert.equal(page1.counts.racing, 1);
      assert.equal(page1.counts.arcade, 1);
      assert.ok(page1.availableTags.includes('platform-wechat'));
      if (page1.games[0]?.i18n) {
        assert.deepEqual(Object.keys(page1.games[0].i18n), ['zh-CN']);
      }

      const page2Res = await app.request(
        'https://apps.open-design.ai/motion-api/games?category=all&sort=relevance&locale=zh-CN&offset=1&limit=1',
        { headers: { Host: 'apps.open-design.ai' } },
      );
      assert.equal(page2Res.status, 200);
      const page2 = await page2Res.json() as { nextOffset: number | null; games: Array<{ id: string }> };
      assert.equal(page2.games.length, 1);
      assert.notEqual(page2.games[0]?.id, page1.games[0]?.id);
      assert.equal(page2.nextOffset, null);

      const categoryRes = await app.request(
        'https://apps.open-design.ai/motion-api/games?category=racing&locale=en&offset=0&limit=24',
        { headers: { Host: 'apps.open-design.ai' } },
      );
      assert.equal(categoryRes.status, 200);
      const categoryPage = await categoryRes.json() as { total: number; nextOffset: number | null; games: Array<{ id: string; i18n?: Record<string, unknown> }> };
      assert.equal(categoryPage.total, 1);
      assert.equal(categoryPage.nextOffset, null);
      assert.equal(categoryPage.games[0]?.id, 'neon-racer');
      assert.equal(categoryPage.games[0]?.i18n, undefined);

      const invalidLimitRes = await app.request(
        'https://apps.open-design.ai/motion-api/games?category=all&locale=en&offset=0&limit=200',
        { headers: { Host: 'apps.open-design.ai' } },
      );
      assert.equal(invalidLimitRes.status, 400);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('bounds disk cache via LRU eviction within the same publication and sweeps superseded entries without a new publish', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'om-prism-budget-test-'));
    try {
      const artifacts = buildGameArchiveFixture();
      let currentDelivery = buildPrismDeliveryFixture('prod', artifacts, PUBLICATION_ID);
      let nowMs = 1_700_000_000_000;
      const requests: string[] = [];

      const catalog = new PrismGameCatalog('prod', {
        publicOrigin: PUBLIC_ORIGIN,
        internalOrigin: INTERNAL_ORIGIN,
        cacheDir,
        maxCacheBytes: 3_500, // Fits 1 materialized game (~2.2 KB), forcing LRU eviction when a 2nd game is materialized (~4.4 KB).
        retirementGraceMs: 60_000,
        ttlMs: 1_000,
        now: () => nowMs,
        fetchImpl: (input, init) => createMockPrismFetcher(currentDelivery, artifacts, requests)(input, init),
      });

      // 1. Materialize first game at t=0, then second game at t=+10s -> first game evicted by maxCacheBytes.
      await catalog.materializeGame('neon-racer');
      const unpackedRoot = path.join(cacheDir, 'unpacked');
      assert.equal((await readdir(unpackedRoot)).length, 1);

      nowMs += 10_000;
      await catalog.materializeGame('solo-html-game');
      const afterSecond = await readdir(unpackedRoot);
      assert.equal(afterSecond.length, 1);
      assert.ok(afterSecond[0]?.startsWith('solo-html-game-'));

      // 2. Publish a new publication removing solo-html-game while within grace, then advance past grace with NO new publish.
      const nextPubId = '7b2f4d19-2e30-4c9a-9a4a-94cf28c88f10';
      const nextDelivery = buildPrismDeliveryFixture('prod', artifacts, nextPubId);
      nextDelivery.locales.en.games = nextDelivery.locales.en.games.filter((g) => g.id !== 'solo-html-game');
      nextDelivery.locales['zh-CN'].games = nextDelivery.locales['zh-CN'].games.filter((g) => g.id !== 'solo-html-game');
      nextDelivery.locales['pt-br'].games = nextDelivery.locales['pt-br'].games.filter((g) => g.id !== 'solo-html-game');
      currentDelivery = nextDelivery;

      nowMs += 5_000; // Past ttlMs (1s) so refresh runs, but solo-html-game is still younger than retirementGraceMs (60s).
      catalog.getPublication();
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal((await readdir(unpackedRoot)).length, 1);

      // Advance past retirementGraceMs with the SAME publication (next === prev): refresh still sweeps superseded cache.
      nowMs += 70_000;
      catalog.getPublication();
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal((await readdir(unpackedRoot)).length, 0);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('keeps official kit routes returning 200 even when the Prism publication fetcher fails', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'om-prism-kits-test-'));
    try {
      const config = parseConfig({
        NODE_ENV: 'test',
        APP_PUBLIC_ORIGIN: 'https://apps.open-design.ai',
        PREVIEW_PUBLIC_ORIGIN: 'https://preview.open-design.ai',
        GAME_PLAY_PUBLIC_ORIGIN: 'https://play-api.open-design.app',
        PRISM_CONTENT_ENV: 'prod',
        PRISM_PUBLIC_ORIGIN: PUBLIC_ORIGIN,
        PRISM_INTERNAL_ORIGIN: INTERNAL_ORIGIN,
        PRISM_GAME_CATALOG_ENABLED: 'true',
        PRISM_GAME_CACHE_DIR: cacheDir,
        DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
        REDIS_URL: 'redis://127.0.0.1:6379',
        AUTH_MODE: 'dev',
        MODEL_GATEWAY_MODE: 'mock',
      });

      const authStore = new InMemoryAuthStore();
      await authStore.ensureDevTenant({ workspaceId: config.DEV_WORKSPACE_ID, userId: config.DEV_USER_ID });
      const { app } = createApiApp({
        config,
        db: {} as any,
        storage: {
          headObject: async () => null,
          getObject: async () => null,
          putObject: async () => ({ sha256: '0'.repeat(64), sizeBytes: 0, etag: 'e' }),
          presignGet: async () => 'https://storage.example.test/obj',
          presignPut: async () => 'https://storage.example.test/put',
          deleteObject: async () => {},
        } as any,
        queues: {
          enqueueMediaIngest: async () => 'job-1',
          enqueueMediaGenerate: async () => 'job-2',
          enqueueRenderExport: async () => 'job-3',
          renderExport: {},
        } as any,
        eventBus: {
          publish: async () => 0,
          subscribe: async () => async () => {},
          getRenderWorkersHealth: async () => [],
        },
        authStore,
        authCache: new InMemoryAuthCache(),
        mcpSessionStore: new InMemoryMcpSessionStore(),
        disableWelcomeBootstrap: true,
        runtimeRoot: REPO_ROOT,
        prismGameFetcher: async () => {
          throw new Error('Prism upstream unreachable');
        },
      });

      const kitsRes = await app.request('https://apps.open-design.ai/motion-api/games/kits', {
        headers: { Host: 'apps.open-design.ai' },
      });
      assert.equal(kitsRes.status, 200);
      const kitsBody = await kitsRes.json() as { total: number; kits: Array<{ id: string }> };
      assert.equal(kitsBody.total, 4);

      const kitDetailRes = await app.request(
        `https://apps.open-design.ai/motion-api/games/kits/${kitsBody.kits[0]!.id}`,
        { headers: { Host: 'apps.open-design.ai' } },
      );
      assert.equal(kitDetailRes.status, 200);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('protects active read pins during concurrent cache eviction and preserves pinned artifacts across interleaved publication updates', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'om-prism-concurrency-test-'));
    try {
      const oldArtifacts = buildGameArchiveFixture();
      const newIndexHtml = Buffer.from('<!doctype html><html><head><title>Neon Racer V2</title></head><body>V2</body></html>', 'utf8');
      const newZipBytes = deflateZip([
        { name: 'index.html', data: newIndexHtml },
        { name: 'app.js', data: Buffer.from('console.log("v2");', 'utf8') },
      ]);
      const newZipSha = sha256(newZipBytes);

      const oldDelivery = buildPrismDeliveryFixture('prod', oldArtifacts, PUBLICATION_ID);
      const newDelivery = buildPrismDeliveryFixture('prod', {
        ...oldArtifacts,
        zipBytes: newZipBytes,
        zipSha: newZipSha,
      }, '9c1e5b24-1a30-4f88-9b7a-81d0a7f5e102');

      let currentDelivery = oldDelivery;
      let nowMs = 1_700_000_000_000;
      const requests: string[] = [];
      let releaseOldArchiveFetch: (() => void) | null = null;
      const oldArchiveStarted = new Promise<void>((resolve) => {
        releaseOldArchiveFetch = resolve;
      });
      let holdOldArchive = true;
      let gateOldArchive: (() => void) | null = null;
      const oldArchiveGate = new Promise<void>((resolve) => {
        gateOldArchive = resolve;
      });

      const catalog = new PrismGameCatalog('prod', {
        publicOrigin: PUBLIC_ORIGIN,
        internalOrigin: INTERNAL_ORIGIN,
        cacheDir,
        maxCacheBytes: 1, // Forces every inactive entry to be targeted for eviction during cleanup.
        ttlMs: 1_000,
        now: () => nowMs,
        fetchImpl: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url === `${INTERNAL_ORIGIN}/files/${oldArtifacts.zipSha}` && holdOldArchive) {
            holdOldArchive = false;
            releaseOldArchiveFetch?.();
            await oldArchiveGate;
            return new Response(new Uint8Array(oldArtifacts.zipBytes), { status: 200 });
          }
          if (url === `${INTERNAL_ORIGIN}/files/${newZipSha}`) {
            return new Response(new Uint8Array(newZipBytes), { status: 200 });
          }
          return createMockPrismFetcher(currentDelivery, oldArtifacts, requests)(input, init);
        },
      });

      // 1. Prime initial snapshot, then start a pinned play read for oldArtifacts.zipSha.
      await catalog.getSnapshot({ requirePublication: true });
      const pinnedReadPromise = catalog.readPlayFile('neon-racer', `v/${oldArtifacts.zipSha}/index.html`);
      await oldArchiveStarted;

      // Interleave a publication switch to newZipSha while old pinned read is mid-materialization.
      currentDelivery = newDelivery;
      nowMs += 5_000;
      catalog.getPublication();
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal((await catalog.getSnapshot()).byId.get('neon-racer')?.artifact?.sha256, newZipSha);

      // Release the old archive fetch -> pinned read MUST still return old V1 HTML, never V2!
      gateOldArchive!();
      const pinnedResult = await pinnedReadPromise;
      assert.match(pinnedResult.bytes.toString('utf8'), /Neon Racer<\/title>/);
      assert.doesNotMatch(pinnedResult.bytes.toString('utf8'), /Neon Racer V2/);
      assert.equal(pinnedResult.cacheControl, 'public, max-age=86400, immutable');

      // 2. Concurrent cache eviction must NOT break an active read on a materialized entry.
      const v2Mat = await catalog.materializeGame('neon-racer');
      assert.equal(v2Mat.sha256, newZipSha);
      const cleanupPromise = catalog.enforceCacheBudget(await catalog.getSnapshot());
      const concurrentRead = catalog.readPlayFile('neon-racer', `v/${newZipSha}/index.html`);
      const [, readResult] = await Promise.all([cleanupPromise, concurrentRead]);
      assert.match(readResult.bytes.toString('utf8'), /Neon Racer V2/);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('caps single-file bundle enrichment during bulk catalog listing while still resolving detail requests', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'om-prism-cap-test-'));
    try {
      const htmlMap = new Map<string, Buffer>();
      const games = Array.from({ length: 10 }, (_, idx) => {
        const html = Buffer.from(`<!doctype html><html><head><title>HTML Game ${idx}</title></head><body>${idx}</body></html>`, 'utf8');
        const digest = sha256(html);
        htmlMap.set(digest, html);
        return {
          id: `html-game-${idx}`,
          name: `HTML Game ${idx}`,
          summary: `Single-file HTML #${idx}`,
          controls: 'Click',
          genre: 'Arcade',
          genreId: 'arcade',
          style: 'Minimalist',
          orientation: 'landscape',
          playerCount: 1,
          isVisible: true,
          coverImageUrl: COVER_URL,
          url: `${PUBLIC_ORIGIN}/files/${digest}`,
        };
      });

      const version = '0.9.0';
      const prefix = `/resources/${PRISM_GAME_RESOURCE_ID}/channels/default/versions/${version}`;
      const enBody = Buffer.from(JSON.stringify({ pageId: 'templates.game', games }), 'utf8');
      const manifest = {
        manifestVersion: 'v4',
        resourceId: PRISM_GAME_RESOURCE_ID,
        channel: 'default',
        environment: 'prod',
        publicationId: PUBLICATION_ID,
        contentPublicationId: PUBLICATION_ID,
        versionId: 'ver_' + 'b'.repeat(32),
        version,
        generation: 1,
        defaultLocale: 'en',
        mainUrl: `${prefix}/main.json`,
        contents: [{ locale: 'en', contentUrl: `${prefix}/en.json`, byteLength: enBody.byteLength, sha256: sha256(enBody) }],
      };

      let totalHtmlFetches = 0;
      let activeFetches = 0;
      let peakConcurrentFetches = 0;

      const config = parseConfig({
        NODE_ENV: 'test',
        APP_PUBLIC_ORIGIN: 'https://apps.open-design.ai',
        PREVIEW_PUBLIC_ORIGIN: 'https://preview.open-design.ai',
        GAME_PLAY_PUBLIC_ORIGIN: 'https://play-api.open-design.app',
        PRISM_CONTENT_ENV: 'prod',
        PRISM_PUBLIC_ORIGIN: PUBLIC_ORIGIN,
        PRISM_GAME_CATALOG_ENABLED: 'true',
        PRISM_GAME_CACHE_DIR: cacheDir,
        DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
        REDIS_URL: 'redis://127.0.0.1:6379',
        AUTH_MODE: 'dev',
        MODEL_GATEWAY_MODE: 'mock',
      });

      const authStore = new InMemoryAuthStore();
      await authStore.ensureDevTenant({ workspaceId: config.DEV_WORKSPACE_ID, userId: config.DEV_USER_ID });
      const { app } = createApiApp({
        config,
        db: {} as any,
        storage: {
          headObject: async () => null,
          getObject: async () => null,
          putObject: async () => ({ sha256: '0'.repeat(64), sizeBytes: 0, etag: 'e' }),
          presignGet: async () => 'https://storage.example.test/obj',
          presignPut: async () => 'https://storage.example.test/put',
          deleteObject: async () => {},
        } as any,
        queues: {
          enqueueMediaIngest: async () => 'job-1',
          enqueueMediaGenerate: async () => 'job-2',
          enqueueRenderExport: async () => 'job-3',
          renderExport: {},
        } as any,
        eventBus: {
          publish: async () => 0,
          subscribe: async () => async () => {},
          getRenderWorkersHealth: async () => [],
        },
        authStore,
        authCache: new InMemoryAuthCache(),
        mcpSessionStore: new InMemoryMcpSessionStore(),
        disableWelcomeBootstrap: true,
        runtimeRoot: REPO_ROOT,
        prismGameFetcher: async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const parsed = new URL(url);
          if (parsed.pathname.endsWith('/manifest.json')) return Response.json(manifest);
          if (parsed.pathname.endsWith('/main.json')) {
            return Response.json({ ...manifest, mainVersion: 'v2', content: { en: { pageId: 'templates.game', games } } });
          }
          const digest = /^\/files\/([a-f0-9]{64})$/.exec(parsed.pathname)?.[1];
          const body = digest ? htmlMap.get(digest) : undefined;
          if (body) {
            totalHtmlFetches += 1;
            activeFetches += 1;
            peakConcurrentFetches = Math.max(peakConcurrentFetches, activeFetches);
            await new Promise((resolve) => setTimeout(resolve, 10));
            activeFetches -= 1;
            return new Response(new Uint8Array(body), { status: 200 });
          }
          return new Response('not found', { status: 404 });
        },
      });

      const listRes = await app.request('https://apps.open-design.ai/motion-api/games', {
        headers: { Host: 'apps.open-design.ai' },
      });
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json() as { games: Array<{ id: string; bundleSha256: string | null; bundleUrl: string | null }> };
      assert.equal(listBody.games.length, 10);
      assert.ok(totalHtmlFetches <= 4, `Expected <= 4 bounded fetches during listing, got ${totalHtmlFetches}`);
      assert.ok(peakConcurrentFetches <= 2, `Expected <= 2 concurrent fetches during listing, got ${peakConcurrentFetches}`);

      // An un-enriched item from the tail of the list omits bundleUrl (distinct from explicit null)
      // so Studio keeps Remix available and resolves its exact digest on the detail endpoint.
      const unenriched = listBody.games.find((g) => g.bundleSha256 === undefined);
      assert.ok(unenriched);
      assert.equal(unenriched.bundleUrl, undefined);
      const detailRes = await app.request(`https://apps.open-design.ai/motion-api/games/${unenriched.id}`, {
        headers: { Host: 'apps.open-design.ai' },
      });
      assert.equal(detailRes.status, 200);
      const detail = await detailRes.json() as { game: { bundleSha256: string | null; bundleUrl: string | null } };
      assert.equal(typeof detail.game.bundleSha256, 'string');
      assert.ok(detail.game.bundleUrl?.includes(`/bundles/${detail.game.bundleSha256}.zip`));
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('serves already-cached warm games immediately even when all cold-download slots are occupied', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'om-prism-warm-slot-test-'));
    try {
      const warmArtifacts = buildGameArchiveFixture();
      const coldGames = Array.from({ length: 4 }, (_, idx) => {
        const html = Buffer.from(`<!doctype html><html><head><title>Cold ${idx}</title></head><body>${idx}</body></html>`, 'utf8');
        return { id: `cold-game-${idx}`, html, sha: sha256(html) };
      });
      const games = [
        {
          id: 'warm-racer',
          name: 'Warm Racer',
          summary: 'Already cached.',
          controls: 'Tap',
          genre: 'Racing',
          genreId: 'racing',
          style: 'Minimalist',
          orientation: 'landscape',
          playerCount: 1,
          isVisible: true,
          coverImageUrl: COVER_URL,
          source: `${INTERNAL_ORIGIN}/files/${warmArtifacts.zipSha}`,
        },
        ...coldGames.map((g) => ({
          id: g.id,
          name: g.id,
          summary: 'Cold slow download.',
          controls: 'Click',
          genre: 'Arcade',
          genreId: 'arcade',
          style: 'Minimalist',
          orientation: 'landscape',
          playerCount: 1,
          isVisible: true,
          coverImageUrl: COVER_URL,
          url: `${PUBLIC_ORIGIN}/files/${g.sha}`,
        })),
      ];
      const version = '0.9.1';
      const prefix = `/resources/${PRISM_GAME_RESOURCE_ID}/channels/default/versions/${version}`;
      const enBody = Buffer.from(JSON.stringify({ pageId: 'templates.game', games }), 'utf8');
      const manifest = {
        manifestVersion: 'v4',
        resourceId: PRISM_GAME_RESOURCE_ID,
        channel: 'default',
        environment: 'prod',
        publicationId: PUBLICATION_ID,
        contentPublicationId: PUBLICATION_ID,
        versionId: 'ver_' + 'c'.repeat(32),
        version,
        generation: 1,
        defaultLocale: 'en',
        mainUrl: `${prefix}/main.json`,
        contents: [{ locale: 'en', contentUrl: `${prefix}/en.json`, byteLength: enBody.byteLength, sha256: sha256(enBody) }],
      };

      let startedCold = 0;
      let notifyAllColdStarted: (() => void) | null = null;
      const allColdStarted = new Promise<void>((resolve) => { notifyAllColdStarted = resolve; });
      let releaseColdDownloads: (() => void) | null = null;
      const coldGate = new Promise<void>((resolve) => { releaseColdDownloads = resolve; });

      const catalog = new PrismGameCatalog('prod', {
        publicOrigin: PUBLIC_ORIGIN,
        internalOrigin: INTERNAL_ORIGIN,
        cacheDir,
        fetchImpl: async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const parsed = new URL(url);
          if (parsed.pathname.endsWith('/manifest.json')) return Response.json(manifest);
          if (parsed.pathname.endsWith('/main.json')) {
            return Response.json({ ...manifest, mainVersion: 'v2', content: { en: { pageId: 'templates.game', games } } });
          }
          if (url === `${INTERNAL_ORIGIN}/files/${warmArtifacts.zipSha}`) {
            return new Response(new Uint8Array(warmArtifacts.zipBytes), { status: 200 });
          }
          const cold = coldGames.find((g) => url === `${PUBLIC_ORIGIN}/files/${g.sha}`);
          if (cold) {
            startedCold += 1;
            if (startedCold === coldGames.length) notifyAllColdStarted?.();
            await coldGate;
            return new Response(new Uint8Array(cold.html), { status: 200 });
          }
          return new Response('not found', { status: 404 });
        },
      });

      // Prime warm-racer on disk first.
      await catalog.materializeGame('warm-racer');

      // Occupy all 4 cold-download slots with held downloads.
      const coldPromises = coldGames.map((g) => catalog.materializeGame(g.id));
      await allColdStarted;

      // Reading warm-racer's cached app.js MUST complete immediately without waiting on coldGate!
      const warmRead = await Promise.race([
        catalog.readPlayFile('warm-racer', `v/${warmArtifacts.zipSha}/app.js`),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Warm cache read stalled behind cold slots')), 500)),
      ]);
      assert.match(warmRead.bytes.toString('utf8'), /neon racer ok/);

      releaseColdDownloads!();
      await Promise.all(coldPromises);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });
});

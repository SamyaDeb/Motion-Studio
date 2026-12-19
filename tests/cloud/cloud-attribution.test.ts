import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test, { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ATTRIBUTION_KEYS,
  maxAttributionLength,
  parseOdAttrCookieValue,
  resolveEffectiveAttributionSource,
  sanitizeAttributionValue,
  sanitizeBrowserAttribution,
  sanitizeReferringDomain,
} from '../../tracking/attribution.ts';
import { createCloudTracking } from '../../src/cloud-tracking.ts';
import { OidcService } from '../../src/auth/oidc.ts';
import { createApiApp, type ApiEventBusPort, type ApiQueuesPort } from '../../src/entrypoints/api.ts';
import type { AuthKeyValueCache, AuthStore } from '../../src/auth/store.ts';
import type { StoragePort } from '../../src/contracts/storage.ts';
import type { Database } from '../../src/db/client.ts';
import { parseConfig } from '../../src/infra/config.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

const VALID_TOKEN = 'phc_testToken1234567890';
const TEST_RUN_UUID = '44444444-4444-4444-8444-444444444444';
const BASE_ENV: NodeJS.ProcessEnv = {
  OPENMOTION_TRACKING_ENABLED: '1',
  OPENMOTION_POSTHOG_TOKEN: VALID_TOKEN,
  OPENMOTION_POSTHOG_HOST: 'https://us.i.posthog.com',
  OPENMOTION_TRACKING_ENV: 'test',
  OPENMOTION_TRACKING_TEST_RUN_ID: TEST_RUN_UUID,
};

function makePageViewPacket() {
  return {
    event: 'page_view',
    event_id: crypto.randomUUID(),
    occurred_at: new Date().toISOString(),
    entrypoint: 'studio',
    device_timezone: 'Asia/Shanghai',
    utc_offset_minutes: 480,
    properties: {
      page_name: 'explore',
      medium: 'all',
      nav_layout: 'top',
      embedded: false,
      has_project: false,
      view_id: crypto.randomUUID(),
    },
  };
}

function createMemoryCache(): AuthKeyValueCache {
  const map = new Map<string, string>();
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async set(key, value) {
      map.set(key, value);
    },
    async del(key) {
      map.delete(key);
    },
  };
}

function createTestOidcService() {
  return new OidcService(
    {
      issuer: 'https://open-design.ai',
      clientId: 'openmotion-cloud',
      clientSecret: 'test-secret',
      callbackUrl: 'https://apps.open-design.ai/auth/callback',
      scopes: 'openid profile email',
      claimSub: 'sub',
      claimEmail: 'email',
      claimName: 'name',
      discovery: {
        issuer: 'https://open-design.ai',
        authorization_endpoint: 'https://open-design.ai/api/auth/oauth2/authorize',
        token_endpoint: 'https://open-design.ai/api/auth/oauth2/token',
      },
    },
    createMemoryCache(),
  );
}

describe('cloud-web 21-param attribution contract (od-site-attribution)', () => {
  it('enforces exact 512 / 256 / 150 tiered length caps and rejects oversized or control-char inputs', () => {
    assert.equal(ATTRIBUTION_KEYS.length, 21);
    assert.equal(maxAttributionLength('gclid'), 512);
    assert.equal(maxAttributionLength('gbraid'), 512);
    assert.equal(maxAttributionLength('wbraid'), 512);
    assert.equal(maxAttributionLength('_gl'), 512);
    assert.equal(maxAttributionLength('twclid'), 256);
    assert.equal(maxAttributionLength('fbclid'), 256);
    assert.equal(maxAttributionLength('ttclid'), 256);
    assert.equal(maxAttributionLength('msclkid'), 256);
    assert.equal(maxAttributionLength('dclid'), 256);
    assert.equal(maxAttributionLength('li_fat_id'), 256);
    assert.equal(maxAttributionLength('utm_source'), 150);
    assert.equal(maxAttributionLength('utm_id'), 150);
    assert.equal(maxAttributionLength('gad_campaignid'), 150);
    assert.equal(maxAttributionLength('gads_keyword'), 150);

    const gclid512 = `g_${'A'.repeat(510)}`;
    const twclid256 = `t_${'B'.repeat(254)}`;
    const utmId150 = `u_${'C'.repeat(148)}`;
    assert.equal(sanitizeAttributionValue('gclid', gclid512), gclid512);
    assert.equal(sanitizeAttributionValue('gclid', `${gclid512}X`), undefined);
    assert.equal(sanitizeAttributionValue('twclid', twclid256), twclid256);
    assert.equal(sanitizeAttributionValue('twclid', `${twclid256}X`), undefined);
    assert.equal(sanitizeAttributionValue('utm_id', utmId150), utmId150);
    assert.equal(sanitizeAttributionValue('utm_id', `${utmId150}X`), undefined);
    assert.equal(sanitizeAttributionValue('utm_source', 'good\nvalue'), undefined);
    assert.equal(sanitizeReferringDomain('https://www.google.com/search?q=ai', 'apps.open-design.ai'), 'www.google.com');
    assert.equal(sanitizeReferringDomain('https://apps.open-design.ai/explore', 'apps.open-design.ai'), undefined);
  });

  it('parses od_attr compact cookie and resolves ad / referrer / fallback sources accurately', () => {
    const cookieVal = encodeURIComponent(
      JSON.stringify({
        s: 'x_kol',
        m: 'creator',
        c: 'launch',
        lp: '/explore',
        ref: 't.co',
        gclid: `g_${'Z'.repeat(400)}`,
      }),
    );
    const parsed = parseOdAttrCookieValue(cookieVal, 'apps.open-design.ai');
    assert.equal(parsed.utm_source, 'x_kol');
    assert.equal(parsed.utm_medium, 'creator');
    assert.equal(parsed.utm_campaign, 'launch');
    assert.equal(parsed.landing_path, '/explore');
    assert.equal(parsed.referring_domain, 't.co');
    assert.equal(parsed.gclid?.length, 402);

    assert.deepEqual(
      resolveEffectiveAttributionSource({ referring_domain: 'www.google.com' }),
      { utmSource: 'www.google.com', utmMedium: 'referrer' },
    );
    assert.deepEqual(
      resolveEffectiveAttributionSource({ gclid: 'g_123' }),
      { utmSource: 'google_ads', utmMedium: 'cpc' },
    );
    assert.deepEqual(
      resolveEffectiveAttributionSource({ twclid: 't_123' }),
      { utmSource: 'x_ads', utmMedium: 'cpc' },
    );
    assert.deepEqual(
      resolveEffectiveAttributionSource(undefined, 'openmotion_web'),
      { utmSource: 'openmotion_web' },
    );
  });

  it('acceptBrowserBatch preserves real UTM, 512-char gclid, 256-char twclid, referrer, and landing_path on PostHog page_view', async () => {
    const sent: Array<{ event: string; properties: Record<string, unknown> }> = [];
    const posthogFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        batch?: Array<{ event: string; properties: Record<string, unknown> }>;
      };
      sent.push(...(body.batch ?? []));
      return new Response(JSON.stringify({ status: 1 }), { status: 200 });
    };
    const tracker = createCloudTracking('1.0.0', BASE_ENV, { posthogFetch });
    const longGclid = `g_${'A'.repeat(510)}`;
    const longTwclid = `t_${'B'.repeat(254)}`;

    const accepted = tracker.acceptBrowserBatch(
      {
        events: [makePageViewPacket()],
        device_id: 'dev-browser-12345678',
        attribution: {
          utm_source: 'youtube_kol',
          utm_medium: 'creator',
          utm_campaign: 'apps_launch',
          utm_id: 'camp_42',
          gad_campaignid: '987654321',
          gclid: longGclid,
          twclid: longTwclid,
          referring_domain: 'www.youtube.com',
          landing_path: '/explore',
        },
      },
      {
        siteHost: 'apps.open-design.ai',
      },
    );
    assert.equal(accepted, 1);
    await tracker.shutdown();

    assert.equal(sent.length, 1);
    const props = sent[0]!.properties;
    assert.equal(props.utm_source, 'youtube_kol');
    assert.equal(props.od_utm_source, 'youtube_kol');
    assert.equal(props.utm_medium, 'creator');
    assert.equal(props.utm_campaign, 'apps_launch');
    assert.equal(props.utm_id, 'camp_42');
    assert.equal(props.gad_campaignid, '987654321');
    assert.equal(props.gclid, longGclid);
    assert.equal(props.twclid, longTwclid);
    assert.equal(props.referring_domain, 'www.youtube.com');
    assert.equal(props.$referring_domain, 'www.youtube.com');
    assert.equal(props.landing_path, '/explore');
    assert.equal(props.site_host, 'apps.open-design.ai');
  });

  it('acceptBrowserBatch attributes organic referrer visits to referring_domain instead of overwriting to openmotion_web', async () => {
    const sent: Array<{ event: string; properties: Record<string, unknown> }> = [];
    const posthogFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        batch?: Array<{ event: string; properties: Record<string, unknown> }>;
      };
      sent.push(...(body.batch ?? []));
      return new Response(JSON.stringify({ status: 1 }), { status: 200 });
    };
    const tracker = createCloudTracking('1.0.0', BASE_ENV, { posthogFetch });

    tracker.acceptBrowserBatch(
      {
        events: [makePageViewPacket()],
        device_id: 'dev-browser-87654321',
        attribution: {
          referring_domain: 'www.google.com',
          landing_path: '/studio/game',
        },
      },
      { siteHost: 'apps.open-design.ai' },
    );
    await tracker.shutdown();

    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.properties.utm_source, 'www.google.com');
    assert.equal(sent[0]!.properties.utm_medium, 'referrer');
    assert.equal(sent[0]!.properties.$referring_domain, 'www.google.com');
    assert.equal(sent[0]!.properties.landing_path, '/studio/game');
  });

  it('GET /auth/login forwards 21-param attribution (incl. 512-char gclid & od_attr cookie) to OIDC authorizationUrl', async () => {
    const config = parseConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'oidc',
      OIDC_ISSUER: 'https://open-design.ai',
      OIDC_CLIENT_ID: 'openmotion-cloud',
      MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:5432/test',
      REDIS_URL: 'redis://127.0.0.1:6379',
      PUBLIC_BASE_URL: 'https://apps.open-design.ai',
      SESSION_SECRET: '0'.repeat(32),
    });
    const { app } = createApiApp({
      config,
      db: {} as unknown as Database,
      storage: {} as unknown as StoragePort,
      queues: {} as unknown as ApiQueuesPort,
      eventBus: {} as unknown as ApiEventBusPort,
      authStore: {} as unknown as AuthStore,
      oidc: createTestOidcService(),
    });

    const longGclid = `g_${'A'.repeat(510)}`;
    const longTwclid = `t_${'B'.repeat(254)}`;
    const res = await app.request(
      `https://apps.open-design.ai/auth/login?returnTo=%2Fexplore&utm_source=x_kol&utm_medium=creator&utm_campaign=launch&utm_id=cid_9&gad_campaignid=777&gclid=${longGclid}&twclid=${longTwclid}`,
    );
    assert.equal(res.status, 302);
    const loc = new URL(res.headers.get('location') ?? '');
    assert.equal(loc.searchParams.get('utm_source'), 'x_kol');
    assert.equal(loc.searchParams.get('utm_medium'), 'creator');
    assert.equal(loc.searchParams.get('utm_campaign'), 'launch');
    assert.equal(loc.searchParams.get('utm_id'), 'cid_9');
    assert.equal(loc.searchParams.get('gad_campaignid'), '777');
    assert.equal(loc.searchParams.get('gclid'), longGclid);
    assert.equal(loc.searchParams.get('twclid'), longTwclid);

    // Organic login with no URL params or cookie injects openmotion_web fallback
    const organicRes = await app.request('https://apps.open-design.ai/auth/login?returnTo=%2Fexplore');
    assert.equal(organicRes.status, 302);
    const organicLoc = new URL(organicRes.headers.get('location') ?? '');
    assert.equal(organicLoc.searchParams.get('utm_source'), 'openmotion_web');
    assert.equal(organicLoc.searchParams.get('utm_medium'), 'satellite');

    // Cookie-backed login (e.g. server redirect without query params) recovers od_attr cookie
    const cookieVal = encodeURIComponent(JSON.stringify({ s: 'producthunt', m: 'launch', gclid: longGclid }));
    const cookieRes = await app.request('https://apps.open-design.ai/auth/login?returnTo=%2Fexplore', {
      headers: { cookie: `od_attr=${cookieVal}` },
    });
    assert.equal(cookieRes.status, 302);
    const cookieLoc = new URL(cookieRes.headers.get('location') ?? '');
    assert.equal(cookieLoc.searchParams.get('utm_source'), 'producthunt');
    assert.equal(cookieLoc.searchParams.get('utm_medium'), 'launch');
    assert.equal(cookieLoc.searchParams.get('gclid'), longGclid);

    // Silent prompt=none must NOT inject fallback utm_source
    const silentRes = await app.request('https://apps.open-design.ai/auth/login?returnTo=%2Fexplore&prompt=none');
    assert.equal(silentRes.status, 302);
    const silentLoc = new URL(silentRes.headers.get('location') ?? '');
    assert.equal(silentLoc.searchParams.get('utm_source'), null);
  });

  it('POST /motion-api/tracking only honors x-forwarded-host when TRUST_PROXY_HOPS > 0', async () => {
    const captureHost = async (trustProxyHops: number) => {
      const sent: Array<{ event: string; properties: Record<string, unknown> }> = [];
      const posthogFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          batch?: Array<{ event: string; properties: Record<string, unknown> }>;
        };
        sent.push(...(body.batch ?? []));
        return new Response(JSON.stringify({ status: 1 }), { status: 200 });
      };
      const config = parseConfig({
        NODE_ENV: 'test',
        AUTH_MODE: 'dev',
        MODEL_GATEWAY_MODE: 'mock',
        DATABASE_URL: 'postgres://test:test@127.0.0.1:5432/test',
        REDIS_URL: 'redis://127.0.0.1:6379',
        APP_PUBLIC_ORIGIN: 'https://apps.open-design.ai',
        TRUST_PROXY_HOPS: String(trustProxyHops),
      });
      const { app, cloudTracking } = createApiApp({
        config,
        db: {} as unknown as Database,
        storage: {} as unknown as StoragePort,
        queues: {} as unknown as ApiQueuesPort,
        eventBus: {} as unknown as ApiEventBusPort,
        trackingEnv: BASE_ENV,
        trackingOptions: { posthogFetch },
        disableWelcomeBootstrap: true,
      });
      const res = await app.request('https://apps.open-design.ai/motion-api/tracking', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: 'apps.open-design.ai',
          'x-forwarded-host': 'evil.attacker.example',
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({
          device_id: 'dev-proxy-test-1234',
          attribution: { referring_domain: 'apps.open-design.ai', landing_path: '/explore' },
          events: [makePageViewPacket()],
        }),
      });
      assert.equal(res.status, 202);
      await cloudTracking.shutdown();
      return sent[0]!.properties;
    };

    const untrustedProps = await captureHost(0);
    assert.equal(untrustedProps.site_host, 'apps.open-design.ai');
    // Self-referral must still be dropped because spoofed x-forwarded-host did not override ownHostname
    assert.equal(untrustedProps.$referring_domain, undefined);

    const trustedProps = await captureHost(1);
    assert.equal(trustedProps.site_host, 'evil.attacker.example');
  });

  it('accepts tracking from each configured HTTPS browser origin after ingress terminates TLS', async () => {
    const primary = 'https://motion.example.test';
    const additional = 'https://test.example.test';
    const sent: Array<Record<string, unknown>> = [];
    const config = parseConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'oidc',
      MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://localhost/test',
      REDIS_URL: 'redis://localhost',
      APP_PUBLIC_ORIGIN: primary,
      OIDC_ISSUER: 'https://identity.example.test',
      OIDC_CLIENT_ID: 'test-primary',
      SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      OIDC_TRUSTED_HOSTS: JSON.stringify([{
        origin: additional,
        clientId: 'test-secondary',
        callbackUrl: `${additional}/auth/callback`,
        postLogoutRedirectUri: `${additional}/`,
        cookieDomain: null,
      }]),
    });
    const { app, cloudTracking } = createApiApp({
      config,
      db: {} as Database,
      storage: {} as StoragePort,
      queues: {} as ApiQueuesPort,
      eventBus: {} as ApiEventBusPort,
      trackingEnv: BASE_ENV,
      trackingOptions: {
        posthogFetch: async (_input, init) => {
          const body = JSON.parse(String(init?.body));
          sent.push(...body.batch.map((event: { properties: Record<string, unknown> }) => event.properties));
          return Response.json({ status: 1 });
        },
      },
      disableWelcomeBootstrap: true,
    });
    const post = (host: string, origin: string) => app.request('http://motion-api.internal/motion-api/tracking', {
      method: 'POST',
      headers: {
        host,
        origin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ device_id: 'dev-mapped-host-test', events: [makePageViewPacket()] }),
    });
    try {
      assert.equal((await post(new URL(primary).host, primary)).status, 202);
      assert.equal((await post(new URL(additional).host, additional)).status, 202);
      assert.equal((await post(new URL(additional).host, primary)).status, 403);
      assert.equal((await post('unlisted.example.test', 'https://unlisted.example.test')).status, 403);
    } finally {
      await cloudTracking.shutdown();
    }
    assert.deepEqual(sent.map(item => item.site_host), [new URL(primary).host, new URL(additional).host]);
  });

  it('studio/index.html pre-hydration bootstrap snapshots raw landing URL/referrer with DNT guard', async () => {
    const html = await readFile(path.join(ROOT, 'studio/index.html'), 'utf8');
    assert.match(html, /navigator\.doNotTrack === "1"/);
    assert.match(html, /__OM_INITIAL_LANDING__/);
    assert.match(html, /location\.search/);
    assert.match(html, /document\.referrer/);
  });

  it('sanitizeBrowserAttribution drops non-allowlisted keys and preserves clean attribution', () => {
    const clean = sanitizeBrowserAttribution(
      {
        utm_source: 'google',
        evil_key: 'drop_me',
        gclid: `g_${'X'.repeat(520)}`, // > 512 -> rejected
        twclid: `t_${'Y'.repeat(254)}`, // 256 -> kept
        referring_domain: 'https://t.co/abc',
        landing_path: '/explore?secret=123',
      },
      'apps.open-design.ai',
    );
    assert.deepEqual(clean, {
      utm_source: 'google',
      twclid: `t_${'Y'.repeat(254)}`,
      referring_domain: 't.co',
      landing_path: '/explore',
    });
  });
});

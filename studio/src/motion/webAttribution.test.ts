// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  OD_ATTR_COOKIE_NAME,
  WEB_ATTRIBUTION_PERSIST_KEY,
  WEB_ATTRIBUTION_SESSION_KEY,
  appendWebAttributionParams,
  captureWebAttributionFromWindow,
  getWebAttribution,
  resetWebAttributionForTests,
} from './webAttribution';
import { buildLoginUrl } from './AccountSettings';

function clearOdAttrCookie() {
  document.cookie = `${OD_ATTR_COOKIE_NAME}=; Path=/; Max-Age=0`;
}

describe('webAttribution (apps.open-design.ai 21-param first-touch capture)', () => {
  beforeEach(() => {
    resetWebAttributionForTests();
    clearOdAttrCookie();
    window.history.replaceState({}, '', '/explore');
  });

  it('captures 512-char gclid, 256-char twclid, utm_id, gad_campaignid, and persists across SPA route transitions', () => {
    const longGclid = `g_${'A'.repeat(510)}`;
    const longTwclid = `t_${'B'.repeat(254)}`;
    window.history.replaceState(
      {},
      '',
      `/explore?utm_source=youtube_kol&utm_medium=creator&utm_campaign=launch&utm_id=camp_1&gad_campaignid=999&gclid=${longGclid}&twclid=${longTwclid}`,
    );

    const captured = captureWebAttributionFromWindow();
    expect(captured.utm_source).toBe('youtube_kol');
    expect(captured.utm_medium).toBe('creator');
    expect(captured.utm_campaign).toBe('launch');
    expect(captured.utm_id).toBe('camp_1');
    expect(captured.gad_campaignid).toBe('999');
    expect(captured.gclid).toBe(longGclid);
    expect(captured.twclid).toBe(longTwclid);
    expect(captured.landing_path).toBe('/explore');
    expect(window.sessionStorage.getItem(WEB_ATTRIBUTION_SESSION_KEY)).toContain(longGclid);
    expect(window.localStorage.getItem(WEB_ATTRIBUTION_PERSIST_KEY)).toContain(longTwclid);
    expect(document.cookie).toContain(`${OD_ATTR_COOKIE_NAME}=`);

    // Simulate SPA navigation to a clean URL with no query params: persisted attribution must survive.
    window.history.replaceState({}, '', '/studio/game');
    const afterNav = getWebAttribution();
    expect(afterNav?.utm_source).toBe('youtube_kol');
    expect(afterNav?.gclid).toBe(longGclid);
    expect(afterNav?.twclid).toBe(longTwclid);
    expect(afterNav?.landing_path).toBe('/explore');

    // buildLoginUrl forwards all persisted params onto /auth/login
    const loginHref = buildLoginUrl('/studio/game');
    const loginUrl = new URL(loginHref, 'https://apps.open-design.ai');
    expect(loginUrl.pathname).toBe('/auth/login');
    expect(loginUrl.searchParams.get('utm_source')).toBe('youtube_kol');
    expect(loginUrl.searchParams.get('utm_id')).toBe('camp_1');
    expect(loginUrl.searchParams.get('gclid')).toBe(longGclid);
    expect(loginUrl.searchParams.get('twclid')).toBe(longTwclid);
  });

  it('rejects oversized click IDs and control characters without corrupting valid params', () => {
    const tooLongGclid = `g_${'X'.repeat(515)}`;
    const params = new URLSearchParams();
    window.history.replaceState({}, '', `/explore?utm_source=google&gclid=${tooLongGclid}`);
    const attr = captureWebAttributionFromWindow();
    expect(attr.utm_source).toBe('google');
    expect(attr.gclid).toBeUndefined();

    appendWebAttributionParams(params, { attribution: attr });
    expect(params.get('utm_source')).toBe('google');
    expect(params.get('gclid')).toBeNull();
  });

  it('respects existing first-touch od_attr cookie set by open-design.ai without overwriting it', () => {
    const firstTouch = encodeURIComponent(JSON.stringify({ s: 'od_landing', m: 'hero', ref: 'www.google.com', lp: '/motion' }));
    document.cookie = `${OD_ATTR_COOKIE_NAME}=${firstTouch}; Path=/`;

    const attr = captureWebAttributionFromWindow('');
    expect(attr.utm_source).toBe('od_landing');
    expect(attr.utm_medium).toBe('hero');
    expect(attr.referring_domain).toBe('www.google.com');
    expect(attr.landing_path).toBe('/motion');
  });

  it('consumes pre-hydration __OM_INITIAL_LANDING__ snapshot after SPA URL mutation', () => {
    window.__OM_INITIAL_LANDING__ = {
      search: '?utm_source=x_kol&utm_campaign=launch&gclid=gclid_pre_hydration',
      pathname: '/explore',
      referrer: 'https://t.co/abc',
    };
    // Simulate SPA clearing query params before tracking initializes
    window.history.replaceState({}, '', '/studio/game');

    const attr = captureWebAttributionFromWindow();
    expect(attr.utm_source).toBe('x_kol');
    expect(attr.utm_campaign).toBe('launch');
    expect(attr.gclid).toBe('gclid_pre_hydration');
    expect(attr.referring_domain).toBe('t.co');
    expect(attr.landing_path).toBe('/explore');
    expect(window.__OM_INITIAL_LANDING__).toBeUndefined();
  });

  it('preserves pre-hydration landing_path for referrer-only visits when SPA mutates pathname before capture', () => {
    window.__OM_INITIAL_LANDING__ = {
      search: '',
      pathname: '/templates/cinematic-intro',
      referrer: 'https://www.google.com/search?q=open+design',
    };
    // Simulate SPA redirecting to /explore before tracking initializes
    window.history.replaceState({}, '', '/explore');

    const attr = captureWebAttributionFromWindow();
    expect(attr.referring_domain).toBe('www.google.com');
    expect(attr.landing_path).toBe('/templates/cinematic-intro');
    expect(window.__OM_INITIAL_LANDING__).toBeUndefined();
  });

  it('preserves the original 30-day expiresAt without extending it on repeated reads', () => {
    const originalExpiresAt = Date.now() + 5 * 24 * 60 * 60 * 1000;
    window.localStorage.setItem(
      WEB_ATTRIBUTION_PERSIST_KEY,
      JSON.stringify({
        expiresAt: originalExpiresAt,
        data: { utm_source: 'google', gclid: 'g_first_touch', landing_path: '/explore' },
      }),
    );

    const firstRead = getWebAttribution();
    expect(firstRead?.utm_source).toBe('google');
    const secondRead = getWebAttribution();
    expect(secondRead?.gclid).toBe('g_first_touch');

    const stored = JSON.parse(window.localStorage.getItem(WEB_ATTRIBUTION_PERSIST_KEY) || '{}') as {
      expiresAt?: number;
    };
    expect(stored.expiresAt).toBe(originalExpiresAt);
  });

  it('respects Do Not Track: writes no attribution storage/cookies and omits attribution on buildLoginUrl', () => {
    const originalDnt = Object.getOwnPropertyDescriptor(navigator, 'doNotTrack');
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    try {
      window.history.replaceState({}, '', '/explore?utm_source=x_kol&gclid=should_not_persist');
      expect(captureWebAttributionFromWindow()).toEqual({});
      expect(getWebAttribution()).toBeUndefined();
      expect(window.sessionStorage.getItem(WEB_ATTRIBUTION_SESSION_KEY)).toBeNull();
      expect(window.localStorage.getItem(WEB_ATTRIBUTION_PERSIST_KEY)).toBeNull();
      expect(document.cookie).not.toContain(`${OD_ATTR_COOKIE_NAME}=`);

      const loginUrl = new URL(buildLoginUrl('/explore'), 'https://apps.open-design.ai');
      expect(loginUrl.searchParams.get('utm_source')).toBeNull();
      expect(loginUrl.searchParams.get('gclid')).toBeNull();
    } finally {
      if (originalDnt) {
        Object.defineProperty(navigator, 'doNotTrack', originalDnt);
      } else {
        Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
      }
    }
  });
});

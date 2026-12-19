// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validPending, validProperties } from '../../../tracking/core.ts';
import { studioEvents } from '../../../tracking/events.ts';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { I18nProvider } from '../i18n/I18n';
import {
  collectOneTapAttribution,
  GOOGLE_GIS_LOAD_TIMEOUT_MS,
  GOOGLE_GIS_SCRIPT_URL,
  MOTION_ONETAP_DELAY_MS,
  MotionGoogleOneTap,
  ONETAP_ANCHOR_ID,
  ONETAP_ATTRIBUTION_STORAGE_ENTRY,
  ONETAP_SUPPRESSED_ONCE_KEY,
  ONETAP_SYNC_STORAGE_KEY,
  persistOneTapLandingAttribution,
  resetOneTapStateForTests,
  retryMotionOneTap,
  suppressOneTapAfterConfirmedLogout,
  type GoogleAccountsIdInitializeConfig,
  type GooglePromptMomentNotification,
} from './googleOneTap';
import { WorkspaceGoogleOneTap } from './WorkspaceFrame';
import { ApplicationAccountMenu } from './ApplicationChrome';
import { resetAccountSummaryCacheForTest } from './AccountSettings';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { OD_SILENT_SIGNIN_OPT_OUT_KEY, OD_SILENT_SIGNIN_TIMEOUT_MS, resetOdSilentSignInForTest } from './odSilentSignIn';

const tracked: Array<{ event: string; properties: Record<string, unknown> }> = [];
const syncedIdentities = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('./trackingIdentity', async importOriginal => {
  const actual = await importOriginal<typeof import('./trackingIdentity')>();
  return {
    ...actual,
    syncMotionTrackingIdentity: vi.fn((identity: Record<string, unknown>) => {
      syncedIdentities.push(identity);
    }),
  };
});
vi.mock('./tracking', async importOriginal => {
  const actual = await importOriginal<typeof import('./tracking')>();
  return {
    ...actual,
    trackMotion: vi.fn(async (event: string, properties: Record<string, unknown>) => {
      tracked.push({ event, properties });
      return 'queued';
    }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
}

beforeEach(() => {
  vi.useFakeTimers();
  tracked.length = 0;
  resetOneTapStateForTests();
  resetOdSilentSignInForTest();
  resetAccountSummaryCacheForTest();
  syncedIdentities.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  document.cookie = 'od_attr=; max-age=0; path=/';
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  delete window.google;
  delete window.__OPENMOTION_HOST__;
  setViewportWidth(1280);
  history.replaceState(null, '', '/templates?ref=INVITE1&utm_source=twitter&utm_campaign=opengame');
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  resetOneTapStateForTests();
  resetOdSilentSignInForTest();
  setCachedCloudDisklessMode(null);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.google;
  delete window.__OPENMOTION_HOST__;
});

function mountOneTap(props: Partial<Parameters<typeof MotionGoogleOneTap>[0]> = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const fullProps: Parameters<typeof MotionGoogleOneTap>[0] = {
    account: { state: 'signed-out', consoleUrl: 'https://open-design.ai/cloud', authMode: 'oidc' },
    accountError: false,
    allowAutomaticPrompt: true,
    bfBannerVisible: false,
    refreshAccount: vi.fn(async () => {}),
    pageAgeMs: () => 0,
    ...props,
  };
  act(() => {
    root!.render(<MotionGoogleOneTap {...fullProps} />);
  });
  return { container, props: fullProps };
}

function landSilentFrame(href: string) {
  const frame = document.querySelector<HTMLIFrameElement>('iframe[title="OpenDesign session sync"]')!;
  frame.contentWindow!.history.replaceState(null, '', href);
  frame.dispatchEvent(new Event('load'));
}

it.each([
  ['/studios/game', 'slow callback'],
  ['/studios/game', 'delayed session'],
  ['/studios/game', 'login_required'],
  ['/studios/game', 'unknown'],
  ['/', 'fast callback'],
  ['/', 'login_required'],
] as const)('handles %s with %s in the shared account menu and One Tap', async (path, scenario) => {
  history.replaceState(null, '', path);
  setCachedCloudDisklessMode(true);
  let sessionAvailable = false;
  const fetchSpy = vi.fn(async (url: string) => {
    if (url === '/motion-api/account/summary') {
      return sessionAvailable
        ? Response.json({ authenticated: true, user: { id: 'u1', displayName: 'Synced User' } })
        : Response.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (url === '/auth/one-tap/challenge') {
      return Response.json({
        challengeId: 'otc_fixture',
        nonce: 'nonce_fixture',
        clientId: 'gid-fixture',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchSpy);
  const prompt = vi.fn();
  window.google = { accounts: { id: { initialize: vi.fn(), prompt } } };

  const shell = document.createElement('div');
  document.body.append(shell);
  root = createRoot(shell);
  await act(async () => {
    root!.render(
      <I18nProvider initialLocale="en">
        <ApplicationAccountMenu settings={null} openSettings={() => {}} />
        <WorkspaceGoogleOneTap bfBannerVisible={false} hostChrome={false} showToast={vi.fn()} dismissToast={vi.fn()} />
      </I18nProvider>,
    );
  });
  expect(shell.querySelector('[data-testid="od-silent-signin-avatar"]')).not.toBeNull();
  expect(prompt).not.toHaveBeenCalled();

  if (scenario === 'slow callback') {
    // The successful callback response has not reached the browser by the time the UI stops waiting.
    await act(async () => { await vi.advanceTimersByTimeAsync(OD_SILENT_SIGNIN_TIMEOUT_MS); });
    expect(shell.querySelector('[data-testid="od-silent-signin-avatar"]')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalledWith('/auth/one-tap/challenge', expect.anything());
    await act(async () => { shell.querySelector<HTMLElement>('[aria-label="Account menu"]')!.click(); });
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Sign in with OpenDesign');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  }

  sessionAvailable = scenario === 'fast callback' || scenario === 'slow callback';
  const result = scenario === 'login_required' ? '?od_sso=login_required' : scenario === 'unknown' ? '?od_sso=miss' : '';
  await act(async () => { landSilentFrame('/auth/silent-complete' + result); });
  expect(shell.querySelector('[data-testid="od-silent-signin-avatar"]')).toBeNull();

  if (scenario === 'delayed session') {
    expect(shell.querySelector('.om-default-avatar-icon')).not.toBeNull();
    expect(fetchSpy).toHaveBeenCalledWith('/motion-api/account/summary', expect.anything());
    sessionAvailable = true;
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS + 1000); });

  if (scenario === 'login_required') {
    expect(prompt).toHaveBeenCalledOnce();
    expect(tracked.filter(({ event }) => event === 'onetap_prompt_attempt')).toHaveLength(1);
  } else {
    expect(fetchSpy).not.toHaveBeenCalledWith('/auth/one-tap/challenge', expect.anything());
    expect(prompt).not.toHaveBeenCalled();
    expect(tracked.some(({ event }) => event === 'onetap_prompt_attempt')).toBe(false);
  }
  if (sessionAvailable) {
    expect(shell.querySelector('.om-default-avatar-icon')).toBeNull();
    expect(shell.querySelector('.om-avatar')?.textContent).toContain('S');
  }
  expect(location.pathname).toBe(path);
});

it('skips Google One Tap completely inside the Electron desktop app', async () => {
  window.__OPENMOTION_HOST__ = {
    info: async () => ({
      hostKind: 'desktop',
      shellVersion: '0.2.1',
      contractVersion: '1.0',
      platform: 'darwin',
      arch: 'arm64',
      releaseChannel: 'stable',
      isPackaged: true,
    }),
    capabilities: async () => [],
    invoke: async () => ({ ok: true, data: {} }),
    subscribe: () => () => {},
  };
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);

  mountOneTap();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS + 1000);
  });

  expect(fetchSpy).not.toHaveBeenCalled();
  expect(document.querySelector(`script[src="${GOOGLE_GIS_SCRIPT_URL}"]`)).toBeNull();
  expect(document.getElementById(ONETAP_ANCHOR_ID)).toBeNull();
});

it('prefetches the challenge and fixed GIS URL at once, prompts 2000ms after page entry, positions desktop anchor for Black Friday banner, and sends a Free account to Pricing after sign-in', async () => {
  expect(MOTION_ONETAP_DELAY_MS).toBe(2000);
  let initConfig: GoogleAccountsIdInitializeConfig | null = null;
  let promptListener: ((n: GooglePromptMomentNotification) => void) | undefined;

  const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/auth/one-tap/challenge') {
      return Response.json({
        challengeId: 'otc_web_1',
        nonce: 'nonce_web_1',
        clientId: 'gid-client-1',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    if (url === '/auth/one-tap') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.challengeId).toBe('otc_web_1');
      expect(body.idToken).toBe('jwt_google_token');
      expect(body.referralCode).toBe('INVITE1');
      expect(body.attribution).toMatchObject({
        utmSource: 'twitter',
        utmCampaign: 'opengame',
        landingPath: '/templates',
      });
      return Response.json({
        authenticated: true,
        user: {
          id: 'om_u1',
          appUserId: 'usr_app_999',
          email: 'ada@example.com',
          displayName: 'Ada',
        },
        activeWorkspaceId: 'ws_1',
        isNewUser: true,
        planTier: 'free',
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchSpy);

  const refreshAccount = vi.fn(async () => {});
  const accountChanged = vi.fn();
  window.addEventListener('motion:account-changed', accountChanged);
  const navigateToPricing = vi.fn((url: string) => {
    expect(accountChanged).toHaveBeenCalledTimes(1);
    expect(tracked.at(-1)?.event).toBe('onetap_login_success');
    return url;
  });

  const { container } = mountOneTap({ bfBannerVisible: true, refreshAccount, navigateToPricing, locale: 'zh-CN' });

  // Immediately -> challenge fetched, then the GIS script appended with the exact constant URL once it succeeds
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledWith('/auth/one-tap/challenge', expect.objectContaining({ method: 'POST' }));

  const scriptEl = document.querySelector<HTMLScriptElement>(`script[src="${GOOGLE_GIS_SCRIPT_URL}"]`);
  expect(scriptEl).not.toBeNull();

  // Simulate GIS script loaded
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn((cfg: GoogleAccountsIdInitializeConfig) => {
          initConfig = cfg;
        }),
        prompt: vi.fn(listener => {
          promptListener = listener;
        }),
        disableAutoSelect: vi.fn(),
        cancel: vi.fn(),
      },
    },
  };

  await act(async () => {
    scriptEl!.dispatchEvent(new Event('load'));
    await Promise.resolve();
    await Promise.resolve();
  });

  // Challenge and GIS are ready, but the prompt waits until the page is 2000ms old
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS - 1);
  });
  expect(initConfig).toBeNull();
  expect(document.getElementById(ONETAP_ANCHOR_ID)).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });

  // Desktop anchor exists at top: 112px when Black Friday banner is visible
  const anchor = document.getElementById(ONETAP_ANCHOR_ID)!;
  expect(anchor).not.toBeNull();
  expect(anchor.style.right).toBe('16px');
  expect(anchor.style.top).toBe('112px');

  // Re-render with Black Friday banner hidden -> anchor shifts to 64px
  act(() => {
    root!.render(
      <MotionGoogleOneTap
        account={{ state: 'signed-out', consoleUrl: 'https://open-design.ai/cloud', authMode: 'oidc' }}
        accountError={false}
        allowAutomaticPrompt
        bfBannerVisible={false}
        refreshAccount={refreshAccount}
        navigateToPricing={navigateToPricing}
        locale="zh-CN"
      />,
    );
  });
  expect(anchor.style.top).toBe('64px');

  // Verify GIS init config contract
  expect(initConfig).not.toBeNull();
  expect(initConfig!.client_id).toBe('gid-client-1');
  expect(initConfig!.nonce).toBe('nonce_web_1');
  expect(initConfig!.auto_select).toBe(false);
  expect(initConfig!.cancel_on_tap_outside).toBe(false);
  expect(initConfig!.prompt_parent_id).toBe(ONETAP_ANCHOR_ID);
  expect('use_fedcm_for_prompt' in (initConfig as object)).toBe(false);

  // Trigger FedCM-compatible moment notification (no reason -> 'unknown')
  promptListener?.({ isDismissedMoment: () => true });

  // Trigger GIS credential callback -> POST /auth/one-tap -> refreshes account/summary + dispatches motion:account-changed
  // -> Free account continues to Pricing through the signed-in upgrade handoff.
  await act(async () => {
    initConfig!.callback({ credential: 'jwt_google_token', select_by: 'user' });
    await vi.advanceTimersByTimeAsync(0);
  });

  expect(syncedIdentities).toEqual([{ signedIn: true, userId: 'usr_app_999' }]);
  expect(refreshAccount).toHaveBeenCalledTimes(1);
  expect(accountChanged).toHaveBeenCalledTimes(1);
  expect(document.getElementById(ONETAP_ANCHOR_ID)).toBeNull();
  expect(navigateToPricing).toHaveBeenCalledTimes(1);
  const pricingUrl = new URL(navigateToPricing.mock.calls[0][0]);
  expect(pricingUrl.origin).toBe(window.location.origin);
  expect(pricingUrl.pathname).toBe('/auth/upgrade-handoff');
  expect(pricingUrl.searchParams.get('targetPath')).toBe('/zh/pricing');
  expect(pricingUrl.searchParams.get('requireAuth')).toBe('1');
  expect(pricingUrl.searchParams.get('expectedAppUserId')).toBe('usr_app_999');
  expect(pricingUrl.searchParams.get('od_origin')).toBe('openmotion');
  expect(pricingUrl.searchParams.get('od_entry_source')).toBe('openmotion_manage_subscription');
  expect(pricingUrl.searchParams.get('od_entry_id')).toMatch(/^[0-9a-f-]{36}$/);
  expect(pricingUrl.searchParams.get('utm_source')).toBe('openmotion');
  expect(pricingUrl.searchParams.get('utm_medium')).toBe('onetap');

  // Verify every emitted event passes tracking registry validation
  const eventNames = tracked.map(item => item.event);
  expect(eventNames).toEqual([
    'onetap_request_result',
    'onetap_prompt_attempt',
    'onetap_prompt_observed',
    'onetap_credential_received',
    'onetap_request_result',
    'onetap_login_success',
  ]);
  for (const row of tracked) {
    expect(
      validProperties(studioEvents, row.event as keyof typeof studioEvents, row.properties),
      JSON.stringify(row),
    ).toBe(true);
    expect(
      validPending(studioEvents, {
        event: row.event,
        event_id: crypto.randomUUID(),
        occurred_at: new Date().toISOString(),
        entrypoint: 'studio',
        device_timezone: 'UTC',
        utc_offset_minutes: 0,
        properties: row.properties,
      }),
    ).toBe(true);
  }
  expect(tracked[2].properties).toMatchObject({ outcome: 'dismissed', reason: 'unknown' });
  expect(tracked[5].properties).toMatchObject({
    surface: 'motion_web',
    is_new_user: true,
    plan_tier: 'free',
    post_login_action: 'redirect_pricing',
    ref: 'INVITE1',
    utm_source: 'twitter',
    utm_campaign: 'opengame',
  });

  window.removeEventListener('motion:account-changed', accountChanged);
  expect(container).toBeTruthy();
});

it('prompts as soon as the challenge and GIS are ready when the page is already older than the entry delay', async () => {
  const fetchSpy = vi.fn(async () =>
    Response.json({
      challengeId: 'otc_late',
      nonce: 'nonce_late',
      clientId: 'gid-late',
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }),
  );
  vi.stubGlobal('fetch', fetchSpy);
  const initialize = vi.fn();
  const prompt = vi.fn();

  mountOneTap({ pageAgeMs: () => MOTION_ONETAP_DELAY_MS + 3000 });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const scriptEl = document.querySelector<HTMLScriptElement>(`script[src="${GOOGLE_GIS_SCRIPT_URL}"]`);
  expect(scriptEl).not.toBeNull();

  window.google = { accounts: { id: { initialize, prompt, disableAutoSelect: vi.fn(), cancel: vi.fn() } } };
  await act(async () => {
    scriptEl!.dispatchEvent(new Event('load'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  // No timer advance needed: the page-entry delay has already elapsed
  expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ client_id: 'gid-late', nonce: 'nonce_late' }));
  expect(prompt).toHaveBeenCalledTimes(1);
});

it('never requests the Google GIS script when the challenge is unavailable or rejected (404 not configured, 403 origin check)', async () => {
  for (const status of [404, 403]) {
    resetOneTapStateForTests();
    const fetchSpy = vi.fn(async () =>
      Response.json({ code: 'ONE_TAP_UNAVAILABLE', message: 'unavailable' }, { status }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    mountOneTap();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS + GOOGLE_GIS_LOAD_TIMEOUT_MS);
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith('/auth/one-tap/challenge', expect.objectContaining({ method: 'POST' }));
    expect(document.querySelector(`script[src="${GOOGLE_GIS_SCRIPT_URL}"]`)).toBeNull();
    expect(document.getElementById(ONETAP_ANCHOR_ID)).toBeNull();
    expect(tracked.find(entry => entry.event === 'onetap_prompt_observed')?.properties).toMatchObject({
      outcome: 'challenge_failed', stage: 'challenge', failure_reason: 'http_error',
    });
    expect(tracked.some(entry => entry.event === 'onetap_login_failed')).toBe(false);

    act(() => root?.unmount());
    root = undefined;
    tracked.length = 0;
  }
});

it('omits prompt_parent_id on mobile viewports (< 768px) and reports script_load_failed on 5000ms timeout', async () => {
  setViewportWidth(390);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        challengeId: 'otc_mob',
        nonce: 'nonce_mob',
        clientId: 'gid-mob',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      }),
    ),
  );

  mountOneTap();
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  // Never dispatch 'load' on script (requested at once) -> still waiting at 4999ms, times out at 5000ms
  await act(async () => {
    await vi.advanceTimersByTimeAsync(GOOGLE_GIS_LOAD_TIMEOUT_MS - 1);
    await Promise.resolve();
  });
  expect(tracked.map(row => row.event)).toEqual(['onetap_request_result']);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
    await Promise.resolve();
  });

  expect(document.getElementById(ONETAP_ANCHOR_ID)).toBeNull();
  expect(tracked).toHaveLength(2);
  expect(tracked[1].event).toBe('onetap_prompt_observed');
  expect(tracked[1].properties).toMatchObject({
    surface: 'motion_web',
    outcome: 'script_load_failed',
    reason: 'script_load_failed',
  });
});

it('suppresses once after confirmed logout, cancels queued prompts, and discards late GIS callbacks', async () => {
  let capturedInit: GoogleAccountsIdInitializeConfig | null = null;
  const disableAutoSelect = vi.fn();
  const cancel = vi.fn();
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn(cfg => {
          capturedInit = cfg;
        }),
        prompt: vi.fn(),
        disableAutoSelect,
        cancel,
      },
    },
  };

  const fetchSpy = vi.fn(async (url: string) => {
    if (url === '/auth/one-tap/challenge') {
      return Response.json({
        challengeId: 'otc_late',
        nonce: 'nonce_late',
        clientId: 'gid-late',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    throw new Error(`Should not exchange after logout: ${url}`);
  });
  vi.stubGlobal('fetch', fetchSpy);

  mountOneTap();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(capturedInit).not.toBeNull();

  // Confirmed logout fires before a late GIS credential callback arrives
  suppressOneTapAfterConfirmedLogout();
  expect(sessionStorage.getItem(ONETAP_SUPPRESSED_ONCE_KEY)).toBe('1');
  expect(disableAutoSelect).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledTimes(1);

  // Late GIS callback must be silently discarded (never calls POST /auth/one-tap)
  await act(async () => {
    capturedInit!.callback({ credential: 'stale_late_jwt', select_by: 'user' });
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);

  // First remount consumes od_onetap_suppressed_once without prompting
  act(() => root!.unmount());
  tracked.length = 0;
  mountOneTap();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS + 100);
  });
  expect(sessionStorage.getItem(ONETAP_SUPPRESSED_ONCE_KEY)).toBeNull();
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(tracked.map(e => e.event)).toEqual(['onetap_prompt_attempt', 'onetap_prompt_observed']);
  expect(tracked[0].properties.suppressed).toBe(true);
  expect(tracked[1].properties).toMatchObject({
    outcome: 'suppressed_after_logout',
    reason: 'suppressed_after_logout',
  });

  // Subsequent mount (manual refresh) resumes prompting normally
  act(() => root!.unmount());
  mountOneTap();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS);
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it('reports onetap_login_failed and invokes onError without clearing drafts when backend rejects login', async () => {
  let capturedInit: GoogleAccountsIdInitializeConfig | null = null;
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn(cfg => {
          capturedInit = cfg;
        }),
        prompt: vi.fn(),
      },
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/auth/one-tap/challenge') {
        return Response.json({
          challengeId: 'otc_ban',
          nonce: 'nonce_ban',
          clientId: 'gid-ban',
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        });
      }
      return Response.json({ code: 'ACCOUNT_BANNED', message: 'Your account is suspended.' }, { status: 403 });
    }),
  );

  const onError = vi.fn();
  mountOneTap({ onError });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS);
    await Promise.resolve();
    await Promise.resolve();
  });

  await act(async () => {
    capturedInit!.callback({ credential: 'banned_jwt', select_by: 'user' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(onError).toHaveBeenCalledWith('Your account is suspended.', 'ACCOUNT_BANNED');
  const failed = tracked.find(item => item.event === 'onetap_login_failed');
  expect(failed?.properties).toMatchObject({
    surface: 'motion_web',
    error_code: 'ACCOUNT_BANNED',
  });
  expect(validProperties(studioEvents, 'onetap_login_failed', failed!.properties)).toBe(true);
});

it('resolves full od_* product entry attribution by URL -> localStorage -> od_attr priority and never reads, stores or forwards od_device_id', () => {
  localStorage.setItem(
    'od_attr',
    JSON.stringify({
      utm_source: 'cookie_src',
      utm_medium: 'od_attr_med',
      od_entry_id: 'entry_attr',
      od_conversion_source: 'pricing_banner',
      od_device_id: 'dev_from_od_attr',
    }),
  );
  document.cookie = `od_attr=${encodeURIComponent(JSON.stringify({ od_device_id: 'dev_from_cookie' }))}; path=/`;
  history.replaceState(
    null,
    '',
    '/explore?utm_source=url_src&od_origin=open_design&od_entry_source=openmotion_manage_subscription&od_entry_at=2026-11-24T01:30:00.000Z&od_campaign_id=black_friday_2026&od_placement_id=hero_slot&od_device_id=dev_123',
  );
  persistOneTapLandingAttribution();

  // Navigate to clean page with no query params -> persisted localStorage + od_attr fallback still resolves all fields
  history.replaceState(null, '', '/templates');
  const collected = collectOneTapAttribution();
  expect(collected.attribution).toMatchObject({
    utmSource: 'url_src',
    utmMedium: 'od_attr_med',
    landingPath: '/explore',
    odEntry: {
      sourceProduct: 'open_design',
      entryId: 'entry_attr',
      sourceDetail: 'openmotion_manage_subscription',
      entryOccurredAt: '2026-11-24T01:30:00.000Z',
      campaignId: 'black_friday_2026',
      placementId: 'hero_slot',
      conversionSource: 'pricing_banner',
    },
  });
  // No device id from the URL, persisted storage, od_attr storage or the od_attr cookie is ever forwarded.
  expect(collected.attribution.odEntry).not.toHaveProperty('odDeviceId');
  expect(collected.attribution.odEntry).not.toHaveProperty('odDeviceIdConsent');
  expect(JSON.stringify(collected)).not.toMatch(/dev_123|dev_from_od_attr|dev_from_cookie/);
  const stored = localStorage.getItem(ONETAP_ATTRIBUTION_STORAGE_ENTRY);
  expect(stored).toBeTruthy();
  expect(stored).not.toContain('dev_123');

  // A URL carrying only od_device_id records no landing attribution at all.
  localStorage.removeItem(ONETAP_ATTRIBUTION_STORAGE_ENTRY);
  history.replaceState(null, '', '/explore?od_device_id=dev_only');
  persistOneTapLandingAttribution();
  expect(localStorage.getItem(ONETAP_ATTRIBUTION_STORAGE_ENTRY)).toBeNull();
  document.cookie = 'od_attr=; max-age=0; path=/';
});

it('consumes cross-origin od_onetap_suppress=1 on first landing, cleans the URL, and resumes prompting after refresh', async () => {
  history.replaceState(null, '', '/templates?od_onetap_suppress=1&utm_source=logout');
  const fetchSpy = vi.fn(async () =>
    Response.json({
      challengeId: 'otc_after_refresh',
      nonce: 'nonce_after_refresh',
      clientId: 'gid-refresh',
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }),
  );
  vi.stubGlobal('fetch', fetchSpy);

  // First load: suppressed once and query param stripped cleanly
  mountOneTap();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS + 100);
  });
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(window.location.search).toBe('?utm_source=logout');
  expect(tracked.map(e => e.event)).toEqual(['onetap_prompt_attempt', 'onetap_prompt_observed']);
  expect(tracked[1].properties).toMatchObject({
    outcome: 'suppressed_after_logout',
    reason: 'suppressed_after_logout',
  });

  // Subsequent mount (simulated refresh): resumes prompting normally
  act(() => root!.unmount());
  mountOneTap();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS);
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it('degrades silently on pre-display challenge failure, shows localized failure alert + Go-to-Login CTA on post-click failure, and preserves drafts/filters (ERR-06/07)', async () => {
  setCachedCloudDisklessMode(true);
  let challengeSeq = 0;
  let capturedInit: GoogleAccountsIdInitializeConfig | null = null;
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn(cfg => {
          capturedInit = cfg;
        }),
        prompt: vi.fn(),
        disableAutoSelect: vi.fn(),
        cancel: vi.fn(),
      },
    },
  };

  let exchangeMode: 'invalid' | 'banned' = 'invalid';
  let accountSummaryFetches = 0;
  const fetchSpy = vi.fn(async (url: string) => {
    if (String(url).includes('account/summary')) {
      accountSummaryFetches += 1;
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (url === '/auth/one-tap/challenge') {
      challengeSeq += 1;
      if (challengeSeq === 1) {
        return Response.json(
          { code: 'AUTH_UNAVAILABLE', message: 'One Tap temporarily unavailable' },
          { status: 503 },
        );
      }
      return Response.json({
        challengeId: `otc_ui_retry_${challengeSeq}`,
        nonce: `nonce_ui_retry_${challengeSeq}`,
        clientId: 'gid-ui-retry',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    if (url === '/auth/one-tap') {
      if (exchangeMode === 'banned') {
        return Response.json(
          { code: 'ACCOUNT_BANNED', message: 'This account has been banned.' },
          { status: 403 },
        );
      }
      return Response.json(
        { code: 'INVALID_ID_TOKEN', message: 'Invalid Google ID token.' },
        { status: 401 },
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchSpy);

  const loginNavigations: string[] = [];
  function StudioErrorRecoveryHarness() {
    const toast = useToast();
    const [draft, setDraft] = useState('My unsaved storyboard brief');
    const [filter, setFilter] = useState('cinema');
    return (
      <I18nProvider initialLocale="zh-CN">
        <WorkspaceGoogleOneTap
          bfBannerVisible={false}
          hostChrome={false}
          showToast={toast.showToast}
          dismissToast={toast.dismissToast}
          navigateToLogin={url => loginNavigations.push(url)}
        />
        <StudioToastViewport {...toast} />
        <textarea
          aria-label="Draft brief"
          value={draft}
          onChange={e => setDraft(e.target.value)}
        />
        <select
          aria-label="Category filter"
          value={filter}
          onChange={e => setFilter(e.target.value)}
        >
          <option value="all">All</option>
          <option value="cinema">Cinema</option>
        </select>
      </I18nProvider>
    );
  }

  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(<StudioErrorRecoveryHarness />);
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(accountSummaryFetches).toBeGreaterThanOrEqual(1);
  await act(async () => {
    landSilentFrame('/auth/silent-complete?od_sso=login_required');
  });

  // 1. Pre-display challenge 503 MUST degrade silently without rendering any alert (ERR-06)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(challengeSeq).toBe(1);
  expect(document.body.querySelector('[role="alert"]')).toBeNull();

  // 2. Trigger fresh prompt and simulate post-click ordinary verification failure -> localized copy + 「去登录」 CTA (ERR-06/07)
  await act(async () => {
    retryMotionOneTap();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(challengeSeq).toBe(2);
  expect(capturedInit).not.toBeNull();

  await act(async () => {
    capturedInit!.callback({ credential: 'jwt_invalid', select_by: 'user' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  const alertEl = document.body.querySelector('[role="alert"]');
  expect(alertEl?.textContent).toContain('登录失败，请重试或选择其他方式登录');
  const goLoginBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
    btn => btn.textContent?.includes('去登录'),
  );
  expect(goLoginBtn).toBeTruthy();

  await act(async () => {
    goLoginBtn!.click();
  });
  expect(loginNavigations).toHaveLength(1);
  expect(loginNavigations[0]).toMatch(/^\/auth\/login\?returnTo=/);

  // 3. Post-click ACCOUNT_BANNED -> displays banned copy (ERR-06)
  exchangeMode = 'banned';
  await act(async () => { retryMotionOneTap(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => {
    capturedInit!.callback({ credential: 'jwt_banned', select_by: 'user' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(500);
  });
  const bannedAlertText = document.body.querySelector('[role="alert"]')?.textContent ?? '';
  expect(bannedAlertText).toContain('账号已临时停用');
  expect(bannedAlertText).toContain('异常支付风险');
  expect(bannedAlertText).toContain('support@open-design.ai');
  expect(bannedAlertText).toContain('去登录');

  // Draft and filter state stay 100% intact across failures
  expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Draft brief"]')?.value).toBe(
    'My unsaved storyboard brief',
  );
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="Category filter"]')?.value).toBe(
    'cinema',
  );
});

it('restores One Tap eligibility immediately on manual page reload after in-page logout (SHOW-04)', async () => {
  sessionStorage.setItem(ONETAP_SUPPRESSED_ONCE_KEY, '1');
  const getEntriesSpy = vi
    .spyOn(performance, 'getEntriesByType')
    .mockReturnValue([{ type: 'reload' } as PerformanceEntry]);
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn(),
        prompt: vi.fn(),
        disableAutoSelect: vi.fn(),
        cancel: vi.fn(),
      },
    },
  };
  const fetchSpy = vi.fn(async (url: string) => {
    if (url === '/auth/one-tap/challenge') {
      return Response.json({
        challengeId: 'otc_reload_ok',
        nonce: 'nonce_reload_ok',
        clientId: 'gid-reload',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchSpy);

  try {
    mountOneTap();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sessionStorage.getItem(ONETAP_SUPPRESSED_ONCE_KEY)).toBeNull();
    expect(fetchSpy).toHaveBeenCalledWith('/auth/one-tap/challenge', expect.objectContaining({ method: 'POST' }));
  } finally {
    getEntriesSpy.mockRestore();
  }
});

it('parses real od-landing compact od_attr cookie keys (s/m/c/ct/tm/lp) and treats ref as organic referrer without forwarding as referralCode', () => {
  history.replaceState(null, '', '/explore');
  document.cookie = `od_attr=${encodeURIComponent(
    JSON.stringify({ s: 'x_launch', m: 'social', c: 'bf2026', ct: 'hero', tm: 'motion', lp: '/zh/motion/' }),
  )}; path=/`;
  const compact = collectOneTapAttribution();
  expect(compact.attribution.utmSource).toBe('x_launch');
  expect(compact.attribution.utmMedium).toBe('social');
  expect(compact.attribution.utmCampaign).toBe('bf2026');
  expect(compact.attribution.utmContent).toBe('hero');
  expect(compact.attribution.utmTerm).toBe('motion');
  expect(compact.attribution.landingPath).toBe('/zh/motion/');
  expect(compact.referralCode).toBeUndefined();

  // Organic referrer fallback when `s` is absent: `ref` is referrer hostname, NEVER an invite referralCode
  document.cookie = `od_attr=${encodeURIComponent(JSON.stringify({ ref: 'google.com', lp: '/pricing/' }))}; path=/`;
  const organic = collectOneTapAttribution();
  expect(organic.attribution.utmSource).toBe('google.com');
  expect(organic.attribution.utmMedium).toBe('referrer');
  expect(organic.attribution.landingPath).toBe('/pricing/');
  expect(organic.referralCode).toBeUndefined();
});

it('supports cross-tab logout cancellation and in-place retry with a fresh challenge', async () => {
  let challengeSeq = 0;
  let capturedInit: GoogleAccountsIdInitializeConfig | null = null;
  const disableAutoSelect = vi.fn();
  window.google = {
    accounts: {
      id: {
        initialize: vi.fn(cfg => {
          capturedInit = cfg;
        }),
        prompt: vi.fn(),
        disableAutoSelect,
        cancel: vi.fn(),
      },
    },
  };

  let failFirstExchange = true;
  const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/auth/one-tap/challenge') {
      challengeSeq += 1;
      return Response.json({
        challengeId: `otc_retry_${challengeSeq}`,
        nonce: `nonce_retry_${challengeSeq}`,
        clientId: 'gid-retry',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    if (url === '/auth/one-tap') {
      const body = JSON.parse(String(init?.body)) as { challengeId: string };
      if (failFirstExchange) {
        failFirstExchange = false;
        return Response.json({ code: 'AUTH_UNAVAILABLE', message: 'Temporary outage' }, { status: 503 });
      }
      expect(body.challengeId).toBe('otc_retry_2');
      return Response.json({
        authenticated: true,
        user: { id: 'om_u2', appUserId: 'usr_app_retry', email: 'retry@example.com', displayName: 'Retry' },
        activeWorkspaceId: 'ws_2',
        isNewUser: false,
        planTier: 'plus',
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchSpy);

  const onError = vi.fn();
  const refreshAccount = vi.fn(async () => {});
  const navigateToPricing = vi.fn();
  mountOneTap({ onError, refreshAccount, navigateToPricing });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS);
    await Promise.resolve();
    await Promise.resolve();
  });

  // First attempt fails transiently with 503
  await act(async () => {
    capturedInit!.callback({ credential: 'jwt_1', select_by: 'user' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(onError).toHaveBeenCalledWith(
    'Sign-in failed. Please try again or choose another sign-in method.',
    'AUTH_UNAVAILABLE',
  );

  // Trigger in-place retry -> fetches a fresh challenge (otc_retry_2) and succeeds
  act(() => {
    retryMotionOneTap();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(challengeSeq).toBe(2);

  await act(async () => {
    capturedInit!.callback({ credential: 'jwt_2', select_by: 'user' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(refreshAccount).toHaveBeenCalledTimes(1);
  expect(syncedIdentities.at(-1)).toEqual({ signedIn: true, userId: 'usr_app_retry' });
  // Paid accounts stay signed in on the current page.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(navigateToPricing).not.toHaveBeenCalled();
  expect(tracked.find(row => row.event === 'onetap_login_success')?.properties).toMatchObject({
    plan_tier: 'plus',
    post_login_action: 'in_place',
  });

  // Cross-tab logout storage event cancels local runtime and disables auto-select
  window.dispatchEvent(
    new StorageEvent('storage', { key: ONETAP_SYNC_STORAGE_KEY, newValue: String(Date.now()) }),
  );
  expect(disableAutoSelect).toHaveBeenCalled();
});

it('stays hidden after a manual Studio sign-out, across refreshes, until the user signs in again', async () => {
  const fetchSpy = vi.fn(async () =>
    Response.json({ challengeId: 'otc_opt_out', nonce: 'nonce_opt_out', clientId: 'gid-opt-out', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() }),
  );
  vi.stubGlobal('fetch', fetchSpy);
  localStorage.setItem(OD_SILENT_SIGNIN_OPT_OUT_KEY, '1');

  for (let load = 0; load < 2; load += 1) {
    tracked.length = 0;
    mountOneTap();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS + 100);
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(tracked[1]?.properties).toMatchObject({ outcome: 'suppressed_after_logout' });
    act(() => root!.unmount());
  }

  // Signing in again (the next signed-in account summary) clears the opt-out and One Tap may prompt later.
  localStorage.removeItem(OD_SILENT_SIGNIN_OPT_OUT_KEY);
  mountOneTap();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(MOTION_ONETAP_DELAY_MS);
    await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it.each([
  { status: 503, payload: { code: 'AUTH_UNAVAILABLE', reason: 'upstream_timeout' }, reason: 'upstream_timeout', code: 'AUTH_UNAVAILABLE' },
  { status: 502, payload: { code: 'UNREGISTERED' }, reason: 'http_error', code: 'UNKNOWN' },
  { status: 503, payload: { code: 'AUTH_UNAVAILABLE', reason: 'upstream_network_error' }, reason: 'upstream_network_error', code: 'AUTH_UNAVAILABLE' },
  { status: 429, payload: { code: 'RATE_LIMITED' }, reason: 'http_error', code: 'UNKNOWN' },
  { status: 200, payload: { nonce: 'incomplete' }, reason: 'invalid_response', code: 'ONE_TAP_UNAVAILABLE' },
])('classifies pre-credential HTTP $status as $reason without a login result', async ({ status, payload, reason, code }) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(payload, { status })));
  const onError = vi.fn();
  mountOneTap({ onError });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(onError).not.toHaveBeenCalled();
  expect(tracked.map(row => row.event)).toEqual(['onetap_request_result', 'onetap_prompt_observed']);
  expect(tracked[0].properties).toMatchObject({
    stage: 'challenge', outcome: 'failure', error_code: code, failure_reason: reason, http_status: status,
  });
  expect(tracked[1].properties).toMatchObject({
    stage: 'challenge', outcome: 'challenge_failed', reason: code, failure_reason: reason, http_status: status,
  });
  for (const row of tracked) expect(validProperties(studioEvents, row.event, row.properties)).toBe(true);
});

it.each([
  { error: new DOMException('deadline', 'TimeoutError'), reason: 'browser_timeout', code: 'NETWORK_TIMEOUT' },
  { error: new TypeError('network unavailable'), reason: 'network_error', code: 'AUTH_UNAVAILABLE' },
])('distinguishes pre-credential $reason', async ({ error, reason, code }) => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw error; }));
  mountOneTap();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(tracked[0].properties).toMatchObject({ stage: 'challenge', failure_reason: reason, error_code: code });
  expect(tracked[1].properties).toMatchObject({ outcome: 'challenge_failed', reason: code });
});

it('records a cancelled challenge separately without interpreting logout as a timeout', async () => {
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  })));
  mountOneTap();
  await act(async () => { suppressOneTapAfterConfirmedLogout(); });
  expect(tracked.map(row => row.event)).toEqual(['onetap_request_result', 'onetap_prompt_observed']);
  expect(tracked[0].properties).toMatchObject({ stage: 'challenge', outcome: 'cancelled', failure_reason: 'cancelled' });
  expect(tracked[0].properties).not.toHaveProperty('error_code');
  expect(tracked[1].properties).toMatchObject({ outcome: 'challenge_cancelled', reason: 'cancelled', failure_reason: 'cancelled' });
});

it.each([false, true])('refreshes an expired live prompt without exchanging the old credential (suspended timer: %s)', async (suspendedTimer) => {
  const configurations: GoogleAccountsIdInitializeConfig[] = [];
  const cancel = vi.fn();
  window.google = { accounts: { id: { initialize: cfg => configurations.push(cfg), prompt: vi.fn(), cancel } } };
  let seq = 0;
  const fetchSpy = vi.fn(async (url: string) => {
    if (url === '/auth/one-tap/challenge') {
      seq += 1;
      return Response.json({
        challengeId: `challenge-${seq}`, nonce: `nonce-${seq}`, clientId: 'gid',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    return Response.json({ authenticated: true, planTier: 'plus' });
  });
  vi.stubGlobal('fetch', fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(configurations).toHaveLength(1);
  const old = configurations[0];
  await act(async () => {
    if (suspendedTimer) {
      vi.setSystemTime(Date.now() + 15 * 60_000);
      old.callback({ credential: 'old' });
      await vi.advanceTimersByTimeAsync(0);
    } else {
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    }
  });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(configurations).toHaveLength(2);
  expect(configurations[1].nonce).toBe('nonce-2');
  expect(fetchSpy.mock.calls.map(call => call[0])).toEqual(['/auth/one-tap/challenge', '/auth/one-tap/challenge']);
  const prompts = tracked.filter(row => row.event === 'onetap_prompt_attempt');
  expect(prompts).toHaveLength(2);
  expect(prompts[0].properties.attempt_id).not.toBe(prompts[1].properties.attempt_id);
  await act(async () => {
    old.callback({ credential: 'old-again' });
    configurations[1].callback({ credential: 'new' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(fetchSpy.mock.calls.map(call => call[0])).toEqual(['/auth/one-tap/challenge', '/auth/one-tap/challenge', '/auth/one-tap']);
  // A credential callback from the still-current (but expired) prompt is a real user
  // interaction. A callback from an already-invalidated prompt is ignored entirely.
  expect(tracked.filter(row => row.event === 'onetap_credential_received')).toHaveLength(suspendedTimer ? 2 : 1);
  expect(tracked.filter(row => row.event === 'onetap_login_failed')).toHaveLength(0);
});

it('does not renew a dismissed prompt or a prompt cancelled by logout', async () => {
  let momentListener: ((n: GooglePromptMomentNotification) => void) | undefined;
  window.google = { accounts: { id: { initialize: vi.fn(), prompt: listener => { momentListener = listener; }, cancel: vi.fn() } } };
  const fetchSpy = vi.fn(async () => Response.json({
    challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  }));
  vi.stubGlobal('fetch', fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  momentListener!({ isDismissedMoment: () => true });
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60_000); });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  await act(async () => { retryMotionOneTap(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  await act(async () => { suppressOneTapAfterConfirmedLogout(); await vi.advanceTimersByTimeAsync(15 * 60_000); });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it('uses server time rather than a skewed browser clock to schedule challenge expiry', async () => {
  const initialize = vi.fn();
  window.google = { accounts: { id: { initialize, prompt: vi.fn(), cancel: vi.fn() } } };
  const serverNow = Date.now() - 60 * 60_000;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
    expiresAt: new Date(serverNow + 15 * 60_000).toISOString(),
  }, { headers: { date: new Date(serverNow).toUTCString() } })));
  mountOneTap({ delayMs: 0 });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(tracked[0].properties).toMatchObject({ stage: 'challenge', outcome: 'success' });
});

it('records an already expired challenge as unusable without repeatedly requesting it', async () => {
  const fetchSpy = vi.fn(async () => Response.json({
    challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  }));
  vi.stubGlobal('fetch', fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60_000); });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(tracked[0].properties).toMatchObject({ stage: 'challenge', outcome: 'failure', failure_reason: 'challenge_expired' });
  expect(tracked[1].properties).toMatchObject({ outcome: 'challenge_failed', reason: 'CHALLENGE_INVALID' });
});

it('defers expiry renewal while hidden and resumes only if still eligible', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const cancel = vi.fn();
  window.google = { accounts: { id: { initialize: vi.fn(), prompt: vi.fn(), cancel } } };
  const fetchSpy = vi.fn(async () => Response.json({
    challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  }));
  vi.stubGlobal('fetch', fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  visibility.mockReturnValue('hidden');
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60_000); });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0); });
  expect(fetchSpy).toHaveBeenCalledTimes(2);

  // Start a fresh user-requested run; expiry is pending while hidden.
  await act(async () => { retryMotionOneTap(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
  visibility.mockReturnValue('hidden');
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60_000); });
  suppressOneTapAfterConfirmedLogout();
  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0); });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
});

it('preserves status and exchange stage when the response body hits the browser deadline', async () => {
  let cfg: GoogleAccountsIdInitializeConfig | undefined;
  window.google = { accounts: { id: { initialize: config => { cfg = config; }, prompt: vi.fn() } } };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/auth/one-tap/challenge') {
      return Response.json({
        challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    const response = new Response(null, { status: 200 });
    response.json = async () => { throw new DOMException('deadline', 'TimeoutError'); };
    return response;
  }));
  const onError = vi.fn();
  mountOneTap({ delayMs: 0, onError });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { cfg!.callback({ credential: 'test' }); await vi.advanceTimersByTimeAsync(0); });
  const failure = tracked.find(row => row.event === 'onetap_login_failed');
  expect(failure?.properties).toMatchObject({
    stage: 'exchange', http_status: 200, failure_reason: 'browser_timeout', error_code: 'NETWORK_TIMEOUT',
  });
  expect(onError).toHaveBeenCalledTimes(1);
  expect(tracked.filter(row => row.event === 'onetap_credential_received')).toHaveLength(1);
});

it('bounds renewal even when FedCM never reports a terminal prompt moment', async () => {
  const cancel = vi.fn();
  const configs: GoogleAccountsIdInitializeConfig[] = [];
  window.google = { accounts: { id: { initialize: config => configs.push(config), prompt: vi.fn(), cancel } } };
  const fetchSpy = vi.fn(async () => Response.json({
    challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  }));
  vi.stubGlobal('fetch', fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60_000); });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(configs).toHaveLength(2);
  expect(cancel).toHaveBeenCalledTimes(2);
  await act(async () => { configs[1].callback({ credential: 'expired' }); await vi.advanceTimersByTimeAsync(0); });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

it('rejects a challenge without enough time left for exchange instead of renewing in a tight loop', async () => {
  const initialize = vi.fn();
  window.google = { accounts: { id: { initialize, prompt: vi.fn() } } };
  const fetchSpy = vi.fn(async () => Response.json({
    challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
    expiresAt: new Date(Date.now() + 1000).toISOString(),
  }));
  vi.stubGlobal('fetch', fetchSpy);
  mountOneTap({ delayMs: 0 });
  await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60_000); });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(initialize).not.toHaveBeenCalled();
  expect(tracked[0].properties).toMatchObject({ outcome: 'failure', failure_reason: 'challenge_expired' });
});

it('does not label an unavailable 404 challenge route AUTH_UNAVAILABLE', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('Not Found', { status: 404 })));
  mountOneTap({ delayMs: 0 });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(tracked[0].properties).toMatchObject({
    stage: 'challenge', outcome: 'failure', http_status: 404, error_code: 'ONE_TAP_UNAVAILABLE',
  });
  expect(tracked[1].properties).toMatchObject({ outcome: 'challenge_failed', reason: 'ONE_TAP_UNAVAILABLE' });
});

it('reports cancellation after credential without treating it as an exchange failure', async () => {
  let cfg: GoogleAccountsIdInitializeConfig | undefined;
  window.google = { accounts: { id: { initialize: config => { cfg = config; }, prompt: vi.fn() } } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/auth/one-tap/challenge') {
      return Response.json({
        challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
    }
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    });
  }));
  const onError = vi.fn();
  mountOneTap({ delayMs: 0, onError });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { cfg!.callback({ credential: 'test' }); });
  await act(async () => { suppressOneTapAfterConfirmedLogout(); });
  const cancellation = tracked.find(row => row.event === 'onetap_request_result' && row.properties.stage === 'exchange');
  expect(cancellation?.properties).toMatchObject({ outcome: 'cancelled', failure_reason: 'cancelled' });
  expect(cancellation?.properties).not.toHaveProperty('error_code');
  expect(tracked.some(row => row.event === 'onetap_login_failed')).toBe(false);
  expect(onError).not.toHaveBeenCalled();
});

it.each([
  { outcome: 'success', legacyReason: false },
  { outcome: 'timeout', legacyReason: false },
  { outcome: 'cancel', legacyReason: false },
  { outcome: 'timeout', legacyReason: true },
  { outcome: 'cancel', legacyReason: true },
] as const)('supports $outcome without newer AbortSignal static methods (legacy reason: $legacyReason)', async ({ outcome, legacyReason }) => {
  const any = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  const timeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  const reason = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'reason');
  if (legacyReason) {
    const nativeAbort = AbortController.prototype.abort;
    vi.spyOn(AbortController.prototype, 'abort').mockImplementation(function (this: AbortController) { nativeAbort.call(this); });
    Object.defineProperty(AbortSignal.prototype, 'reason', { configurable: true, get: () => undefined });
  }
  Object.defineProperty(AbortSignal, 'any', { configurable: true, value: undefined });
  Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: undefined });
  try {
    const initialize = vi.fn();
    window.google = { accounts: { id: { initialize, prompt: vi.fn(), cancel: vi.fn() } } };
    const fetchSpy = vi.fn((_url: string, init: RequestInit) => {
      if (outcome === 'success') return Promise.resolve(Response.json({
        challengeId: 'challenge', nonce: 'nonce', clientId: 'gid',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      }));
      return new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    });
    vi.stubGlobal('fetch', fetchSpy);
    mountOneTap({ delayMs: 0 });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    if (outcome === 'timeout') {
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(tracked[0].properties).toMatchObject({ stage: 'challenge', failure_reason: 'browser_timeout', error_code: 'NETWORK_TIMEOUT' });
    } else if (outcome === 'cancel') {
      await act(async () => { suppressOneTapAfterConfirmedLogout(); });
      expect(tracked[0].properties).toMatchObject({ stage: 'challenge', outcome: 'cancelled', failure_reason: 'cancelled' });
    } else {
      expect(initialize).toHaveBeenCalledTimes(1);
      const requestSignal = fetchSpy.mock.calls[0][1].signal!;
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      // A completed request must no longer be aborted by its deadline.
      expect(requestSignal.aborted).toBe(false);
      expect(tracked[0].properties).toMatchObject({ stage: 'challenge', outcome: 'success' });
    }
  } finally {
    if (any) Object.defineProperty(AbortSignal, 'any', any);
    else Reflect.deleteProperty(AbortSignal, 'any');
    if (timeout) Object.defineProperty(AbortSignal, 'timeout', timeout);
    else Reflect.deleteProperty(AbortSignal, 'timeout');
    if (legacyReason) {
      if (reason) Object.defineProperty(AbortSignal.prototype, 'reason', reason);
      else Reflect.deleteProperty(AbortSignal.prototype, 'reason');
    }
  }
});

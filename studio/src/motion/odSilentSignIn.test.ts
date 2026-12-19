// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ cloud: true, desktop: false }));
vi.mock('./entitlementModalBus', () => ({ isCloudWebMode: () => env.cloud }));
vi.mock('../utils/platformHost', () => ({ isDesktopApp: () => env.desktop }));

import {
  isOdSilentSignInOptedOut,
  isOdSilentSignInPending,
  markOdSilentSignInResolved,
  OD_SILENT_SIGNIN_OPT_OUT_KEY,
  OD_SILENT_SIGNIN_TIMEOUT_MS,
  odSilentSignInFrame,
  optOutOfOdSilentSignIn,
  resetOdSilentSignInAfterSignIn,
  resetOdSilentSignInForTest,
  silentSignInFrameUrl,
  startOdSilentSignInIfEligible,
} from './odSilentSignIn';

import { getBrowserTrackingDeviceId } from './trackingDeviceId';
import { resetMotionTrackingForTests, setMotionTrackingEnabled } from './tracking';
import { buildBrowserTrackingRuntimeConfig, serializeTrackingRuntimeConfigTag, TRACKING_RUNTIME_CONFIG_ELEMENT_ID } from '../../../shared/tracking-runtime-config';

const originalRun = odSilentSignInFrame.run;

beforeEach(() => {
  env.cloud = true;
  env.desktop = false;
  resetOdSilentSignInForTest();
  window.localStorage.clear();
  resetMotionTrackingForTests();
});

afterEach(() => {
  odSilentSignInFrame.run = originalRun;
  vi.useRealTimers();
  document.body.innerHTML = '';
  Reflect.deleteProperty(navigator, 'doNotTrack');
  document.getElementById(TRACKING_RUNTIME_CONFIG_ELEMENT_ID)?.remove();
  resetMotionTrackingForTests();
});

function injectEnabledTrackingConfig() {
  document.head.insertAdjacentHTML('beforeend', serializeTrackingRuntimeConfigTag(
    buildBrowserTrackingRuntimeConfig({ posthogEnabled: true, allowlistEnabled: true }),
  ));
}

it('targets prompt=none and forwards the stable device ID from enabled hosted HTML before tracking initializes', () => {
  injectEnabledTrackingConfig();
  const target = new URL(silentSignInFrameUrl(), 'https://apps.example.test');
  expect(target.pathname).toBe('/auth/login');
  expect(target.searchParams.get('prompt')).toBe('none');
  expect(target.searchParams.get('hook_id')).toBe('silent_sync');
  expect(target.searchParams.get('returnTo')).toBe('/auth/silent-complete');
  const deviceId = target.searchParams.get('device_id');
  expect(deviceId).toBe(getBrowserTrackingDeviceId());
  expect(new URL(silentSignInFrameUrl(), 'https://apps.example.test').searchParams.get('device_id')).toBe(deviceId);
});

it('does not create or forward a device ID when configuration has not confirmed tracking is enabled', () => {
  const target = new URL(silentSignInFrameUrl(), 'https://apps.example.test');
  expect(target.searchParams.has('device_id')).toBe(false);
  expect(window.localStorage.getItem('openmotion:tracking:device_id')).toBeNull();
});

it('respects an explicit runtime opt-out even when hosted HTML originally enabled tracking', () => {
  injectEnabledTrackingConfig();
  setMotionTrackingEnabled(false);
  const target = new URL(silentSignInFrameUrl(), 'https://apps.example.test');
  expect(target.searchParams.has('device_id')).toBe(false);
  expect(window.localStorage.getItem('openmotion:tracking:device_id')).toBeNull();
});

it('forwards the device ID after runtime tracking is enabled', () => {
  setMotionTrackingEnabled(true);
  expect(new URL(silentSignInFrameUrl(), 'https://apps.example.test').searchParams.get('device_id')).toBe(getBrowserTrackingDeviceId());
});

it('does not attach or create a browser device_id when Do Not Track is enabled', () => {
  injectEnabledTrackingConfig();
  Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
  const target = new URL(silentSignInFrameUrl(), 'https://apps.example.test');
  expect(target.searchParams.get('hook_id')).toBe('silent_sync');
  expect(target.searchParams.has('device_id')).toBe(false);
  expect(window.localStorage.getItem('openmotion:tracking:device_id')).toBeNull();
});

it('runs one background sync on the first signed-out resolution and shares it with concurrent reads', async () => {
  let settle!: (result: 'complete') => void;
  const run = vi.fn(() => new Promise<'complete'>(resolve => { settle = resolve; }));
  odSilentSignInFrame.run = run;

  const first = startOdSilentSignInIfEligible(vi.fn());
  expect(first).not.toBeNull();
  expect(isOdSilentSignInPending()).toBe(true);
  expect(startOdSilentSignInIfEligible(vi.fn())).toBe(first);
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith(silentSignInFrameUrl(), expect.any(AbortSignal));

  settle('complete');
  await first;
  expect(isOdSilentSignInPending()).toBe(false);
  // The page already had its one attempt; later 401s publish signed-out directly.
  expect(startOdSilentSignInIfEligible(vi.fn())).toBeNull();
});

it('never syncs after the first resolution, so an expired session mid-work keeps the page as is', () => {
  odSilentSignInFrame.run = vi.fn(async () => 'complete' as const);
  markOdSilentSignInResolved();
  expect(startOdSilentSignInIfEligible(vi.fn())).toBeNull();
  expect(odSilentSignInFrame.run).not.toHaveBeenCalled();
});

it('keeps Studio signed out after a manual sign-out until the user signs in again', async () => {
  odSilentSignInFrame.run = vi.fn(async () => 'complete' as const);
  optOutOfOdSilentSignIn();
  expect(isOdSilentSignInOptedOut()).toBe(true);
  expect(startOdSilentSignInIfEligible(vi.fn())).toBeNull();

  resetOdSilentSignInAfterSignIn();
  resetOdSilentSignInForTest();
  expect(window.localStorage.getItem(OD_SILENT_SIGNIN_OPT_OUT_KEY)).toBeNull();
  await expect(startOdSilentSignInIfEligible(vi.fn())).resolves.toBe('complete');
});

it('skips local Studio and the desktop shell', () => {
  odSilentSignInFrame.run = vi.fn(async () => 'complete' as const);
  env.cloud = false;
  expect(startOdSilentSignInIfEligible(vi.fn())).toBeNull();
  resetOdSilentSignInForTest();
  env.cloud = true;
  env.desktop = true;
  expect(startOdSilentSignInIfEligible(vi.fn())).toBeNull();
  expect(odSilentSignInFrame.run).not.toHaveBeenCalled();
});

it('ends the loading state at five seconds and keeps observing the same iframe', async () => {
  vi.useFakeTimers();
  const onLateCompletion = vi.fn();
  const pending = startOdSilentSignInIfEligible(onLateCompletion);
  const frame = document.body.querySelector('iframe')!;
  expect(frame).not.toBeNull();
  expect(frame.hidden).toBe(true);
  expect(frame.getAttribute('aria-hidden')).toBe('true');
  await vi.advanceTimersByTimeAsync(OD_SILENT_SIGNIN_TIMEOUT_MS);
  await expect(pending).resolves.toBe('unknown');
  expect(isOdSilentSignInPending()).toBe(false);
  expect(document.body.querySelector('iframe')).toBe(frame);
  expect(onLateCompletion).not.toHaveBeenCalled();

  frame.contentWindow!.history.replaceState(null, '', '/auth/silent-complete');
  frame.dispatchEvent(new Event('load'));
  await vi.advanceTimersByTimeAsync(0);
  expect(onLateCompletion).toHaveBeenCalledOnce();
  expect(document.body.querySelector('iframe')).toBeNull();
});

it.each([
  ['/auth/silent-complete?od_sso=login_required', 'login_required'],
  ['/auth/silent-complete?od_sso=miss', 'unknown'],
  ['/unrelated?od_sso=login_required', 'unknown'],
] as const)('reads the final frame URL %s as %s', async (href, expected) => {
  const loaded = originalRun(href, new AbortController().signal);
  document.body.querySelector('iframe')!.dispatchEvent(new Event('load'));
  await expect(loaded).resolves.toBe(expected);
  expect(document.body.querySelector('iframe')).toBeNull();
});

it('cleans up a frame that never finishes at the silent transaction expiry', async () => {
  vi.useFakeTimers();
  const result = originalRun(silentSignInFrameUrl(), new AbortController().signal);
  await vi.advanceTimersByTimeAsync(120_000);
  await expect(result).resolves.toBe('unknown');
  expect(document.body.querySelector('iframe')).toBeNull();
});

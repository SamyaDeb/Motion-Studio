import { useSyncExternalStore } from 'react';
import {
  OD_SILENT_SIGNIN_COMPLETE_PATH,
  OD_SILENT_SIGNIN_COOKIE_MAX_AGE_SEC,
  OD_SILENT_SIGNIN_RESULT_PARAM,
} from '../../../shared/od-silent-signin';
import { isDesktopApp } from '../utils/platformHost';
import { isCloudWebMode } from './entitlementModalBus';
import { canAttachAutomaticSignInDeviceId } from './tracking';
import { getBrowserTrackingDeviceId } from './trackingDeviceId';

/**
 * Background OpenDesign session sync for hosted Studio.
 *
 * Hosted Studio signs in through the OpenDesign account service. When the first account read of a page load
 * finds a signed-out visitor, Studio keeps the page visible, shows a syncing avatar, holds Google One Tap and
 * runs one `prompt=none` sign-in in a hidden same-origin frame:
 *
 * - With an OpenDesign session the frame's callback sets the Studio session cookie, so the next account read
 *   is signed in and the avatar appears without navigating the page.
 * - Only a verified `login_required` before the UI timeout allows Google One Tap to prompt automatically.
 * - After the UI timeout the frame can still finish and Studio will recheck for the new session.
 *
 * Product accounts stay decoupled: signing out of Studio opts this browser out of both the sync and One Tap
 * until the user signs in again.
 */

/** Set after a confirmed Studio sign-out; cleared by the next signed-in account summary. */
export const OD_SILENT_SIGNIN_OPT_OUT_KEY = 'om_od_silent_signin_opt_out' as const;
export const OD_SILENT_SIGNIN_TIMEOUT_MS = 5000;
const AUTOMATED_AGENT_RE = /bot|crawler|spider|crawling|headless|lighthouse/i;
type SilentSignInResult = 'complete' | 'login_required' | 'unknown';

let initialResolutionHandled = false;
let inflight: Promise<SilentSignInResult> | null = null;
let activeFrame: AbortController | null = null;
let oneTapAllowed = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function readStorage(key: string): string | null | undefined {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage unavailability; the sync simply runs again next time.
  }
}

function isEligibleEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (window.parent !== window) return false;
  if (isDesktopApp()) return false;
  if (!isCloudWebMode()) return false;
  const nav = window.navigator as Navigator & { webdriver?: boolean };
  if (nav.webdriver || AUTOMATED_AGENT_RE.test(nav.userAgent ?? '')) return false;
  return true;
}

/** True after the user signed out of Studio and has not signed in again. */
export function isOdSilentSignInOptedOut(): boolean {
  if (typeof window === 'undefined') return false;
  return readStorage(OD_SILENT_SIGNIN_OPT_OUT_KEY) === '1';
}

export function silentSignInFrameUrl(): string {
  const params = new URLSearchParams({ returnTo: OD_SILENT_SIGNIN_COMPLETE_PATH, prompt: 'none', hook_id: 'silent_sync' });
  if (typeof window !== 'undefined' && canAttachAutomaticSignInDeviceId()) {
    params.set('device_id', getBrowserTrackingDeviceId());
  }
  return `/auth/login?${params.toString()}`;
}

/** Observe the final redirect for up to the lifetime of the silent OIDC cookie. */
export const odSilentSignInFrame = {
  run(url: string, signal: AbortSignal): Promise<SilentSignInResult> {
    return new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.hidden = true;
      frame.tabIndex = -1;
      frame.title = 'OpenDesign session sync';
      frame.setAttribute('aria-hidden', 'true');
      const finish = (result: SilentSignInResult) => {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        frame.remove();
        resolve(result);
      };
      const abort = () => finish('unknown');
      const timer = window.setTimeout(abort, OD_SILENT_SIGNIN_COOKIE_MAX_AGE_SEC * 1000);
      signal.addEventListener('abort', abort, { once: true });
      frame.addEventListener('load', () => {
        try {
          const href = frame.contentWindow?.location.href;
          if (href === 'about:blank') return;
          const landing = href ? new URL(href) : null;
          if (landing?.origin === window.location.origin && landing.pathname === OD_SILENT_SIGNIN_COMPLETE_PATH) {
            const result = landing.searchParams.get(OD_SILENT_SIGNIN_RESULT_PARAM);
            finish(result === 'login_required' ? result : result === null ? 'complete' : 'unknown');
            return;
          }
        } catch {
          // A cross-origin final page has no usable result.
        }
        finish('unknown');
      });
      frame.src = url;
      document.body.appendChild(frame);
    });
  },
};

/**
 * Called when the account summary reports a signed-out visitor. On the first resolution of an eligible page
 * load it starts the background sync and returns a promise that settles when the caller should read the
 * account again. Returns null when Studio should publish the signed-out state right away.
 */
export function startOdSilentSignInIfEligible(onLateCompletion: () => void): Promise<SilentSignInResult> | null {
  if (inflight) return inflight;
  if (initialResolutionHandled) return null;
  initialResolutionHandled = true;
  if (!isEligibleEnvironment() || isOdSilentSignInOptedOut()) return null;
  const controller = new AbortController();
  activeFrame = controller;
  const completion = odSilentSignInFrame.run(silentSignInFrameUrl(), controller.signal).then(result => {
    if (activeFrame !== controller) return 'unknown';
    activeFrame = null;
    if (!inflight && result === 'complete' && !controller.signal.aborted) onLateCompletion();
    return result;
  });
  let timer: number | undefined;
  const timeout = new Promise<SilentSignInResult>(resolve => {
    timer = window.setTimeout(() => resolve('unknown'), OD_SILENT_SIGNIN_TIMEOUT_MS);
  });
  const attempt = Promise.race([completion, timeout]).then(result => {
    window.clearTimeout(timer);
    if (inflight !== attempt) return 'unknown';
    inflight = null;
    oneTapAllowed = result === 'login_required' && !controller.signal.aborted;
    notify();
    return result;
  });
  inflight = attempt;
  notify();
  return inflight;
}

/** Records the first account resolution of this page so later 401s (expired sessions) never start a sync. */
export function markOdSilentSignInResolved(): void {
  initialResolutionHandled = true;
}

/** A signed-in summary re-enables the sync for the next time this browser is signed out of Studio. */
export function resetOdSilentSignInAfterSignIn(): void {
  if (typeof window === 'undefined') return;
  stopOdSilentSignIn();
  writeStorage(OD_SILENT_SIGNIN_OPT_OUT_KEY, null);
}

/** Called ONLY after `/auth/logout` succeeds: signing out of Studio must not sign the user back in. */
export function optOutOfOdSilentSignIn(): void {
  if (typeof window === 'undefined') return;
  stopOdSilentSignIn();
  writeStorage(OD_SILENT_SIGNIN_OPT_OUT_KEY, '1');
}

function stopOdSilentSignIn(): void {
  activeFrame?.abort();
  if (!oneTapAllowed) return;
  oneTapAllowed = false;
  notify();
}

export function isOdSilentSignInPending(): boolean {
  return inflight !== null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOdSilentSignInPending(): boolean {
  return useSyncExternalStore(subscribe, isOdSilentSignInPending, () => false);
}

export function useOdSilentSignInOneTapAllowed(): boolean {
  return useSyncExternalStore(subscribe, () => oneTapAllowed, () => false);
}

/** Test hook: restore module state between isolated tests. */
export function resetOdSilentSignInForTest(): void {
  activeFrame?.abort();
  activeFrame = null;
  oneTapAllowed = false;
  initialResolutionHandled = false;
  inflight = null;
  listeners.clear();
}

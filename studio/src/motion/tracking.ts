import { HOST_CAPABILITIES } from '../../../shared/desktop-contract.ts';
import { isDesktopAnalyticsEvent } from '../../../tracking/desktop-events.ts';
import {
  desktopTrackingBlocked, desktopTrackingBridge, initializeDesktopTrackingConsent, setDesktopTrackingConsent,
} from './desktopTrackingConsent.ts';
import { createBrowserTracking } from '../../../tracking/browser.ts';
import { deviceContext, validProperties, validPending } from '../../../tracking/core.ts';
import { studioEvents } from '../../../tracking/events.ts';
import type { StudioEvent } from '../../../tracking/events.ts';
import type { EventFields } from '../../../tracking/core.ts';
import {
  isCloudBrowserEventAllowed,
  parseTrackingRuntimeConfigResponse,
  readTrackingRuntimeConfigFromDocument,
  type BrowserTrackingRuntimeConfig,
} from '../../../shared/tracking-runtime-config.ts';
import {
  getBrowserTrackingDeviceId,
  resetBrowserTrackingDeviceIdForTests,
} from './trackingDeviceId.ts';
import {
  captureWebAttributionFromWindow,
  getWebAttribution,
} from './webAttribution.ts';
import {
  captureTracertEvent,
  configureTracert,
  detectClientType,
  flushTracert,
  getTracertStatus,
  isTracertEnabled,
  resetTracertForTests,
  setTracertEnabled,
  setTracertIdentityResetListener,
  type TrackingUserIdentity,
} from './tracertClient.ts';
import {
  registerTrackingIdentityHooks,
  resetMotionTrackingIdentity,
  resetMotionTrackingIdentityStateForTests,
  syncMotionTrackingIdentity,
} from './trackingIdentity.ts';

export type { TrackingUserIdentity };
export { resetMotionTrackingIdentity, syncMotionTrackingIdentity };

export function isDoNotTrackEnabled(): boolean {
  return typeof navigator !== 'undefined' && navigator.doNotTrack === '1';
}

export function isBrowserTrackingSuppressed(): boolean {
  return isDoNotTrackEnabled() || desktopTrackingBlocked() || configuration === 'disabled';
}

// Automatic sign-in runs before tracking may have initialized. Only create a
// device ID once tracking is confirmed enabled; hosted HTML can confirm it
// synchronously without delaying the sign-in or requesting config.
export function canAttachAutomaticSignInDeviceId(): boolean {
  if (isBrowserTrackingSuppressed()) return false;
  return configuration === 'ready' || (
    configuration === 'uninitialized' && readTrackingRuntimeConfigFromDocument()?.enabled === true
  );
}

function createNoopBrowserTracker(): ReturnType<typeof createBrowserTracking<typeof studioEvents>> {
  let isEnabled = false;
  return {
    track: () => 'disabled',
    ingest: () => 'disabled',
    flush: async () => 'disabled',
    close: async () => 'disabled',
    pending: () => 0,
    enabled: () => isEnabled,
    setEnabled: (next: boolean) => {
      isEnabled = Boolean(next);
    },
    reset: () => {},
  };
}

const tracking =
  typeof window !== 'undefined'
    ? createBrowserTracking({
        registry: studioEvents,
        endpoint: '/motion-api/tracking',
        enabled: false,
        isEnabled: () => !isDoNotTrackEnabled() && !desktopTrackingBlocked(),
        getDeviceId: () => getBrowserTrackingDeviceId(),
        getAttribution: () => getWebAttribution(),
        getClientType: detectClientType,
        onAccepted: async events => {
          const ids = events.filter(event => isDesktopAnalyticsEvent(event.event)).map(event => event.event_id);
          if (ids.length && !isBrowserTrackingSuppressed()) {
            const result = await desktopTrackingBridge()?.invoke(HOST_CAPABILITIES.TELEMETRY, 'acknowledgeAnalytics', { eventIds: ids });
            if (!result?.ok) throw new Error('NATIVE_ACK_UNAVAILABLE');
          }
        },
      })
    : createNoopBrowserTracker();

// If Tracert clears a persisted authenticated identity discovered from storage
// after reload, discard any pre-hydration queued PostHog events before device_id rotates.
setTracertIdentityResetListener(() => {
  tracking.reset();
});

let initialization: Promise<void> | undefined;
let configuration: 'uninitialized' | 'loading' | 'ready' | 'disabled' | 'unavailable' = 'uninitialized';
let controller: AbortController | undefined;
let retryAt = 0;
let posthogEnabled = true;
let allowlistEnabled = false;
let desktopDelivery: ReturnType<typeof setInterval> | undefined;
let desktopDeliveryInFlight = false;
let desktopDeliveryGeneration = 0;

async function drainDesktopAnalytics() {
  if (desktopDeliveryInFlight || !tracking.enabled() || isBrowserTrackingSuppressed()) return;
  const bridge = desktopTrackingBridge();
  if (!bridge) return;
  desktopDeliveryInFlight = true;
  const generation = desktopDeliveryGeneration;
  try {
    const receipt = await bridge.invoke<unknown[]>(HOST_CAPABILITIES.TELEMETRY, 'getAnalytics');
    if (generation !== desktopDeliveryGeneration || !receipt.ok || !Array.isArray(receipt.data) || isBrowserTrackingSuppressed()) return;
    for (const packet of receipt.data.slice(0, 16)) {
      if (validPending(studioEvents, packet) && isDesktopAnalyticsEvent(packet.event) && packet.entrypoint === 'studio') {
        tracking.ingest(packet);
      }
    }
  } catch {
    // The main process retains unacknowledged events for a later delivery.
  } finally {
    desktopDeliveryInFlight = false;
  }
}

function stopDesktopDelivery() {
  desktopDeliveryGeneration++;
  if (desktopDelivery) clearInterval(desktopDelivery);
  desktopDelivery = undefined;
}

function startDesktopDelivery() {
  const bridge = desktopTrackingBridge();
  if (!bridge || typeof bridge.capabilities !== 'function' || !tracking.enabled() || isBrowserTrackingSuppressed() || desktopDelivery) return;
  const generation = desktopDeliveryGeneration;
  void bridge.capabilities().then(capabilities => {
    if (generation !== desktopDeliveryGeneration || desktopDelivery || !tracking.enabled() || isBrowserTrackingSuppressed()) return;
    const methods = capabilities.find(cap => cap.name === HOST_CAPABILITIES.TELEMETRY && cap.status === 'available')?.methods;
    if (!methods?.includes('getAnalytics') || !methods.includes('acknowledgeAnalytics')) return;
    desktopDelivery = setInterval(() => void drainDesktopAnalytics(), 5000);
    void drainDesktopAnalytics();
  }).catch(() => {});
}


function applyRuntimeConfig(runtimeConfig: BrowserTrackingRuntimeConfig): void {
  posthogEnabled = runtimeConfig.posthogEnabled;
  allowlistEnabled = runtimeConfig.allowlistEnabled;
  tracking.setEnabled(runtimeConfig.enabled && runtimeConfig.posthogEnabled);
  configureTracert(runtimeConfig.tracert, runtimeConfig.enabled);
  configuration = runtimeConfig.enabled ? 'ready' : 'disabled';
  retryAt = 0;
  if (runtimeConfig.enabled && typeof window !== 'undefined' && !isBrowserTrackingSuppressed()) {
    captureWebAttributionFromWindow();
  }
  if (runtimeConfig.enabled) startDesktopDelivery();
}

function hydrateInjectedConfigIfPresent(): boolean {
  const injected = readTrackingRuntimeConfigFromDocument();
  if (!injected) return false;
  applyRuntimeConfig(injected);
  return true;
}

function retryDelay(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

export function initializeTracking(): Promise<void> {
  if (isDoNotTrackEnabled()) return Promise.resolve();
  if (desktopTrackingBlocked()) {
    return initializeDesktopTrackingConsent().then(allowed => {
      if (allowed && !isDoNotTrackEnabled()) return initializeTracking();
    });
  }
  if (configuration === 'disabled' || isDoNotTrackEnabled()) return Promise.resolve();
  if (configuration === 'ready') {
    if (typeof window !== 'undefined') captureWebAttributionFromWindow();
    return Promise.resolve();
  }
  if (hydrateInjectedConfigIfPresent()) return Promise.resolve();
  if (initialization) return initialization;
  if (Date.now() < retryAt) return Promise.resolve();
  const request = new AbortController(); controller = request; configuration = 'loading';
  initialization = (async () => {
    for (let attempt = 0; attempt < 3 && !request.signal.aborted; attempt++) {
      try {
        const response = await fetch('/motion-api/tracking', {
          redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(1000)]),
        });
        if (!response.ok) throw new Error('CONFIG_UNAVAILABLE');
        const raw: unknown = await response.json();
        const parsed = parseTrackingRuntimeConfigResponse(raw);
        if (!parsed) throw new Error('INVALID_CONFIG');
        if (request.signal.aborted) return;
        applyRuntimeConfig(parsed);
        return;
      } catch {
        if (request.signal.aborted) return;
        if (attempt < 2) await retryDelay(1000 * 2 ** attempt, request.signal);
      }
    }
    if (!request.signal.aborted) { configuration = 'unavailable'; retryAt = Date.now() + 30_000; }
  })().finally(() => { initialization = undefined; if (controller === request) controller = undefined; });
  return initialization;
}

export async function trackMotion<E extends StudioEvent>(event: E, properties: EventFields<typeof studioEvents[E]>) {
  // The privileged native relay owns these records and their stable IDs.
  if (isDesktopAnalyticsEvent(event)) return 'invalid' as const;
  await initializeTracking();
  if (configuration === 'unavailable' && !isDoNotTrackEnabled()) return 'config_unavailable' as const;
  if (isBrowserTrackingSuppressed()) return 'disabled' as const;

  const usePosthog = posthogEnabled && tracking.enabled();
  const useTracert = isTracertEnabled();
  if (!usePosthog && !useTracert) return 'disabled' as const;

  if (!validProperties(studioEvents, event, properties)) return 'invalid' as const;
  if (allowlistEnabled && !isCloudBrowserEventAllowed({ event, properties })) return 'disabled' as const;

  const eventId = crypto.randomUUID();
  const occurredAt = new Date();

  if (usePosthog) {
    const status = tracking.ingest({
      event,
      properties,
      event_id: eventId,
      occurred_at: occurredAt.toISOString(),
      entrypoint: 'studio',
      ...deviceContext(),
    });
    if (useTracert && (status === 'queued' || status === 'full')) {
      captureTracertEvent(event, properties as Record<string, unknown>, { eventId, occurredAt });
    }
    return status;
  }

  captureTracertEvent(event, properties as Record<string, unknown>, { eventId, occurredAt });
  return 'queued' as const;
}

export function getMotionTrackingStatus() {
  return {
    configuration,
    enabled: tracking.enabled() || isTracertEnabled(),
    pending: tracking.pending(),
    retryAfterMs: Math.max(0, retryAt - Date.now()),
  };
}

export function getMotionTrackingDiagnostics() {
  return {
    ...getMotionTrackingStatus(),
    posthogEnabled,
    allowlistEnabled,
    tracert: getTracertStatus(),
  };
}

export async function flushMotionTracking() {
  const tracertPromise = flushTracert();
  if (!posthogEnabled && isTracertEnabled()) {
    await tracertPromise;
    return 'accepted' as const;
  }
  const [receipt] = await Promise.all([tracking.flush(), tracertPromise]);
  if (receipt === 'accepted' && posthogEnabled && !tracking.enabled()) {
    // Same-origin PostHog receipt returned `{ enabled: false }`; mirror disablement to Tracert.
    setTracertEnabled(false);
  }
  return receipt;
}

export function setMotionTrackingEnabled(enabled: boolean) {
  controller?.abort(); retryAt = 0;
  if (desktopTrackingBridge()) {
    setDesktopTrackingConsent(enabled);
    stopDesktopDelivery();
    tracking.setEnabled(false);
    setTracertEnabled(false);
    configuration = enabled ? 'uninitialized' : 'disabled';
    if (enabled) void initializeTracking();
    return;
  }
  tracking.setEnabled(enabled && posthogEnabled);
  setTracertEnabled(enabled);
  configuration = enabled ? 'ready' : 'disabled';
}

registerTrackingIdentityHooks({
  onBeforeSync: () => {
    if (configuration === 'uninitialized' && !isBrowserTrackingSuppressed()) {
      hydrateInjectedConfigIfPresent();
    }
  },
  onReset: () => {
    tracking.reset();
  },
});

export function resetMotionTrackingForTests() {
  controller?.abort();
  setDesktopTrackingConsent(undefined);
  stopDesktopDelivery();
  controller = undefined;
  initialization = undefined;
  configuration = 'uninitialized';
  retryAt = 0;
  posthogEnabled = true;
  allowlistEnabled = false;
  resetMotionTrackingIdentityStateForTests();
  tracking.reset();
  tracking.setEnabled(false);
  resetTracertForTests();
  resetBrowserTrackingDeviceIdForTests();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    void tracking.flush();
    void flushTracert();
  });
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      void tracking.flush();
      void flushTracert();
    }
  });
}

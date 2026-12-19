import { HOST_CAPABILITIES, type UniversalHostBridge } from '../../../shared/desktop-contract.ts';
import { getDesktopHostBridge } from '../utils/desktopHostBridge';
import type { DesktopTelemetrySummary } from '../../../shared/desktop-telemetry.ts';

let enabled: boolean | undefined;
let initialization: Promise<boolean> | undefined;
let generation = 0;
const consentListeners = new Set<(allowed: boolean) => void>();

export function desktopTrackingBridge(): UniversalHostBridge | undefined {
  return getDesktopHostBridge();
}

export function desktopTrackingBlocked(): boolean {
  return Boolean(desktopTrackingBridge()) && enabled !== true;
}

export async function readDesktopTrackingPreference() {
  const bridge = desktopTrackingBridge();
  if (!bridge) throw new Error('DESKTOP_TELEMETRY_UNAVAILABLE');
  const result = await bridge.invoke<DesktopTelemetrySummary>(HOST_CAPABILITIES.TELEMETRY, 'getSummary');
  if (!result.ok || typeof result.data.enabled !== 'boolean') throw new Error('DESKTOP_TELEMETRY_UNAVAILABLE');
  return result.data;
}

export function initializeDesktopTrackingConsent(): Promise<boolean> {
  if (!desktopTrackingBridge()) return Promise.resolve(true);
  if (enabled !== undefined) return Promise.resolve(enabled);
  if (!initialization) {
    const started = generation;
    initialization = readDesktopTrackingPreference()
      .then(result => {
        if (started === generation) enabled = result.enabled;
        return enabled === true;
      })
      .catch(() => false)
      .finally(() => { initialization = undefined; });
  }
  return initialization;
}

export function setDesktopTrackingConsent(next: boolean | undefined): void {
  generation++;
  enabled = next;
  for (const listener of consentListeners) listener(next === true);
}

export function subscribeDesktopTrackingConsent(listener: (allowed: boolean) => void): () => void {
  consentListeners.add(listener);
  return () => { consentListeners.delete(listener); };
}

import type { UniversalHostBridge } from '../../../shared/desktop-contract';

declare global {
  interface Window {
    __OPENMOTION_HOST__?: UniversalHostBridge;
  }
}

/** Only the Electron preload installs a complete universal bridge on window. */
export function getDesktopHostBridge(): UniversalHostBridge | undefined {
  try {
    if (typeof window === 'undefined') return undefined;
    const bridge = window.__OPENMOTION_HOST__;
    if (bridge && typeof bridge.info === 'function' &&
      typeof bridge.capabilities === 'function' && typeof bridge.invoke === 'function' &&
      typeof bridge.subscribe === 'function') return bridge;
  } catch {
    // Restricted global access is not evidence of a desktop host.
  }
  return undefined;
}

export function hasDesktopHostBridge(): boolean {
  return Boolean(getDesktopHostBridge());
}

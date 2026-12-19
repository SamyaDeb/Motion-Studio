import type { Registry } from './core.ts';

const shell = { shell_version: 'code', release_channel: ['stable', 'test', 'dev'] } as const;

// Native lifecycle records are forwarded by the Studio renderer using the existing
// same-origin tracking transport. Never include stack traces, URLs or account data.
export const desktopAnalyticsEvents = {
  desktop_launch_result: {
    producers: ['studio'],
    fields: { ...shell, outcome: ['ok', 'timeout', 'network_error', 'error'], duration_ms: 'integer' },
    required: ['shell_version', 'release_channel', 'outcome', 'duration_ms'],
  },
  desktop_auth_handoff_result: {
    producers: ['studio'],
    fields: { ...shell, outcome: ['authenticated', 'cancelled', 'timeout', 'error', 'fallback'], duration_ms: 'integer' },
    required: ['shell_version', 'release_channel', 'outcome', 'duration_ms'],
  },
  desktop_crash_event: {
    producers: ['studio'],
    fields: { ...shell, crash_kind: ['unclean_exit', 'renderer_gone', 'child_process_gone', 'uncaught_exception'] },
    required: ['shell_version', 'release_channel', 'crash_kind'],
  },
} as const satisfies Registry & Record<string, { producers: readonly ['studio'] }>;

export type DesktopAnalyticsEvent = keyof typeof desktopAnalyticsEvents;
export const isDesktopAnalyticsEvent = (event: string): event is DesktopAnalyticsEvent =>
  Object.hasOwn(desktopAnalyticsEvents, event);

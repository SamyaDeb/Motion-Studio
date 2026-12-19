/** AMR internal One Tap challenge lifetime (AMR #1447). */
export const ONE_TAP_CHALLENGE_TTL_SEC = 15 * 60;

// Bounded diagnostic dimensions shared by the AMR adapter, Studio and telemetry registry.
// Never forward raw upstream error text as a diagnostic reason.
export const ONE_TAP_UPSTREAM_FAILURE_REASONS = [
  'upstream_timeout',
  'upstream_network_error',
  'upstream_http_error',
  'upstream_invalid_response',
  'not_configured',
] as const;

export type OneTapUpstreamFailureReason = (typeof ONE_TAP_UPSTREAM_FAILURE_REASONS)[number];

export const ONE_TAP_REQUEST_FAILURE_REASONS = [
  ...ONE_TAP_UPSTREAM_FAILURE_REASONS,
  'browser_timeout',
  'cancelled',
  'network_error',
  'http_error',
  'invalid_response',
  'challenge_expired',
] as const;

export type OneTapRequestFailureReason = (typeof ONE_TAP_REQUEST_FAILURE_REASONS)[number];

export function isOneTapUpstreamFailureReason(value: unknown): value is OneTapUpstreamFailureReason {
  return ONE_TAP_UPSTREAM_FAILURE_REASONS.some(reason => reason === value);
}

export function isOneTapHttpStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;
}

/**
 * Canonical 21-parameter web & cross-site attribution contract for OpenMotion Cloud Web
 * (`apps.open-design.ai`), aligned with `od-site-attribution` (OPEND-6446 / AMR PR #1581).
 *
 * Tiered maximum lengths (never use a flat 128/256 truncation that drops long ad ClickIDs):
 * - 512 chars: gclid, gbraid, wbraid, _gl
 * - 256 chars: twclid, fbclid, ttclid, msclkid, dclid, li_fat_id
 * - 150 chars: utm_* (incl. utm_id), gad_*, gads_*, od_*, referring_domain, landing_path
 */

export const ATTRIBUTION_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'gclid',
  'gbraid',
  'wbraid',
  'dclid',
  'gad_source',
  'gad_campaignid',
  'gads_adgroup_id',
  'gads_creative_id',
  'gads_keyword',
  'msclkid',
  'fbclid',
  'ttclid',
  'twclid',
  'li_fat_id',
  '_gl',
] as const;

export type AttributionKey = (typeof ATTRIBUTION_KEYS)[number];
export type AttributionMap = Partial<Record<AttributionKey, string>>;

export interface BrowserAttribution extends AttributionMap {
  referring_domain?: string;
  landing_path?: string;
}

export const ATTRIBUTION_KEY_SET: ReadonlySet<string> = new Set<string>(ATTRIBUTION_KEYS);

export const OD_ATTRIBUTION_KEYS = [
  'od_origin',
  'od_entry_source',
  'od_entry_id',
  'od_entry_at',
  'od_campaign_id',
  'od_placement_id',
  'od_conversion_source',
] as const;

export type OdAttributionKey = (typeof OD_ATTRIBUTION_KEYS)[number];

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9.-]{0,148}[a-z0-9])?$/;

export function maxAttributionLength(key: string): number {
  if (key === 'gclid' || key === 'gbraid' || key === 'wbraid' || key === '_gl') {
    return 512;
  }
  if (
    key === 'twclid' ||
    key === 'fbclid' ||
    key === 'ttclid' ||
    key === 'msclkid' ||
    key === 'dclid' ||
    key === 'li_fat_id'
  ) {
    return 256;
  }
  return 150;
}

/**
 * Validates and trims a single attribution value against its tiered length limit.
 * Rejects empty strings, ASCII control characters, and values exceeding the tier maximum.
 */
export function sanitizeAttributionValue(key: string, raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxAttributionLength(key) || CONTROL_CHAR_RE.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/**
 * Extracts a safe lowercase hostname from a URL or bare hostname, excluding the site's own host.
 */
export function sanitizeReferringDomain(raw: unknown, ownHostname?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || CONTROL_CHAR_RE.test(trimmed)) return undefined;
  let host = trimmed.toLowerCase();
  if (host.includes('://')) {
    try {
      host = new URL(trimmed).hostname.toLowerCase();
    } catch {
      return undefined;
    }
  } else {
    host = host.split(/[/?#]/)[0]?.replace(/:\d+$/, '') ?? '';
  }
  if (!host || host.length > 150 || !HOSTNAME_RE.test(host) || !host.includes('.')) {
    return undefined;
  }
  const own = ownHostname?.trim().toLowerCase();
  if (own && host === own) return undefined;
  return host;
}

/**
 * Sanitizes a landing pathname (no query string or hash, leading slash, max 150 chars).
 */
export function sanitizeLandingPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return undefined;
  const pathOnly = trimmed.split(/[?#]/)[0] ?? '';
  if (!pathOnly.startsWith('/') || pathOnly.length > 150) return undefined;
  return pathOnly;
}

export function extractAttributionFromSearchParams(params: URLSearchParams): AttributionMap {
  const out: AttributionMap = {};
  for (const key of ATTRIBUTION_KEYS) {
    const val = sanitizeAttributionValue(key, params.get(key));
    if (val) out[key] = val;
  }
  return out;
}

export function sanitizeBrowserAttribution(raw: unknown, ownHostname?: string | null): BrowserAttribution | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: BrowserAttribution = {};
  for (const key of ATTRIBUTION_KEYS) {
    const val = sanitizeAttributionValue(key, obj[key]);
    if (val) out[key] = val;
  }
  const refDomain = sanitizeReferringDomain(
    obj.referring_domain ?? obj.$referring_domain ?? obj.referringDomain,
    ownHostname,
  );
  if (refDomain) out.referring_domain = refDomain;
  const landingPath = sanitizeLandingPath(obj.landing_path ?? obj.landingPath);
  if (landingPath) out.landing_path = landingPath;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Parses the shared `od_attr` cookie value written by `open-design.ai` (`{ s, m, c, ct, tm, lp, ref }`)
 * or by `apps.open-design.ai` (compact + full 21-param keys).
 */
export function parseOdAttrCookieValue(raw: string | null | undefined, ownHostname?: string | null): BrowserAttribution {
  if (!raw) return {};
  const tryDecode = (input: string): string => {
    try {
      return decodeURIComponent(input);
    } catch {
      return input;
    }
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(tryDecode(raw));
  } catch {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const obj = parsed as Record<string, unknown>;
  const out: BrowserAttribution = {};

  const aliases: Partial<Record<AttributionKey, unknown>> = {
    utm_source: obj.utm_source ?? obj.utmSource ?? obj.s,
    utm_medium: obj.utm_medium ?? obj.utmMedium ?? obj.m,
    utm_campaign: obj.utm_campaign ?? obj.utmCampaign ?? obj.c,
    utm_content: obj.utm_content ?? obj.utmContent ?? obj.ct,
    utm_term: obj.utm_term ?? obj.utmTerm ?? obj.tm,
    utm_id: obj.utm_id ?? obj.utmId,
  };
  for (const key of ATTRIBUTION_KEYS) {
    const rawVal = key in aliases ? aliases[key] : obj[key];
    const val = sanitizeAttributionValue(key, rawVal);
    if (val) out[key] = val;
  }
  const refDomain = sanitizeReferringDomain(
    obj.referring_domain ?? obj.referringDomain ?? obj.ref,
    ownHostname,
  );
  if (refDomain) {
    out.referring_domain = refDomain;
  }
  const landingPath = sanitizeLandingPath(obj.landing_path ?? obj.landingPath ?? obj.lp);
  if (landingPath) {
    out.landing_path = landingPath;
  }
  return out;
}

export function hasExternalAttribution(attr: BrowserAttribution | null | undefined): boolean {
  if (!attr) return false;
  if (attr.referring_domain) return true;
  return ATTRIBUTION_KEYS.some((key) => Boolean(attr[key]));
}

export function resolveEffectiveAttributionSource(
  attr: BrowserAttribution | null | undefined,
  fallbackSource: string | null = 'openmotion_web',
): { utmSource: string | null; utmMedium?: string } {
  if (!attr) {
    return { utmSource: fallbackSource };
  }
  if (attr.utm_source) {
    return { utmSource: attr.utm_source, ...(attr.utm_medium ? { utmMedium: attr.utm_medium } : {}) };
  }
  if (attr.gclid || attr.gbraid || attr.wbraid || attr.dclid || attr.gad_source || attr.gad_campaignid) {
    return { utmSource: 'google_ads', utmMedium: attr.utm_medium ?? 'cpc' };
  }
  if (attr.twclid) {
    return { utmSource: 'x_ads', utmMedium: attr.utm_medium ?? 'cpc' };
  }
  if (attr.fbclid) {
    return { utmSource: 'meta_ads', utmMedium: attr.utm_medium ?? 'cpc' };
  }
  if (attr.ttclid) {
    return { utmSource: 'tiktok_ads', utmMedium: attr.utm_medium ?? 'cpc' };
  }
  if (attr.msclkid) {
    return { utmSource: 'bing_ads', utmMedium: attr.utm_medium ?? 'cpc' };
  }
  if (attr.li_fat_id) {
    return { utmSource: 'linkedin_ads', utmMedium: attr.utm_medium ?? 'cpc' };
  }
  if (attr.referring_domain) {
    return { utmSource: attr.referring_domain, utmMedium: attr.utm_medium ?? 'referrer' };
  }
  return { utmSource: fallbackSource, ...(attr.utm_medium ? { utmMedium: attr.utm_medium } : {}) };
}

/**
 * Builds PostHog-ready attribution properties from sanitized browser attribution.
 */
export function toPosthogAttributionProperties(
  attr: BrowserAttribution | null | undefined,
  fallbackSource: string | null = 'openmotion_web',
): Record<string, string | null> {
  const { utmSource, utmMedium } = resolveEffectiveAttributionSource(attr, fallbackSource);
  const props: Record<string, string | null> = {
    utm_source: utmSource,
    od_utm_source: utmSource,
  };
  if (utmMedium) props.utm_medium = utmMedium;
  if (!attr) return props;
  for (const key of ATTRIBUTION_KEYS) {
    if (key === 'utm_source' || key === 'utm_medium') continue;
    const val = attr[key];
    if (val) props[key] = val;
  }
  if (attr.referring_domain) {
    props.referring_domain = attr.referring_domain;
    props.$referring_domain = attr.referring_domain;
  }
  if (attr.landing_path) {
    props.landing_path = attr.landing_path;
  }
  return props;
}

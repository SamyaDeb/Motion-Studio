export const DEFAULT_OPENDESIGN_ORIGIN = 'https://open-design.ai';
export const DEFAULT_OPENDESIGN_CONSOLE_URL = `${DEFAULT_OPENDESIGN_ORIGIN}/cloud`;
export const DEFAULT_OPENDESIGN_PRICING_URL = `${DEFAULT_OPENDESIGN_ORIGIN}/pricing`;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.$/, '');
}

function isIpLiteral(hostname: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':');
}

function parseSafeHttpUrl(raw?: string | null): URL | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Derive the matching OpenDesign site origin from the current OpenMotion host when no explicit
 * console/pricing override is configured:
 * - `openmotion.<base-domain>` / `*.openmotion.<base-domain>` (multi-label base domain) -> `https://open-design.<base-domain>`
 * - `*.open-design.<base-domain>` (multi-label base domain) -> `https://open-design.<base-domain>`
 * - `staging.open-design.ai` / `*.staging.open-design.ai` -> `https://staging.open-design.ai`
 * - `open-design.ai` / `*.open-design.ai` -> `https://open-design.ai`
 * - Loopback, IP literals, single-label or unrelated hosts -> `https://open-design.ai`
 */
export function deriveOpenDesignOriginFromHostname(hostname?: string | null): string {
  if (!hostname) return DEFAULT_OPENDESIGN_ORIGIN;
  const host = normalizeHostname(hostname);
  if (!host || LOOPBACK_HOSTS.has(host) || isIpLiteral(host)) {
    return DEFAULT_OPENDESIGN_ORIGIN;
  }

  if (host === 'staging.open-design.ai' || host.endsWith('.staging.open-design.ai')) {
    return 'https://staging.open-design.ai';
  }
  if (host === 'open-design.ai' || host.endsWith('.open-design.ai')) {
    return DEFAULT_OPENDESIGN_ORIGIN;
  }

  const openDesignDomainMatch = host.match(/^(?:.+\.)?open-design\.([^.]+\..+)$/);
  if (openDesignDomainMatch) {
    return `https://open-design.${openDesignDomainMatch[1]}`;
  }

  const openMotionDomainMatch = host.match(/^(?:.+\.)?openmotion\.([^.]+\..+)$/);
  if (openMotionDomainMatch) {
    return `https://open-design.${openMotionDomainMatch[1]}`;
  }

  return DEFAULT_OPENDESIGN_ORIGIN;
}

export function deriveOpenDesignConsoleUrlFromOrigin(originOrUrl?: string | null): string {
  const parsed = parseSafeHttpUrl(originOrUrl);
  if (!parsed) return DEFAULT_OPENDESIGN_CONSOLE_URL;
  return `${deriveOpenDesignOriginFromHostname(parsed.hostname)}/cloud`;
}

export function deriveOpenDesignPricingOrigin(options: {
  pricingUrl?: string | null;
  consoleUrl?: string | null;
  currentOrigin?: string | null;
} = {}): string {
  const pricing = parseSafeHttpUrl(options.pricingUrl);
  if (pricing) return pricing.origin;
  const consoleBase = parseSafeHttpUrl(options.consoleUrl);
  if (consoleBase) return consoleBase.origin;
  const current = parseSafeHttpUrl(options.currentOrigin);
  if (current) return deriveOpenDesignOriginFromHostname(current.hostname);
  return DEFAULT_OPENDESIGN_ORIGIN;
}

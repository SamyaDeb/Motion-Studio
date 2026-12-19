import type { AppConfig } from '../infra/config.ts';

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname.toLowerCase());
}

/** Parse a Host header value strictly. Anything that is not exactly `name[:port]` is rejected. */
function parseHost(raw: string, protocol: string): URL | null {
  const value = raw.trim().toLowerCase();
  if (!value || !/^(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/.test(value)) return null;
  try {
    return new URL(`${protocol}//${value}`);
  } catch {
    return null;
  }
}

/** Hosts that can name an isolated, untrusted content origin rather than the app. */
export function isolatedContentOrigins(config: AppConfig): URL[] {
  const app = new URL(config.APP_PUBLIC_ORIGIN);
  return [config.PREVIEW_PUBLIC_ORIGIN, config.GAME_PLAY_PUBLIC_ORIGIN]
    .filter((origin): origin is string => Boolean(origin))
    .map(origin => new URL(origin))
    .filter(origin => origin.host !== app.host);
}

export interface RequestGuard {
  /** True when the request was addressed to a host this deployment serves. */
  hasTrustedHost(request: Request): boolean;
  /**
   * True when a request without credentials may use the local dev identity.
   * Browsers attach Origin to every cross-origin write and Fetch Metadata to
   * every request, so a hostile page cannot pass; CLI clients send neither.
   */
  mayUseAmbientIdentity(request: Request): boolean;
}

/**
 * Rejects DNS rebinding (a foreign Host that resolves here) and cross-origin use
 * of the unauthenticated dev identity. `AUTH_MODE=dev` has no trusted proxy, so
 * only the raw Host counts there; OIDC deployments may sit behind a proxy that
 * rewrites Host, so a trusted X-Forwarded-Host is accepted when hops are configured.
 */
export function createRequestGuard(config: AppConfig): RequestGuard {
  const app = new URL(config.APP_PUBLIC_ORIGIN);
  const appIsLoopback = isLoopbackHostname(app.hostname);
  const isolated = isolatedContentOrigins(config);
  const isolatedHosts = new Set(isolated.map(origin => origin.host));
  const appHosts = new Set([
    app.host,
    ...(config.OIDC_TRUSTED_HOSTS ?? []).map(item => new URL(item.origin).host),
    ...[config.APP_REDIRECT_FROM_HOSTS, config.APP_ALLOWED_HOSTS]
      .flatMap(list => (list ?? '').split(','))
      .map(host => parseHost(host, app.protocol)?.host)
      .filter((host): host is string => Boolean(host)),
  ]);

  const isAppHost = (host: URL): boolean =>
    !isolatedHosts.has(host.host) &&
    (appHosts.has(host.host) || (appIsLoopback && isLoopbackHostname(host.hostname)));

  const isServedHost = (raw: string): boolean => {
    const host = parseHost(raw, app.protocol);
    if (!host) return false;
    return isAppHost(host) || isolated.some(origin => parseHost(raw, origin.protocol)?.host === origin.host);
  };

  return {
    hasTrustedHost(request) {
      const raw = request.headers.get('host');
      // HTTP servers reject a request without Host; only in-process callers omit it.
      if (raw === null) return true;
      if (isServedHost(raw)) return true;
      if (config.AUTH_MODE === 'dev' || config.TRUST_PROXY_HOPS === 0) return false;
      const forwarded = request.headers.get('x-forwarded-host')?.split(',')[0];
      return Boolean(forwarded && isServedHost(forwarded));
    },

    mayUseAmbientIdentity(request) {
      const origin = request.headers.get('origin');
      if (origin !== null) {
        if (origin === app.origin) return true;
        const host = parseHost(request.headers.get('host') ?? '', app.protocol);
        return Boolean(host && isAppHost(host) && origin === host.origin);
      }
      const site = request.headers.get('sec-fetch-site')?.toLowerCase();
      if (!site || site === 'same-origin' || site === 'none') return true;
      // Following a link to a page is harmless: the linking site cannot read or frame the result.
      return (request.method === 'GET' || request.method === 'HEAD') &&
        request.headers.get('sec-fetch-mode') === 'navigate' &&
        request.headers.get('sec-fetch-dest') === 'document';
    },
  };
}

import {
  DEFAULT_OPENDESIGN_CONSOLE_URL,
  DEFAULT_OPENDESIGN_ORIGIN,
  deriveOpenDesignConsoleUrlFromOrigin,
  deriveOpenDesignPricingOrigin,
} from '../../../shared/opendesign-urls';
import { appendWebAttributionParams, getWebAttribution } from './webAttribution';

/** What the account page promises about multimodal generation, and the optional campaign shown beside it. */
export const MULTIMODAL_CAPABILITIES = [
  { icon: 'image-line', label: 'Images' },
  { icon: 'film-line', label: 'Video' },
  { icon: 'voiceprint-line', label: 'Voiceover' },
  { icon: 'music-2-line', label: 'Music' },
] as const;

export type AccountOffer = { title: string; detail?: string; startsAt: string; endsAt?: string };

/**
 * The note beside the sign-in and upgrade guides: the lowest price that includes multimodal generation. Plus is the
 * lowest plan with image, video and audio models (Free and Go have none), and its standing annual price is $168 a
 * year, $14 a month billed yearly (open-design.ai/pricing, read 2026-11-21; Pro $840, Max $1,680 a year). No price is delivered to
 * Studio by Prism or AMR, so update this copy in settings-ui.json for every locale when that price changes. A
 * time-limited campaign sets `endsAt`.
 */
export const ACCOUNT_OFFER: AccountOffer | null = {
  title: 'Multimodal from $14/mo',
  startsAt: '2026-11-19T00:00:00Z',
};

export const DEFAULT_CONSOLE_URL = DEFAULT_OPENDESIGN_ORIGIN;

function readRuntimeMetaUrl(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const content = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content?.trim();
  if (!content || /[\x00-\x1f\x7f]/.test(content)) return null;
  try {
    const parsed = new URL(content);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
      return null;
    }
    return content;
  } catch {
    return null;
  }
}

/**
 * Default OpenDesign console URL for the current deployment:
 * 1. Runtime `<meta name="openmotion-console-url">` injected by the Cloud API server.
 * 2. Derived from `window.location.origin` (e.g. `openmotion.<domain>` -> `https://open-design.<domain>/cloud`).
 * 3. Production fallback `https://open-design.ai/cloud`.
 */
export function resolveDefaultConsoleUrl(): string {
  const fromMeta = readRuntimeMetaUrl('openmotion-console-url');
  if (fromMeta) return fromMeta;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return deriveOpenDesignConsoleUrlFromOrigin(window.location.origin);
  }
  return DEFAULT_OPENDESIGN_CONSOLE_URL;
}

/**
 * Default OpenDesign pricing origin for the current deployment:
 * 1. Runtime `<meta name="openmotion-pricing-url">` origin.
 * 2. Runtime `<meta name="openmotion-console-url">` origin.
 * 3. Derived from `window.location.origin`.
 * 4. Production fallback `https://open-design.ai`.
 */
export function resolveDefaultPricingOrigin(): string {
  return deriveOpenDesignPricingOrigin({
    pricingUrl: readRuntimeMetaUrl('openmotion-pricing-url'),
    consoleUrl: readRuntimeMetaUrl('openmotion-console-url'),
    currentOrigin: typeof window !== 'undefined' ? window.location?.origin : undefined,
  });
}

export function buildSubscriptionUrl(
  consoleUrl?: string | null,
  entrySource = 'openmotion_manage_subscription',
  options?: {
    useUpgradeHandoff?: boolean;
    targetPath?: string;
    requireAuth?: boolean;
    expectedAppUserId?: string | null;
  },
): string {
  const params = new URLSearchParams({
    billing: 'plan',
    od_origin: 'openmotion',
    od_entry_source: entrySource,
    od_entry_id: crypto.randomUUID(),
    od_entry_at: new Date().toISOString(),
  });
  if (options?.useUpgradeHandoff) {
    const baseOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : DEFAULT_CONSOLE_URL;
    const handoff = new URL('/auth/upgrade-handoff', baseOrigin);
    if (options.targetPath) {
      handoff.searchParams.set('targetPath', options.targetPath);
    }
    if (options.requireAuth) {
      handoff.searchParams.set('requireAuth', '1');
      if (options.expectedAppUserId) {
        handoff.searchParams.set('expectedAppUserId', options.expectedAppUserId);
      }
    }
    for (const [key, value] of params.entries()) {
      handoff.searchParams.set(key, value);
    }
    const webAttr = getWebAttribution();
    if (webAttr) {
      appendWebAttributionParams(handoff.searchParams, { attribution: webAttr });
    }
    return handoff.href;
  }
  const resolvedBase = (consoleUrl || resolveDefaultConsoleUrl()).replace(/\/+$/, '');
  const dashboardUrl = resolvedBase.endsWith('/dashboard') ? resolvedBase : `${resolvedBase}/dashboard`;
  const url = new URL(dashboardUrl);
  url.search = params.toString();
  return url.href;
}

/**
 * The `od_entry_id` carried by a subscription address from `buildSubscriptionUrl` (direct or through the upgrade handoff).
 * Every call mints a fresh id, so a click reports the id of the address it actually opens as `entry_id`; that joins the
 * OpenMotion click to the Pricing visit and payment AMR attributes to it.
 */
export function subscriptionEntryId(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  try {
    return new URL(href, DEFAULT_CONSOLE_URL).searchParams.get('od_entry_id') || undefined;
  } catch {
    return undefined;
  }
}

export function activeAccountOffer(now = Date.now(), offer = ACCOUNT_OFFER) {
  if (!offer || now < Date.parse(offer.startsAt)) return null;
  return offer.endsAt === undefined || now <= Date.parse(offer.endsAt) ? offer : null;
}

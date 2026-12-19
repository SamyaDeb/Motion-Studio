// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import {
  activeAccountOffer,
  buildSubscriptionUrl,
  resolveDefaultConsoleUrl,
  resolveDefaultPricingOrigin,
  subscriptionEntryId,
  type AccountOffer,
} from './accountOffer';
import { campaignPricingUrl } from './campaignAttribution';

afterEach(() => {
  document.head.querySelectorAll('meta[name="openmotion-console-url"], meta[name="openmotion-pricing-url"]').forEach(el => el.remove());
  window.history.replaceState(null, '', '/');
});

const campaign: AccountOffer = { title: 'Multimodal from $14/mo', detail: 'detail', startsAt: '2026-11-27T00:00:00Z', endsAt: '2026-12-04T23:59:59Z' };

it('shows a campaign only inside its window, including both boundaries', () => {
  expect(activeAccountOffer(Date.parse('2026-11-26T23:59:59Z'), campaign)).toBeNull();
  expect(activeAccountOffer(Date.parse('2026-11-27T00:00:00Z'), campaign)).toBe(campaign);
  expect(activeAccountOffer(Date.parse('2026-12-04T23:59:59Z'), campaign)).toBe(campaign);
  expect(activeAccountOffer(Date.parse('2026-12-05T00:00:00Z'), campaign)).toBeNull();
});

it('keeps a standing offer without an end date and hides a disabled one', () => {
  const standing = { ...campaign, endsAt: undefined };
  expect(activeAccountOffer(Date.parse('2030-01-01T00:00:00Z'), standing)).toBe(standing);
  expect(activeAccountOffer(Date.parse('2026-12-01T00:00:00Z'), null)).toBeNull();
});

it('reads the entry id of a direct or handoff subscription address', () => {
  const direct = buildSubscriptionUrl('https://open-design.ai/cloud');
  expect(subscriptionEntryId(direct)).toBe(new URL(direct).searchParams.get('od_entry_id'));
  const handoff = buildSubscriptionUrl('https://open-design.ai', 'openmotion_manage_subscription', { useUpgradeHandoff: true, targetPath: '/dashboard' });
  expect(subscriptionEntryId(handoff)).toBe(new URL(handoff).searchParams.get('od_entry_id'));
  expect(subscriptionEntryId(direct)).not.toBe(subscriptionEntryId(handoff));
  expect(subscriptionEntryId('https://open-design.ai/dashboard?billing=plan')).toBeUndefined();
  expect(subscriptionEntryId('')).toBeUndefined();
});
it('derives default console and pricing URLs from runtime meta tags and current deployment host', () => {
  // Without meta tags on localhost, falls back to production OpenDesign
  expect(resolveDefaultConsoleUrl()).toBe('https://open-design.ai/cloud');
  expect(resolveDefaultPricingOrigin()).toBe('https://open-design.ai');

  // Runtime meta tags injected by Cloud API take precedence
  const consoleMeta = document.createElement('meta');
  consoleMeta.name = 'openmotion-console-url';
  consoleMeta.content = 'https://open-design.example.net/cloud';
  document.head.append(consoleMeta);

  expect(resolveDefaultConsoleUrl()).toBe('https://open-design.example.net/cloud');
  expect(resolveDefaultPricingOrigin()).toBe('https://open-design.example.net');
  const defaultSub = new URL(buildSubscriptionUrl(undefined));
  expect(defaultSub.origin + defaultSub.pathname).toBe('https://open-design.example.net/cloud/dashboard');
  expect(defaultSub.searchParams.get('billing')).toBe('plan');
  const zhPricing = new URL(campaignPricingUrl('zh-CN', 'openmotion_bf_banner', 'e-test', new Date('2026-11-22T00:00:00Z')));
  expect(zhPricing.origin + zhPricing.pathname).toBe('https://open-design.example.net/zh/pricing/');

  // Explicit pricing meta overrides console origin for pricing links
  const pricingMeta = document.createElement('meta');
  pricingMeta.name = 'openmotion-pricing-url';
  pricingMeta.content = 'https://pricing.example.net/pricing';
  document.head.append(pricingMeta);

  expect(resolveDefaultPricingOrigin()).toBe('https://pricing.example.net');
  const enPricing = new URL(campaignPricingUrl('en', 'openmotion_header_pricing', 'e-test2', new Date('2026-11-22T00:00:00Z')));
  expect(enPricing.origin + enPricing.pathname).toBe('https://pricing.example.net/pricing/');
});

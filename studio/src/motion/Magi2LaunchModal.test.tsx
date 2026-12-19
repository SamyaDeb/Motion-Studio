// @vitest-environment happy-dom
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, translate } from '../i18n/I18n';
import campaignUi from '../i18n/campaign-ui.json';
import { languages, type Locale } from '../i18n/manifest';
import {
  MAGI2_MODAL_COPY_MESSAGES,
  MAGI2_MODAL_COUNTDOWN_CONTEXT,
  MAGI2_MODAL_DISMISSED_STORAGE_NAME,
  MAGI2_MODAL_SEEN_COOKIE,
  MAGI2_MODAL_VIDEO_URL,
  OPENGAME_DISCOUNT_MODAL_COPY_MESSAGES,
  OPENGAME_IMAGE_MODAL_COPY_MESSAGES,
  buildMagi2ConsolePlanUrl,
  isMagi2ModalOpen,
  modalArmHookId,
  readMagi2CountdownParts,
  resolveMagi2ModalArm,
  resolveMagi2ModalCopy,
  shouldSkipExploreHeroIntro,
} from './magi2LaunchModalConfig';
import { REGISTERED_ENTRY_SOURCE } from './campaignAttribution';

const mockAccountState = vi.hoisted(() => ({
  account: null as {
    state: string;
    plan?: string;
    billingUnavailable?: boolean;
    mediaEntitlement?: 'included' | 'not-included' | 'unknown';
    consoleUrl?: string;
  } | null,
  error: false,
  locale: 'zh-CN' as Locale,
}));

vi.mock('./AccountSettings', () => ({
  useAccountSummary: () => ({
    account: mockAccountState.account,
    error: mockAccountState.error,
    refresh: vi.fn(),
    setAccount: vi.fn(),
  }),
}));
vi.mock('./tracking', () => ({ trackMotion: vi.fn() }));
vi.mock('./entitlementModalBus', () => ({ markExternalCheckoutPending: vi.fn() }));

import { ExploreBlackFridayHero, resetBlackFridayHeroImpression } from './ExploreBlackFridayHero';
import { MAGI2_MODAL_EXIT_MS, Magi2LaunchModal } from './Magi2LaunchModal';
import { markExternalCheckoutPending } from './entitlementModalBus';
import { trackMotion } from './tracking';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function clearCookies() {
  for (const cookie of document.cookie.split(';')) {
    const name = cookie.split('=')[0]?.trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  }
}

function renderWithI18n(node: React.ReactNode, locale: Locale = mockAccountState.locale) {
  act(() => {
    root.render(<I18nProvider initialLocale={locale}>{node}</I18nProvider>);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-27T12:00:00+08:00'));
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) =>
    window.setTimeout(() => cb(performance.now()), 16),
  );
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
    window.clearTimeout(id);
  });
  clearCookies();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  delete document.documentElement.dataset.magi2ModalOpen;
  resetBlackFridayHeroImpression();
  mockAccountState.account = null;
  mockAccountState.error = false;
  mockAccountState.locale = 'zh-CN';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearCookies();
  window.sessionStorage.clear();
  window.localStorage.clear();
  delete document.documentElement.dataset.magi2ModalOpen;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Magi2LaunchModal logic & assets', () => {
  it('provides complete localized copy across all 11 supported locales for default image_unlimited, annual_discount, and magi2 arms', () => {
    expect(languages).toHaveLength(11);
    const enDefault = resolveMagi2ModalCopy('en', (msg, vals, ctx) => translate('en', msg, vals, ctx));
    expect(enDefault.eyebrow).toBe('7 Days Unlimited!');
    expect(enDefault.headline).toBe('Game Assets · 7 Days Unlimited Images');
    expect(enDefault.cta).toBe('Start Unlimited');
    expect(enDefault.countdownPrefix).toBe('Ends in');
    expect(enDefault.description.some(s => s.strong && s.text === 'Go Pro or Go Max')).toBe(true);

    const enMagi2 = resolveMagi2ModalCopy('en', (msg, vals, ctx) => translate('en', msg, vals, ctx), 'magi2');
    expect(enMagi2.headline).toBe('First Launch · MAGI-2');
    expect(enMagi2.description.some(s => s.strong && s.text === 'any annual plan')).toBe(true);

    const enDiscount = resolveMagi2ModalCopy('en', (msg, vals, ctx) => translate('en', msg, vals, ctx), 'annual_discount');
    expect(enDiscount.eyebrow).toBe('Lowest Price of the Year');
    expect(enDiscount.headline).toBe('Keep Building Without Running Out of Quota');
    expect(enDiscount.cta).toBe('Claim 50% Off');

    // Ensure the modal countdown context does not clobber BlackFridayTopBanner's "Ends in".
    expect(translate('zh-CN', 'Ends in')).toBe('距结束');
    expect(translate('zh-CN', 'Ends in', undefined, MAGI2_MODAL_COUNTDOWN_CONTEXT)).toBe('黑五限时');

    const armSpecs = [
      { arm: 'image_unlimited' as const, messages: OPENGAME_IMAGE_MODAL_COPY_MESSAGES, en: enDefault },
      { arm: 'annual_discount' as const, messages: OPENGAME_DISCOUNT_MODAL_COPY_MESSAGES, en: enDiscount },
      { arm: 'magi2' as const, messages: MAGI2_MODAL_COPY_MESSAGES, en: enMagi2 },
    ];

    for (const { arm, messages, en } of armSpecs) {
      for (const { locale } of languages) {
        const copy = resolveMagi2ModalCopy(locale, (msg, vals, ctx) => translate(locale, msg, vals, ctx), arm);
        expect(copy.eyebrow.trim().length, `${arm}:${locale}`).toBeGreaterThan(0);
        expect(copy.headline.trim().length, `${arm}:${locale}`).toBeGreaterThan(0);
        expect(copy.description.some(s => s.strong), `${arm}:${locale}`).toBe(true);
        expect(copy.cta.trim().length, `${arm}:${locale}`).toBeGreaterThan(0);
        expect(copy.countdownPrefix.trim().length, `${arm}:${locale}`).toBeGreaterThan(0);
        expect(copy.closeLabel.trim().length, `${arm}:${locale}`).toBeGreaterThan(0);
        if (locale !== 'en') {
          const dict = campaignUi[locale];
          expect(dict[messages.dialogLabel], `${arm}:${locale}`).toBeTruthy();
          expect(dict[messages.eyebrow], `${arm}:${locale}`).toBeTruthy();
          expect(dict[messages.headline], `${arm}:${locale}`).toBeTruthy();
          expect(dict[messages.description], `${arm}:${locale}`).toBeTruthy();
          expect(dict[messages.cta], `${arm}:${locale}`).toBeTruthy();
          expect(dict[`${messages.countdownPrefix} (${MAGI2_MODAL_COUNTDOWN_CONTEXT})`], `${arm}:${locale}`).toBeTruthy();
          expect(dict[messages.closeLabel], `${arm}:${locale}`).toBeTruthy();
          expect(copy.eyebrow, `${arm}:${locale}`).not.toBe(en.eyebrow);
          expect(copy.headline, `${arm}:${locale}`).not.toBe(en.headline);
          expect(copy.cta, `${arm}:${locale}`).not.toBe(en.cta);
        }
      }
    }
  });

  it('defaults to image_unlimited (bf_modal_image) and honors ?bf_modal_variant= QA overrides', () => {
    expect(resolveMagi2ModalArm('')).toBe('image_unlimited');
    expect(resolveMagi2ModalArm('?bf_modal_variant=unknown')).toBe('image_unlimited');
    expect(resolveMagi2ModalArm('?bf_modal_variant=image_unlimited')).toBe('image_unlimited');
    expect(resolveMagi2ModalArm('?bf_modal_variant=annual_discount')).toBe('annual_discount');
    expect(resolveMagi2ModalArm('?bf_modal_variant=magi2')).toBe('magi2');
    expect(modalArmHookId('image_unlimited')).toBe('bf_modal_image');
    expect(modalArmHookId('annual_discount')).toBe('bf_modal_discount');
    expect(modalArmHookId('magi2')).toBe('bf_banner');
  });

  it('computes 12-hour rolling countdown with centiseconds', () => {
    expect(readMagi2CountdownParts(Date.parse('2026-11-21T18:00:00.250+08:00'), false)).toEqual([11, 59, 59, 75]);
    expect(readMagi2CountdownParts(Date.parse('2027-01-02T00:00:00+08:00'), false)).toEqual([0, 0, 0, 0]);
  });

  it('routes CTA directly to Cloud Console /cloud/dashboard?billing=plan while preserving UTMs and stripping control keys', () => {
    const url = new URL(
      buildMagi2ConsolePlanUrl('11111111-2222-3333-4444-555555555555', {
        locationHref: 'https://app.open-design.ai/explore?utm_campaign=custom&gclid=abc&token=secret&redirect=https://evil.test&billing=hijack&bf_modal_variant=annual_discount&partner=p1',
        at: new Date('2026-11-27T04:00:00.000Z'),
      }),
    );
    expect(url.origin).toBe('https://open-design.ai');
    expect(url.pathname).toBe('/cloud/dashboard');
    expect(url.searchParams.get('billing')).toBe('plan');
    expect(url.searchParams.get('od_origin')).toBe('openmotion');
    expect(url.searchParams.get('od_entry_source')).toBe(REGISTERED_ENTRY_SOURCE);
    expect(url.searchParams.get('od_entry_id')).toBe('11111111-2222-3333-4444-555555555555');
    expect(url.searchParams.get('gclid')).toBe('abc');
    expect(url.searchParams.get('partner')).toBe('p1');
    expect(url.searchParams.get('od_bf_placement')).toBe('black_friday_modal');
    expect(url.searchParams.has('token')).toBe(false);
    expect(url.searchParams.has('redirect')).toBe(false);
    expect(url.searchParams.has('bf_modal_variant')).toBe(false);
  });

  it('loads the launch video remotely over HTTPS and keeps only the lightweight WebP poster locally', () => {
    expect(MAGI2_MODAL_VIDEO_URL).toBe('https://open-design.ai/black-friday-modal/magi2-planet-6s.mp4');
    expect(MAGI2_MODAL_VIDEO_URL.startsWith('https://')).toBe(true);
    expect(existsSync(resolve(import.meta.dirname, './black-friday-modal/magi2-planet-6s.mp4'))).toBe(false);
    const posterBytes = statSync(resolve(import.meta.dirname, './black-friday-modal/magi2-planet-poster.webp')).size;
    expect(posterBytes).toBeLessThan(80 * 1024);
  });
});

describe('Magi2LaunchModal retirement behavior', () => {
  it('stays closed for guests, all plan tiers, and ?bf_modal_preview=1 without writing cookies or impressions', () => {
    const scenarios: Array<{ label: string; account: typeof mockAccountState.account; search?: string }> = [
      { label: 'signed-out', account: { state: 'signed-out' } },
      { label: 'free', account: { state: 'signed-in', plan: 'free' } },
      { label: 'pro', account: { state: 'signed-in', plan: 'pro' } },
      { label: 'ultra', account: { state: 'signed-in', plan: 'ultra' } },
      { label: 'forced preview query', account: { state: 'signed-out' }, search: '/?bf_modal_preview=1' },
    ];

    for (const scenario of scenarios) {
      clearCookies();
      window.sessionStorage.clear();
      window.history.replaceState({}, '', scenario.search ?? '/');
      vi.mocked(trackMotion).mockClear();
      vi.mocked(markExternalCheckoutPending).mockClear();
      mockAccountState.account = scenario.account;
      act(() => root.unmount());
      root = createRoot(host);

      renderWithI18n(<Magi2LaunchModal trackingPage="explore" />);
      act(() => vi.advanceTimersByTime(300));

      expect(document.querySelector('[data-testid="magi2-launch-modal"]'), scenario.label).toBeNull();
      expect(document.cookie, scenario.label).not.toContain(`${MAGI2_MODAL_SEEN_COOKIE}=1`);
      expect(isMagi2ModalOpen(), scenario.label).toBe(false);
      expect(shouldSkipExploreHeroIntro(), scenario.label).toBe(false);
      expect(vi.mocked(trackMotion), scenario.label).not.toHaveBeenCalled();
    }
  });
});

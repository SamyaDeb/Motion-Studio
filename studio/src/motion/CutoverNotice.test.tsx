// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { CutoverBlockingModal, CutoverTopBanner } from './CutoverNotice';
import { canPerformCutoverReload, executeCutoverReload, navigateToCutoverTarget } from './useCutoverStatus';
import type { CutoverStatusPayload } from '../../../shared/cutover-status';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const baseStatus: CutoverStatusPayload = {
  phase: 'normal',
  generation: 'openmotion',
  scheduledStartAt: '2026-12-10T23:00:00+08:00',
  estimatedDurationMinutes: 15,
  message: null,
  targetUrl: 'https://apps.open-design.ai',
  reloadJitterMaxSec: 10,
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('CutoverNotice', () => {
  it('renders nothing in normal phase', () => {
    act(() => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <CutoverTopBanner status={baseStatus} dismissed={false} onDismiss={vi.fn()} />
          <CutoverBlockingModal status={baseStatus} checking={false} onCheckNow={vi.fn()} />
        </I18nProvider>,
      );
    });
    expect(document.querySelector('[data-cutover-banner]')).toBeNull();
    expect(document.querySelector('[data-cutover-modal]')).toBeNull();
  });

  it('renders dismissible top announcement banner in announced phase', () => {
    const onDismiss = vi.fn();
    act(() => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <CutoverTopBanner
            status={{ ...baseStatus, phase: 'announced' }}
            dismissed={false}
            onDismiss={onDismiss}
          />
        </I18nProvider>,
      );
    });
    const banner = document.querySelector('[data-cutover-banner="announced"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('升级预告');
    const closeBtn = banner?.querySelector('button[aria-label="关闭升级提醒"]') as HTMLButtonElement | null;
    expect(closeBtn).not.toBeNull();
    act(() => closeBtn!.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('renders non-dismissible blocking modal in migrating phase and supports manual status check', () => {
    const onCheckNow = vi.fn();
    act(() => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <CutoverBlockingModal
            status={{ ...baseStatus, phase: 'migrating' }}
            checking={false}
            onCheckNow={onCheckNow}
          />
        </I18nProvider>,
      );
    });
    const modal = document.querySelector('[data-cutover-modal="migrating"]') as HTMLElement | null;
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain('正在升级至新版 OpenDesign Studio');

    act(() => {
      modal!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[data-cutover-modal="migrating"]')).not.toBeNull();

    const checkBtn = Array.from(modal!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即检查'),
    );
    expect(checkBtn).toBeDefined();
    act(() => checkBtn!.click());
    expect(onCheckNow).toHaveBeenCalledTimes(1);
  });

  it('renders completed modal with countdown and primary CTA', () => {
    act(() => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <CutoverBlockingModal
            status={{ ...baseStatus, phase: 'completed', generation: 'opengame-cloud' }}
            checking={false}
            isPreview
            onCheckNow={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    const modal = document.querySelector('[data-cutover-modal="completed"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain('新版 OpenDesign Studio 已准备就绪');
    expect(modal?.textContent).toContain('立即进入新版');
  });

  it('prevents cutover reload loops within cooldown window', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    expect(canPerformCutoverReload(100_000, storage)).toBe(true);
    expect(canPerformCutoverReload(105_000, storage)).toBe(false);
    expect(canPerformCutoverReload(131_000, storage)).toBe(true);
    // Fail closed when sessionStorage is unavailable/blocked.
    expect(canPerformCutoverReload(200_000, null)).toBe(false);
  });

  it('allows explicit manual navigation to preserve a cross-origin target even when storage is blocked', () => {
    const reload = vi.fn();
    const replace = vi.fn();
    const fakeLocation = {
      origin: 'https://old.open-design.ai',
      pathname: '/editor/proj-123',
      search: '?tab=timeline',
      hash: '#frame=10',
      reload,
      replace,
    };

    // Automatic reload stays blocked when storage is unavailable
    expect(executeCutoverReload('https://apps.open-design.ai', { storage: null, location: fakeLocation })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();

    // Explicit manual navigation still navigates to the configured target origin preserving path/query/hash
    expect(navigateToCutoverTarget('https://apps.open-design.ai', { location: fakeLocation })).toBe(true);
    expect(replace).toHaveBeenCalledWith('https://apps.open-design.ai/editor/proj-123?tab=timeline#frame=10');
    expect(reload).not.toHaveBeenCalled();
  });
});

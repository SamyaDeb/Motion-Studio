// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { WorkspaceChromeContext, type WorkspaceChrome } from './WorkspaceChromeContext';
import { BLACK_FRIDAY_HERO_ENDS_AT, BLACK_FRIDAY_HERO_STARTS_AT, useExploreCampaign } from './campaignAttribution';

vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
vi.mock('./useMediaCatalog', () => ({
  useMediaCatalog: () => ({ catalog: { models: [], status: { providers: [] } }, failed: false, retry: () => {} }),
}));
vi.mock('./ExploreTemplates', () => ({
  ExploreActionLabel: () => null,
  ExploreTemplateCard: () => null,
  TemplatePromptAction: () => null,
  useExploreTemplates: () => ({ pages: [], loading: false, error: null, retry: () => {} }),
  useExploreTemplateShelf: () => ({ items: [], categories: [], industries: [], collection: null, loading: false, error: null, retry: () => {} }),
}));
vi.mock('./useTemplatePlayback', () => ({
  EXPLORE_TEMPLATE_PLAYERS: 4,
  useTemplatePlayback: () => new Set<string>(),
  useTemplatePlaybackActive: () => false,
  useTemplatePlaybackStore: () => ({
    subscribe: () => () => {},
    isPlaying: () => false,
    getSnapshot: () => new Set<string>(),
    setPriority: () => {},
  }),
}));
vi.mock('../design/scenes/ExploreDesignSection', () => ({ ExploreDesignSection: () => null }));

import { BLACK_FRIDAY_CORRIDOR_ARTWORKS } from './blackFridayCorridorArtworks';
import { ExploreBlackFridayHero } from './ExploreBlackFridayHero';
import { ExploreBlackFridaySpotlight } from './ExploreBlackFridaySpotlight';
import { ExploreStudios } from './ExploreStudios';
import { findModelHub } from './modelHubs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const chrome: WorkspaceChrome = {
  openModelSettings: vi.fn(),
  openProviderSettings: vi.fn(),
  openAccountSettings: vi.fn(),
  openSubscriptionSettings: vi.fn(),
  openLibrary: vi.fn(),
  openSkills: vi.fn(),
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function renderExplore(onModelHub = vi.fn()) {
  function ExploreTestPage() {
    const filters = { community: null, medium: null };
    const campaign = useExploreCampaign(filters);
    return <I18nProvider initialLocale="zh-CN">
      <WorkspaceChromeContext.Provider value={chrome}>
        <ExploreStudios
          active
          campaign={campaign}
          filters={filters}
          onNavigate={vi.fn()}
          onChooseStudio={vi.fn()}
          onSelectDesignScene={vi.fn()}
          onOpenDesignProject={vi.fn()}
          onOpenMotionEditor={vi.fn()}
          motionEditorDisabled={false}
          onSkill={vi.fn()}
          onOpenBlackFriday={vi.fn()}
          onModel={vi.fn()}
          onModelHub={onModelHub}
          onCreators={vi.fn()}
          onMcp={vi.fn()}
        />
      </WorkspaceChromeContext.Provider>
    </I18nProvider>;
  }
  act(() => root.render(<ExploreTestPage />));
  return { onModelHub };
}

it('retires the Explore Black Friday hero and keeps the clean spotlight cards at the top of Explore', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(BLACK_FRIDAY_HERO_STARTS_AT);
  const { onModelHub } = renderExplore();

  expect(container.querySelector('[data-bf-hero]')).toBeNull();
  expect(container.querySelector('[data-bf-spotlight]')).not.toBeNull();
  expect(container.querySelector('h1.om-explore-title')).not.toBeNull();
  expect(container.querySelector('[data-scene="black-friday"]')).toBeNull();
  expect(container.querySelector('.om-spotlight-badge')).toBeNull();

  const seedanceCard = container.querySelector<HTMLButtonElement>('[data-scene="seedance-2-5"]')!;
  const gptImageCard = container.querySelector<HTMLButtonElement>('[data-scene="gpt-image-2-6"]')!;
  expect(seedanceCard).not.toBeNull();
  expect(gptImageCard).not.toBeNull();
  expect(seedanceCard.textContent).not.toContain('黑五');
  expect(gptImageCard.textContent).not.toContain('7 天无限畅用');

  act(() => seedanceCard.click());
  act(() => gptImageCard.click());
  expect(onModelHub).toHaveBeenNthCalledWith(1, 'seedance-2-5');
  expect(onModelHub).toHaveBeenNthCalledWith(2, 'gpt-image-2-6');
});

it('keeps the Black Friday 3D corridor artwork deck bounded to GPT Image 2.0 & Seedance 2.5 hub covers and lazy-loads deeper rings', () => {
  const gptHub = findModelHub('gpt-image-2-6')!;
  const seedanceHub = findModelHub('seedance-2-5')!;
  const allowedHubCovers = new Set([
    gptHub.poster,
    seedanceHub.poster,
    ...(gptHub.cases ?? []).map(item => item.poster),
    ...(seedanceHub.cases ?? []).map(item => item.poster),
  ]);

  expect(BLACK_FRIDAY_CORRIDOR_ARTWORKS.length).toBeGreaterThanOrEqual(18);
  expect(BLACK_FRIDAY_CORRIDOR_ARTWORKS.length).toBeLessThanOrEqual(24);
  expect(new Set(BLACK_FRIDAY_CORRIDOR_ARTWORKS).size).toBe(BLACK_FRIDAY_CORRIDOR_ARTWORKS.length);
  for (const src of BLACK_FRIDAY_CORRIDOR_ARTWORKS) {
    expect(allowedHubCovers.has(src), `corridor artwork must belong to gpt-image-2-6 or seedance-2-5 hub: ${src}`).toBe(true);
    expect(src).not.toMatch(/\.png(?:\?|$)/i);
    expect(src).not.toContain('higgsfield.ai');
    expect(src).not.toContain('/api/app-image');
    expect(src).not.toContain('pbs.twimg.com');
    if (/^https?:\/\//i.test(src)) {
      expect(src).toMatch(/^https:\/\/releases\.open-design\.ai\//);
    }
  }

  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(BLACK_FRIDAY_HERO_STARTS_AT);
  act(() => root.render(
    <I18nProvider initialLocale="zh-CN">
      <ExploreBlackFridayHero />
    </I18nProvider>,
  ));

  const corridorImgs = [...container.querySelectorAll<HTMLImageElement>('[data-bf-hero] [data-corridor-tile="art"] img')];
  expect(corridorImgs.length).toBeGreaterThan(0);
  expect(corridorImgs.some(img => img.getAttribute('loading') === 'eager')).toBe(true);
  expect(corridorImgs.some(img => img.getAttribute('loading') === 'lazy')).toBe(true);
  expect(corridorImgs.every(img => img.getAttribute('fetchpriority') === 'low')).toBe(true);
  expect(new Set(corridorImgs.map(img => img.getAttribute('src'))).size).toBeLessThanOrEqual(24);
});

it('does not schedule idle requestAnimationFrame loops in ExploreBlackFridaySpotlight until user interaction', () => {
  const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  try {
    act(() => root.render(
      <I18nProvider initialLocale="en">
        <ExploreBlackFridaySpotlight
          active
          onNavigate={vi.fn()}
          onOpenMotionEditor={vi.fn()}
          motionEditorDisabled={false}
          onOpenBlackFriday={vi.fn()}
          onModelHub={vi.fn()}
        />
      </I18nProvider>,
    ));
    expect(rafSpy).not.toHaveBeenCalled();
  } finally {
    rafSpy.mockRestore();
  }
});


it('defers the corridor animation until Explore scrolling settles', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const request = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(73);
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  try {
    act(() => root.render(
      <I18nProvider initialLocale="en">
        <div className="om-explore"><ExploreBlackFridayHero /></div>
      </I18nProvider>,
    ));
    const scroller = container.querySelector('.om-explore')!;
    expect(request).toHaveBeenCalled();
    request.mockClear();
    const scroll = () => scroller.dispatchEvent(new Event('scroll'));
    act(scroll);
    expect(cancel).toHaveBeenCalledWith(73);
    act(() => vi.advanceTimersByTime(120));
    act(scroll);
    act(() => vi.advanceTimersByTime(120));
    expect(request).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(40));
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    request.mockRestore();
    cancel.mockRestore();
  }
});

// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOUD_ALLOWED_STUDIO_EVENTS } from '../../../shared/tracking-runtime-config';
import { validProperties } from '../../../tracking/core.ts';
import { studioEvents } from '../../../tracking/events.ts';
import { I18nProvider } from '../i18n/I18n';
import { FableModelHubView } from './FableModelHubView';
import { FableCollectionSpotlight, resetFableBannerImpressions } from './FableShowcasePrimitives';
import { ModelHub } from './ModelHub';
import {
  FABLE_5_2_GAME_IDS,
  FABLE_5_2_HUB_ID,
  fableCategoryForGenre,
  getFableCollectionGames,
  getFableSpotlightCovers,
} from './model-hubs/fableCollection';
import { findModelHub } from './modelHubs';

const trackedEvents: Array<{ event: string; properties: Record<string, unknown> }> = [];

vi.mock('./reporting', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./reporting')>();
  return {
    ...actual,
    send: (event: string, properties: Record<string, unknown>) => {
      trackedEvents.push({ event, properties });
    },
  };
});

vi.mock('./AccountSettings', () => ({
  useAccountSummary: () => ({
    account: { state: 'signed-out' },
    error: false,
    loading: false,
    refresh: vi.fn(),
  }),
}));

let container: HTMLDivElement;
let root: Root;

function renderInto(element: React.ReactElement) {
  return act(async () => {
    root.render(<I18nProvider>{element}</I18nProvider>);
  });
}

beforeEach(() => {
  trackedEvents.length = 0;
  resetFableBannerImpressions();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

describe('Fable 5.2 curated collection data', () => {
  it('resolves all 32 curated embeddable games and excludes lumina-zombies', () => {
    expect(FABLE_5_2_GAME_IDS).toHaveLength(32);
    expect(FABLE_5_2_GAME_IDS as readonly string[]).not.toContain('community-lumina-zombies');

    const games = getFableCollectionGames();
    expect(games).toHaveLength(32);
    expect(games.every(g => g.external?.embeddable)).toBe(true);
    expect(games.map(g => g.id)).toEqual([...FABLE_5_2_GAME_IDS]);
  });

  it('resolves 3 hero spotlight covers with valid local cover URLs', () => {
    const covers = getFableSpotlightCovers();
    expect(covers).toHaveLength(3);
    expect(covers.map(item => item.game.id)).toEqual([
      'community-omw-castle-valley',
      'community-mist-locked-mountain-gate',
      'community-lanternfall',
    ]);
    for (const item of covers) {
      expect(item.cover).toBeTruthy();
    }
  });

  it('maps genres to Fable showcase categories', () => {
    expect(fableCategoryForGenre('story')).toBe('story');
    expect(fableCategoryForGenre('shooter')).toBe('shooter');
    expect(fableCategoryForGenre('platformer')).toBe('shooter');
    expect(fableCategoryForGenre('racing')).toBe('racing');
    expect(fableCategoryForGenre('horror')).toBe('horror');
    expect(fableCategoryForGenre('strategy')).toBe('casual');
  });
});

describe('FableCollectionSpotlight banner', () => {
  it('renders Explore spotlight variant and deduplicates impressions across remounts', async () => {
    const onOpen = vi.fn();
    const onImpression = vi.fn();

    await renderInto(
      <FableCollectionSpotlight variant="explore" active onImpression={onImpression} onOpen={onOpen} />,
    );

    expect(container.querySelector('#fable-spotlight-heading-explore')?.textContent).toBe('Fable 5.2 Game Showcase');
    expect(onImpression).toHaveBeenCalledTimes(1);

    // Remounting in the same page session must not re-fire impression.
    await renderInto(<div />);
    await renderInto(
      <FableCollectionSpotlight variant="explore" active onImpression={onImpression} onOpen={onOpen} />,
    );
    expect(onImpression).toHaveBeenCalledTimes(1);

    const cta = container.querySelector<HTMLButtonElement>('.om-fable-spotlight-cta')!;
    await act(async () => cta.click());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('renders container-responsive banner variant for Game Studio market', async () => {
    const onOpen = vi.fn();
    const onImpression = vi.fn();

    await renderInto(
      <FableCollectionSpotlight variant="banner" active onImpression={onImpression} onOpen={onOpen} />,
    );

    expect(container.querySelector('.om-fable-spotlight-host')).not.toBeNull();
    expect(container.querySelectorAll('.om-fable-cover-card')).toHaveLength(3);
    expect(onImpression).toHaveBeenCalledTimes(1);

    const cta = container.querySelector<HTMLButtonElement>('.om-fable-spotlight-cta')!;
    await act(async () => cta.click());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('keeps #279 container-responsive rules in fableSpotlight.css', () => {
    const css = readFileSync(resolve(__dirname, 'fableSpotlight.css'), 'utf8');
    expect(css).toContain('container: fable-spotlight / inline-size;');
    expect(css).toContain('@container fable-spotlight (width < 680px)');
    expect(css).toContain(':root[data-motion-ui][data-motion-studio] .om-fable-spotlight-cta');
  });
});

describe('FableModelHubView & ModelHub Stage 1 cloud integration', () => {
  it('registers fable-5-2 hub and renders all 32 games with category and search filters', async () => {
    const hub = findModelHub(FABLE_5_2_HUB_ID);
    expect(hub).not.toBeNull();
    expect(hub?.kind).toBe('game');

    await renderInto(
      <FableModelHubView
        hub={hub!}
        signedIn={false}
        onExplore={vi.fn()}
        onSettings={vi.fn()}
        onUse={vi.fn()}
      />,
    );

    expect(container.querySelector('h1')?.textContent).toBe('Claude Fable 5.2');
    expect(container.querySelectorAll('.om-fable-game-tile')).toHaveLength(32);

    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(search, 'cinderwatch');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelectorAll('.om-fable-game-tile')).toHaveLength(1);
    expect(container.querySelector('.om-fable-game-tile')?.getAttribute('data-game-id')).toBe('community-cinderwatch');
  });

  it('launches Stage 1 GameAgentLaunchModal on Build CTA and card Remix without super-agent or upgradeRouting', async () => {
    const hub = findModelHub(FABLE_5_2_HUB_ID)!;
    const onPlayGame = vi.fn();

    await renderInto(
      <FableModelHubView
        hub={hub}
        signedIn={false}
        onExplore={vi.fn()}
        onSettings={vi.fn()}
        onUse={vi.fn()}
        onPlayGame={onPlayGame}
      />,
    );

    // Clicking Build with Fable 5.2 opens the Stage 1 GameAgentLaunchModal.
    const buildBtn = [...container.querySelectorAll<HTMLButtonElement>('.om-fable-hero-actions button')]
      .find(btn => btn.textContent?.includes('Build with Fable 5.2'))!;
    await act(async () => buildBtn.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    // Close modal via close button
    const closeBtn = document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]');
    if (closeBtn) await act(async () => closeBtn.click());

    // Clicking a card calls onPlayGame with the clicked Fable 5.2 game.
    const firstCover = container.querySelector<HTMLButtonElement>('.om-fable-game-tile-cover')!;
    await act(async () => firstCover.click());
    expect(onPlayGame).toHaveBeenCalledTimes(1);
    expect(onPlayGame.mock.calls[0][0].id).toBe('community-omw-castle-valley');

    // Clicking Remix on a card opens the Stage 1 GameAgentLaunchModal with community-remix target.
    const firstRemix = container.querySelector<HTMLButtonElement>('.om-fable-game-tile-remix')!;
    await act(async () => firstRemix.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('delegates fable-5-2 from ModelHub and reports schema-valid surface_view without growing allowlist', async () => {
    // Includes the dedicated low-frequency One Tap phase timing event.
    expect(CLOUD_ALLOWED_STUDIO_EVENTS.size).toBeLessThanOrEqual(52);
    expect(CLOUD_ALLOWED_STUDIO_EVENTS.has('surface_view')).toBe(true);

    await renderInto(
      <ModelHub
        id={FABLE_5_2_HUB_ID}
        onExplore={vi.fn()}
        onProvider={vi.fn()}
        onModel={vi.fn()}
        onUse={vi.fn()}
        onSettings={vi.fn()}
      />,
    );

    expect(container.querySelector('.om-fable-hub')).not.toBeNull();
    expect(container.querySelector('.om-hub-promo-pill')).toBeNull();
    const pageView = trackedEvents.find(
      item => item.event === 'page_view' && item.properties.page_name === 'model_hub',
    );
    expect(pageView).toBeDefined();
    expect(pageView?.properties.hub_id).toBe(FABLE_5_2_HUB_ID);
    expect(validProperties(studioEvents, 'page_view', pageView!.properties)).toBe(true);
  });

  it('gates Fable hero preview playback on viewport intersection and document visibility', async () => {
    const hub = findModelHub(FABLE_5_2_HUB_ID)!;
    const observers: Array<{
      cb: IntersectionObserverCallback;
      elements: Set<Element>;
    }> = [];
    const OriginalIntersectionObserver = globalThis.IntersectionObserver;
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      private readonly record: { cb: IntersectionObserverCallback; elements: Set<Element> };
      constructor(cb: IntersectionObserverCallback) {
        this.record = { cb, elements: new Set() };
        observers.push(this.record);
      }
      observe(target: Element) {
        this.record.elements.add(target);
      }
      unobserve(target: Element) {
        this.record.elements.delete(target);
      }
      disconnect() {
        this.record.elements.clear();
      }
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }

    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
    let hidden = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden,
    });

    try {
      await renderInto(
        <FableModelHubView
          hub={hub}
          signedIn={false}
          onExplore={vi.fn()}
          onSettings={vi.fn()}
          onUse={vi.fn()}
        />,
      );

      const heroEl = container.querySelector('.om-fable-hero-showcase')!;
      expect(heroEl).not.toBeNull();
      // Before intersection fires, the preview video is not mounted.
      expect(container.querySelector('video.om-fable-hero-stack-video')).toBeNull();

      const heroObserver = observers.find(obs => obs.elements.has(heroEl));
      expect(heroObserver).toBeDefined();

      // Entering viewport mounts and starts the preview video.
      await act(async () => {
        heroObserver!.cb(
          [{ isIntersecting: true, target: heroEl } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      expect(container.querySelector('video.om-fable-hero-stack-video')).not.toBeNull();
      expect(playSpy).toHaveBeenCalled();

      // Scrolling out of viewport unmounts and pauses/releases the preview video.
      await act(async () => {
        heroObserver!.cb(
          [{ isIntersecting: false, target: heroEl } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      expect(container.querySelector('video.om-fable-hero-stack-video')).toBeNull();
      expect(pauseSpy).toHaveBeenCalled();
      expect(loadSpy).toHaveBeenCalled();

      // Scrolling back in resumes; hiding the document stops playback again.
      await act(async () => {
        heroObserver!.cb(
          [{ isIntersecting: true, target: heroEl } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      expect(container.querySelector('video.om-fable-hero-stack-video')).not.toBeNull();

      hidden = true;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(container.querySelector('video.om-fable-hero-stack-video')).toBeNull();
    } finally {
      vi.stubGlobal('IntersectionObserver', OriginalIntersectionObserver);
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        value: false,
      });
    }
  });
});

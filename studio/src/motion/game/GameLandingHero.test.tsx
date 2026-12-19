// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18n';
import { setCloudFeatureOverridesForTest } from '../../utils/cloudFeatures';
import { setCachedCloudDisklessMode } from '../../utils/cloudRuntime';
import { gameGenres } from '../../../../shared/game-contract';
import { GameStudio } from './GameStudio';
import { bundledGames } from './gameCatalog';

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setCachedCloudDisklessMode(true);
  setCloudFeatureOverridesForTest({ gameStudio: true, cloudHostedGames: false });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ games: [] })));
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  document.body.innerHTML = '';
  setCloudFeatureOverridesForTest(null);
  setCachedCloudDisklessMode(null);
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(locale: 'en' | 'zh-CN' = 'en') {
  await act(async () => {
    root!.render(
      <I18nProvider initialLocale={locale}>
        <div data-motion-studio="">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} />
        </div>
      </I18nProvider>,
    );
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

const landing = () => document.querySelector<HTMLElement>('.om-game-landing')!;
const modeOption = (label: string) => [...landing().querySelectorAll<HTMLButtonElement>('.om-sa-game-mode-option')]
  .find(button => button.textContent === label)!;
const heroComposer = () => document.querySelector<HTMLElement>('.om-game-hero .om-game-composer')!;
const pill = (menu: string) => heroComposer().querySelector<HTMLButtonElement>(`.om-sa-composer-top-pill[data-menu="${menu}"]`)!;
async function pickLayout(label: 'Landscape' | 'Portrait') {
  await act(async () => pill('game-orientation').click());
  const row = [...document.querySelectorAll<HTMLButtonElement>('.om-sa-game-choice-popover .om-sa-game-choice-row')]
    .find(button => button.querySelector('strong')?.textContent === label)!;
  await act(async () => row.click());
}

describe('Game Studio landing hero (ported from OpenGame)', () => {
  it('starts on money-making games and drives the brief format from the mode switch', async () => {
    await mount();

    expect(landing().dataset.gameTheme).toBe('money');
    expect(landing().querySelector('h2')?.textContent).toBe('Build games. Turn play into pay.');
    expect(modeOption('Playable ad').getAttribute('aria-checked')).toBe('true');
    expect(pill('game-orientation').textContent).toBe('Portrait');
    // The landing switch replaces the composer's own playable-ad switch while the hero is on screen.
    expect(heroComposer().textContent).not.toContain('Playable ad');
    // The genre figures replace the composer's genre picker on the landing.
    expect(heroComposer().querySelector('.om-game-options')).toBeNull();

    await act(async () => modeOption('Viral game').click());
    expect(landing().dataset.gameTheme).toBe('epic');
    expect(landing().querySelector('h2')?.textContent).toBe('Make your next viral game.');

    await pickLayout('Landscape');
    expect(pill('game-orientation').textContent).toBe('Landscape');
    expect(landing().dataset.gameTheme).toBe('epic');

    await act(async () => modeOption('Playable ad').click());
    expect(landing().dataset.gameTheme).toBe('money');
    expect(pill('game-orientation').textContent).toBe('Portrait');
  });

  it('sets the brief genre from the figure strip', async () => {
    await mount();
    const racing = landing().querySelector<HTMLButtonElement>('.om-sa-game-genre-card[data-genre="racing"]')!;
    await act(async () => racing.click());
    expect(racing.getAttribute('aria-pressed')).toBe('true');
    expect(pill('game-genre').textContent).toBe('Racing');
    expect(pill('game-genre').hasAttribute('data-active')).toBe(true);
    expect(heroComposer().querySelector('textarea')?.getAttribute('placeholder')).toBe('A night-time street race with drifting');
  });

  it('offers the strategy (tower defense) genre with its figure and tagged templates', async () => {
    await mount('zh-CN');
    const cards = [...landing().querySelectorAll<HTMLButtonElement>('.om-sa-game-genre-card')];
    expect(cards.map(card => card.dataset.genre)).toEqual([...gameGenres]);
    const strategy = cards.find(card => card.dataset.genre === 'strategy')!;
    expect(strategy.textContent).toBe('策略塔防');
    expect(strategy.querySelector('img')?.getAttribute('src')).toContain('genre-figure-strategy');
    await act(async () => strategy.click());
    expect(pill('game-genre').textContent).toBe('策略塔防');
    expect(heroComposer().querySelector('textarea')?.getAttribute('placeholder')).toBe('一款布置炮塔阻挡敌人波次进攻的塔防游戏');
    const towerDefense = bundledGames.filter(game => game.genre === 'strategy').map(game => game.id);
    expect(towerDefense).toEqual(expect.arrayContaining(['plants-vs-zombies', 'merge-tower-defense', 'village-defense', 'zombie-siege-3d', 'war-master']));
    expect(towerDefense).toHaveLength(21);
  });

  it('clears a picked art style from the popover, as in OpenGame', async () => {
    await mount('zh-CN');
    await act(async () => pill('game-style').click());
    const option = document.querySelector<HTMLButtonElement>('.om-sa-mode-popover .om-sa-game-art-option')!;
    const picked = option.textContent;
    await act(async () => option.click());
    expect(pill('game-style').textContent).toBe(picked);
    await act(async () => pill('game-style').click());
    const clear = document.querySelector<HTMLButtonElement>('.om-sa-mode-popover .om-sa-popover-pill')!;
    expect(clear.textContent).toBe('不限画风');
    await act(async () => clear.click());
    expect(pill('game-style').textContent).toBe('画风');
  });

  it('features the five main publish platforms in the targets tray', async () => {
    await mount();
    const featured = [...landing().querySelectorAll('.om-game-targets-featured [role="img"]')].map(item => item.getAttribute('aria-label'));
    expect(featured).toEqual(['WeChat Mini Game', 'Douyin Mini Game', 'QQ Mini Game', 'TapTap', 'Xiaohongshu Mini Tool']);
  });

  it('labels the docked playable-ad switch like the landing switch', async () => {
    await mount('zh-CN');
    const landingLabel = document.querySelector('.om-sa-game-mode-option[aria-checked="true"]')?.textContent;
    const dockLabel = document.querySelector('.om-game-dock .om-game-switch')?.textContent;
    expect(landingLabel).toBe('赚钱游戏');
    expect(dockLabel).toBe(landingLabel);
  });
});

describe('Game Studio docked composer', () => {
  async function mountDock() {
    const observers = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) { observers.set(target, this.callback); }
      unobserve(target: Element) { observers.delete(target); }
      disconnect() {}
    });
    await mount();
    const hero = document.querySelector<HTMLElement>('.om-game-hero')!;
    const scroller = document.querySelector<HTMLElement>('.om-game-scroll')!;
    const dock = document.querySelector<HTMLElement>('.om-game-dock')!;
    const toggle = dock.querySelector<HTMLButtonElement>('.om-game-dock-toggle')!;
    const options = dock.querySelector<HTMLElement>('.om-sa-composer-top-bar')!;
    const input = dock.querySelector<HTMLTextAreaElement>('textarea')!;
    let now = 1000;
    const clock = vi.spyOn(performance, 'now');
    const scroll = async (top: number) => {
      clock.mockReturnValue(now += 300);
      await act(async () => {
        scroller.scrollTop = top;
        scroller.dispatchEvent(new Event('scroll'));
      });
    };
    const showHero = async (isIntersecting: boolean) => {
      await act(async () => {
        observers.get(hero)!([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
    };
    const expectExpanded = (expanded: boolean) => {
      expect(dock.dataset.expanded).toBe(String(expanded));
      expect(toggle.getAttribute('aria-expanded')).toBe(String(expanded));
      expect(options.dataset.collapsed).toBe(String(!expanded));
    };
    return { dock, toggle, input, scroll, showHero, expectExpanded };
  }

  it('keeps the dock collapsed while browsing up and down, without changing hero-based visibility', async () => {
    const { dock, scroll, showHero, expectExpanded } = await mountDock();
    expect(dock.dataset.visible).toBe('false');
    await scroll(800);
    await showHero(false);
    expect(dock.dataset.visible).toBe('true');
    expectExpanded(false);

    await scroll(600);
    expectExpanded(false);
    expect(dock.dataset.visible).toBe('true');
    await scroll(700);
    expectExpanded(false);

    await showHero(true);
    expect(dock.dataset.visible).toBe('false');
    expectExpanded(false);
  });

  it('supports explicit expansion, collapse and prompt focus without reopening on upward scroll', async () => {
    const { toggle, input, scroll, showHero, expectExpanded } = await mountDock();
    await showHero(false);
    await scroll(800);

    // Pointer and keyboard activation first focus the toggle, then activate it.
    await act(async () => toggle.focus());
    expectExpanded(false);
    await act(async () => toggle.click());
    expectExpanded(true);
    await scroll(600);
    expectExpanded(true);

    // Downward browsing retains its existing collapse behavior.
    await scroll(800);
    expectExpanded(false);
    await act(async () => toggle.click());
    expectExpanded(true);
    await act(async () => toggle.click());
    expectExpanded(false);
    await scroll(600);
    expectExpanded(false);

    await act(async () => input.focus());
    expectExpanded(true);
    await act(async () => toggle.focus());
    await act(async () => toggle.click());
    expectExpanded(false);

    await act(async () => toggle.click());
    expectExpanded(true);
    await showHero(true);
    await showHero(false);
    expectExpanded(false);
  });
});

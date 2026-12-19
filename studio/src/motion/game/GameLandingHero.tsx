import { Button } from 'open-design-ui/button';
import { useEffect, useState, type CSSProperties } from 'react';
import { GameModeIcon } from '../../../../packages/design-system/react/GameModeIcon';
import { gameGenres, type GameGenre } from '../../../../shared/game-contract';
import { useNearViewport } from '../../hooks/useNearViewport';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { AssetHoverVideo } from '../AssetHoverVideo';
import { genreFigures, genreLabels } from './gameCatalog';
import { PublishTargets } from './PublishTargets';
import moneyBallMatchArt from '../../../../templates/games/ball-match/cover.webp';
import moneyCatchFishArt from '../../../../templates/games/catch-fish/cover.webp';
import moneyCatchPiggyArt from '../../../../templates/games/catch-piggy/cover.webp';
import moneySnowDashArt from '../../../../templates/games/snow-dash-runner/cover.webp';
import moneyBlockBlastArt from './hero-art/money-block-blast.webp';
import moneyCatchGooseArt from './hero-art/money-catch-goose-3d.webp';
import moneyScrewPuzzleArt from './hero-art/money-screw-puzzle.webp';
import moneyTileStackArt from './hero-art/money-tile-stack.webp';
import './gameLandingHero.css';

/**
 * Game Studio landing hero, ported from OpenGame's Super Agent Game Studio hero
 * (studio/src/super-agent/ModeResourceShowcase.tsx). "money" builds a money-making game
 * (portrait playable ad); "epic" builds a regular game. Each theme has its own headline and
 * cover layout; the template market below always lists every template.
 */
export type GameHeroTheme = 'money' | 'epic';
export const GAME_HERO_TITLES: Record<GameHeroTheme, string> = {
  money: 'Build games. Turn play into pay.',
  epic: 'Make your next viral game.',
};

// Silent landing loops bundled with Studio; see hero-clips/SOURCES.md.
const heroClips = import.meta.glob('./hero-clips/*.mp4', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const heroClip = (id: string): string | undefined => heroClips[`./hero-clips/hero-${id}.mp4`];

type MoneyGameCover = { id: string; src: string; genre?: string };
const MONEY_HERO_COLUMNS: [MoneyGameCover, MoneyGameCover][] = [
  [
    { id: 'screw-puzzle', src: moneyScrewPuzzleArt, genre: 'Screw puzzle' },
    { id: 'ball-match', src: moneyBallMatchArt },
  ],
  [
    { id: 'catch-piggy', src: moneyCatchPiggyArt, genre: 'Match three' },
    { id: 'tile-stack', src: moneyTileStackArt },
  ],
  [
    { id: 'snow-dash-runner', src: moneySnowDashArt, genre: 'Casual runner' },
    { id: 'block-blast', src: moneyBlockBlastArt },
  ],
  [
    { id: 'catch-goose-3d', src: moneyCatchGooseArt, genre: 'Hidden objects' },
    { id: 'catch-fish', src: moneyCatchFishArt },
  ],
];
const EPIC_HERO_IDS = [
  'silksong', 'ori', 'forza-horizon-5', 'gta-vi', 'black-myth-wukong', 'zelda', 'sea-of-stars',
];

function useGameHeroPlayback() {
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const visible = useNearViewport(stage, true, { rootMargin: '0px' });
  const [playback, setPlayback] = useState<'hidden' | 'still' | 'play'>('hidden');
  useEffect(() => {
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const syncPlayback = () => {
      if (document.hidden) setPlayback('hidden');
      else setPlayback(reducedMotion?.matches ? 'still' : 'play');
    };
    syncPlayback();
    document.addEventListener('visibilitychange', syncPlayback);
    reducedMotion?.addEventListener('change', syncPlayback);
    return () => {
      document.removeEventListener('visibilitychange', syncPlayback);
      reducedMotion?.removeEventListener('change', syncPlayback);
    };
  }, []);
  return { setStage, playback: visible ? playback : 'hidden' };
}

function GameHeroHighlight({ id }: { id: string }) {
  const clip = heroClip(id);
  return clip ? <AssetHoverVideo src={clip} className="om-sa-game-highlight" /> : null;
}

function MoneyGameCoverGallery() {
  const { t } = useI18n();
  const { setStage, playback } = useGameHeroPlayback();
  return (
    <div className="om-sa-game-cover-grid" ref={setStage}>
      {MONEY_HERO_COLUMNS.map(column => (
        <div className="om-sa-game-cover-column" key={column[0].id}>
          {column.map(card => (
            <figure key={card.id} className="om-sa-game-hero-cover" data-cover-id={card.id}>
              <img src={card.src} alt="" />
              {playback === 'play' && <GameHeroHighlight id={card.id} />}
              {card.genre && <figcaption>{t(card.genre)}</figcaption>}
            </figure>
          ))}
        </div>
      ))}
    </div>
  );
}

function EpicGameCoverStage() {
  const { setStage, playback } = useGameHeroPlayback();
  return (
    <div className="om-sa-game-cover-stage" ref={setStage} aria-hidden="true">
      {EPIC_HERO_IDS.map(id => (
        <figure key={id} className="om-sa-game-hero-cover">
          {playback !== 'hidden' && (
            <video key={playback} className="om-sa-game-highlight" src={heroClip(id)}
              autoPlay={playback === 'play'} muted loop playsInline preload={playback === 'play' ? 'auto' : 'metadata'} />
          )}
        </figure>
      ))}
    </div>
  );
}

export function GameLandingHero({
  theme,
  onThemeChange,
  genre,
  onGenreChange,
}: {
  theme: GameHeroTheme;
  onThemeChange: (theme: GameHeroTheme) => void;
  genre: GameGenre | null;
  onGenreChange: (genre: GameGenre | null) => void;
}) {
  const { t } = useI18n();
  return (
    <section className="om-sa-mode-hero om-game-landing" data-game-theme={theme} aria-label={t('Game Studio')}>
      <div className="om-sa-game-stage" data-theme={theme}>
        <div className="om-sa-game-mode-switch" role="radiogroup" aria-label={t('Game type')} data-theme={theme}>
          <span className="om-sa-game-mode-thumb" aria-hidden="true" />
          {(['money', 'epic'] as const).map(id => (
            <Button
              key={id}
              variant="plain"
              type="button"
              role="radio"
              aria-checked={theme === id}
              data-active={theme === id || undefined}
              className="om-sa-game-mode-option"
              onClick={() => onThemeChange(id)}
            >
              <GameModeIcon name={id === 'money' ? 'coins' : 'flame'} />
              <span>{id === 'money' ? t('Playable ad', undefined, 'game mode') : t('Viral game')}</span>
            </Button>
          ))}
        </div>
        <div className="om-sa-game-cover-slot">
          {theme === 'epic' && <EpicGameCoverStage />}
        </div>
        <div className="om-sa-mode-hero-copy" key={`copy-${theme}`}>
          <h2>{t(GAME_HERO_TITLES[theme])}</h2>
          <PublishTargets />
        </div>
        {theme === 'money' && <MoneyGameCoverGallery />}
      </div>

      <div className="om-sa-game-genre-strip" role="group" aria-label={t('Genre')} style={{ '--genre-count': gameGenres.length } as CSSProperties}>
        {gameGenres.map(id => {
          const selected = genre === id;
          const figure = genreFigures[id];
          const label = t(genreLabels[id]);
          return (
            <Button
              key={id}
              variant="plain"
              type="button"
              className="om-sa-game-genre-card"
              data-genre={id}
              title={label}
              aria-pressed={selected}
              data-active={selected || undefined}
              // Picking a figure only sets the brief's genre; the template market stays where it is.
              onClick={() => onGenreChange(selected ? null : id)}
            >
              <span className="om-sa-game-genre-art" aria-hidden="true">
                {figure ? <img src={figure} alt="" /> : <RemixIcon name="gamepad-line" size={22} />}
              </span>
              <span className="om-sa-game-genre-name">{label}</span>
            </Button>
          );
        })}
      </div>
    </section>
  );
}

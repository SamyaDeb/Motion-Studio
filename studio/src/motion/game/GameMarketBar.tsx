import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { gameCatalogGenre, gameCatalogGenres, type GameCatalogGenre } from '../../../../shared/game-contract';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { catalogGenreLabels, catalogTagLabel, isTopEarningGame, type GameCardWithMeta } from './gameCatalog';

export type MarketCategory = GameCatalogGenre | 'all' | 'leaderboard' | 'top-earning' | 'portrait' | 'mine';
export type MarketSort = 'relevance' | 'plays' | 'newest';

export function GameMarketBar({
  published, taggedPublished, mine, category, onCategoryChange, tag, onTagChange, query, onQueryChange, sort, onSortChange, onRandom, scrollRoot, categoryCounts, availableTagsOverride, hasRandomTarget,
}: {
  published: readonly GameCardWithMeta[];
  taggedPublished: readonly GameCardWithMeta[];
  mine?: readonly GameCardWithMeta[];
  category: MarketCategory;
  onCategoryChange: (category: MarketCategory) => void;
  tag: string;
  onTagChange: (tag: string) => void;
  query: string;
  onQueryChange: (query: string) => void;
  sort: MarketSort;
  onSortChange: (sort: MarketSort) => void;
  onRandom: () => void;
  scrollRoot: RefObject<HTMLDivElement | null>;
  categoryCounts?: Readonly<Record<string, number>>;
  availableTagsOverride?: readonly string[];
  hasRandomTarget?: boolean;
}) {
  const { t } = useI18n();
  const sentinel = useRef<HTMLDivElement>(null);
  const tabsElement = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [stuck, setStuck] = useState(false);
  // Keep expensive ranking on committed text while an IME is composing a word.
  const composing = useRef(false);
  const [draftQuery, setDraftQuery] = useState<string | null>(null);
  const clearSearch = () => {
    composing.current = false;
    setDraftQuery(null);
    onQueryChange('');
    searchInput.current?.focus();
  };
  const [overflow, setOverflow] = useState({ start: false, end: false });
  // As in OpenGame, searching or sorting from the Leaderboards tab goes back to All games.
  const leaveLeaderboards = () => { if (category === 'leaderboard') onCategoryChange('all'); };
  const availableTags = useMemo(() => {
    const source = availableTagsOverride ?? published.flatMap(game => game.tagIds ?? []);
    return [...new Set(source)]
      .filter(id => !id.startsWith('genre-'))
      .sort();
  }, [availableTagsOverride, published]);
  const tabs: { id: MarketCategory; label: string; count?: number }[] = [
    { id: 'all', label: 'All games', count: categoryCounts ? (categoryCounts.all ?? 0) : taggedPublished.length },
    { id: 'leaderboard', label: 'Leaderboards' },
    { id: 'top-earning', label: 'Top Earning', count: categoryCounts ? (categoryCounts['top-earning'] ?? 0) : taggedPublished.filter(isTopEarningGame).length },
    ...(mine ? [{ id: 'mine' as const, label: 'My games', count: mine.length }] : []),
    ...gameCatalogGenres.map(id => ({
      id,
      label: catalogGenreLabels[id],
      count: categoryCounts ? (categoryCounts[id] ?? 0) : taggedPublished.filter(game => gameCatalogGenre(game) === id).length,
    })),
    { id: 'portrait', label: 'Playable ads', count: categoryCounts ? (categoryCounts.portrait ?? 0) : taggedPublished.filter(game => game.orientation === 'portrait').length },
  ];

  useEffect(() => {
    if (!sentinel.current || !scrollRoot.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      setStuck(!entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0));
    }, { root: scrollRoot.current });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [scrollRoot]);

  const measureTabs = () => {
    const element = tabsElement.current;
    if (!element) return;
    const next = { start: element.scrollLeft > 2, end: element.scrollWidth - element.clientWidth - element.scrollLeft > 2 };
    setOverflow(before => before.start === next.start && before.end === next.end ? before : next);
  };

  useEffect(() => {
    const element = tabsElement.current;
    if (!element) return;
    measureTabs();
    const observer = new ResizeObserver(measureTabs);
    observer.observe(element);
    for (const tab of element.children) observer.observe(tab);
    return () => observer.disconnect();
  }, [mine !== undefined]);

  return <>
    <div ref={sentinel} className="om-game-market-sentinel" aria-hidden="true" />
    <div className="om-game-filters" data-stuck={stuck || undefined}>
      <div ref={tabsElement} className="om-game-genres" role="tablist" aria-label={t('Template filters')}
        data-overflow-start={overflow.start || undefined} data-overflow-end={overflow.end || undefined}
        onScroll={measureTabs}>
        {tabs.map(({ id, label, count }) => <Button key={id} variant="plain" type="button" role="tab"
          className="om-game-genre-chip" data-category={id} data-featured={id === 'top-earning' || id === 'leaderboard' || undefined}
          data-testid={id === 'top-earning' ? 'game-filter-top-earning' : id === 'leaderboard' ? 'game-filter-leaderboard' : undefined}
          aria-selected={category === id} onClick={() => onCategoryChange(id)}>
          {id === 'leaderboard' && <span className="om-game-tab-rank-icon" aria-hidden="true"><RemixIcon name="bar-chart-fill" size={15} /><RemixIcon name="sparkling-fill" size={8} /></span>}
          {id === 'top-earning' && <RemixIcon name="sparkling-fill" size={14} />}
          <span>{t(label)}</span>
          {typeof count === 'number' && <span className="om-game-tab-count">{count}</span>}
        </Button>)}
      </div>
      <div className="om-game-selects">
        <span className="om-field om-game-search">
          <RemixIcon name="search-line" size={14} />
          <input ref={searchInput} value={draftQuery ?? query} placeholder={t('Search')} aria-label={t('Search games')}
            onCompositionStart={() => { composing.current = true; setDraftQuery(query); }}
            onCompositionEnd={event => { composing.current = false; setDraftQuery(null); onQueryChange(event.currentTarget.value); leaveLeaderboards(); }}
            onChange={event => {
              if (composing.current) setDraftQuery(event.target.value);
              else onQueryChange(event.target.value);
              leaveLeaderboards();
            }} />
          {(draftQuery ?? query) && <IconButton variant="plain" type="button" className="om-game-search-clear" aria-label={t('Clear')}
            onClick={clearSearch} icon={<RemixIcon name="close-line" size={12} />} />}
        </span>
        {category !== 'mine' && <label className="om-field om-game-sort">
          <RemixIcon name="sort-desc" size={15} />
          <select value={sort} aria-label={t('Sort')} onChange={event => { onSortChange(event.target.value as MarketSort); leaveLeaderboards(); }}>
            <option value="relevance">{t('Default sort')}</option>
            <option value="plays">{t('Most played')}</option>
            <option value="newest">{t('Newest')}</option>
          </select>
        </label>}
        {category !== 'mine' && availableTags.length > 0 && <label className="om-field om-game-sort">
          <select value={tag} aria-label={t('Game tags')} onChange={event => { onTagChange(event.target.value); leaveLeaderboards(); }}>
            <option value="">{t('All tags')}</option>
            {availableTags.map(id => <option key={id} value={id}>{t(catalogTagLabel(id))}</option>)}
          </select>
        </label>}
        <Button variant="plain" type="button" className="om-game-random" disabled={!(hasRandomTarget ?? taggedPublished.length > 0)} onClick={onRandom}>
          <RemixIcon name="sparkling-fill" size={14} />
          <span>{t('Play a random game')}</span>
        </Button>
      </div>
    </div>
  </>;
}

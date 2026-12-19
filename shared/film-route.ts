import { FILM_IMAGE_RULE, FILM_LAYOUT_RULE, FILM_SCRIPT_RULE } from './agent-runs.ts';
import type { CreativeBrief } from './creative-brief.ts';

/**
 * Which existing guidance one film needs. Decided from the approved brief alone: no model is asked, and nothing the
 * browser sends beside the brief can choose it. `change` corrects a finished film.
 */
export const FILM_ROUTES = ['original', 'reference', 'template', 'change'] as const;
export type FilmRoute = (typeof FILM_ROUTES)[number];

const guide = (name: string): string => `openmotion://workflow/${name}`;
const ENGINE = 'openmotion://engine/SKILL.md';
/** A run reads these before it writes. Everything else in the library stays readable but is not named. */
export const ROUTE_GUIDES: Readonly<Record<FilmRoute, readonly string[]>> = {
  original: [guide('director/start'), guide('director/craft'), guide('production/start'), guide('production/native'), ENGINE],
  reference: [guide('recreate/start'), guide('recreate/rebuild'), guide('production/start'), guide('production/native'), ENGINE],
  template: [guide('template/start'), guide('template/adaptation'), guide('production/edit'), guide('production/native'), ENGINE],
  change: [guide('production/start'), guide('production/native'), ENGINE],
};

/** A template is already in the project, so it comes first. A reference counts once the person picked something to follow. */
export function filmRoute(brief: Pick<CreativeBrief, 'inputs' | 'referenceObservations' | 'template'>, change = false): FilmRoute {
  if (change) return 'change';
  if (brief.template) return 'template';
  return brief.inputs.some(input => input.role === 'reference') && brief.referenceObservations.some(item => item.follow) ? 'reference' : 'original';
}

const HOW: Readonly<Record<FilmRoute, string>> = {
  original: ' Plan as the director guide describes before you write: decide what changes on screen, what each change tells the viewer and how one leads to the next. Keep the plan to yourself.',
  reference: ' The frames and measurements of the reference video you were given replace every step that obtains, measures or compares video. Follow only the traits listed with it, with the person\'s own content.',
  template: ' The template is already in the project. Adapt it in place.',
  change: '',
};
/** The guides are written for agents with more tools and wider tasks than one saved film. */
const SKIP = ' Skip the guide steps that are not part of this task: creating or choosing a project, running commands or scripts, importing or generating media, asking questions, opening a preview, reviewing playback and exporting. Work with what you were given.';

export function guideStep(route: FilmRoute): string {
  const names = ROUTE_GUIDES[route];
  return `Read ${names.slice(0, -1).join(', ')} and ${names.at(-1)} once, and only the further references you need.${HOW[route]}${route === 'change' ? '' : SKIP}`;
}

export const TEMPLATE_RULE = 'This project started from a ready template. Keep its scenes, nested compositions, element IDs, timing style, script files and licence files, and change them only where the request or brief needs it. '
  + 'Load no other scripts. Replace the template\'s sample names, logos, words and numbers with the person\'s own, and remove a sample you have no content for. Never leave a sample brand or an invented claim in the film.';
/** For a correction to a film that was not made from a brief, so it can be built in any way that plays. */
export const EXISTING_FILM_RULES = {
  size: 'Keep the film\'s size, frame rate and length unless the request says something else.',
  structure: `Keep its scenes, nested compositions, element IDs, timing style, script files and licence files, and change them only where the request needs it. Load no other scripts. ${FILM_IMAGE_RULE}`,
} as const;
/** How the film itself has to be written. A template brings its own size, length, scripts and nesting. */
export function filmRules(brief: Pick<CreativeBrief, 'template'>): { size: string; structure: string } {
  return brief.template
    ? { size: 'Keep the template\'s size, frame rate and length unless the request or brief says something else.', structure: TEMPLATE_RULE }
    : { size: 'Unless the request or brief says something else, make it 1920x1080, 30 fps and 5 to 10 seconds.', structure: `${FILM_SCRIPT_RULE} ${FILM_LAYOUT_RULE}` };
}

/** One guide a run was told to read or opened itself, or the style text it was given. `version` identifies the exact text. */
export interface RunGuide { id: string; version: string; named: boolean; opened: boolean }

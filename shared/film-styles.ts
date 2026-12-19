/**
 * Library skills a person can choose as the look of one film. They are written recipes, not templates: none of them
 * contains a project. Each one here was read and needs only words, shapes and the person's own logo. Left out are
 * recipes that need a presenter, a music track, a product screenshot or generated pictures.
 */
export const FILM_STYLES = [
  { id: 'openmotion-smooth-wipes', name: 'Smooth wipes', description: 'Rounded color panels carry one big line at a time.' },
  { id: 'openmotion-shutter-bands', name: 'Shutter bands', description: 'Flat bands slide across and change the words.' },
  { id: 'openmotion-ring-mask-reveal', name: 'Circles and bars', description: 'Simple shapes grow and reveal words inside them.' },
  { id: 'openmotion-giant-flip-type', name: 'Giant flip letters', description: 'Huge words fold over like a departure board.' },
  { id: 'openmotion-editorial-poster', name: 'Quiet poster', description: 'A large serif word, thin lines and lots of empty space.' },
  { id: 'openmotion-push-in-type', name: 'Push through words', description: 'The view keeps moving forward through big words.' },
] as const;
export type FilmStyleId = (typeof FILM_STYLES)[number]['id'];
export const isFilmStyle = (id: unknown): id is FilmStyleId => FILM_STYLES.some(style => style.id === id);

/** The exact text a run was given. */
export interface FilmStyle { id: FilmStyleId; text: string; version: string }

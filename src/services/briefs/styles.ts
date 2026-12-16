import { readFile } from 'node:fs/promises';
import { isFilmStyle, type FilmStyle } from '../../../shared/film-styles.ts';
import { sha256Hex } from '../../auth/store.ts';
import { CloudError } from '../../contracts/errors.ts';

const MAX_STYLE_LENGTH = 6_000;
const LIBRARY = new URL('../../../library/skills/', import.meta.url);

/** The skill's own text, by exact ID. The ID is checked against the offered list first, so it can never become a path. */
export async function loadStyle(id: unknown, read: (id: string) => Promise<string> = id => readFile(new URL(`${id}/SKILL.md`, LIBRARY), 'utf8')): Promise<FilmStyle> {
  const source = isFilmStyle(id) ? await read(id).catch(() => null) : null;
  const text = source?.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
  if (!text) throw new CloudError('INVALID_ARGUMENT', 'This style is not available. Choose another one.', { status: 409, applied: false, details: { problem: 'STYLE_MISSING' } });
  return { id: id as FilmStyle['id'], text: text.slice(0, MAX_STYLE_LENGTH), version: sha256Hex(source!).slice(0, 16) };
}

import { ROUTE_GUIDES, type FilmRoute, type RunGuide } from '../../../shared/film-route.ts';
import { readWorkflowResource } from '../../../shared/workflow.ts';
import { sha256Hex } from '../../auth/store.ts';

const MAX_GUIDES = 40;
const version = (text: string) => sha256Hex(text).slice(0, 16);

async function load(id: string): Promise<string> {
  const { text } = await readWorkflowResource(id);
  return version(id.startsWith('openmotion://workflow/') ? (JSON.parse(text) as { content: string }).content : text);
}

/** Reads every guide this route names, so a run never starts with one that is missing. */
export function routeGuides(route: FilmRoute): Promise<RunGuide[]> {
  return Promise.all(ROUTE_GUIDES[route].map(async id => ({ id, version: await load(id), named: true, opened: false })));
}

/** What the agent opened through our own server. This does not show that it understood or followed it. */
export async function withOpened(guides: RunGuide[], uris: Iterable<string>): Promise<RunGuide[]> {
  const opened = new Set([...uris].map(uri => uri.replace(/^motion:/, 'openmotion:')));
  const extra = [...opened].filter(id => !guides.some(item => item.id === id)).slice(0, Math.max(0, MAX_GUIDES - guides.length));
  return [...guides.map(item => opened.has(item.id) ? { ...item, opened: true } : item),
    ...(await Promise.all(extra.map(async id => ({ id, version: await load(id).catch(() => ''), named: false, opened: true })))).filter(item => item.version)];
}

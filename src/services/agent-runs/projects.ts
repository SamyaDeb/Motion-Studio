import path from 'node:path';
import type { AuthContext } from '../../contracts/auth.ts';
import {
  collectFontFamilyCustomProperties, FONT_ALIASES, GENERIC_FAMILIES, iterateFontFamilyDeclarations, resolveFontFamilyDeclarationFamilies,
} from '@hyperframes/core/fonts/embed';
import { parseHTMLContent } from '@hyperframes/core/compiler';
import { ensureHfIds } from '@hyperframes/parsers/hf-ids';
import { MAX_SELECTED_TEXT, type FilmSelection, type FilmSelectionRef } from '../../../shared/agent-runs.ts';
import { CloudError } from '../../contracts/errors.ts';
import { lintProjectInMemory } from '../../studio/engine/lint-project.ts';
import type { VirtualProjectReader } from '../../studio/virtual-project-store.ts';
import type { ProjectFilesService } from '../project-files-service.ts';
import type { VersionHistoryService } from '../version-history-service.ts';
import { isBlankFilm, type WorkspaceService } from '../workspace-service.ts';
import type { AgentRunProjects } from './service.ts';

/** The linter reports these as errors, but the film plays and exports: one is about timeline rows, the other about how smooth slow text motion looks. */
const ADVICE = new Set(['nested_structure_needs_subcomposition', 'gsap_non_transform_motion']);

/**
 * What would stop this film from playing or exporting. The linter does not report missing scripts, which stop an export.
 * A fault is listed once for every place it occurs, so that `addedFaults` notices a second one of the same kind in a file.
 */
export async function filmFaults(project: VirtualProjectReader): Promise<string[]> {
  const { findings } = await lintProjectInMemory(project);
  const faults = findings.filter(finding => finding.severity === 'error' && !ADVICE.has(finding.code)).flatMap(finding => {
    const fault = `${finding.code} ${finding.file ?? ''}`.trim();
    // The linter names a forbidden call once per script, however often the script uses it.
    const call = finding.code === 'non_deterministic_code' ? /`([^`]+)\(\)`/.exec(finding.message)?.[1] : undefined;
    if (!call) return [fault];
    const uses = (finding.file && project.readText(finding.file) || '').split(`${call}(`).length - 1;
    return Array<string>(Math.max(uses, 1)).fill(`${fault} ${call}()`);
  });
  for (const { path: file } of project.listFiles().filter(file => file.path.endsWith('.html'))) {
    const html = (project.readText(file) ?? '').replace(/<!--[\s\S]*?-->/g, '');
    for (const match of html.matchAll(/<script\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      const src = (match[1] ?? match[2] ?? match[3]).trim();
      if (/^(?:https?:)?\/\//i.test(src) || /^data:/i.test(src)) continue;
      const target = src.replace(/[?#].*$/, '');
      // Compositions may reference files from their own folder or from the project root.
      if (![path.posix.join(path.posix.dirname(file), target), path.posix.normalize(target)].some(name => project.exists(name))) faults.push(`missing_script ${file} ${target}`);
    }
  }
  return faults;
}

/** The faults in `now` that `before` does not account for, counting repeats. */
export function addedFaults(now: readonly string[], before: readonly string[]): string[] {
  const left = [...before];
  return now.filter(fault => {
    const at = left.indexOf(fault);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

const familyKey = (name: string) => name.trim().toLowerCase();

/** Fonts the film asks for first that come neither with the project nor with the engine, so they work only where they are installed. */
export function missingFonts(project: VirtualProjectReader): string[] {
  const sources = project.listFiles().filter(file => /\.(?:html|css)$/i.test(file.path))
    .map(({ path: file }) => ({ file, text: (project.readText(file) ?? '').replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '') }))
    .map(({ file, text }) => ({ file, html: file.toLowerCase().endsWith('.css') ? `<style>${text}</style>` : text }));
  const provided = new Set<string>();
  for (const { file, html } of sources) {
    for (const [, face] of html.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
      const family = /font-family\s*:\s*(?:"([^"]+)"|'([^']+)'|([^;}]+))/i.exec(face);
      const urls = [...face.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))/gi)].map(match => match[1] ?? match[2] ?? match[3]);
      const here = urls.some(url => /^data:/i.test(url) || [path.posix.join(path.posix.dirname(file), url.replace(/[?#].*$/, '')), path.posix.normalize(url.replace(/[?#].*$/, ''))].some(name => project.exists(name)));
      if (family && here) provided.add(familyKey(family[1] ?? family[2] ?? family[3]));
    }
  }
  const missing = new Map<string, string>();
  for (const { html } of sources) {
    const custom = collectFontFamilyCustomProperties(html);
    for (const { declaration } of iterateFontFamilyDeclarations(html.replace(/@font-face\s*\{[^}]*\}/gi, ''))) {
      const [first] = resolveFontFamilyDeclarationFamilies(declaration, custom);
      const name = first && familyKey(first);
      if (!name || /^(?:inherit|initial|unset|revert|revert-layer)$|^var\(/.test(name) || GENERIC_FAMILIES.has(name) || Object.hasOwn(FONT_ALIASES, name) || provided.has(name)) continue;
      missing.set(name, first);
    }
  }
  return [...missing.values()].slice(0, 10).map(name => name.slice(0, 80));
}

/** Finds what the person selected in the saved film. Null when this version does not contain it. Nothing but its place comes from the browser. */
export function findSelection(project: VirtualProjectReader, { file, elementId, timeSec }: FilmSelectionRef): FilmSelection | null {
  const html = project.readText(file);
  if (html === null) return null;
  const find = (source: string) => {
    const document = parseHTMLContent(source);
    const roots: ParentNode[] = [document, ...[...document.querySelectorAll('template')].map(item => (item as HTMLTemplateElement).content)];
    const all = roots.flatMap(root => [...root.querySelectorAll('[data-hf-id], [id]')]);
    return all.find(item => item.getAttribute('data-hf-id') === elementId) ?? all.find(item => item.id === elementId);
  };
  // The editor numbers elements that have no ID yet in the same way when it shows the film.
  const element = find(html) ?? find(ensureHfIds(html));
  if (!element || /^(?:html|head|body|script|style|template)$/i.test(element.tagName)) return null;
  const text = [...(element.textContent ?? '').replace(/\s+/g, ' ').trim()].slice(0, MAX_SELECTED_TEXT).join('');
  return { file, elementId, timeSec, tag: element.tagName.toLowerCase(), text: text || null };
}

export function createAgentRunProjects(deps: {
  workspace: WorkspaceService;
  files: ProjectFilesService;
  history: VersionHistoryService;
}): AgentRunProjects {
  const current = async (auth: AuthContext, projectId: string) => {
    const project = await deps.workspace.getProject(auth, projectId);
    if (!project.currentVersionId) {
      throw new CloudError('INVALID_ARGUMENT', 'This project has no saved version yet.', { status: 409, applied: false });
    }
    return { projectId: project.id, versionId: project.currentVersionId, revision: project.revision.trim() };
  };
  return {
    current,
    async inspect(auth, projectId) {
      const project = await deps.files.loadVirtualProject(auth, projectId);
      return { faults: await filmFaults(project), fonts: missingFonts(project) };
    },
    async select(auth, projectId, wanted) {
      return findSelection(await deps.files.loadVirtualProject(auth, projectId, file => file === wanted.file), wanted);
    },
    async hasFilm(auth, projectId) {
      const html = (await deps.files.loadVirtualProject(auth, projectId, file => file === 'index.html')).readText('index.html');
      return html !== null && /\sdata-composition-id\s*=/.test(html) && !isBlankFilm(html);
    },
    async restore(auth, projectId, { targetVersionId, expected, requestId, label = 'Undid unfinished Codex changes' }) {
      await deps.history.restoreVersion(auth, projectId, {
        targetVersionId, expectedRevision: expected.revision, expectedVersionId: expected.versionId, requestId,
        label, actorKind: 'system', actorName: 'Motion Studio',
      });
    },
  };
}

import path from 'node:path';
import type { AuthContext } from '../../contracts/auth.ts';
import { CloudError } from '../../contracts/errors.ts';
import { lintProjectInMemory } from '../../studio/engine/lint-project.ts';
import type { VirtualProjectReader } from '../../studio/virtual-project-store.ts';
import { createOrCloneProject, type ProjectCreationDeps } from '../project-creation.ts';
import type { ProjectFilesService } from '../project-files-service.ts';
import type { VersionHistoryService } from '../version-history-service.ts';
import type { WorkspaceService } from '../workspace-service.ts';
import type { AgentRunProjects } from './service.ts';

/** The linter reports this as an error, but it only affects how the timeline groups elements. */
const LAYOUT_ADVICE = new Set(['nested_structure_needs_subcomposition']);

/** Would this film play and export? The linter does not report missing scripts, which stop an export. */
export async function isPlayableFilm(project: VirtualProjectReader): Promise<boolean> {
  const { findings } = await lintProjectInMemory(project);
  if (findings.some(finding => finding.severity === 'error' && !LAYOUT_ADVICE.has(finding.code))) return false;
  return project.listFiles().filter(file => file.path.endsWith('.html')).every(({ path: file }) => {
    const html = (project.readText(file) ?? '').replace(/<!--[\s\S]*?-->/g, '');
    return [...html.matchAll(/<script\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].every(match => {
      const src = (match[1] ?? match[2] ?? match[3]).trim();
      if (/^(?:https?:)?\/\//i.test(src) || /^data:/i.test(src)) return true;
      const target = src.replace(/[?#].*$/, '');
      // Compositions may reference files from their own folder or from the project root.
      return [path.posix.join(path.posix.dirname(file), target), path.posix.normalize(target)].some(name => project.exists(name));
    });
  });
}

export function createAgentRunProjects(deps: {
  workspace: WorkspaceService;
  catalog?: ProjectCreationDeps['catalog'];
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
    async create(auth, { title, prompt, requestId }) {
      const created = await createOrCloneProject({ workspace: deps.workspace, catalog: deps.catalog }, auth, {
        title, requirements: prompt, requestId, projectType: 'natural_language',
      });
      return { projectId: created.projectId, versionId: created.versionId, revision: created.revision.trim() };
    },
    async validate(auth, projectId) {
      return isPlayableFilm(await deps.files.loadVirtualProject(auth, projectId));
    },
    async restore(auth, projectId, { targetVersionId, expected, requestId }) {
      await deps.history.restoreVersion(auth, projectId, {
        targetVersionId, expectedRevision: expected.revision, expectedVersionId: expected.versionId, requestId,
        label: 'Undid unfinished Codex changes', actorKind: 'system', actorName: 'Motion Studio',
      });
    },
  };
}

import path from 'node:path';
import type { AuthContext } from '../../contracts/auth.ts';
import { CloudError } from '../../contracts/errors.ts';
import { lintProjectInMemory } from '../../studio/engine/lint-project.ts';
import type { VirtualProjectReader } from '../../studio/virtual-project-store.ts';
import type { ProjectFilesService } from '../project-files-service.ts';
import type { VersionHistoryService } from '../version-history-service.ts';
import type { WorkspaceService } from '../workspace-service.ts';
import type { AgentRunProjects } from './service.ts';

/** The linter reports these as errors, but the film plays and exports: one is about timeline rows, the other about how smooth slow text motion looks. */
const ADVICE = new Set(['nested_structure_needs_subcomposition', 'gsap_non_transform_motion']);

/** What would stop this film from playing or exporting. The linter does not report missing scripts, which stop an export. */
export async function filmFaults(project: VirtualProjectReader): Promise<string[]> {
  const { findings } = await lintProjectInMemory(project);
  const faults = findings.filter(finding => finding.severity === 'error' && !ADVICE.has(finding.code)).map(finding => `${finding.code} ${finding.file ?? ''}`.trim());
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
  return [...new Set(faults)];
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
    async faults(auth, projectId) {
      return filmFaults(await deps.files.loadVirtualProject(auth, projectId));
    },
    async restore(auth, projectId, { targetVersionId, expected, requestId }) {
      await deps.history.restoreVersion(auth, projectId, {
        targetVersionId, expectedRevision: expected.revision, expectedVersionId: expected.versionId, requestId,
        label: 'Undid unfinished Codex changes', actorKind: 'system', actorName: 'Motion Studio',
      });
    },
  };
}

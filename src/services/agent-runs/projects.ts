import type { AuthContext } from '../../contracts/auth.ts';
import { CloudError } from '../../contracts/errors.ts';
import { lintProjectInMemory } from '../../studio/engine/lint-project.ts';
import { createOrCloneProject, type ProjectCreationDeps } from '../project-creation.ts';
import type { ProjectFilesService } from '../project-files-service.ts';
import type { VersionHistoryService } from '../version-history-service.ts';
import type { WorkspaceService } from '../workspace-service.ts';
import type { AgentRunProjects } from './service.ts';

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
      // The same check an export starts with.
      const { blocksRender } = await lintProjectInMemory(await deps.files.loadVirtualProject(auth, projectId));
      return !blocksRender;
    },
    async restore(auth, projectId, { targetVersionId, expected, requestId }) {
      await deps.history.restoreVersion(auth, projectId, {
        targetVersionId, expectedRevision: expected.revision, expectedVersionId: expected.versionId, requestId,
        label: 'Undid unfinished Codex changes', actorKind: 'system', actorName: 'Motion Studio',
      });
    },
  };
}

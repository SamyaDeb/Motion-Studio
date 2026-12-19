import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { BRIEF_ROLE_RULES, type StartTemplate } from '../../../shared/creative-brief.ts';
import type { AuthContext } from '../../contracts/auth.ts';
import { CloudError } from '../../contracts/errors.ts';
import type { StoragePort } from '../../contracts/storage.ts';
import type { Database } from '../../db/client.ts';
import { projectFiles, projects } from '../../db/schema/index.ts';
import { briefAnalysisKey } from '../../infra/storage.ts';
import type { CloudImportAssetsService } from '../../mcp/import-assets.ts';
import type { AssetLibraryService } from '../asset-library-service.ts';
import { BUILTIN_TEMPLATES } from '../builtin-template-source.ts';
import type { CatalogPort } from '../catalog-service.ts';
import { loadProjectOrThrow } from '../project-files-service.ts';
import type { WorkspaceService } from '../workspace-service.ts';
import type { BriefProjects } from './service.ts';

const AGENT_IMAGE_EDGE = 768;

/** Only complete templates: a missing media file or a guide without a project would fail after the person chose it. */
export async function startTemplates(catalog: Pick<CatalogPort, 'listBuiltinTemplates' | 'getTemplate'>): Promise<StartTemplate[]> {
  const found = await Promise.all((await catalog.listBuiltinTemplates()).map(item => catalog.getTemplate(item.id)));
  return found.filter(({ files }) => {
    const needed = files.filter(file => file.isProjectFile);
    return needed.some(file => file.path === 'index.html') && needed.every(file => file.isAvailable);
  }).map(({ id, title, duration, posterUrl }) => ({ id, title, durationSec: duration ?? null, posterUrl: posterUrl ?? null }));
}

export function createBriefProjects(deps: {
  db: Database; storage: StoragePort; assets: AssetLibraryService; importAssets: CloudImportAssetsService; workspace: Pick<WorkspaceService, 'trashProject'>;
}): BriefProjects {
  return {
    async assertAccess(auth, projectId) {
      await loadProjectOrThrow(deps.db, auth.workspaceId, projectId, { auth });
    },
    async asset(auth, assetId, versionId) {
      const found = await deps.assets.getAssetVersionMetadata(auth, { assetId, versionId }).catch(error => {
        if (error instanceof CloudError && error.status === 404) return null;
        throw error;
      });
      return found && { name: found.filename, mimeType: found.mimeType, sizeBytes: found.sizeBytes, durationSec: found.metadata?.durationSec ?? null };
    },
    async attach(auth: AuthContext, projectId, { assetId, versionId, name }) {
      const { sha256 } = await deps.assets.getAssetVersionMetadata(auth, { assetId, versionId });
      const files = await deps.db.select({ path: projectFiles.path, sha256: projectFiles.sha256 }).from(projectFiles)
        .where(and(eq(projectFiles.workspaceId, auth.workspaceId), eq(projectFiles.projectId, projectId)));
      const present = files.find(file => file.path.startsWith(`assets/imported/${assetId}.`) && file.sha256.trim() === sha256.trim());
      if (present) return present.path;
      const { items } = await deps.importAssets.importItems(auth, {
        projectId, requestId: randomUUID(), items: [{ itemId: 'brief', name, source: { kind: 'library_asset', assetId, versionId } }],
      });
      const [item] = items;
      if (item?.status !== 'imported' || !item.path) {
        throw new CloudError('ASSET_VERSION_UNAVAILABLE', 'A file could not be copied into the project.', { status: 409, applied: false });
      }
      return item.path;
    },
    async trash(auth, projectId) { await deps.workspace.trashProject(auth, projectId); },
    async template(auth, projectId) {
      const [row] = await deps.db.select({ id: projects.templateId, meta: projects.sourceMeta }).from(projects)
        .where(and(eq(projects.workspaceId, auth.workspaceId), eq(projects.id, projectId))).limit(1);
      // A project made from a guide can name a template too. Only a real copy records the published version it came from.
      if (!row?.id || typeof row.meta?.catalogVersion !== 'string') return null;
      return { id: row.id, title: BUILTIN_TEMPLATES.find(item => item.id === row.id)?.title ?? row.id };
    },
    async file(auth, projectId, path) {
      const [row] = await deps.db.select({ path: projectFiles.path, mimeType: projectFiles.mimeType, sizeBytes: projectFiles.sizeBytes }).from(projectFiles)
        .where(and(eq(projectFiles.workspaceId, auth.workspaceId), eq(projectFiles.projectId, projectId), eq(projectFiles.path, path))).limit(1);
      return row ?? null;
    },
    async imageForAgent(auth, assetId, versionId) {
      const { s3Key } = await deps.assets.getAssetVersionMetadata(auth, { assetId, versionId });
      const source = await deps.storage.getObjectBuffer(s3Key, BRIEF_ROLE_RULES.image.maxBytes);
      const small = sharp(source).rotate().resize({ width: AGENT_IMAGE_EDGE, height: AGENT_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true });
      // Only a picture with transparency needs PNG. Codex repeats its input back, so the whole turn has to stay small.
      const { hasAlpha } = await sharp(source).metadata();
      const bytes = await (hasAlpha ? small.png({ palette: true }) : small.jpeg({ quality: 82 })).toBuffer();
      return `data:image/${hasAlpha ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`;
    },
    async analysisImage(workspaceId, projectId, analysisId, name) {
      const objectKey = briefAnalysisKey(workspaceId, projectId, analysisId, name);
      if (!await deps.storage.headObject(objectKey)) return null;
      return { bytes: await deps.storage.getObjectBuffer(objectKey, 8 * 1024 * 1024), mimeType: name.endsWith('.png') ? 'image/png' : 'image/jpeg' };
    },
  };
}

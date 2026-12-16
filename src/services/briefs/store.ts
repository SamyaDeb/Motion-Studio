import { and, asc, desc, eq, exists, inArray, notExists, sql } from 'drizzle-orm';
import type { BriefAnalysisError, BriefAnalysisResult, CreativeBrief } from '../../../shared/creative-brief.ts';
import { ACTIVE_AGENT_RUN_STATES } from '../../../shared/agent-runs.ts';
import type { Database } from '../../db/client.ts';
import { asInsert, asUpdate } from '../../db/helpers.ts';
import { agentRuns, briefAnalyses, filmDecisions, projectBriefs, projectBriefVersions, projectFiles, projects, projectVersionFiles, projectVersions } from '../../db/schema/index.ts';
import { isUniqueViolation } from '../agent-runs/store.ts';

export type BriefRow = Pick<typeof projectBriefs.$inferSelect, 'projectId' | 'workspaceId' | 'revision' | 'draft'>;
export type BriefVersionRow = typeof projectBriefVersions.$inferSelect;
export type BriefAnalysisRow = typeof briefAnalyses.$inferSelect;
export type NewBriefAnalysis = Pick<BriefAnalysisRow, 'projectId' | 'workspaceId' | 'inputId' | 'kind' | 'assetId' | 'versionId' | 'url'>;
export interface ProjectKey { readonly workspaceId: string; readonly projectId: string }

export interface FilmDecisionRow { id: string; text: string; projectId: string; title: string }

export interface BriefStore {
  /** What the person decided for one film, oldest first. Without a project: for every film outside the trash. */
  decisions(workspaceId: string, projectId?: string): Promise<FilmDecisionRow[]>;
  /** Adding the same sentence twice keeps one. */
  addDecision(key: ProjectKey, text: string): Promise<void>;
  removeDecision(workspaceId: string, id: string): Promise<void>;
  get(key: ProjectKey): Promise<BriefRow | null>;
  /** Saves only on top of `baseRevision` (0 for a first save). Returns the new revision, or null when somebody saved first. */
  save(key: ProjectKey, baseRevision: number, draft: CreativeBrief): Promise<number | null>;
  /** Stores an approved copy only while `revision` is still the current draft. Approving twice changes nothing. */
  approve(key: ProjectKey, revision: number, brief: CreativeBrief, userId: string): Promise<boolean>;
  approved(key: ProjectKey, revision?: number): Promise<BriefVersionRow | null>;
  hasActiveRun(key: ProjectKey): Promise<boolean>;
  /** True once the film differs from the empty one a new project starts with. */
  hasFilm(key: ProjectKey): Promise<boolean>;
  /** Newest first: saved briefs in projects that are not in the trash, have no film yet and no run in progress. */
  open(workspaceId: string, limit: number, projectId?: string): Promise<{ projectId: string; title: string; updatedAt: Date }[]>;
  analyses(key: ProjectKey): Promise<BriefAnalysisRow[]>;
  /** Returns null when this input, or any other website, is already being checked. */
  startAnalysis(input: NewBriefAnalysis): Promise<BriefAnalysisRow | null>;
  getAnalysis(id: string): Promise<BriefAnalysisRow | null>;
  /** Applies only while the check is still running, so a cancelled one can never become ready. */
  finishAnalysis(id: string, end: { status: 'ready'; result: BriefAnalysisResult } | { status: 'failed'; errorCode: BriefAnalysisError } | { status: 'cancelled' }): Promise<boolean>;
}

export function createBriefStore(db: Database): BriefStore {
  const own = (table: typeof projectBriefs | typeof projectBriefVersions | typeof briefAnalyses, key: ProjectKey) =>
    and(eq(table.projectId, key.projectId), eq(table.workspaceId, key.workspaceId));
  return {
    decisions: (workspaceId, projectId) => db.select({ id: filmDecisions.id, text: filmDecisions.text, projectId: filmDecisions.projectId, title: projects.title })
      .from(filmDecisions).innerJoin(projects, eq(projects.id, filmDecisions.projectId))
      .where(and(eq(filmDecisions.workspaceId, workspaceId), projectId ? eq(filmDecisions.projectId, projectId) : eq(projects.trashed, false)))
      .orderBy(asc(filmDecisions.createdAt), asc(filmDecisions.id)),
    async addDecision(key, text) {
      await db.insert(filmDecisions).values(asInsert(filmDecisions, { ...key, text })).onConflictDoNothing();
    },
    async removeDecision(workspaceId, id) {
      await db.delete(filmDecisions).where(and(eq(filmDecisions.id, id), eq(filmDecisions.workspaceId, workspaceId)));
    },
    async get(key) {
      return (await db.select().from(projectBriefs).where(own(projectBriefs, key)).limit(1))[0] ?? null;
    },
    async save(key, baseRevision, draft) {
      if (baseRevision === 0) {
        const rows = await db.insert(projectBriefs).values(asInsert(projectBriefs, { ...key, revision: 1, draft }))
          .onConflictDoNothing().returning({ revision: projectBriefs.revision });
        return rows[0]?.revision ?? null;
      }
      const rows = await db.update(projectBriefs)
        .set(asUpdate(projectBriefs, { draft, revision: baseRevision + 1, updatedAt: new Date() }))
        .where(and(own(projectBriefs, key), eq(projectBriefs.revision, baseRevision))).returning({ revision: projectBriefs.revision });
      return rows[0]?.revision ?? null;
    },
    approve: (key, revision, brief, userId) => db.transaction(async tx => {
      const [row] = await tx.select({ revision: projectBriefs.revision }).from(projectBriefs)
        .where(own(projectBriefs, key)).for('update').limit(1);
      if (row?.revision !== revision) return false;
      await tx.insert(projectBriefVersions).values(asInsert(projectBriefVersions, { ...key, revision, brief, approvedBy: userId })).onConflictDoNothing();
      return true;
    }),
    async approved(key, revision) {
      const where = and(own(projectBriefVersions, key), revision === undefined ? undefined : eq(projectBriefVersions.revision, revision));
      return (await db.select().from(projectBriefVersions).where(where).orderBy(desc(projectBriefVersions.revision)).limit(1))[0] ?? null;
    },
    async hasActiveRun(key) {
      const rows = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.projectId, key.projectId),
        eq(agentRuns.workspaceId, key.workspaceId), inArray(agentRuns.state, [...ACTIVE_AGENT_RUN_STATES]))).limit(1);
      return rows.length > 0;
    },
    async hasFilm(key) {
      const [row] = await db.select({ sha256: projectFiles.sha256 }).from(projectFiles)
        .where(and(eq(projectFiles.projectId, key.projectId), eq(projectFiles.workspaceId, key.workspaceId), eq(projectFiles.path, 'index.html'))).limit(1);
      const [first] = await db.select({ sha256: projectVersionFiles.sha256 }).from(projectVersions)
        .innerJoin(projectVersionFiles, and(eq(projectVersionFiles.versionId, projectVersions.id), eq(projectVersionFiles.path, 'index.html')))
        .where(and(eq(projectVersions.projectId, key.projectId), eq(projectVersions.workspaceId, key.workspaceId), eq(projectVersions.versionNumber, 1))).limit(1);
      return Boolean(row) && row.sha256 !== first?.sha256;
    },
    open(workspaceId, limit, projectId) {
      const activeRun = db.select({ one: sql`1` }).from(agentRuns)
        .where(and(eq(agentRuns.projectId, projects.id), inArray(agentRuns.state, [...ACTIVE_AGENT_RUN_STATES])));
      // A new project starts with an empty film. Once that file differs, somebody made something worth keeping.
      const untouched = db.select({ one: sql`1` }).from(projectFiles)
        .innerJoin(projectVersions, and(eq(projectVersions.projectId, projectFiles.projectId), eq(projectVersions.versionNumber, 1)))
        .innerJoin(projectVersionFiles, and(eq(projectVersionFiles.versionId, projectVersions.id), eq(projectVersionFiles.path, projectFiles.path), eq(projectVersionFiles.sha256, projectFiles.sha256)))
        .where(and(eq(projectFiles.projectId, projects.id), eq(projectFiles.path, 'index.html')));
      return db.select({ projectId: projects.id, title: projects.title, updatedAt: projectBriefs.updatedAt }).from(projectBriefs)
        .innerJoin(projects, eq(projects.id, projectBriefs.projectId))
        .where(and(eq(projectBriefs.workspaceId, workspaceId), eq(projects.workspaceId, workspaceId), eq(projects.trashed, false),
          projectId === undefined ? undefined : eq(projects.id, projectId), notExists(activeRun), exists(untouched)))
        .orderBy(desc(projectBriefs.updatedAt)).limit(limit);
    },
    analyses: key => db.select().from(briefAnalyses).where(own(briefAnalyses, key)).orderBy(desc(briefAnalyses.createdAt)).limit(40),
    async startAnalysis(input) {
      try {
        return (await db.insert(briefAnalyses).values(asInsert(briefAnalyses, input)).returning())[0] ?? null;
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    },
    async getAnalysis(id) {
      return (await db.select().from(briefAnalyses).where(eq(briefAnalyses.id, id)).limit(1))[0] ?? null;
    },
    async finishAnalysis(id, end) {
      const rows = await db.update(briefAnalyses).set(asUpdate(briefAnalyses, { ...end, finishedAt: sql`now()` }))
        .where(and(eq(briefAnalyses.id, id), eq(briefAnalyses.status, 'processing'))).returning({ id: briefAnalyses.id });
      return rows.length === 1;
    },
  };
}

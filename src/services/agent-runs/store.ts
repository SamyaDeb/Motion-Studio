import { and, asc, desc, eq, getTableColumns, gt, inArray, like, max, notLike, isNull, or, sql } from 'drizzle-orm';
import {
  ACTIVE_AGENT_RUN_STATES, canTransitionAgentRun,
  type AgentAccess, type AgentMemoryStatus, type AgentProvider, type FilmSelection, type RecalledPreference, type AgentRunError, type AgentRunEvent, type AgentRunRollback, type AgentRunState, type FilmCheck,
} from '../../../shared/agent-runs.ts';
import type { FilmRoute, RunGuide } from '../../../shared/film-route.ts';
import { agentRunRequestPrefix } from '../../mcp/agent-run-scope.ts';
import type { Database } from '../../db/client.ts';
import { asInsert, asUpdate } from '../../db/helpers.ts';
import { agentRunEvents, agentRunFilms, agentRuns, projectVersions } from '../../db/schema/index.ts';

export type AgentRunRow = typeof agentRuns.$inferSelect;
export type KeptFilm = Omit<typeof agentRunFilms.$inferSelect, 'createdAt'>;
/** Without the film itself, which can be large. */
export type KeptFilmInfo = Omit<KeptFilm, 'args'>;
export interface RunVersion { readonly versionId: string; readonly revision: string }

export interface NewAgentRun {
  readonly workspaceId: string;
  readonly userId: string;
  readonly projectId: string;
  readonly requestId: string;
  /** Codex when not given, as for every run older than the choice. */
  readonly agent?: AgentProvider;
  /** Safe when not given. */
  readonly access?: AgentAccess;
  readonly prompt: string;
  /** Null only for a change to a film that was made without a brief. */
  readonly briefRevision: number | null;
  readonly changeRequest: string | null;
  readonly selection: FilmSelection | null;
  readonly memoryEnabled: boolean;
  readonly route: FilmRoute;
  readonly guides: RunGuide[];
  readonly baseVersionId: string;
  readonly baseRevision: string;
}

export interface AgentRunPatch {
  readonly memoryStatus?: AgentMemoryStatus;
  readonly resultVersionId?: string | null;
  readonly errorCode?: AgentRunError | null;
  readonly rollback?: AgentRunRollback | null;
}

export interface AgentRunStore {
  /** Returns null when the project already has an active run. */
  create(run: NewAgentRun): Promise<AgentRunRow | null>;
  findByRequest(workspaceId: string, requestId: string): Promise<AgentRunRow | null>;
  get(id: string): Promise<AgentRunRow | null>;
  /** Newest first, but a film that still waits to be saved is always among them. */
  recent(workspaceId: string, userId: string, limit: number): Promise<AgentRunRow[]>;
  active(): Promise<AgentRunRow[]>;
  /** Applies only if the stored state is still `from`, so a finished run can never change. */
  transition(id: string, from: AgentRunState, to: AgentRunState, patch?: AgentRunPatch): Promise<boolean>;
  setMemory(id: string, status: AgentMemoryStatus, recalled: RecalledPreference[]): Promise<void>;
  setGuides(id: string, guides: RunGuide[]): Promise<void>;
  setCheck(id: string, check: FilmCheck): Promise<void>;
  /** The save a run last asked for. A newer question replaces it. */
  keepFilm(film: KeptFilm): Promise<void>;
  film(runId: string): Promise<KeptFilm | null>;
  filmInfo(runIds: readonly string[]): Promise<KeptFilmInfo[]>;
  moveFilm(runId: string, to: Pick<KeptFilm, 'onVersionId' | 'onRevision' | 'savedVersionId'>): Promise<void>;
  dropFilm(runId: string): Promise<void>;
  appendEvent(runId: string, event: AgentRunEvent): Promise<void>;
  eventsAfter(runId: string, seq: number): Promise<AgentRunEvent[]>;
  lastSeq(runId: string): Promise<number>;
  /**
   * The newest version this run saved, and the version it has to respect: the newest one anyone else saved since the run
   * started, or else the one it started from. After an undo, newer versions exist that were already taken back.
   */
  versions(run: Pick<AgentRunRow, 'id' | 'workspaceId' | 'projectId' | 'baseVersionId' | 'createdAt'>): Promise<{ mine: RunVersion | null; others: RunVersion | null }>;
}

export function isUniqueViolation(error: unknown): boolean {
  const seen = error as { code?: string; cause?: { code?: string } };
  return seen?.code === '23505' || seen?.cause?.code === '23505';
}

export function createAgentRunStore(db: Database): AgentRunStore {
  const one = async (where: ReturnType<typeof and>) => (await db.select().from(agentRuns).where(where).limit(1))[0] ?? null;
  return {
    async create(run) {
      try {
        return (await db.insert(agentRuns).values(asInsert(agentRuns, run)).returning())[0] ?? null;
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    },
    findByRequest: (workspaceId, requestId) =>
      one(and(eq(agentRuns.workspaceId, workspaceId), eq(agentRuns.requestId, requestId))),
    get: id => one(eq(agentRuns.id, id)),
    recent: (workspaceId, userId, limit) => db.select().from(agentRuns)
      .where(and(eq(agentRuns.workspaceId, workspaceId), eq(agentRuns.userId, userId)))
      .orderBy(desc(sql`${agentRuns.state} = 'unsaved'`), desc(agentRuns.createdAt)).limit(limit),
    active: () => db.select().from(agentRuns).where(inArray(agentRuns.state, [...ACTIVE_AGENT_RUN_STATES])),
    async transition(id, from, to, patch = {}) {
      if (!canTransitionAgentRun(from, to)) return false;
      const terminal = !(ACTIVE_AGENT_RUN_STATES as readonly string[]).includes(to);
      const rows = await db.update(agentRuns)
        .set(asUpdate(agentRuns, { ...patch, state: to, ...(terminal && { finishedAt: new Date() }) }))
        .where(and(eq(agentRuns.id, id), eq(agentRuns.state, from))).returning({ id: agentRuns.id });
      return rows.length === 1;
    },
    async setMemory(id, memoryStatus, recalled) {
      await db.update(agentRuns).set(asUpdate(agentRuns, { memoryStatus, recalled })).where(eq(agentRuns.id, id));
    },
    async setGuides(id, guides) { await db.update(agentRuns).set(asUpdate(agentRuns, { guides })).where(eq(agentRuns.id, id)); },
    async setCheck(id, check) { await db.update(agentRuns).set(asUpdate(agentRuns, { check })).where(eq(agentRuns.id, id)); },
    async keepFilm(film) {
      const { runId, ...rest } = film;
      await db.insert(agentRunFilms).values(asInsert(agentRunFilms, film)).onConflictDoUpdate({ target: agentRunFilms.runId, set: asUpdate(agentRunFilms, rest) });
    },
    async film(runId) { return (await db.select().from(agentRunFilms).where(eq(agentRunFilms.runId, runId)).limit(1))[0] ?? null; },
    async filmInfo(runIds) {
      if (runIds.length === 0) return [];
      const { args: _args, createdAt: _createdAt, ...info } = getTableColumns(agentRunFilms);
      return db.select(info).from(agentRunFilms).where(inArray(agentRunFilms.runId, [...runIds]));
    },
    async moveFilm(runId, to) { await db.update(agentRunFilms).set(asUpdate(agentRunFilms, to)).where(eq(agentRunFilms.runId, runId)); },
    async dropFilm(runId) { await db.delete(agentRunFilms).where(eq(agentRunFilms.runId, runId)); },
    async appendEvent(runId, { seq, at, ...body }) {
      await db.insert(agentRunEvents).values({ runId, seq, at: new Date(at), body });
    },
    async eventsAfter(runId, seq) {
      const rows = await db.select().from(agentRunEvents)
        .where(and(eq(agentRunEvents.runId, runId), gt(agentRunEvents.seq, seq))).orderBy(asc(agentRunEvents.seq));
      return rows.map(row => ({ ...row.body, seq: row.seq, at: row.at.toISOString() }));
    },
    async lastSeq(runId) {
      const [row] = await db.select({ seq: max(agentRunEvents.seq) }).from(agentRunEvents).where(eq(agentRunEvents.runId, runId));
      return row?.seq ?? 0;
    },
    async versions(run) {
      const scope = and(eq(projectVersions.workspaceId, run.workspaceId), eq(projectVersions.projectId, run.projectId));
      const prefix = `${agentRunRequestPrefix(run.id)}%`;
      const newest = async (where: ReturnType<typeof and>) => {
        const [row] = await db.select({ versionId: projectVersions.id, revision: projectVersions.revision })
          .from(projectVersions).where(and(scope, where)).orderBy(desc(projectVersions.versionNumber)).limit(1);
        return row ? { versionId: row.versionId, revision: row.revision.trim() } : null;
      };
      return {
        mine: await newest(like(projectVersions.requestId, prefix)),
        others: await newest(and(
          or(isNull(projectVersions.requestId), notLike(projectVersions.requestId, prefix)),
          or(eq(projectVersions.id, run.baseVersionId), gt(projectVersions.createdAt, run.createdAt)),
        )),
      };
    },
  };
}

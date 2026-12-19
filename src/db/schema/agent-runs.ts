import { sql } from 'drizzle-orm';
import {
  boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, varchar,
} from 'drizzle-orm/pg-core';
import type {
  AgentAccess, AgentMemoryStatus, AgentProvider, RecalledPreference, AgentRunError, AgentRunEventBody, AgentRunRollback, AgentRunState, FilmCheck, FilmSelection,
} from '../../../shared/agent-runs.ts';
import type { FilmRoute, RunGuide } from '../../../shared/film-route.ts';
import { workspaces } from './auth.ts';
import { projectBriefVersions } from './briefs.ts';
import { projects } from './projects.ts';

/** One browser-started run of the signed-in user's own agent. Holds no credentials or agent output. */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    requestId: varchar('request_id', { length: 64 }).notNull(),
    /** The person's own local agent that worked on it. */
    agent: varchar('agent', { length: 16 }).$type<AgentProvider>().notNull().default('codex'),
    /** `full`: the agent's own tools and every OpenMotion tool, chosen for this run (migration 0016). */
    access: varchar('access', { length: 8 }).$type<AgentAccess>().notNull().default('safe'),
    prompt: text('prompt').notNull(),
    /** The person's correction to a finished film. Null for a run that made the film. */
    changeRequest: text('change_request'),
    /** What was selected in the editor, read by the server from the starting version. Null when the request is about the whole film. */
    selection: jsonb('selection').$type<FilmSelection>(),
    state: varchar('state', { length: 24 }).$type<AgentRunState>().notNull().default('queued'),
    memoryEnabled: boolean('memory_enabled').notNull().default(false),
    /** What memory gave this run. Forgetting a sentence takes its text out of here. */
    recalled: jsonb('recalled').$type<RecalledPreference[]>().notNull().default([]),
    memoryStatus: varchar('memory_status', { length: 16 }).$type<AgentMemoryStatus>().notNull().default('pending'),
    /** The approved brief this run was built from. Null only for runs older than briefs. */
    briefRevision: integer('brief_revision'),
    /** Which guidance the approved brief called for, and the exact texts. Null for runs older than routing. */
    route: varchar('route', { length: 16 }).$type<FilmRoute>(),
    guides: jsonb('guides').$type<RunGuide[]>().notNull().default([]),
    /** The frames that were looked at before finishing, and what came of it. Null when there was no film to look at. */
    check: jsonb('film_check').$type<FilmCheck>(),
    baseVersionId: uuid('base_version_id').notNull(),
    baseRevision: varchar('base_revision', { length: 64 }).notNull(),
    resultVersionId: uuid('result_version_id'),
    errorCode: varchar('error_code', { length: 32 }).$type<AgentRunError>(),
    rollback: varchar('rollback', { length: 24 }).$type<AgentRunRollback>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_agent_runs_request').on(t.workspaceId, t.requestId),
    uniqueIndex('uq_agent_runs_active_per_project')
      .on(t.projectId)
      .where(sql`${t.state} IN ('queued', 'running', 'awaiting_approval', 'validating')`),
    foreignKey({ name: 'fk_agent_runs_brief', columns: [t.projectId, t.briefRevision],
      foreignColumns: [projectBriefVersions.projectId, projectBriefVersions.revision] }).onDelete('cascade'),
    index('idx_agent_runs_recent').on(t.workspaceId, t.userId, t.createdAt.desc()),
    check(
      'chk_agent_runs_state',
      sql`${t.state} IN ('queued', 'running', 'awaiting_approval', 'validating', 'unsaved', 'succeeded', 'failed', 'cancelled', 'interrupted')`,
    ),
    check('chk_agent_runs_access', sql`${t.access} IN ('safe', 'full')`),
    check('chk_agent_runs_success', sql`${t.state} <> 'succeeded' OR ${t.resultVersionId} IS NOT NULL`),
  ],
);

/**
 * The save Codex last asked for, kept from the question until the run is settled. If nobody answers, or Codex or
 * this app stops, the person can still save it. It holds film content, so it is never sent with the run itself.
 */
export const agentRunFilms = pgTable('agent_run_films', {
  runId: uuid('run_id').primaryKey().references(() => agentRuns.id, { onDelete: 'cascade' }),
  /** The exact tool arguments as JSON text: jsonb would refuse some characters a film may contain. */
  args: text('args').notNull(),
  summary: text('summary'),
  files: jsonb('files').$type<string[]>().notNull(),
  fileCount: integer('file_count').notNull(),
  /** The only version this film may be saved on top of. */
  onVersionId: uuid('on_version_id').notNull(),
  onRevision: varchar('on_revision', { length: 64 }).notNull(),
  /** Set when the film had been saved and was then undone: this version is brought back instead of saving again. */
  savedVersionId: uuid('saved_version_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const agentRunEvents = pgTable(
  'agent_run_events',
  {
    runId: uuid('run_id').notNull().references(() => agentRuns.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull(),
    body: jsonb('body').$type<AgentRunEventBody>().notNull(),
  },
  (t) => [primaryKey({ name: 'pk_agent_run_events', columns: [t.runId, t.seq] })],
);

import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import type { VideoPart } from '../../../shared/video-link.ts';
import type { BriefAnalysisError, BriefAnalysisResult, BriefAnalysisStatus, CreativeBrief } from '../../../shared/creative-brief.ts';
import { workspaces } from './auth.ts';
import { projects } from './projects.ts';

/** The person's working copy. Agents never see it. */
export const projectBriefs = pgTable(
  'project_briefs',
  {
    projectId: uuid('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    draft: jsonb('draft').$type<CreativeBrief>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('chk_project_briefs_revision', sql`${t.revision} > 0`)],
);

/** Approved copies. A row is written once and never changed, so a run can always show what it was given. */
export const projectBriefVersions = pgTable(
  'project_brief_versions',
  {
    projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    brief: jsonb('brief').$type<CreativeBrief>().notNull(),
    approvedBy: uuid('approved_by').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'pk_project_brief_versions', columns: [t.projectId, t.revision] })],
);

/** One check of a reference video or website. The text inside `result` is untrusted. */
export const briefAnalyses = pgTable(
  'brief_analyses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    inputId: varchar('input_id', { length: 64 }).notNull(),
    kind: varchar('kind', { length: 16 }).$type<'reference' | 'website'>().notNull(),
    assetId: uuid('asset_id'),
    versionId: uuid('version_id'),
    url: text('url'),
    /** Which part of a linked video to read. */
    part: jsonb('part').$type<VideoPart>(),
    status: varchar('status', { length: 16 }).$type<BriefAnalysisStatus>().notNull().default('processing'),
    errorCode: varchar('error_code', { length: 32 }).$type<BriefAnalysisError>(),
    result: jsonb('result').$type<BriefAnalysisResult>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_brief_analyses_project').on(t.projectId, t.createdAt.desc()),
    uniqueIndex('uq_brief_analyses_active_input').on(t.projectId, t.inputId).where(sql`${t.status} = 'processing'`),
    uniqueIndex('uq_brief_analyses_one_website').on(t.kind).where(sql`${t.status} = 'processing' AND ${t.kind} = 'website'`),
    check('chk_brief_analyses_kind', sql`(${t.kind} = 'reference' AND ((${t.assetId} IS NOT NULL AND ${t.versionId} IS NOT NULL) OR ${t.url} IS NOT NULL)) OR (${t.kind} = 'website' AND ${t.url} IS NOT NULL)`),
    check('chk_brief_analyses_status', sql`${t.status} IN ('processing', 'ready', 'failed', 'cancelled')`),
    check('chk_brief_analyses_ready', sql`${t.status} <> 'ready' OR ${t.result} IS NOT NULL`),
  ],
);

import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import type { PreferenceProblem, PreferenceStatus } from '../../../shared/memory.ts';
import { users, workspaces } from './auth.ts';
import { projects } from './projects.ts';

/** No row means the person has never agreed to use the hosted memory service. */
export const memorySettings = pgTable('memory_settings', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull(),
  agreedAt: timestamp('agreed_at', { withTimezone: true }).notNull().defaultNow(),
  /** Forgetting everything moves on to a new space, so a slow deletion cannot touch what is saved afterwards. */
  spaceGeneration: integer('space_generation').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Sentences the person confirmed for all future films. The hosted copy is only used while its row is here. */
export const memoryPreferences = pgTable('memory_preferences', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  text: varchar('text', { length: 300 }).notNull(),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  /** Grows with each correction. Together with the ID it names one hosted copy. */
  generation: integer('generation').notNull().default(1),
  status: varchar('status', { length: 16 }).$type<PreferenceStatus>().notNull().default('saving'),
  problem: varchar('problem', { length: 16 }).$type<PreferenceProblem>(),
  sourceId: text('source_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex('uq_memory_preferences_text').on(t.userId, sql`lower(${t.text})`),
  check('chk_memory_preferences_status', sql`${t.status} IN ('saving', 'learning', 'learned', 'failed')`),
  check('chk_memory_preferences_learned', sql`${t.status} <> 'learned' OR ${t.sourceId} IS NOT NULL`),
]);

/** Hosted copies that still have to be deleted. Holds no text, and outlives the user so the deletion is finished. */
export const memoryRemovals = pgTable('memory_removals', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  space: text('space').notNull(),
  /** Null removes the whole space. */
  externalId: text('external_id'),
  /** False while the save may still be on its way, so "not found" does not yet mean it is gone. */
  confirmedSaved: boolean('confirmed_saved').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Sentences the person confirmed for one film. They stay in this database. */
export const filmDecisions = pgTable('film_decisions', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  text: varchar('text', { length: 300 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('uq_film_decisions_text').on(t.projectId, sql`lower(${t.text})`)]);

import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { PreferenceProblem, PreferenceStatus } from '../../shared/memory.ts';
import type { Database } from '../db/client.ts';
import { asInsert, asUpdate } from '../db/helpers.ts';
import { agentRuns, memoryPreferences, memoryRemovals, memorySettings, projects } from '../db/schema/index.ts';
import { isUniqueViolation } from './agent-runs/store.ts';

export type MemorySettingsRow = typeof memorySettings.$inferSelect;
export type MemoryPreferenceRow = typeof memoryPreferences.$inferSelect;
export type MemoryRemovalRow = typeof memoryRemovals.$inferSelect;
/** A hosted copy to delete, recorded together with the change that made it obsolete. */
export type NewRemoval = Pick<MemoryRemovalRow, 'space' | 'externalId' | 'confirmedSaved'>;
type Version = Pick<MemoryPreferenceRow, 'id' | 'generation'>;

export interface MemoryStore {
  settings(userId: string): Promise<MemorySettingsRow | null>;
  setEnabled(userId: string, enabled: boolean): Promise<void>;
  /** Oldest first, with the title of the film each came from. */
  preferences(userId: string): Promise<(MemoryPreferenceRow & { title: string | null })[]>;
  unfinished(): Promise<MemoryPreferenceRow[]>;
  /** Returns the existing row when this person already saved the same sentence. */
  add(input: { userId: string; text: string; projectId: string }): Promise<{ row: MemoryPreferenceRow; created: boolean }>;
  /** Null when the preference is gone, 'duplicate' when another one says the same. The old hosted copy is queued for deletion. */
  correct(userId: string, id: string, text: string, removal: (old: MemoryPreferenceRow) => NewRemoval): Promise<MemoryPreferenceRow | 'duplicate' | null>;
  /** Applies only to the sentence it was started for, so a late answer cannot revive a corrected or forgotten one. */
  progress(version: Version, patch: { status: PreferenceStatus; problem?: PreferenceProblem | null; sourceId?: string }): Promise<boolean>;
  /** Also takes the text out of every run that was given it. False when it was already gone. */
  forget(userId: string, id: string, removal: (old: MemoryPreferenceRow) => NewRemoval): Promise<boolean>;
  /** Everything at once: preferences, the text in run records, and a move to a new hosted space. */
  forgetAll(userId: string, space: (generation: number) => string): Promise<void>;
  removals(): Promise<MemoryRemovalRow[]>;
  removing(userId: string): Promise<number>;
  removed(id: string): Promise<void>;
}

export function createMemoryStore(db: Database): MemoryStore {
  const own = (userId: string, id: string) => and(eq(memoryPreferences.id, id), eq(memoryPreferences.userId, userId));
  return {
    async settings(userId) {
      return (await db.select().from(memorySettings).where(eq(memorySettings.userId, userId)).limit(1))[0] ?? null;
    },
    async setEnabled(userId, enabled) {
      await db.insert(memorySettings).values(asInsert(memorySettings, { userId, enabled }))
        .onConflictDoUpdate({ target: memorySettings.userId, set: asUpdate(memorySettings, { enabled, updatedAt: new Date() }) });
    },
    async preferences(userId) {
      const rows = await db.select({ row: memoryPreferences, title: projects.title }).from(memoryPreferences)
        .leftJoin(projects, eq(projects.id, memoryPreferences.projectId))
        .where(eq(memoryPreferences.userId, userId)).orderBy(asc(memoryPreferences.createdAt), asc(memoryPreferences.id));
      return rows.map(({ row, title }) => ({ ...row, title }));
    },
    unfinished: () => db.select().from(memoryPreferences).where(inArray(memoryPreferences.status, ['saving', 'learning'])),
    async add(input) {
      const [row] = await db.insert(memoryPreferences).values(asInsert(memoryPreferences, input)).onConflictDoNothing().returning();
      if (row) return { row, created: true };
      const [existing] = await db.select().from(memoryPreferences)
        .where(and(eq(memoryPreferences.userId, input.userId), sql`lower(${memoryPreferences.text}) = lower(${input.text})`)).limit(1);
      if (!existing) throw new Error('The preference changed while it was being saved');
      return { row: existing, created: false };
    },
    async correct(userId, id, text, removal) {
      try {
        return await db.transaction(async tx => {
          const [old] = await tx.select().from(memoryPreferences).where(own(userId, id)).for('update').limit(1);
          if (!old) return null;
          await tx.insert(memoryRemovals).values(asInsert(memoryRemovals, { userId, ...removal(old) }));
          const [row] = await tx.update(memoryPreferences).set(asUpdate(memoryPreferences, {
            text, generation: old.generation + 1, status: 'saving', problem: null, sourceId: null, updatedAt: new Date(),
          })).where(own(userId, id)).returning();
          return row;
        });
      } catch (error) {
        if (isUniqueViolation(error)) return 'duplicate';
        throw error;
      }
    },
    async progress({ id, generation }, { status, problem = null, sourceId }) {
      const rows = await db.update(memoryPreferences)
        .set(asUpdate(memoryPreferences, { status, problem, ...(sourceId && { sourceId }), updatedAt: new Date() }))
        .where(and(eq(memoryPreferences.id, id), eq(memoryPreferences.generation, generation))).returning({ id: memoryPreferences.id });
      return rows.length === 1;
    },
    forget: (userId, id, removal) => db.transaction(async tx => {
      const [old] = await tx.delete(memoryPreferences).where(own(userId, id)).returning();
      if (!old) return false;
      await tx.insert(memoryRemovals).values(asInsert(memoryRemovals, { userId, ...removal(old) }));
      const given = JSON.stringify([{ preferenceId: id }]);
      await tx.update(agentRuns).set(asUpdate(agentRuns, { recalled: sql`(
        SELECT COALESCE(jsonb_agg(item), '[]'::jsonb) FROM jsonb_array_elements(${agentRuns.recalled}) item WHERE item->>'preferenceId' <> ${id})` }))
        .where(and(eq(agentRuns.userId, userId), sql`${agentRuns.recalled} @> ${given}::jsonb`));
      return true;
    }),
    forgetAll: (userId, space) => db.transaction(async tx => {
      const [settings] = await tx.select().from(memorySettings).where(eq(memorySettings.userId, userId)).for('update').limit(1);
      await tx.delete(memoryPreferences).where(eq(memoryPreferences.userId, userId));
      await tx.update(agentRuns).set(asUpdate(agentRuns, { recalled: [] })).where(eq(agentRuns.userId, userId));
      if (!settings) return; // Never agreed, so nothing was ever sent.
      await tx.insert(memoryRemovals).values(asInsert(memoryRemovals, { userId, space: space(settings.spaceGeneration), externalId: null, confirmedSaved: true }));
      await tx.update(memorySettings).set(asUpdate(memorySettings, { spaceGeneration: settings.spaceGeneration + 1, updatedAt: new Date() }))
        .where(eq(memorySettings.userId, userId));
    }),
    removals: () => db.select().from(memoryRemovals).orderBy(asc(memoryRemovals.createdAt)),
    async removing(userId) {
      return (await db.select({ total: count() }).from(memoryRemovals).where(eq(memoryRemovals.userId, userId)))[0]?.total ?? 0;
    },
    async removed(id) { await db.delete(memoryRemovals).where(eq(memoryRemovals.id, id)); },
  };
}

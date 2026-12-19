import { randomUUID } from 'node:crypto';
import type { RecalledPreference } from '../../shared/agent-runs.ts';
import type { MemoryClient } from '../../src/services/memory-service.ts';
import type { MemoryPreferenceRow, MemoryRemovalRow, MemorySettingsRow, MemoryStore } from '../../src/services/memory-store.ts';

/** In-memory counterpart of the PostgreSQL store; the real one is covered by memory-store.test.ts. */
export function fakeMemoryStore(runs: () => Iterable<{ userId: string; recalled: RecalledPreference[] }> = () => []) {
  const settings = new Map<string, MemorySettingsRow>();
  let rows: MemoryPreferenceRow[] = [];
  let removals: MemoryRemovalRow[] = [];
  const find = (userId: string, id: string) => rows.find(row => row.id === id && row.userId === userId);
  const queue = (userId: string, removal: Pick<MemoryRemovalRow, 'space' | 'externalId' | 'confirmedSaved'>) =>
    removals.push({ ...removal, userId, id: randomUUID(), createdAt: new Date() });
  const store: MemoryStore = {
    settings: async userId => structuredClone(settings.get(userId) ?? null),
    async setEnabled(userId, enabled) {
      settings.set(userId, { userId, agreedAt: new Date(), spaceGeneration: 0, ...settings.get(userId), enabled, updatedAt: new Date() });
    },
    preferences: async userId => rows.filter(row => row.userId === userId).map(row => ({ ...row, title: 'Film' })),
    unfinished: async () => rows.filter(row => row.status === 'saving' || row.status === 'learning').map(row => ({ ...row })),
    async add(input) {
      const same = rows.find(row => row.userId === input.userId && row.text.toLowerCase() === input.text.toLowerCase());
      if (same) return { row: { ...same }, created: false };
      const row: MemoryPreferenceRow = { ...input, id: randomUUID(), generation: 1, status: 'saving', problem: null, sourceId: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return { row: { ...row }, created: true };
    },
    async correct(userId, id, text, removal) {
      const row = find(userId, id);
      if (!row) return null;
      if (rows.some(other => other !== row && other.userId === userId && other.text.toLowerCase() === text.toLowerCase())) return 'duplicate';
      queue(userId, removal({ ...row }));
      Object.assign(row, { text, generation: row.generation + 1, status: 'saving', problem: null, sourceId: null });
      return { ...row };
    },
    async progress(version, { status, problem = null, sourceId }) {
      const row = rows.find(item => item.id === version.id && item.generation === version.generation);
      if (row) Object.assign(row, { status, problem, ...(sourceId && { sourceId }) });
      return Boolean(row);
    },
    async forget(userId, id, removal) {
      const row = find(userId, id);
      if (!row) return false;
      rows = rows.filter(item => item !== row);
      queue(userId, removal(row));
      for (const run of runs()) if (run.userId === userId) run.recalled = run.recalled.filter(item => item.preferenceId !== id);
      return true;
    },
    async forgetAll(userId, space) {
      rows = rows.filter(row => row.userId !== userId);
      for (const run of runs()) if (run.userId === userId) run.recalled = [];
      const mine = settings.get(userId);
      if (!mine) return;
      queue(userId, { space: space(mine.spaceGeneration), externalId: null, confirmedSaved: true });
      mine.spaceGeneration++;
    },
    removals: async () => removals.map(item => ({ ...item })),
    removing: async userId => removals.filter(item => item.userId === userId).length,
    async removed(id) { removals = removals.filter(item => item.id !== id); },
  };
  return Object.assign(store, { rows: () => rows });
}

/**
 * A stand-in for the hosted service. Like the real one it rewrites sentences, and it keeps repeating deleted text in
 * its summary (`stale`), which the app must never use.
 */
export function fakeMemoryClient() {
  const spaces = new Map<string, Map<string, { id: string; text: string }>>();
  const calls: [string, ...unknown[]][] = [];
  const answers: ('learned' | 'nothing' | 'waiting' | 'failed')[] = [];
  const fake = {
    spaces, calls, answers,
    /** While set, every call waits for it, or fails with it. */
    hold: null as Promise<unknown> | null,
    fail: null as Error | null,
    stale: [] as { text: string; sourceId: string }[],
  };
  const call = async (name: string, ...args: unknown[]) => { calls.push([name, ...args]); if (fake.hold) await fake.hold; if (fake.fail) throw fake.fail; };
  const space = (name: string) => { if (!spaces.has(name)) spaces.set(name, new Map()); return spaces.get(name)!; };
  const client: MemoryClient = {
    async save(name, externalId, text) {
      await call('save', name, externalId, text);
      const id = space(name).get(externalId)?.id ?? `src-${randomUUID()}`;
      space(name).set(externalId, { id, text });
      return id;
    },
    async learned(name, sourceId) { await call('learned', name, sourceId); return answers.shift() ?? 'learned'; },
    async learnAgain(name, sourceId) { await call('learnAgain', name, sourceId); },
    async remove(name, externalId) { await call('remove', name, externalId); return space(name).delete(externalId); },
    async erase(name) { await call('erase', name); spaces.delete(name); },
    async recall(name, cue) {
      await call('recall', name, cue);
      return [{ text: 'The user makes films.', sourceId: 'from-somewhere-else' }, ...fake.stale,
        ...[...space(name).values()].map(({ id, text }) => ({ text: `The user said: ${text}`, sourceId: id }))];
    },
  };
  return Object.assign(fake, { client, named: (name: string) => calls.filter(([called]) => called === name) });
}

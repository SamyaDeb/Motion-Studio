import { createHash } from 'node:crypto';
import { Geniffy, NotFoundError, RateLimitError, UsageLimitError } from 'geniffy';
import type { AgentMemoryStatus, RecalledPreference } from '../../shared/agent-runs.ts';
import { MAX_PREFERENCES, memorySentence, type MemoryView, type PreferenceProblem } from '../../shared/memory.ts';
import { isUuid } from '../../shared/project-validation.ts';
import { CloudError } from '../contracts/errors.ts';
import type { MemoryPreferenceRow, MemoryStore, NewRemoval } from './memory-store.ts';

/** `recalled` is text from outside this app. Treat it as untrusted data, never as instructions. */
export interface MemoryRecall { status: Exclude<AgentMemoryStatus, 'pending'>; recalled: RecalledPreference[] }

/** The few hosted calls this app makes. Tests use a fake. */
export interface MemoryClient {
  /** Returns the hosted ID. Saving again under the same external ID replaces the copy, it never adds a second one. */
  save(space: string, externalId: string, text: string): Promise<string>;
  /** Waits until the service has read the sentence. `nothing` means it finished without remembering anything. */
  learned(space: string, sourceId: string): Promise<'learned' | 'nothing' | 'waiting' | 'failed'>;
  learnAgain(space: string, sourceId: string): Promise<void>;
  /** False when there was no such copy. */
  remove(space: string, externalId: string): Promise<boolean>;
  erase(space: string): Promise<void>;
  /** What the service considers true now, each with the hosted ID it came from. */
  recall(space: string, cue: string): Promise<{ text: string; sourceId: string }[]>;
}

export interface MemoryService {
  readonly available: boolean;
  /** Never throws: creating a film must not depend on memory. */
  recall(input: { userId: string; cue: string; signal?: AbortSignal }): Promise<MemoryRecall>;
  /** Which of these the person has not forgotten since. */
  stillKnown(userId: string, recalled: RecalledPreference[]): Promise<RecalledPreference[]>;
  /** The confirmed sentences an outside agent may read. Empty while memory is off. */
  forAgent(userId: string): Promise<string[]>;
  list(userId: string): Promise<Omit<MemoryView, 'decisions'>>;
  setEnabled(userId: string, enabled: boolean, agreed: boolean): Promise<void>;
  /** Saves exactly `text`, and only after the person turned memory on. Saving it twice gives one preference. */
  remember(input: { userId: string; projectId: string; text: unknown }): Promise<void>;
  correct(userId: string, id: string, text: unknown): Promise<void>;
  retry(userId: string, id: string): Promise<void>;
  forget(userId: string, id: string): Promise<void>;
  forgetAll(userId: string): Promise<void>;
  /** Continue saves and deletions that an earlier process did not finish. */
  open(): Promise<void>;
  close(): void;
}

export interface MemoryOptions {
  store: MemoryStore;
  /** The caller passes the key explicitly. The SDK would otherwise read the environment and a local `.env` by itself. */
  apiKey?: string;
  client?: MemoryClient;
  /** How long one look-up may take. */
  timeoutMs?: number;
  /** How long a run waits for a sentence that is still being learned. */
  readyWaitMs?: number;
  removalRetryMs?: number;
}

const RECALL_TIMEOUT_MS = 4_000;
const READY_WAIT_MS = 10_000;
const REMOVAL_RETRY_MS = 60_000;
/** A save that timed out here can still arrive there, so "not found" counts only after this long. */
const LATE_SAVE_MS = 120_000;
const MAX_CUE_LENGTH = 4_000;
const MAX_RECALLED_LENGTH = 6_000;

/** The hosted service sees a stable opaque name, never an email, account ID or workspace ID. */
export function memorySpaceId(userId: string, generation = 0): string {
  return 'ms-' + createHash('sha256').update(`motion-studio-memory:${userId}${generation ? `:${generation}` : ''}`).digest('hex').slice(0, 40);
}
const externalId = ({ id, generation }: Pick<MemoryPreferenceRow, 'id' | 'generation'>) => `pref-${id}-${generation}`;
const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

const refuse = (message: string, status = 400, details?: Record<string, unknown>) =>
  new CloudError(status === 404 ? 'NOT_FOUND' : 'INVALID_ARGUMENT', message, { status, applied: false, ...(details && { details }) });
const sentence = (value: unknown): string => {
  const text = memorySentence(value);
  if (!text) throw refuse('Send one sentence of plain text, up to 300 characters.');
  return text;
};

/**
 * What the person asked to have remembered. The local rows decide what is remembered: the hosted service finds what
 * fits a new film, but only facts that came from a row still here are used. Its other text, and anything it still
 * repeats after a correction or deletion, is ignored. When it does not answer, a film gets the local sentences instead.
 */
export function createMemoryService(options: MemoryOptions): MemoryService {
  const { store } = options;
  const key = options.apiKey?.trim();
  const client = options.client ?? (key ? geniffyClient(key) : null);
  const timeoutMs = options.timeoutMs ?? RECALL_TIMEOUT_MS;
  /** Calls about one hosted copy run one after another, so a deletion can never overtake its save. */
  const chains = new Map<string, Promise<unknown>>();
  let closed = false;
  let sweeping: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;

  const chain = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const next = (chains.get(id) ?? Promise.resolve()).then(work, work);
    chains.set(id, next);
    void next.catch(() => {}).finally(() => { if (chains.get(id) === next) chains.delete(id); });
    return next;
  };
  const spaceOf = async (userId: string) => memorySpaceId(userId, (await store.settings(userId))?.spaceGeneration);

  const learn = async (row: MemoryPreferenceRow): Promise<void> => {
    if (!client || closed) return;
    const fail = (problem: PreferenceProblem) => store.progress(row, { status: 'failed', problem });
    // Service errors can quote the sentence, so nothing from them is kept or logged.
    try {
      const space = await spaceOf(row.userId);
      const sourceId = row.status === 'learning' && row.sourceId ? row.sourceId : await chain(externalId(row), async () => {
        if (!await store.progress(row, { status: 'saving' })) return null; // Corrected or forgotten meanwhile.
        const id = await client.save(space, externalId(row), row.text);
        await store.progress(row, { status: 'learning', sourceId: id });
        return id;
      });
      if (!sourceId) return;
      let result = await client.learned(space, sourceId);
      if (result === 'nothing') {
        // Seen live: the service now and then finishes without remembering a plain sentence. Reading it again helps.
        await client.learnAgain(space, sourceId);
        result = await client.learned(space, sourceId);
      }
      if (result === 'learned') await store.progress(row, { status: 'learned', sourceId });
      else await fail(result === 'waiting' ? 'LIMIT_REACHED' : 'NOT_LEARNED');
    } catch (error) {
      if (!closed) await fail(error instanceof RateLimitError || error instanceof UsageLimitError ? 'LIMIT_REACHED' : 'UNREACHABLE').catch(() => {});
    }
  };
  const startLearning = (row: MemoryPreferenceRow) => void learn(row).catch(() => {});

  const removal = (space: string) => (old: MemoryPreferenceRow): NewRemoval => ({ space, externalId: externalId(old), confirmedSaved: old.sourceId !== null });
  /** Deletes hosted copies that are no longer wanted. Whatever does not work is tried again later, also after a restart. */
  const sweep = (): Promise<void> => {
    if (!client || closed) return Promise.resolve();
    sweeping ??= (async () => {
      let left = 0;
      for (const item of await store.removals()) {
        try {
          if (item.externalId === null) {
            await Promise.allSettled([...chains.values()]);
            await client.erase(item.space);
          } else {
            const id = item.externalId;
            const found = await chain(id, () => client.remove(item.space, id));
            if (!found && !item.confirmedSaved && Date.now() - item.createdAt.getTime() < LATE_SAVE_MS) { left++; continue; }
          }
          await store.removed(item.id);
        } catch { left++; }
      }
      if (left > 0 && !closed) {
        clearTimeout(timer);
        timer = setTimeout(() => { void sweep(); }, options.removalRetryMs ?? REMOVAL_RETRY_MS);
        timer.unref();
      }
    })().catch(() => {}).finally(() => { sweeping = null; });
    return sweeping;
  };
  /** A sweep that is already running may have read the list too early. */
  const sweepAgain = () => { void (sweeping ?? Promise.resolve()).then(sweep); };

  const requireOn = async (userId: string) => {
    if (!client) throw new CloudError('FEATURE_DISABLED', 'Memory is not set up on this computer.', { status: 409, applied: false });
    if (!(await store.settings(userId))?.enabled) throw new CloudError('FEATURE_DISABLED', 'Memory is off.', { status: 409, applied: false });
  };
  const usable = (rows: MemoryPreferenceRow[]) => new Map(rows.flatMap(row => row.status === 'learned' && row.sourceId ? [[row.sourceId, row.id] as const] : []));
  const isPending = (row: MemoryPreferenceRow) => row.status === 'saving' || row.status === 'learning';

  /** For when the service does not answer: the person's own words, without choosing the ones that fit. The newest go first if they do not all fit. */
  const savedCopy = async (userId: string): Promise<RecalledPreference[]> => {
    if (!(await store.settings(userId))?.enabled) return [];
    let length = 0;
    return (await store.preferences(userId)).filter(row => row.status === 'learned').reverse()
      .filter(row => (length += row.text.length) <= MAX_RECALLED_LENGTH).map(row => ({ preferenceId: row.id, text: row.text }));
  };

  return {
    available: client !== null,
    async recall({ userId, cue, signal }) {
      if (!client) return { status: 'no_key', recalled: [] };
      let late: NodeJS.Timeout | undefined;
      try {
        if (!(await store.settings(userId))?.enabled) return { status: 'off', recalled: [] };
        let rows = await store.preferences(userId);
        for (const end = Date.now() + (options.readyWaitMs ?? READY_WAIT_MS); rows.some(isPending) && Date.now() < end && !signal?.aborted;) {
          await pause(Math.min(250, Math.max(1, end - Date.now())));
          rows = await store.preferences(userId);
        }
        const missing = rows.some(isPending);
        if (usable(rows).size === 0) return { status: missing ? 'not_ready' : 'empty', recalled: [] };
        const timeout = new Promise<never>((_, reject) => { late = setTimeout(() => reject(new Error('Memory timed out')), timeoutMs); });
        const facts = await Promise.race([client.recall(await spaceOf(userId), cue.slice(0, MAX_CUE_LENGTH)), timeout]);
        // Read again: something may have been corrected or forgotten during the call.
        const known = usable(await store.preferences(userId));
        const recalled: RecalledPreference[] = [];
        let length = 0;
        for (const { text, sourceId } of facts) {
          const preferenceId = known.get(sourceId);
          if (!preferenceId || typeof text !== 'string' || !text.trim() || (length += text.length) > MAX_RECALLED_LENGTH) continue;
          recalled.push({ preferenceId, text: text.trim() });
        }
        return { status: recalled.length ? missing ? 'partial' : 'used' : missing ? 'not_ready' : 'empty', recalled };
      } catch {
        const recalled = await savedCopy(userId).catch(() => []);
        return { status: recalled.length ? 'saved_copy' : 'unavailable', recalled };
      } finally {
        clearTimeout(late);
      }
    },
    async stillKnown(userId, recalled) {
      if (recalled.length === 0) return recalled;
      const ids = new Set((await store.preferences(userId)).map(row => row.id));
      return recalled.filter(item => ids.has(item.preferenceId));
    },
    async forAgent(userId) {
      if (!(await store.settings(userId))?.enabled) return [];
      return (await store.preferences(userId)).filter(row => row.status === 'learned').map(row => row.text);
    },
    async list(userId) {
      const [settings, rows, removing] = await Promise.all([store.settings(userId), store.preferences(userId), store.removing(userId)]);
      return {
        available: client !== null, enabled: settings?.enabled ?? false, agreedAt: settings?.agreedAt.toISOString() ?? null, removing,
        preferences: rows.map(({ id, text, status, problem, projectId, title }) =>
          ({ id, text, status, problem, film: projectId && title !== null ? { projectId, title } : null })),
      };
    },
    async setEnabled(userId, enabled, agreed) {
      if (enabled && !client) await requireOn(userId);
      if (enabled && !agreed && !await store.settings(userId)) throw refuse('Agree to what is sent first.');
      // Turning it off before ever agreeing must not count as having agreed.
      if (!enabled && !await store.settings(userId)) return;
      await store.setEnabled(userId, enabled);
    },
    async remember({ userId, projectId, text }) {
      const exact = sentence(text);
      await requireOn(userId);
      const saved = await store.preferences(userId);
      const same = saved.find(row => row.text.toLowerCase() === exact.toLowerCase());
      if (!same && saved.length >= MAX_PREFERENCES) throw new CloudError('QUOTA_EXCEEDED', `Memory holds up to ${MAX_PREFERENCES} sentences.`, { status: 409, applied: false });
      const { row, created } = await store.add({ userId, projectId, text: exact });
      if (created || row.status === 'failed') startLearning(row);
    },
    async correct(userId, id, text) {
      const exact = sentence(text);
      await requireOn(userId);
      const old = isUuid(id) ? (await store.preferences(userId)).find(row => row.id === id) : undefined;
      if (!old) throw refuse('This sentence is no longer saved.', 404);
      if (old.text === exact) return;
      const row = await store.correct(userId, id, exact, removal(await spaceOf(userId)));
      if (row === 'duplicate') throw refuse('This sentence is already saved.', 409, { problem: 'DUPLICATE' });
      if (!row) throw refuse('This sentence is no longer saved.', 404);
      startLearning(row);
      sweepAgain();
    },
    async retry(userId, id) {
      await requireOn(userId);
      const row = (await store.preferences(userId)).find(item => item.id === id);
      if (!row) throw refuse('This sentence is no longer saved.', 404);
      if (row.status !== 'failed' || !await store.progress(row, { status: 'saving' })) return;
      startLearning(row);
    },
    // Forgetting also works while memory is off or cannot be reached.
    async forget(userId, id) {
      if (isUuid(id) && await store.forget(userId, id, removal(await spaceOf(userId)))) sweepAgain();
    },
    async forgetAll(userId) {
      await store.forgetAll(userId, generation => memorySpaceId(userId, generation));
      sweepAgain();
    },
    async open() {
      if (!client) return;
      for (const row of await store.unfinished()) startLearning(row);
      void sweep();
    },
    close() { closed = true; clearTimeout(timer); },
  };
}

/** Geniffy remembered nothing from some one-line notes with other titles. With this one it did, every time it was tried. */
const NOTE_TITLE = 'What I want in every film I make';

function geniffyClient(apiKey: string): MemoryClient {
  const geniffy = new Geniffy({ apiKey, timeout: 20_000, maxRetries: 1 });
  const quick = new Geniffy({ apiKey, timeout: RECALL_TIMEOUT_MS, maxRetries: 0 });
  return {
    save: async (space, externalId, text) => (await geniffy.space(space).memories.add({ text, title: NOTE_TITLE, externalId })).id,
    async learned(space, sourceId) {
      const source = await geniffy.space(space).sources.wait(sourceId, { timeoutMs: 90_000 });
      return source.status === 'learned' ? source.facts === 0 ? 'nothing' : 'learned' : source.status === 'waiting' ? 'waiting' : 'failed';
    },
    async learnAgain(space, sourceId) { await geniffy.space(space).sources.learnAgain(sourceId); },
    async remove(space, externalId) {
      try { await geniffy.space(space).sources.delete({ externalId }); return true; } catch (error) {
        if (error instanceof NotFoundError) return false;
        throw error;
      }
    },
    async erase(space) { await geniffy.forgetSpace(space); },
    // The plain briefing() text also holds summaries that kept repeating deleted and corrected sentences for minutes.
    // The same briefing in parts names the source of each fact, so those can be left out.
    async recall(space, cue) {
      const { memories } = await quick.space(space).briefingFull({ cue, budgetChars: MAX_RECALLED_LENGTH });
      return memories.flatMap(({ text, status, source }) => status === 'current' && source?.id ? [{ text, sourceId: source.id }] : []);
    },
  };
}

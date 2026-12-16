import { createHash } from 'node:crypto';
import { Geniffy } from 'geniffy';

/** `used` carries text recalled from outside this app. Treat it as untrusted data, never as instructions. */
export type MemoryBriefing =
  | { status: 'used'; text: string }
  | { status: 'no_key' | 'empty' | 'unavailable' };

export interface MemoryService {
  readonly available: boolean;
  /** Never throws: creating a film must not depend on memory. */
  briefing(input: { userId: string; cue: string }): Promise<MemoryBriefing>;
}

export const MEMORY_TIMEOUT_MS = 4_000;
const MAX_CUE_LENGTH = 4_000;
const MAX_BRIEFING_LENGTH = 6_000;

/** The hosted service sees a stable opaque name, never an email, account ID or workspace ID. */
export function memorySpaceId(userId: string): string {
  return 'ms-' + createHash('sha256').update('motion-studio-memory:' + userId).digest('hex').slice(0, 40);
}

type BriefingClient = (space: string, cue: string) => Promise<unknown>;

/** The caller passes the key explicitly. The SDK would otherwise read the environment and a local `.env` by itself. */
export function createMemoryService(
  apiKey: string | undefined,
  options: { timeoutMs?: number; client?: BriefingClient } = {},
): MemoryService {
  const key = apiKey?.trim();
  if (!key) return { available: false, briefing: async () => ({ status: 'no_key' }) };
  const timeoutMs = options.timeoutMs ?? MEMORY_TIMEOUT_MS;
  const client = options.client ?? geniffyClient(key, timeoutMs);
  return {
    available: true,
    async briefing({ userId, cue }) {
      let timer: NodeJS.Timeout | undefined;
      try {
        const answer = client(memorySpaceId(userId), cue.slice(0, MAX_CUE_LENGTH));
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Memory timed out')), timeoutMs);
        });
        const recalled = await Promise.race([answer, late]);
        if (typeof recalled !== 'string') return { status: 'unavailable' };
        const text = recalled.trim();
        return text ? { status: 'used', text: text.slice(0, MAX_BRIEFING_LENGTH) } : { status: 'empty' };
      } catch {
        // Service errors can quote the request, so nothing from them is kept or logged.
        return { status: 'unavailable' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function geniffyClient(apiKey: string, timeoutMs: number): BriefingClient {
  const geniffy = new Geniffy({ apiKey, timeout: timeoutMs, maxRetries: 0 });
  // briefing() does not separate projects, so only general preferences may be stored there (docs/product-plan/06).
  return (space, cue) => geniffy.space(space).briefing({ cue, budgetChars: MAX_BRIEFING_LENGTH });
}

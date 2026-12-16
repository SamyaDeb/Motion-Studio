import type pg from 'pg';

const LOCK_KEY = 7_204_113_556; // Arbitrary, unique to the agent bridge.

/**
 * Only one process per database may own agent runs: a second one would treat the first one's live
 * runs as interrupted. The lock belongs to the connection, so a crash releases it.
 */
export async function acquireBridgeLock(pool: pg.Pool, waitMs = 10_000): Promise<{ lost: Promise<void>; release(): void } | null> {
  const client = await pool.connect();
  const deadline = Date.now() + waitMs;
  try {
    for (;;) {
      const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [LOCK_KEY]);
      if (rows[0]?.locked) break;
      if (Date.now() >= deadline) { client.release(); return null; }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  } catch (error) {
    client.release(true);
    throw error;
  }
  const lost = new Promise<void>(resolve => { client.once('error', () => resolve()); client.once('end', () => resolve()); });
  // Destroying the connection is what gives the lock back.
  return { lost, release: () => client.release(true) };
}

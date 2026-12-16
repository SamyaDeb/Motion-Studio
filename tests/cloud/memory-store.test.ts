import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { emptyBrief } from '../../shared/creative-brief.ts';
import * as schema from '../../src/db/schema/index.ts';
import { createAgentRunStore } from '../../src/services/agent-runs/store.ts';
import { createBriefStore } from '../../src/services/briefs/store.ts';
import { createMemoryStore, type MemoryPreferenceRow } from '../../src/services/memory-store.ts';

const databaseUrl = process.env.OPENMOTION_TEST_DATABASE_URL;

it('keeps preferences, deletions, run records and film decisions consistent', { skip: !databaseUrl && 'Set OPENMOTION_TEST_DATABASE_URL for PostgreSQL integration.' }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
  const db = drizzle(pool, { schema }) as never;
  const [store, runs, briefs] = [createMemoryStore(db), createAgentRunStore(db), createBriefStore(db)];
  const [workspaceId, userId, other, session, projectId, second] = Array.from({ length: 6 }, randomUUID);
  const removal = (old: MemoryPreferenceRow) => ({ space: 'space', externalId: `pref-${old.id}-${old.generation}`, confirmedSaved: old.sourceId !== null });
  const mine = async (user = userId) => store.preferences(user);
  try {
    for (const id of [userId, other]) await pool.query('INSERT INTO users(id,oidc_sub,display_name) VALUES ($1,$2,$2)', [id, id]);
    await pool.query('INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES ($1,$2,$2,$3)', [workspaceId, workspaceId, userId]);
    await pool.query("INSERT INTO sessions(id,workspace_id,title) VALUES ($1,$2,'test')", [session, workspaceId]);
    for (const id of [projectId, second]) await pool.query("INSERT INTO projects(id,workspace_id,session_id,title,revision) VALUES ($1,$2,$3,'Tidepool',$4)", [id, workspaceId, session, 'a'.repeat(64)]);

    assert.equal(await store.settings(userId), null);
    await store.setEnabled(userId, true);
    const { agreedAt } = (await store.settings(userId))!;
    await store.setEnabled(userId, false);
    assert.deepEqual([(await store.settings(userId))!.enabled, (await store.settings(userId))!.agreedAt], [false, agreedAt]);

    const saves = await Promise.all(['No bouncy text.', 'no bouncy TEXT.', 'No bouncy text.'].map(text => store.add({ userId, projectId, text })));
    assert.equal(saves.filter(item => item.created).length, 1);
    assert.equal(new Set(saves.map(item => item.row.id)).size, 1);
    assert.equal((await store.add({ userId: other, projectId, text: 'No bouncy text.' })).created, true, 'another person may say the same');
    const { row } = await store.add({ userId, projectId, text: 'Hold the logo for 2 seconds.' });
    assert.equal((await store.unfinished()).filter(item => item.userId === userId).length, 2);
    assert.equal(await store.progress(row, { status: 'learned', sourceId: 'src-1' }), true);
    assert.equal(await store.correct(userId, row.id, 'NO bouncy text.', removal), 'duplicate');
    assert.equal(await store.removing(userId), 0, 'a refused correction deletes nothing');
    assert.equal(await store.correct(other, row.id, 'Mine', removal), null);
    const corrected = await store.correct(userId, row.id, 'Hold the logo for 4 seconds.', removal) as MemoryPreferenceRow;
    assert.deepEqual([corrected.generation, corrected.status, corrected.sourceId], [2, 'saving', null]);
    assert.equal(await store.progress(row, { status: 'learned', sourceId: 'src-1' }), false, 'a late answer for the old words changes nothing');
    assert.deepEqual((await store.removals()).filter(item => item.userId === userId).map(item => [item.externalId, item.confirmedSaved]), [[`pref-${row.id}-1`, true]]);
    assert.deepEqual((await mine()).map(item => [item.text, item.title]), [['No bouncy text.', 'Tidepool'], ['Hold the logo for 4 seconds.', 'Tidepool']]);

    await briefs.save({ workspaceId, projectId }, 0, emptyBrief('A film'));
    await briefs.approve({ workspaceId, projectId }, 1, emptyBrief('A film'), userId);
    const run = (await runs.create({ workspaceId, userId, projectId, requestId: randomUUID(), briefRevision: 1, prompt: 'A film', changeRequest: null, selection: null, route: 'original' as const, guides: [], memoryEnabled: true, baseVersionId: randomUUID(), baseRevision: 'a'.repeat(64) }))!;
    assert.deepEqual(run.recalled, []);
    const [bouncy, logo] = (await mine()).map(item => item.id);
    const given = [{ preferenceId: bouncy, text: 'a' }, { preferenceId: logo, text: 'b "quoted"' }, { preferenceId: logo, text: 'c' }];
    await runs.setMemory(run.id, 'used', given);
    assert.equal(await store.forget(other, bouncy, removal), false);
    assert.deepEqual((await runs.get(run.id))!.recalled, given);
    assert.deepEqual((await Promise.all([store.forget(userId, bouncy, removal), store.forget(userId, bouncy, removal)])).sort(), [false, true]);
    assert.deepEqual((await runs.get(run.id))!.recalled, given.slice(1));
    await store.forgetAll(userId, generation => `space-${generation}`);
    assert.deepEqual([(await runs.get(run.id))!.recalled, await mine(), (await mine(other)).length, (await store.settings(userId))!.spaceGeneration], [[], [], 1, 1]);
    const pending = (await store.removals()).filter(item => item.userId === userId);
    assert.deepEqual(pending.map(item => [item.space, item.externalId === null]), [['space', false], ['space', false], ['space-0', true]]);
    assert.ok(!JSON.stringify(pending).includes('bouncy'));
    for (const item of pending) await store.removed(item.id);
    assert.equal(await store.removing(userId), 0);

    const key = { workspaceId, projectId };
    await Promise.all(['Keep it red', 'keep it RED'].map(text => briefs.addDecision(key, text)));
    await briefs.addDecision({ workspaceId, projectId: second }, 'Keep it red');
    const [decision, ...more] = await briefs.decisions(workspaceId, projectId);
    assert.deepEqual([more.length, decision.title], [0, 'Tidepool']);
    await briefs.removeDecision(randomUUID(), decision.id);
    assert.equal((await briefs.decisions(workspaceId)).length, 2);
    await briefs.removeDecision(workspaceId, decision.id);
    assert.deepEqual((await briefs.decisions(workspaceId)).map(item => item.projectId), [second]);

    await store.add({ userId, projectId, text: 'Outlives its film' });
    await pool.query('DELETE FROM projects WHERE id=$1', [projectId]);
    assert.deepEqual((await mine()).map(item => [item.text, item.projectId, item.title]), [['Outlives its film', null, null]]);
  } finally {
    await pool.query('DELETE FROM memory_removals WHERE user_id=$1', [userId]);
    await pool.query('DELETE FROM projects WHERE workspace_id=$1', [workspaceId]);
    await pool.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [[userId, other]]);
    await pool.end();
  }
});

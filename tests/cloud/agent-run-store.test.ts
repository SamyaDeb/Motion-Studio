import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { createDbHandle } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { acquireBridgeLock } from '../../src/services/agent-runs/bridge-lock.ts';
import { createAgentRunStore } from '../../src/services/agent-runs/store.ts';

const connectionString = process.env.OPENMOTION_TEST_DATABASE_URL;

it('PostgreSQL keeps one active run per project, fixed end states, ordered events and one bridge owner', { skip: !connectionString }, async () => {
  await runMigrations({ connectionString });
  const { pool, db, close } = createDbHandle({ connectionString: connectionString! });
  const [workspaceId, userId, session, projectId, otherProject] = Array.from({ length: 5 }, () => randomUUID());
  const store = createAgentRunStore(db);
  const baseVersionId = randomUUID();
  const input = (project = projectId) => ({ workspaceId, userId, projectId: project, requestId: randomUUID(), prompt: 'x', briefRevision: 1, changeRequest: null, selection: null, route: 'original' as const, guides: [], memoryEnabled: true, baseVersionId, baseRevision: 'a'.repeat(64) });
  try {
    await pool.query('INSERT INTO users(id,oidc_sub,display_name) VALUES ($1,$2,$2)', [userId, userId]);
    await pool.query('INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES ($1,$2,$2,$3)', [workspaceId, workspaceId, userId]);
    await pool.query("INSERT INTO sessions(id,workspace_id,title) VALUES ($1,$2,'test')", [session, workspaceId]);
    for (const id of [projectId, otherProject]) {
      await pool.query("INSERT INTO projects(id,workspace_id,session_id,title,revision) VALUES ($1,$2,$3,'test',$4)", [id, workspaceId, session, 'a'.repeat(64)]);
    }
    for (const id of [projectId, otherProject]) {
      await pool.query("INSERT INTO project_brief_versions(project_id,revision,workspace_id,brief,approved_by) VALUES ($1,1,$2,'{}',$3)", [id, workspaceId, userId]);
    }
    await assert.rejects(store.create({ ...input(), briefRevision: 2 }), 'a run needs an approved brief');
    const attempts = await Promise.all(Array.from({ length: 6 }, () => store.create(input())));
    const [run] = attempts.filter(row => row !== null);
    assert.equal(attempts.filter(row => row !== null).length, 1, 'concurrent starts give one run');
    assert.ok(await store.create(input(otherProject)), 'another project is independent');
    assert.equal((await store.findByRequest(workspaceId, run.requestId))!.id, run.id);
    assert.equal(await store.findByRequest(randomUUID(), run.requestId), null);

    assert.equal(await store.transition(run.id, 'queued', 'succeeded'), false);
    const starts = await Promise.all([store.transition(run.id, 'queued', 'running'), store.transition(run.id, 'queued', 'running')]);
    assert.deepEqual(starts.sort(), [false, true]);
    await store.setMemory(run.id, 'empty', []);
    const guides = [{ id: 'openmotion://engine/SKILL.md', version: 'a1', named: true, opened: true }];
    await store.setGuides(run.id, guides);
    assert.deepEqual([(await store.get(run.id))!.route, (await store.get(run.id))!.guides], ['original', guides]);
    const check = { status: 'partial' as const, repair: null, after: [], frames: [{ timeSec: 1.5, shows: 'logo' as const, key: 'k', flat: false }] };
    assert.equal((await store.get(run.id))!.check, null);
    await store.setCheck(run.id, check);
    assert.deepEqual((await store.get(run.id))!.check, check);
    for (const seq of [1, 2, 3]) await store.appendEvent(run.id, { type: 'memory', status: 'empty', seq, at: new Date().toISOString() });
    await assert.rejects(store.appendEvent(run.id, { type: 'cancel_requested', seq: 3, at: new Date().toISOString() }));
    assert.deepEqual((await store.eventsAfter(run.id, 1)).map(event => [event.seq, event.type]), [[2, 'memory'], [3, 'memory']]);
    assert.equal(await store.lastSeq(run.id), 3);

    const version = (number: number, requestId: string | null, revision: string) => pool.query(
      `INSERT INTO project_versions(id,workspace_id,project_id,version_number,revision,summary,source,request_id)
       VALUES ($1,$2,$3,$4,$5,'test','agent',$6)`,
      [randomUUID(), workspaceId, projectId, number, revision.repeat(64), requestId]);
    await version(1, null, 'a');
    assert.equal((await store.versions(run)).mine, null);
    await version(2, 'person', 'b');
    await version(3, `ar-${run.id}-one`, 'c');
    await version(4, `ar-${randomUUID()}-one`, 'd');
    const versions = await store.versions(run);
    assert.deepEqual([versions.mine!.revision[0], versions.others!.revision[0]], ['c', 'd']);

    assert.equal(await store.transition(run.id, 'running', 'cancelled', { rollback: 'not_needed', errorCode: null }), true);
    for (const state of ['running', 'failed', 'interrupted'] as const) assert.equal(await store.transition(run.id, 'cancelled', state), false);
    assert.ok((await store.get(run.id))!.finishedAt);
    assert.ok(await store.create(input()), 'a finished run frees the project');
    assert.ok((await store.active()).every(row => row.id !== run.id));

    const lock = await acquireBridgeLock(pool, 0);
    assert.ok(lock);
    assert.equal(await acquireBridgeLock(pool, 0), null);
    lock.release();
    const again = await acquireBridgeLock(pool, 5_000);
    assert.ok(again);
    again.release();
  } finally {
    await pool.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]).catch(() => {});
    await pool.query('DELETE FROM users WHERE id=$1', [userId]).catch(() => {});
    await close();
  }
});

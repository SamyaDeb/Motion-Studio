import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { emptyBrief } from '../../shared/creative-brief.ts';
import * as schema from '../../src/db/schema/index.ts';
import { createBriefStore } from '../../src/services/briefs/store.ts';

const databaseUrl = process.env.OPENMOTION_TEST_DATABASE_URL;

it('keeps briefs, approvals and checks consistent when requests arrive together', { skip: !databaseUrl && 'Set OPENMOTION_TEST_DATABASE_URL for PostgreSQL integration.' }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
  const store = createBriefStore(drizzle(pool, { schema }) as never);
  const [workspaceId, userId, session, projectId, other] = Array.from({ length: 5 }, randomUUID);
  const key = { workspaceId, projectId };
  try {
    await pool.query('INSERT INTO users(id,oidc_sub,display_name) VALUES ($1,$2,$2)', [userId, userId]);
    await pool.query('INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES ($1,$2,$2,$3)', [workspaceId, workspaceId, userId]);
    await pool.query("INSERT INTO sessions(id,workspace_id,title) VALUES ($1,$2,'test')", [session, workspaceId]);
    for (const id of [projectId, other]) await pool.query("INSERT INTO projects(id,workspace_id,session_id,title,revision) VALUES ($1,$2,$3,'test',$4)", [id, workspaceId, session, 'a'.repeat(64)]);

    const race = async (base: number) => (await Promise.all(['A', 'B', 'C', 'D'].map(text => store.save(key, base, emptyBrief(text))))).filter(saved => saved !== null);
    assert.deepEqual(await race(0), [1]);
    assert.deepEqual(await race(1), [2]);
    assert.equal(await store.save(key, 5, emptyBrief('x')), null);
    assert.equal(await store.get({ workspaceId: randomUUID(), projectId }), null, 'another workspace sees nothing');

    assert.equal(await store.approve(key, 1, emptyBrief('old'), userId), false);
    assert.deepEqual(await Promise.all([store.approve(key, 2, emptyBrief('first'), userId), store.approve(key, 2, emptyBrief('first'), userId)]), [true, true]);
    await store.approve(key, 2, emptyBrief('changed'), userId);
    assert.equal((await store.approved(key))!.brief.prompt, 'first', 'an approved copy never changes');
    await store.save(key, 2, emptyBrief('three'));
    assert.equal((await store.approved(key))!.revision, 2);
    assert.equal(await store.approved(key, 3), null);

    const website = (project: string, inputId: string) => store.startAnalysis({ workspaceId, projectId: project, inputId, kind: 'website', assetId: null, versionId: null, url: 'https://example.com/', part: null });
    const started = (await Promise.all([website(projectId, 'a'), website(projectId, 'b'), website(other, 'a')])).filter(row => row !== null);
    assert.equal(started.length, 1, 'one website at a time');
    const reference = { workspaceId, projectId, inputId: 'r', kind: 'reference' as const, assetId: randomUUID(), versionId: randomUUID(), url: null, part: null };
    const [check] = (await Promise.all([store.startAnalysis(reference), store.startAnalysis(reference)])).filter(row => row !== null);
    assert.equal(await store.startAnalysis(reference), null);
    const linked = await store.startAnalysis({ ...reference, inputId: 'linked', assetId: null, versionId: null, url: 'https://example.com/v', part: { startSec: 5, endSec: 20 } });
    assert.deepEqual((await store.getAnalysis(linked!.id))!.part, { startSec: 5, endSec: 20 });
    await store.finishAnalysis(linked!.id, { status: 'cancelled' });
    await assert.rejects(store.startAnalysis({ ...reference, inputId: 'empty', assetId: null, versionId: null }), 'a reference needs a file or a link');
    assert.equal(await store.finishAnalysis(check.id, { status: 'cancelled' }), true);
    assert.equal(await store.finishAnalysis(check.id, { status: 'ready', result: { contentHash: '', capturedAt: '', facts: [], observations: [], images: [] } }), false);
    assert.equal((await store.getAnalysis(check.id))!.status, 'cancelled');
    assert.ok(await store.startAnalysis(reference), 'a stopped check can be tried again');
    assert.equal((await store.analyses(key)).filter(row => row.kind === 'reference').length, 3);

    // Unfinished requests: untouched film, not in the trash, no run in progress, own workspace.
    const open = async () => (await store.open(workspaceId, 20)).map(row => row.projectId);
    assert.deepEqual(await open(), [], 'a project without its first film file is not offered');
    const version = randomUUID();
    const film = (sha: string) => pool.query("UPDATE project_files SET sha256=$2 WHERE project_id=$1 AND path='index.html'", [projectId, sha.repeat(64)]);
    await pool.query("INSERT INTO project_versions(id,workspace_id,project_id,version_number,revision,source,summary) VALUES ($1,$2,$3,1,$4,'baseline','x')", [version, workspaceId, projectId, 'a'.repeat(64)]);
    await pool.query("INSERT INTO project_version_files(version_id,workspace_id,project_id,path,blob_scope,sha256,size_bytes,mime_type) VALUES ($1,$2,$3,'index.html','catalog',$4,1,'text/html')", [version, workspaceId, projectId, 'a'.repeat(64)]);
    await pool.query("INSERT INTO project_files(workspace_id,project_id,path,blob_scope,sha256,size_bytes,mime_type,is_text) VALUES ($1,$2,'index.html','catalog',$3,1,'text/html',true)", [workspaceId, projectId, 'a'.repeat(64)]);
    assert.deepEqual(await open(), [projectId]);
    assert.equal(await store.hasFilm(key), false);
    assert.deepEqual(await store.open(randomUUID(), 20), []);
    assert.deepEqual(await store.open(workspaceId, 1, other), []);
    await film('b');
    assert.deepEqual(await open(), [], 'a project with a film is finished');
    assert.equal(await store.hasFilm(key), true);
    assert.equal(await store.hasFilm({ workspaceId: randomUUID(), projectId }), false);
    await film('a');
    await pool.query('UPDATE projects SET trashed=true, trashed_at=now() WHERE id=$1', [projectId]);
    assert.deepEqual(await open(), []);
    await pool.query('UPDATE projects SET trashed=false, trashed_at=NULL WHERE id=$1', [projectId]);
    assert.deepEqual(await open(), [projectId]);
  } finally {
    await pool.query('DELETE FROM projects WHERE workspace_id=$1', [workspaceId]);
    await pool.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
    await pool.query('DELETE FROM users WHERE id=$1', [userId]);
    await pool.end();
  }
});

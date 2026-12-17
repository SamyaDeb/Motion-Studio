import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it, type TestContext } from 'node:test';
import type { AgentRunEvent, AgentRunView } from '../../shared/agent-runs.ts';
import { AgentRunGrants } from '../../src/auth/agent-run-grants.ts';
import type { RenderedFrame } from '../../src/services/agent-runs/film-frames.ts';
import { agentFixture } from './agent-run-fixture.ts';

type Fixture = Awaited<ReturnType<typeof agentFixture>>;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const picture = 'data:image/jpeg;base64,AAAA';
const shown: RenderedFrame[] = [{ timeSec: 0.5, shows: 'opening', key: 'a'.repeat(32), flat: false, image: picture }];
const filmFrames = { capture: async () => ({ frames: shown, wanted: 1 }), read: async () => null };

const fixture = (t: TestContext, scenario: string, timeouts = {}, frames = false) => agentFixture(t, scenario, { deps: {
  agentRunTimeouts: { timeoutMs: 120_000, approvalTimeoutMs: 10_000, ...timeouts }, ...(frames && { filmFrames }),
} });
const view = async (f: Fixture, id: string) => (await f.api('GET', `/motion-api/agent-runs/${id}`)).body as unknown as AgentRunView;
const answer = (f: Fixture, id: string, decision: unknown) => f.api('POST', `/motion-api/agent-runs/${id}/unsaved`, { decision });
const ended = (f: Fixture, id: string, state: string) => f.waitFor(`the state ${state}`, () => { const row = f.store.rows.get(id)!; return row.state === state && f.store.events.get(id)!.some(event => event.type === 'state' && event.state === state) && row; });
const asked = (f: Fixture, id: string, nth: number) => f.waitFor(`question ${nth}`, () =>
  f.store.events.get(id)?.filter((event): event is Extract<AgentRunEvent, { type: 'approval_requested' }> => event.type === 'approval_requested')[nth - 1]?.approval);
const resultIs = async (f: Fixture, run: AgentRunView, text: RegExp) => {
  const row = await ended(f, run.id, 'succeeded');
  assert.match(await f.file(run.projectId), text);
  assert.equal((await f.project(run.projectId)).currentVersionId, row.resultVersionId);
  assert.deepEqual([row.errorCode, f.store.films.has(run.id)], [null, false]);
  return row;
};
/** Puts back exactly what a killed process leaves in the database, then starts again. */
const kill = async (f: Fixture, id: string) => {
  const left = structuredClone({ row: f.store.rows.get(id)!, events: f.store.events.get(id)!, film: f.store.films.get(id) });
  const pid = (await f.readRecord()).pid;
  process.kill(pid, 'SIGKILL');
  await f.runs.close();
  f.store.rows.set(id, left.row); f.store.events.set(id, left.events);
  if (left.film) f.store.films.set(id, left.film);
  await f.runs.open();
};

describe('A finished film is not lost', { skip: process.platform === 'win32' && 'The scripted Codex is a Unix script.' }, () => {
  it('does not count the person\'s time as Codex\'s working time, and the run token outlives the wait', async t => {
    const f = await fixture(t, 'save', { timeoutMs: 1_500 });
    const run = await f.start();
    await f.eventOf(run.id, 'approval_requested');
    await pause(2_500);
    assert.equal((await f.decide(run.id, 'allow')).status, 200);
    await resultIs(f, run, /HELLO/);
  });

  it('stops only the token\'s clock during a question', async () => {
    const grants = new AgentRunGrants();
    const owner = { workspaceId: 'w', userId: 'u', role: 'owner', scopes: [], authMode: 'dev', authMethod: 'dev_bypass' } as const;
    const token = grants.issue({ runId: 'r', projectId: 'p', owner, ttlMs: 120 });
    const release = grants.hold('r');
    await pause(200);
    assert.ok(grants.verify(token));
    release(); release();
    assert.ok(grants.verify(token), 'what was left before the question is still left');
    await pause(150);
    assert.equal(grants.verify(token), null);
    grants.hold('r')();
    assert.equal(grants.verify(token), null, 'an expired token cannot be held alive');
  });

  it('keeps the question open when every page is closed, and shows it again', async t => {
    const f = await fixture(t, 'save');
    const run = await f.start();
    const { approval } = await f.eventOf(run.id, 'approval_requested');
    const page = new AbortController();
    const stream = await fetch(`${f.origin}/motion-api/agent-runs/${run.id}/events`, { signal: page.signal });
    await stream.body!.getReader().read();
    page.abort();
    await pause(400);
    assert.equal((await view(f, run.id)).state, 'awaiting_approval');
    const again = await fetch(`${f.origin}/motion-api/agent-runs/${run.id}/events`, { signal: AbortSignal.timeout(5_000) });
    const { value } = await again.body!.getReader().read();
    assert.ok(new TextDecoder().decode(value).length > 0);
    assert.equal((await f.api('POST', `/motion-api/agent-runs/${run.id}/approvals/${approval.id}`, { decision: 'allow' })).status, 200);
    await resultIs(f, run, /HELLO/);
  });

  it('keeps the film when nobody answers in time, and saves it later through the same tool and checks', async t => {
    const f = await fixture(t, 'save', { approvalTimeoutMs: 200 }, true);
    const run = await f.start();
    const row = await ended(f, run.id, 'unsaved');
    assert.deepEqual([row.errorCode, row.rollback, row.resultVersionId], ['SAVE_TIMED_OUT', 'not_needed', null]);
    assert.equal((await f.eventOf(run.id, 'approval_resolved')).outcome, 'timed_out');
    assert.doesNotMatch(await f.file(run.projectId), /HELLO/, 'nothing is saved by itself');
    const waiting = await view(f, run.id);
    assert.deepEqual(waiting.unsaved, { kind: 'film', summary: 'Add the title', files: ['index.html'], fileCount: 1 });
    assert.doesNotMatch(JSON.stringify(waiting), /HELLO/, 'the film itself is not sent along');
    assert.deepEqual(((await f.api('GET', '/motion-api/agent-runs')).body as unknown as { runs: AgentRunView[] }).runs[0].unsaved, waiting.unsaved);

    const [first, second] = await Promise.all([answer(f, run.id, 'save'), answer(f, run.id, 'save')]);
    assert.deepEqual([first.status, second.status], [200, 200], 'a double click is one save');
    const saved = await resultIs(f, run, /HELLO/);
    assert.equal(f.pgClient.rows('project_versions').filter(item => item.project_id === run.projectId).length, 2);
    assert.deepEqual([saved.check!.status, saved.check!.savedLater, saved.check!.repair], ['checked', true, null]);
    assert.equal((await answer(f, run.id, 'save')).status, 200);
    assert.equal((await answer(f, run.id, 'discard')).status, 200, 'the film is saved, so there is nothing left to discard');
    assert.match(await f.file(run.projectId), /HELLO/);
    const seqs = f.store.events.get(run.id)!.map(event => event.seq);
    assert.deepEqual(seqs, seqs.map((_, index) => index + 1));
  });

  it('forgets the film after an explicit no, during the question or later', async t => {
    const f = await fixture(t, 'save');
    const run = await f.start();
    await f.decide(run.id, 'deny');
    assert.deepEqual([(await ended(f, run.id, 'failed')).errorCode, f.store.films.size], ['SAVE_DENIED', 0]);
    assert.equal((await answer(f, run.id, 'save')).status, 409);

    const late = await fixture(t, 'save', { approvalTimeoutMs: 200 });
    const second = await late.start();
    await ended(late, second.id, 'unsaved');
    const discarded = await answer(late, second.id, 'discard');
    assert.deepEqual([discarded.status, (discarded.body as unknown as AgentRunView).state, late.store.films.size], [200, 'failed', 0]);
    assert.equal((await late.project(second.projectId)).revision, late.store.rows.get(second.id)!.baseRevision);
    assert.equal((await answer(late, second.id, 'save')).status, 409);
  });

  it('forgets it when the run is cancelled', async t => {
    const f = await fixture(t, 'save');
    const run = await f.start();
    await f.eventOf(run.id, 'approval_requested');
    await f.api('POST', `/motion-api/agent-runs/${run.id}/cancel`, {});
    await ended(f, run.id, 'cancelled');
    assert.equal(f.store.films.size, 0);
  });

  it('never replaces work that was saved in the meantime', async t => {
    const f = await fixture(t, 'save', { approvalTimeoutMs: 200 });
    const run = await f.start();
    await ended(f, run.id, 'unsaved');
    const { content, version } = JSON.parse(await f.file(run.projectId)) as { content: string; version: string };
    await fetch(`${f.origin}/api/projects/${run.projectId}/files/index.html`, { method: 'PUT', body: content.replace('</body>', '<!-- MINE --></body>'), headers: { Origin: f.origin, 'Content-Type': 'text/plain', 'If-Match': version } });
    const refused = await answer(f, run.id, 'save');
    assert.deepEqual([refused.status, refused.body.code], [409, 'VERSION_CONFLICT']);
    assert.match(await f.file(run.projectId), /MINE/);
    assert.equal((await view(f, run.id)).state, 'unsaved', 'it is still there');
    assert.equal((await answer(f, run.id, 'discard')).status, 200);
    assert.match(await f.file(run.projectId), /MINE/);
  });

  it('keeps the film when Codex goes away during the question, and says so', async t => {
    const f = await fixture(t, 'save');
    const run = await f.start();
    await f.eventOf(run.id, 'approval_requested');
    process.kill((await f.readRecord()).pid, 'SIGKILL');
    const row = await ended(f, run.id, 'unsaved');
    assert.equal(row.errorCode, 'CONNECTION_LOST');
    assert.equal((await f.eventOf(run.id, 'approval_resolved')).outcome, 'disconnected');
    await answer(f, run.id, 'save');
    await resultIs(f, run, /HELLO/);
  });

  for (const [how, stop] of [['stopped', async (f: Fixture) => { await f.runs.close(); await f.runs.open(); }], ['killed', kill]] as const) {
    it(`keeps the film when the app is ${how} during the question`, async t => {
      const f = await fixture(t, 'save');
      const run = await f.start();
      await f.eventOf(run.id, 'approval_requested');
      await stop(f, run.id);
      assert.equal((await ended(f, run.id, 'unsaved')).errorCode, 'SERVER_ERROR');
      await answer(f, run.id, 'save');
      await resultIs(f, run, /HELLO/);
    });

    it(`keeps the first film and the open repair when the app is ${how} during the repair question`, async t => {
      const f = await fixture(t, 'save|fix', {}, true);
      const run = await f.start();
      await f.decide(run.id, 'allow');
      await asked(f, run.id, 2);
      await stop(f, run.id);
      const row = await ended(f, run.id, 'unsaved');
      assert.deepEqual([row.errorCode, row.check!.repair, (await view(f, run.id)).unsaved!.kind], ['SERVER_ERROR', 'unanswered', 'repair']);
      assert.match(await f.file(run.projectId), /HELLO/, 'the allowed film stays');
      await answer(f, run.id, 'save');
      assert.equal((await resultIs(f, run, /REPAIRED/)).check!.repair, 'saved');
    });
  }

  it('brings back a film that was allowed and saved, but undone because Codex crashed', async t => {
    const f = await fixture(t, 'save-then-crash');
    const run = await f.start();
    await f.decide(run.id, 'allow');
    const row = await ended(f, run.id, 'unsaved');
    assert.deepEqual([row.errorCode, row.rollback], ['AGENT_STOPPED', 'restored']);
    assert.doesNotMatch(await f.file(run.projectId), /HELLO/);
    assert.equal((await answer(f, run.id, 'save')).status, 200);
    await resultIs(f, run, /HELLO/);
  });

  it('offers the one repair again after its time ran out', async t => {
    for (const [decision, text, repair] of [['save', /REPAIRED/, 'saved'], ['discard', /HELLO/, 'denied']] as const) {
      const f = await fixture(t, 'save|twice', { approvalTimeoutMs: 1_500 }, true);
      const run = await f.start();
      await f.decide(run.id, 'allow');
      const row = await ended(f, run.id, 'unsaved');
      assert.deepEqual([row.errorCode, row.check!.repair], ['SAVE_TIMED_OUT', 'unanswered']);
      assert.equal(f.store.events.get(run.id)!.filter(event => event.type === 'approval_requested').length, 2, 'it is not asked a third time');
      assert.equal((await f.project(run.projectId)).currentVersionId, row.resultVersionId);
      assert.equal((await answer(f, run.id, decision)).status, 200);
      assert.equal((await resultIs(f, run, text)).check!.repair, repair);
    }
  });

  it('goes back to the first film when a repair that is saved later cannot be played', async t => {
    const f = await fixture(t, 'save|worse', { approvalTimeoutMs: 1_500 }, true);
    const run = await f.start();
    await f.decide(run.id, 'allow');
    await ended(f, run.id, 'unsaved');
    await answer(f, run.id, 'save');
    assert.equal((await resultIs(f, run, /HELLO/)).check!.repair, 'worse');
  });

  it('refuses to keep a film that cannot be played, also when it is saved later', async t => {
    const f = await fixture(t, 'save-missing-script', { approvalTimeoutMs: 200 });
    const run = await f.start();
    await ended(f, run.id, 'unsaved');
    const before = (await f.project(run.projectId)).revision;
    await answer(f, run.id, 'save');
    const row = await ended(f, run.id, 'failed');
    assert.deepEqual([row.errorCode, row.rollback, f.store.films.size], ['INVALID_RESULT', 'restored', 0]);
    assert.equal((await f.project(run.projectId)).revision, before);
  });

  it('can start the next run on the project, and answers only to the page', async t => {
    const f = await fixture(t, 'save', { approvalTimeoutMs: 200 });
    const run = await f.start();
    await ended(f, run.id, 'unsaved');
    assert.equal((await answer(f, run.id, 'allow')).status, 400);
    assert.equal((await answer(f, randomUUID(), 'save')).status, 404);
    const foreign = await fetch(`${f.origin}/motion-api/agent-runs/${run.id}/unsaved`, { method: 'POST', body: '{"decision":"save"}', headers: { Origin: 'http://evil.test', 'Content-Type': 'application/json' } });
    assert.equal(foreign.status, 403);
    await f.useScenario('wait');
    const next = await f.start({ projectId: run.projectId });
    const busy = await answer(f, run.id, 'save');
    assert.deepEqual([busy.status, busy.body.code], [409, 'AGENT_RUN_ACTIVE']);
    await f.api('POST', `/motion-api/agent-runs/${next.id}/cancel`, {});
    await ended(f, next.id, 'cancelled');
    await answer(f, run.id, 'save');
    await resultIs(f, run, /HELLO/);
  });
});

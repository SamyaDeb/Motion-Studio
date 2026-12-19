import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppServerClient, normalizeEvent } from '../scripts/codex-app-server-probe.mjs';

// A scripted stand-in for the app-server. It proves client behavior only, never a live Codex run.
const fakeServer = `
const scenario = process.argv[1];
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
const ids = { threadId: 'thread', turnId: 'turn' };
const finish = status => send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status } } });
let ready = false;
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ id: m.id, result: {} });
  if (m.method === 'initialized') { ready = true; return; }
  if (m.method === 'echo') return send({ id: m.id, result: { ready } });
  if (m.method === 'reject') return send({ id: m.id, error: { code: -32600, message: 'private detail' } });
  if (m.method === 'silent') return;
  if (m.method === 'turn/interrupt') { send({ id: m.id, result: {} }); if (scenario !== 'ignore-interrupt') finish('interrupted'); return; }
  if (m.method === 'turn/start') {
    if (scenario === 'one-write') return process.stdout.write([{ id: m.id, result: { turn: { id: 'turn', status: 'inProgress' } } },
      { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } }].map(x => JSON.stringify(x) + '\\n').join(''));
    if (scenario === 'early') { send({ method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn' } } }); finish('completed'); }
    send({ id: m.id, result: { turn: { id: 'turn', status: 'inProgress' } } });
    if (scenario === 'crash') return process.exit(9);
    if (scenario === 'malformed') return process.stdout.write('{not json\\n');
    if (scenario === 'unknown-status') return finish('inProgress');
    if (scenario === 'failed') return finish('failed');
    if (scenario === 'other-turn') { send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'older', status: 'completed' } } }); return finish('failed'); }
    if (scenario === 'refresh') return send({ id: 90, method: 'account/chatgptAuthTokens/refresh', params: {} });
    if (scenario === 'elicit') return send({ id: 90, method: 'mcpServer/elicitation/request', params: ids });
    if (scenario === 'stale-approval') return send({ id: 90, method: 'item/commandExecution/requestApproval', params: { ...ids, turnId: 'older', command: 'touch x' } });
    if (scenario === 'approval') return send({ id: 90, method: 'item/commandExecution/requestApproval', params: { ...ids, command: 'touch x' } });
    if (['stream', 'ignore-interrupt'].includes(scenario)) return send({ method: 'item/agentMessage/delta', params: { ...ids, delta: 'private text' } });
    return;
  }
  if (m.id === 90) { send({ method: 'item/agentMessage/delta', params: { ...ids, delta: JSON.stringify(m) } }); finish(m.result?.decision === 'cancel' ? 'interrupted' : 'completed'); }
});`;

async function withClient(scenario, run, options = {}) {
  const events = [];
  const replies = [];
  const client = new AppServerClient({ command: process.execPath, args: ['-e', fakeServer, scenario], requestTimeoutMs: 5_000,
    killGraceMs: 200, onEvent: event => events.push(event), ...options });
  try {
    await client.initialize();
    const turn = (extra = {}) => client.runTurn({ threadId: 'thread', text: 'go', timeoutMs: 5_000,
      interruptWhen: (method, params) => { if (method === 'item/agentMessage/delta' && params.delta.startsWith('{')) replies.push(JSON.parse(params.delta)); return false; }, ...extra });
    await run({ client, events, replies, turn });
  } finally { await client.close(); }
  assert.throws(() => process.kill(client.pid, 0), { code: 'ESRCH' }, 'the owned server must be gone');
}

test('handshake acknowledges initialization and rejects without leaking server detail', () => withClient('idle', async ({ client }) => {
  assert.deepEqual(await client.request('echo'), { ready: true });
  await assert.rejects(client.request('reject'), error => error.code === 'REQUEST_REJECTED' && !error.message.includes('private'));
}));

test('a silent request times out', () => withClient('idle', ({ client }) =>
  assert.rejects(client.request('silent'), { code: 'REQUEST_TIMEOUT' }), { requestTimeoutMs: 400 }));

test('terminal notifications that precede the turn/start response are kept', () => withClient('early', async ({ turn }) =>
  assert.equal((await turn()).status, 'completed')));

test('a completion in the same write as the turn/start response is kept', () => withClient('one-write', async ({ turn }) =>
  assert.equal((await turn({ timeoutMs: 1_000 })).status, 'completed')));

for (const [scenario, error] of [['crash', 'SERVER_EXITED'], ['malformed', 'PROTOCOL_INVALID'], ['unknown-status', 'UNKNOWN_TERMINAL_STATUS'], ['failed', 'TURN_FAILED'], ['other-turn', 'TURN_FAILED']]) {
  test(`${scenario} never reports success`, () => withClient(scenario, async ({ turn }) => {
    const result = await turn();
    assert.equal(result.status, 'failed');
    assert.equal(result.error, error);
  }));
}

test('a user approval is returned once and evented without the command text', () => withClient('approval', async ({ turn, replies, events }) => {
  assert.equal((await turn()).status, 'completed');
  assert.deepEqual(replies[0].result, { decision: 'accept' });
  assert.deepEqual(events.filter(event => event.type === 'approval').map(event => event.phase), ['requested', 'decided']);
  assert.ok(!JSON.stringify(events).includes('touch x'));
}, { onApproval: async request => (assert.equal(request.command, 'touch x'), 'accept') }));

for (const [name, options] of Object.entries({
  'an explicit denial': { onApproval: async () => 'decline' },
  'an absent reviewer': {},
  'a reviewer error': { onApproval: async () => { throw new Error('lost'); } },
  'an unrecognized answer': { onApproval: async () => 'acceptForSession' },
  'an expired approval': { onApproval: () => new Promise(() => {}), approvalTimeoutMs: 50 },
})) test(`${name} declines`, () => withClient('approval', async ({ turn, replies }) => {
  await turn();
  assert.deepEqual(replies[0].result, { decision: 'decline' });
}, options));

test('an approval for another turn is declined without asking', () => withClient('stale-approval', async ({ turn, replies }) => {
  await turn();
  assert.deepEqual(replies[0].result, { decision: 'decline' });
}, { onApproval: () => assert.fail('must not ask') }));

test('credential refresh and elicitation requests are refused', async () => {
  await withClient('refresh', async ({ turn, replies }) => { await turn(); assert.equal(replies[0].error.code, -32601); });
  await withClient('elicit', async ({ turn, replies }) => { await turn(); assert.equal(replies[0].result.action, 'decline'); });
});

test('interrupt reports the server terminal status', () => withClient('stream', async ({ turn, events }) => {
  const result = await turn({ interruptWhen: method => method === 'item/agentMessage/delta' });
  assert.deepEqual([result.status, result.interruptRequested], ['interrupted', true]);
  assert.ok(!JSON.stringify(events).includes('private text'));
}));

test('an ignored interrupt after the deadline fails instead of claiming cancellation', () => withClient('ignore-interrupt', async ({ turn }) => {
  const result = await turn({ timeoutMs: 100 });
  assert.deepEqual([result.status, result.error], ['failed', 'TURN_TIMEOUT']);
}));

test('a missing executable fails cleanly', async () => {
  const client = new AppServerClient({ command: '/nonexistent/codex', killGraceMs: 50 });
  await assert.rejects(client.initialize(), { code: 'SPAWN_FAILED' });
  await client.close();
});

test('normalization drops unknown notifications and item content', () => {
  assert.equal(normalizeEvent('thread/tokenUsage/updated', {}), null);
  assert.deepEqual(normalizeEvent('item/completed', { item: { type: 'commandExecution', status: 'declined', command: 'secret' } }),
    { type: 'activity', phase: 'completed', item: 'commandExecution', status: 'declined' });
});

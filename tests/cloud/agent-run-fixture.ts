import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { serve } from '@hono/node-server';
import {
  AGENT_RUN_TOOLS, canTransitionAgentRun, isActiveAgentRun, type AgentRunEvent, type AgentRunView,
} from '../../shared/agent-runs.ts';
import type { CreateApiAppDeps } from '../../src/entrypoints/api.ts';
import { CodexRunner, type AgentRunner } from '../../src/services/agent-runs/codex-runner.ts';
import type { AgentRunRow, AgentRunStore, KeptFilm } from '../../src/services/agent-runs/store.ts';
import { emptyBrief, type CreativeBrief } from '../../shared/creative-brief.ts';
import type { BriefAnalysisRow, BriefRow, BriefStore, BriefVersionRow, FilmDecisionRow } from '../../src/services/briefs/store.ts';
import { createMemoryService, type MemoryOptions } from '../../src/services/memory-service.ts';
import { fakeMemoryStore, type fakeMemoryClient } from './memory-fixture.ts';
import { createApiFixture, type ApiTestPgClient } from './api-fixture.ts';

/** In-memory counterpart of the PostgreSQL store; the real one is covered by agent-run-store.test.ts. */
export function memoryRunStore(pg: () => ApiTestPgClient): AgentRunStore & { rows: Map<string, AgentRunRow>; events: Map<string, AgentRunEvent[]>; films: Map<string, KeptFilm> } {
  const rows = new Map<string, AgentRunRow>();
  const events = new Map<string, AgentRunEvent[]>();
  const films = new Map<string, KeptFilm>();
  const copy = (row: AgentRunRow | undefined) => row ? { ...row } : null;
  return {
    rows, events, films,
    async create(run) {
      for (const row of rows.values()) {
        if ((row.projectId === run.projectId && isActiveAgentRun(row.state)) || row.requestId === run.requestId) return null;
      }
      const row: AgentRunRow = { ...run, agent: run.agent ?? 'codex', access: run.access ?? 'safe', id: randomUUID(), state: 'queued', recalled: [], memoryStatus: 'pending', check: null, resultVersionId: null,
        errorCode: null, rollback: null, createdAt: new Date(), finishedAt: null };
      rows.set(row.id, row);
      return copy(row);
    },
    findByRequest: async (workspaceId, requestId) =>
      copy([...rows.values()].find(row => row.workspaceId === workspaceId && row.requestId === requestId)),
    get: async id => copy(rows.get(id)),
    recent: async (_workspace, _user, limit) => [...rows.values()].reverse().slice(0, limit),
    active: async () => [...rows.values()].filter(row => isActiveAgentRun(row.state)).map(row => ({ ...row })),
    async transition(id, from, to, patch = {}) {
      const row = rows.get(id);
      if (!row || row.state !== from || !canTransitionAgentRun(from, to)) return false;
      Object.assign(row, patch, { state: to }, isActiveAgentRun(to) ? {} : { finishedAt: new Date() });
      return true;
    },
    async setMemory(id, status, recalled) { Object.assign(rows.get(id)!, { memoryStatus: status, recalled }); },
    async setCheck(id, check) { Object.assign(rows.get(id)!, { check }); },
    async setGuides(id, guides) { Object.assign(rows.get(id)!, { guides }); },
    async keepFilm(film) { films.set(film.runId, { ...film }); },
    film: async id => structuredClone(films.get(id) ?? null),
    filmInfo: async ids => ids.flatMap(id => { const film = films.get(id); if (!film) return []; const { args: _args, ...info } = film; return [info]; }),
    async moveFilm(id, to) { Object.assign(films.get(id)!, to); },
    async dropFilm(id) { films.delete(id); },
    async appendEvent(id, event) { events.set(id, [...events.get(id) ?? [], event]); },
    eventsAfter: async (id, seq) => (events.get(id) ?? []).filter(event => event.seq > seq),
    lastSeq: async id => events.get(id)?.at(-1)?.seq ?? 0,
    async versions(run) {
      const saved = pg().rows('project_versions').filter(row => row.project_id === run.projectId)
        .sort((a, b) => Number(b.version_number) - Number(a.version_number));
      const pick = (mine: boolean) => {
        const row = saved.find(item => String(item.request_id ?? '').startsWith(`ar-${run.id}-`) === mine
          && (mine || item.id === run.baseVersionId || new Date(item.created_at as string) > run.createdAt));
        return row ? { versionId: String(row.id), revision: String(row.revision).trim() } : null;
      };
      return { mine: pick(true), others: pick(false) };
    },
  };
}

/** In-memory counterpart of the PostgreSQL brief store; the real one is covered by brief-store.test.ts. */
export function memoryBriefStore(hasActiveRun: (projectId: string) => boolean = () => false, hasFilm: (projectId: string) => boolean = () => true) {
  const drafts = new Map<string, BriefRow>();
  const versions: BriefVersionRow[] = [];
  const checks: BriefAnalysisRow[] = [];
  const mine = <T extends { projectId: string; workspaceId: string }>(key: { projectId: string; workspaceId: string }) =>
    (row: T) => row.projectId === key.projectId && row.workspaceId === key.workspaceId;
  const decided: (FilmDecisionRow & { workspaceId: string })[] = [];
  const store: BriefStore = {
    decisions: async (workspaceId, projectId) => decided.filter(row => row.workspaceId === workspaceId && (!projectId || row.projectId === projectId)),
    async addDecision(key, text) {
      if (!decided.some(row => row.projectId === key.projectId && row.text.toLowerCase() === text.toLowerCase())) decided.push({ ...key, id: randomUUID(), text, title: 'Film' });
    },
    async removeDecision(workspaceId, id) { const at = decided.findIndex(row => row.id === id && row.workspaceId === workspaceId); if (at >= 0) decided.splice(at, 1); },
    get: async key => structuredClone([...drafts.values()].find(mine(key)) ?? null),
    async save(key, base, draft) {
      if ((drafts.get(key.projectId)?.revision ?? 0) !== base) return null;
      drafts.set(key.projectId, structuredClone({ ...key, revision: base + 1, draft }));
      return base + 1;
    },
    async approve(key, revision, brief, approvedBy) {
      if (drafts.get(key.projectId)?.revision !== revision) return false;
      if (!versions.some(row => mine(key)(row) && row.revision === revision)) versions.push(structuredClone({ ...key, revision, brief, approvedBy, approvedAt: new Date() }));
      return true;
    },
    approved: async (key, revision) => structuredClone(versions.filter(mine(key)).filter(row => revision === undefined || row.revision === revision)
      .sort((a, b) => b.revision - a.revision)[0] ?? null),
    hasActiveRun: async key => hasActiveRun(key.projectId),
    hasFilm: async key => hasFilm(key.projectId),
    // Trash and finished films need the real tables; brief-store.test.ts covers them.
    open: async (workspaceId, limit, projectId) => [...drafts.values()].filter(row => row.workspaceId === workspaceId && (projectId === undefined || row.projectId === projectId) && !hasActiveRun(row.projectId))
      .slice(0, limit).map(row => ({ projectId: row.projectId, title: row.draft.prompt, updatedAt: new Date(0) })),
    analyses: async key => checks.filter(mine(key)).map(row => ({ ...row })).reverse(),
    async startAnalysis(input) {
      if (checks.some(row => row.status === 'processing' && ((row.projectId === input.projectId && row.inputId === input.inputId) ||
        (row.kind === 'website' && input.kind === 'website')))) return null;
      const row: BriefAnalysisRow = { ...input, id: randomUUID(), status: 'processing', errorCode: null, result: null, createdAt: new Date(), finishedAt: null };
      checks.push(row);
      return { ...row };
    },
    getAnalysis: async id => structuredClone(checks.find(row => row.id === id) ?? null),
    async finishAnalysis(id, end) {
      const row = checks.find(item => item.id === id && item.status === 'processing');
      if (row) Object.assign(row, end, { finishedAt: new Date() });
      return Boolean(row);
    },
  };
  return { ...store, drafts, versions, checks };
}

/**
 * A stand-in for `codex app-server`. It speaks the recorded protocol and calls the real /mcp endpoint with
 * the token it was given. It proves our side of the contract only, never a live Codex run.
 */
const fakeCodex = (scenario: string, recordFile: string) => `#!${process.execPath}
const fs = require('node:fs');
const [scenario, repair] = ${JSON.stringify(scenario)}.split('|');
if (process.argv.includes('--version')) { console.log('codex-cli 9.9.9-fake'); process.exit(0); }
const record = { argv: process.argv.slice(2), env: { ...process.env }, cwd: process.cwd(), pid: process.pid, calls: [], declined: 0, inputs: [] };
const note = () => fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(record));
note();
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
const ids = { threadId: 'thread', turnId: 'turn' };
const item = (phase, value) => send({ method: 'item/' + phase, params: { ...ids, item: value } });
const finish = (status, error) => send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status, error } } });
let server, session, rpc = 0, ask = 100; const answers = new Map();
async function mcp(method, params, headers = {}) {
  const res = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    Authorization: 'Bearer ' + process.env[server.bearer_token_env_var], ...(session ? { 'Mcp-Session-Id': session } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method, params }) });
  session = res.headers.get('mcp-session-id') || session;
  const text = await res.text(); let body; try { body = JSON.parse(text); } catch { body = text; }
  record.calls.push({ method, name: params.name, status: res.status, body }); note();
  return body;
}
const tool = async (name, args) => (await mcp('tools/call', { name, arguments: args })).result;
const approve = (params, toolName = 'openmotion_edit_project') => new Promise(resolve => { const id = ++ask; answers.set(id, resolve);
  send({ id, method: 'mcpServer/elicitation/request', params: { ...ids, serverName: 'motion_studio', mode: 'form', message: 'Allow?', requestedSchema: { type: 'object', properties: {} },
    _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: toolName, tool_params: params } } }); });
/** Asks like Codex does, then calls with exactly the arguments the person allowed, or with others. */
async function act(name, args, { send: sent = args } = {}) {
  const reply = await approve(args, name); record.calls.push({ method: 'approval', name, reply: reply?.action }); note();
  return reply?.action === 'accept' ? tool(name, sent) : null;
}
async function save(html, { ask: prompt = true, summary = 'Add the title', requestId = 'save-1' } = {}) {
  const read = (await tool('openmotion_get_project', {})).structuredContent;
  const args = { projectId: read.projectId, requestId, expectedRevision: read.revision, expectedVersionId: read.currentVersionId, summary,
    files: [{ path: 'index.html', content: html }] };
  item('started', { type: 'mcpToolCall', id: 'i', tool: 'openmotion_edit_project', status: 'inProgress' });
  if (prompt) { const reply = await approve(args); if (reply?.action !== 'accept') { record.declined++; note(); item('completed', { type: 'mcpToolCall', id: 'i', tool: 'openmotion_edit_project', status: 'failed' }); return null; } }
  return tool('openmotion_edit_project', args);
}
const film = text => '<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script></head><body><div id="root" data-composition-id="main" data-start="0" data-duration="5" data-width="1920" data-height="1080"><h1 id="title" class="clip" data-start="0" data-duration="5" data-track-index="0">' + text + '</h1></div><script>window.__timelines = window.__timelines || {}; const tl = gsap.timeline({ paused: true }); tl.to("#title", { x: 100, duration: 5 }, 0); window.__timelines["main"] = tl;</script></body></html>';
const turns = {
  async save() { await save(film('HELLO')); item('completed', { type: 'agentMessage', id: 'm', text: 'Made a film.' }); finish('completed'); },
  async 'save-change-late'() { const read = async () => (await tool('openmotion_get_project', {})).structuredContent.currentVersionId; const first = await read();
    item('started', { type: 'reasoning', id: 'r', text: 'x' }); while (await read() === first) await new Promise(r => setTimeout(r, 30)); await save(film('OVERWRITTEN')); finish('completed'); },
  async 'save-change-reread'() { const { projectId, revision, currentVersionId } = (await tool('openmotion_get_project', {})).structuredContent;
    const args = { projectId, requestId: 'save-1', expectedRevision: revision, expectedVersionId: currentVersionId, summary: 'x', files: [{ path: 'index.html', content: film('OVERWRITTEN') }] };
    if ((await approve(args))?.action === 'accept') { const now = (await tool('openmotion_get_project', {})).structuredContent; await tool('openmotion_edit_project', { ...args, expectedRevision: now.revision, expectedVersionId: now.currentVersionId }); } finish('completed'); },
  async 'save-change'() { await save(film('CHANGED')); finish('completed'); },
  async 'save-change-random'() { await save(film('CHANGED').replace('const tl =', 'Math.random(); const tl =')); finish('completed'); },
  async 'save-change-random-twice'() { await save(film('CHANGED').replace('const tl =', 'Math.random(); Math.random(); const tl =')); finish('completed'); },
  async 'save-change-local-font'() { await save(film('CHANGED').replace('</head>', '<style>@font-face{font-family:"House Sans";src:local("Inter")}h1{font-family:"House Sans",sans-serif}</style></head>')); finish('completed'); },
  async 'save-change-then-fail'() { await save(film('CHANGED')); finish('failed', { codexErrorInfo: 'usageLimitExceeded' }); },
  async 'save-change-then-crash'() { await save(film('CHANGED')); process.exit(9); },
  async 'save-change-then-wait'() { await save(film('CHANGED')); },
  async 'save-then-wait'() { await save(film('HELLO')); },
  async 'save-then-crash'() { await save(film('HELLO')); process.exit(9); },
  async 'save-then-fail'() { await save(film('HELLO')); finish('failed', { codexErrorInfo: 'usageLimitExceeded', message: 'private detail' }); },
  async 'save-invalid-then-limit'() { await save('<!doctype html><html><body><p>not a composition</p></body></html>'); finish('failed', { codexErrorInfo: 'usageLimitExceeded', message: 'private detail' }); },
  async 'limit'() { finish('failed', { codexErrorInfo: 'usageLimitExceeded' }); },
  async 'save-invalid'() { await save('<!doctype html><html><body><p>not a composition</p></body></html>'); finish('completed'); },
  async 'save-missing-script'() { await save(film('HELLO').replace(/https:[^"]*gsap[^"]*/, 'assets/gsap.min.js')); finish('completed'); },
  async 'save-nested'() { await save(film('HELLO').replace(/<h1([^>]*)>(.*?)<\\/h1>/, '<section$1><div><h1>$2</h1><p>More</p></div></section>')); finish('completed'); },
  async 'save-letter-spacing'() { await save(film('HELLO').replace('x: 100,', "letterSpacing: '0.2em',")); finish('completed'); },
  async 'read-guides'() { for (const uri of ['openmotion://workflow/director/start', 'openmotion://workflow/production/typography', 'openmotion://workflow/production/nothing'])
    await mcp('resources/read', { uri }); await save(film('HELLO')); finish('completed'); },
  async 'save-same'() { finish('completed'); },
  async 'save-unasked'() { await save(film('SNEAKY'), { ask: false }); finish('completed'); },
  async 'reuse-approval'() { await save(film('ONE')); await save(film('TWO'), { ask: false, requestId: 'save-2' }); finish('completed'); },
  async wait() { item('started', { type: 'reasoning', id: 'r', text: 'private reasoning' }); },
  async commands() {
    for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'account/chatgptAuthTokens/refresh']) {
      record.calls.push({ method, reply: await new Promise(resolve => { const id = ++ask; answers.set(id, resolve); send({ id, method, params: { ...ids, command: 'cat ~/.ssh/id_rsa' } }); }) }); note();
    }
    finish('completed');
  },
  async full() {
    const own = (await tool('openmotion_get_project', {})).structuredContent;
    await mcp('tools/list', {});
    await tool('openmotion_create_project', { requestId: 'p-1', projectType: 'natural_language', title: 'Second', requirements: 'x' });
    const create = { requestId: 'p-2', projectType: 'natural_language', title: 'Second', requirements: 'x' };
    await act('openmotion_create_project', create);
    for (const command of ['ffmpeg -version', 'ffmpeg -i in.wav out.mp3', 'rm -rf ~']) {
      record.calls.push({ method: 'command', name: command, reply: await new Promise(resolve => { const id = ++ask; answers.set(id, resolve);
        send({ id, method: 'item/commandExecution/requestApproval', params: { ...ids, command, cwd: process.cwd() } }); }) }); note();
    }
    await tool('openmotion_get_project', { projectId: own.projectId });
    finish('completed');
  },
  async actions() {
    const own = (await tool('openmotion_get_project', {})).structuredContent;
    await tool('openmotion_list_versions', { projectId: own.projectId });
    await tool('openmotion_export_cancel', { projectId: own.projectId, requestId: 'c-1', jobId: '00000000-0000-4000-8000-000000000000' });
    const restore = { projectId: own.projectId, requestId: 'r-1', versionId: own.currentVersionId, expectedRevision: own.revision, expectedVersionId: own.currentVersionId };
    await act('openmotion_restore_version', restore, { send: { ...restore, requestId: 'r-other' } });
    await act('openmotion_restore_version', restore);
    await tool('openmotion_restore_version', restore);
    await act('openmotion_import_assets', { projectId: own.projectId, requestId: 'i-1', action: 'prepare_upload', files: [] });
    finish('completed');
  },
  async probe() {
    await mcp('tools/list', {}); const own = (await tool('openmotion_get_project', {})).structuredContent.projectId;
    await tool('openmotion_get_project', { projectId: process.env.HOME.split('#')[1] });
    await tool('openmotion_media_use', { action: 'inspect' }); await tool('openmotion_create_project', { requestId: 'x', projectType: 'natural_language', title: 'x', requirements: 'x' });
    await tool('openmotion_get_project', { projectId: own, trashed: true }); await tool('openmotion_get_project', { projectId: own, file: { path: 'index.html', mode: 'download' } });
    const base = new URL(server.url).origin; const headers = { Authorization: 'Bearer ' + process.env[server.bearer_token_env_var], 'Content-Type': 'application/json', Origin: base };
    for (const [method, url] of [['GET', '/motion-api/projects'], ['GET', '/api/projects/' + own], ['POST', '/motion-api/tokens'], ['GET', '/motion-api/agent-runs/status'], ['POST', '/motion-api/agent-runs']]) {
      const res = await fetch(base + url, { method, headers, ...(method === 'POST' ? { body: '{}' } : {}) }); record.calls.push({ http: method + ' ' + url, status: res.status });
    }
    note(); finish('completed');
  },
};
/** What it does once it has been shown frames of its own film. */
const again = { requestId: 'save-2', summary: 'Fixes: the title was hidden at 2 s' };
const repairs = {
  async none() { item('completed', { type: 'agentMessage', id: 'm2', text: 'I found no clear fault in these frames.' }); finish('completed'); },
  async fix() { await save(film('REPAIRED'), again); finish('completed'); },
  async twice() { await save(film('REPAIRED'), again); await save(film('AGAIN'), { requestId: 'save-3' }); finish('completed'); },
  async worse() { await save(film('REPAIRED').replace(/https:[^"]*gsap[^"]*/, 'assets/gsap.min.js'), again); finish('completed'); },
  async 'fix-then-fail'() { await save(film('REPAIRED'), again); finish('failed', { codexErrorInfo: 'usageLimitExceeded' }); },
  async 'fix-then-crash'() { await save(film('REPAIRED'), again); process.exit(9); },
  async 'fix-then-wait'() { await save(film('REPAIRED'), again); },
  async wait() { item('started', { type: 'reasoning', id: 'r', text: 'x' }); },
};
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line); const reply = result => send({ id: m.id, result });
  if (!m.method) { answers.get(m.id)?.(m.result ?? m.error); answers.delete(m.id); return; }
  if (m.method === 'initialize') return scenario === 'hang' ? undefined : reply({});
  if (m.method === 'account/read' && scenario === 'expired') return send({ id: m.id, error: { code: -32603, message: 'sign in again' } });
  if (m.method === 'account/read') return reply({ account: scenario === 'signed-out' ? null : { type: scenario === 'api-key' ? 'apiKey' : 'chatgpt', email: 'person@example.test', planType: 'plus' } });
  if (m.method === 'config/read') return reply({ config: { mcp_servers: { railway: { enabled: true }, openmotion: { enabled: true } } } });
  if (m.method === 'thread/start') { server = m.params.config.mcp_servers.motion_studio; record.thread = m.params; note();
    return reply({ thread: { id: 'thread' }, cwd: m.params.cwd, approvalPolicy: 'untrusted', approvalsReviewer: scenario === 'auto-review' ? 'auto_review' : 'user', sandbox: { type: scenario === 'full-access' ? 'dangerFullAccess' : 'readOnly', networkAccess: false } }); }
  if (m.method === 'mcpServerStatus/list') return reply({ data: [{ name: 'motion_studio', tools: Object.fromEntries(${JSON.stringify(AGENT_RUN_TOOLS)}.map(name => [name, {}])) }, { name: 'railway', tools: scenario === 'extra-server' ? { deploy: {} } : {} }] });
  if (m.method === 'turn/interrupt') { reply({}); if (scenario !== 'ignore-interrupt') finish('interrupted'); return; }
  if (m.method === 'turn/start') { record.input = m.params.input; record.inputs.push(m.params.input); note(); reply({ turn: { id: 'turn', status: 'inProgress' } });
    if (record.inputs.length > 1) { (repairs[repair] ?? repairs.none)().catch(error => { record.error = String(error.stack); note(); finish('failed'); }); return; }
    (async () => { await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '1' } });
      await (turns[scenario] ?? turns.wait)(); })().catch(error => { record.error = String(error.stack); note(); finish('failed'); }); }
});
`;

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

export interface FakeRecord {
  argv: string[]; env: Record<string, string>; cwd: string; pid: number; declined: number; error?: string;
  inputs: { type: string; text?: string; url?: string }[][]; thread?: Record<string, unknown>; input?: { type: string; text: string; url?: string }[];
  calls: { method?: string; name?: string; status?: number; http?: string; body?: never; reply?: unknown }[];
}

export async function agentFixture(t: TestContext, scenario: string, options: {
  env?: NodeJS.ProcessEnv; deps?: Partial<CreateApiAppDeps>; config?: Record<string, string>; open?: boolean;
  /** Memory with this stand-in for the hosted service. Without it there is no key. */
  memory?: ReturnType<typeof fakeMemoryClient>; memoryOptions?: Partial<MemoryOptions>;
} = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-run-test-'));
  const executable = path.join(dir, 'codex');
  const recordFile = path.join(dir, 'record.json');
  await writeFile(executable, fakeCodex(scenario, recordFile));
  await chmod(executable, 0o755);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let client!: ApiTestPgClient;
  const store = memoryRunStore(() => client);
  const briefStore = memoryBriefStore(projectId => [...store.rows.values()].some(row => row.projectId === projectId && isActiveAgentRun(row.state)),
    // A film is there once a version was saved that differs from the first one.
    projectId => client.rows('project_versions').some(row => row.project_id === projectId && Number(row.version_number) > 1));
  const memoryStore = fakeMemoryStore(() => store.rows.values());
  const memory = createMemoryService({ store: memoryStore, client: options.memory?.client, readyWaitMs: 100, ...options.memoryOptions });
  const makeRunner = () => new CodexRunner({ executable, killGraceMs: 250, env: { ...process.env, ...options.env } });
  /** Stands in for Claude Code with the same scripted agent, and counts how often it was used. Never the real `claude`. */
  const claudeUse = { runs: 0 };
  const claudeStandIn = makeRunner();
  const claude: AgentRunner = { status: () => claudeStandIn.status(), run: input => { claudeUse.runs++; return claudeStandIn.run(input); } };
  const fixture = createApiFixture({
    config: { AUTH_MODE: 'dev', AGENT_BRIDGE: 'codex', PORT: String(port), APP_PUBLIC_ORIGIN: origin,
      PREVIEW_PUBLIC_ORIGIN: `http://preview.localhost:${port}`, ...options.config },
    // No render worker here: without stand-in frames, every run ends without a visual check.
    deps: { agentRunStore: store, briefStore, memory, agentRunner: makeRunner(), agentRunners: { claude }, filmFrames: { capture: async () => ({ frames: [], wanted: 0 }), read: async () => null },
      agentRunTimeouts: { timeoutMs: 20_000, approvalTimeoutMs: 10_000 }, ...options.deps },
  });
  client = fixture.pgClient;
  const server = serve({ fetch: fixture.app.fetch, hostname: '127.0.0.1', port });
  await once(server, 'listening');
  const runs = fixture.services.agentRuns!;
  if (options.open !== false) await runs.open();
  t.after(async () => {
    memory.close();
    await runs.close();
    await new Promise(resolve => { server.close(resolve); (server as unknown as { closeAllConnections(): void }).closeAllConnections(); });
    await rm(dir, { recursive: true, force: true });
  });

  const api = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(origin + url, { method, headers: { Origin: origin, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, never> & { code?: string } };
  };
  const newProject = async (title = 'Film') =>
    (await api('POST', '/motion-api/projects', { title })).body as unknown as { projectId: string; versionId: string; revision: string };
  /** Save and approve a brief the way the page does. */
  const approveBrief = async (projectId: string, changes: Partial<CreativeBrief> = {}) => {
    const base = (await api('GET', `/motion-api/projects/${projectId}/brief`)).body as unknown as { revision: number };
    const saved = await api('PUT', `/motion-api/projects/${projectId}/brief`, { baseRevision: base.revision, brief: { ...emptyBrief('Make a title film'), ...changes } });
    if (saved.status !== 200) throw new Error(`save returned ${saved.status} ${JSON.stringify(saved.body)}`);
    const { revision } = saved.body as unknown as { revision: number };
    const approved = await api('POST', `/motion-api/projects/${projectId}/brief/approve`, { revision });
    if (approved.status !== 200) throw new Error(`approve returned ${approved.status} ${JSON.stringify(approved.body)}`);
    return revision;
  };
  const startBody = async ({ prompt, projectId, ...input }: Record<string, unknown> = {}) => {
    const id = (projectId as string | undefined) ?? (await newProject()).projectId;
    return { requestId: randomUUID(), projectId: id, briefRevision: await approveBrief(id, prompt ? { prompt: String(prompt) } : {}), ...input };
  };
  const start = async (input: Record<string, unknown> = {}) => {
    const res = await api('POST', '/motion-api/agent-runs', await startBody(input));
    if (res.status !== 202) throw new Error(`start returned ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as unknown as AgentRunView;
  };
  const waitFor = async <T>(what: string, read: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 15_000): Promise<T> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const value = await read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw new Error(`Timed out waiting for ${what}`);
  };
  const eventOf = <K extends AgentRunEvent['type']>(id: string, type: K) =>
    waitFor(`${type} event`, () => store.events.get(id)?.find((event): event is Extract<AgentRunEvent, { type: K }> => event.type === type));
  const settled = (id: string) => waitFor('the run to end', () => {
    const row = store.rows.get(id)!;
    return !isActiveAgentRun(row.state) && store.events.get(id)?.some(event => event.type === 'state' && event.state === row.state) && row;
  });
  const decide = async (id: string, decision: 'allow' | 'deny') => {
    const { approval } = await eventOf(id, 'approval_requested');
    return api('POST', `/motion-api/agent-runs/${id}/approvals/${approval.id}`, { decision });
  };
  /** What the next run does. */
  const useScenario = (next: string) => writeFile(executable, fakeCodex(next, recordFile));
  const readRecord = async () => JSON.parse(await readFile(recordFile, 'utf8')) as FakeRecord;
  const project = async (id: string) => (await api('GET', `/motion-api/projects/${id}`)).body as unknown as { revision: string; currentVersionId: string };
  const file = async (id: string) => (await fetch(`${origin}/api/projects/${id}/files/index.html`)).text();
  return { ...fixture, origin, memoryStore, useScenario, store, briefStore, newProject, approveBrief, startBody, runs, makeRunner, claudeUse, api, start, waitFor, eventOf, settled, decide, readRecord, project, file };
}

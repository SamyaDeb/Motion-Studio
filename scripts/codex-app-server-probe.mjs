// Development probe for the installed Codex app-server stdio protocol (M2 spike).
// It relies on the user's own Codex-managed login, never reads credential files, and is not a product
// runtime: there is no browser API here. See docs/product-plan/m2-native-agents.md.
import { spawn } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const MAX_LINE_BYTES = 8 * 1024 * 1024;
const TERMINAL = new Set(['completed', 'interrupted', 'failed']);
const APPROVALS = new Map([
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'fileChange'],
]);

export class ProbeError extends Error {
  constructor(code, message = code) { super(message); this.code = code; }
}

/** Reduce a protocol notification to the fields a UI needs. Commands, output and text stay out of the log. */
export function normalizeEvent(method, params = {}) {
  const item = params.item;
  if (method === 'turn/started') return { type: 'state', state: 'running' };
  if (method === 'turn/completed') return { type: 'state', state: params.turn?.status ?? 'unknown' };
  if (method === 'item/agentMessage/delta') return { type: 'message', chars: String(params.delta ?? '').length };
  if (method === 'item/started' || method === 'item/completed') {
    return { type: 'activity', phase: method.slice(5), item: item?.type ?? 'unknown',
      ...(item?.tool ? { tool: item.tool } : {}), ...(item?.status ? { status: item.status } : {}) };
  }
  if (method === 'serverRequest/resolved') return { type: 'approval', phase: 'resolved' };
  if (method === 'error') return { type: 'error', willRetry: params.willRetry === true };
  return null;
}

/**
 * One owned `codex app-server` child. Approvals are denied unless `onApproval` returns 'accept' in time for
 * the active turn. A lost, malformed or silent server can never produce a completed turn.
 */
export class AppServerClient {
  #child; #buffer = ''; #nextId = 0; #pending = new Map(); #turn = null; #seq = 0; #closed; #failure = null; #options;

  constructor({ command, args = [], env = process.env, cwd, requestTimeoutMs = 60_000, approvalTimeoutMs = 120_000,
    killGraceMs = 3_000, onApproval = async () => 'decline', onEvent = () => {} }) {
    this.#options = { requestTimeoutMs, approvalTimeoutMs, killGraceMs, onApproval, onEvent };
    // A separate process group lets close() stop this server and its descendants, and nothing else.
    this.#child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    this.#closed = new Promise(resolve => {
      this.#child.once('error', () => { this.#fail(new ProbeError('SPAWN_FAILED')); resolve(); });
      this.#child.once('exit', () => { this.#fail(new ProbeError('SERVER_EXITED')); resolve(); });
    });
    this.#child.stdin.on('error', () => this.#fail(new ProbeError('SERVER_EXITED')));
    this.#child.stderr.resume(); // Host logs can contain private context.
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', chunk => this.#read(chunk));
  }

  get pid() { return this.#child.pid; }

  #emit(event) { this.#options.onEvent({ seq: ++this.#seq, at: new Date().toISOString(), ...event }); }

  #fail(error) {
    if (this.#failure) return;
    this.#failure = error;
    for (const entry of this.#pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    this.#pending.clear();
    this.#turn?.settle({ status: 'failed', error: error.code });
  }

  #read(chunk) {
    this.#buffer += chunk;
    let newline;
    while ((newline = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line || this.#failure) continue;
      let message;
      try { message = JSON.parse(line); } catch { message = null; }
      if (!message || typeof message !== 'object' || Array.isArray(message)) return this.#abort('PROTOCOL_INVALID');
      this.#dispatch(message);
    }
    if (this.#buffer.length > MAX_LINE_BYTES) this.#abort('MESSAGE_TOO_LARGE');
  }

  #abort(code) { this.#fail(new ProbeError(code)); void this.close(); }

  #send(message) {
    if (this.#failure) throw this.#failure;
    this.#child.stdin.write(JSON.stringify(message) + '\n');
  }

  #dispatch(message) {
    if (message.method && message.id !== undefined) return void this.#serverRequest(message);
    if (message.method) return this.#notification(message.method, message.params ?? {});
    const entry = this.#pending.get(message.id);
    if (!entry) return;
    this.#pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new ProbeError('REQUEST_REJECTED', `${entry.method} rejected (${message.error.code})`));
    else entry.resolve(message.result);
  }

  #notification(method, params) {
    const turn = this.#turn;
    const turnId = params.turnId ?? params.turn?.id;
    if (turn && params.threadId === turn.threadId && turnId) {
      // Notifications can precede the turn/start response, so the first turn/started also binds the ID.
      if (method === 'turn/started') turn.bind(turnId);
      if (turn.id && turnId !== turn.id) return;
    }
    const event = normalizeEvent(method, params);
    if (event) this.#emit(event);
    if (!turn || params.threadId !== turn.threadId) return;
    turn.onNotification?.(method, params);
    if (method === 'turn/completed' && turn.id === turnId) {
      const status = params.turn?.status;
      turn.settle(TERMINAL.has(status) ? { status, ...(status === 'failed' ? { error: 'TURN_FAILED' } : {}) }
        : { status: 'failed', error: 'UNKNOWN_TERMINAL_STATUS' });
    }
  }

  async #serverRequest({ id, method, params = {} }) {
    const reply = message => { try { this.#send({ id, ...message }); } catch { /* The server has gone. */ } };
    const kind = APPROVALS.get(method);
    if (!kind) {
      this.#emit({ type: 'approval', phase: 'refused', method });
      if (method === 'mcpServer/elicitation/request') return reply({ result: { action: 'decline', content: null, _meta: null } });
      // This includes token refresh: the harness never handles provider credentials.
      return reply({ error: { code: -32601, message: 'Unsupported by this client' } });
    }
    const turn = this.#turn;
    let decision = 'decline';
    if (turn && params.threadId === turn.threadId && params.turnId === turn.id) {
      const controller = new AbortController();
      turn.approvals.add(controller);
      this.#emit({ type: 'approval', phase: 'requested', kind });
      try {
        const answer = await Promise.race([
          this.#options.onApproval({ kind, command: params.command ?? null, cwd: params.cwd ?? null,
            reason: params.reason ?? null, signal: controller.signal }),
          sleep(this.#options.approvalTimeoutMs, 'decline', { signal: controller.signal }),
        ]);
        if (answer === 'accept' && !controller.signal.aborted) decision = 'accept';
      } catch { /* An interrupted, failed or absent reviewer denies. */ }
      controller.abort();
      turn.approvals.delete(controller);
    }
    this.#emit({ type: 'approval', phase: 'decided', kind, decision });
    reply({ result: { decision } });
  }

  request(method, params = {}) {
    if (this.#failure) return Promise.reject(this.#failure);
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new ProbeError('REQUEST_TIMEOUT', `${method} timed out`));
      }, this.#options.requestTimeoutMs);
      this.#pending.set(id, { method, resolve, reject, timer });
      this.#send({ id, method, params });
    });
  }

  async initialize() {
    const result = await this.request('initialize', {
      clientInfo: { name: 'motion_studio_m2_probe', title: 'Motion Studio M2 probe', version: '0.0.1' }, capabilities: null });
    this.#send({ method: 'initialized' });
    return result;
  }

  /** `interruptWhen(method, params)` requests one interrupt. Only the server's terminal status is reported. */
  async runTurn({ threadId, text, timeoutMs = 300_000, interruptWhen, ...overrides }) {
    if (this.#failure) throw this.#failure;
    if (this.#turn) throw new ProbeError('TURN_ACTIVE');
    let settle, bound;
    const terminal = new Promise(resolve => { settle = resolve; });
    const ready = new Promise(resolve => { bound = resolve; });
    const turn = { threadId, id: null, approvals: new Set(), interrupted: false,
      bind(turnId) { if (!turn.id) { turn.id = turnId; bound(); } },
      settle(value) { for (const controller of turn.approvals) controller.abort(); settle(value); bound(); } };
    const interrupt = async () => {
      if (turn.interrupted) return;
      turn.interrupted = true;
      for (const controller of turn.approvals) controller.abort();
      await ready;
      if (turn.id) await this.request('turn/interrupt', { threadId, turnId: turn.id });
    };
    turn.onNotification = (method, params) => {
      if (interruptWhen?.(method, params)) interrupt().catch(() => {});
    };
    this.#turn = turn;
    const timer = setTimeout(async () => {
      interrupt().catch(() => {});
      await sleep(this.#options.killGraceMs);
      turn.settle({ status: 'failed', error: 'TURN_TIMEOUT' });
    }, timeoutMs);
    try {
      const started = await this.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }], ...overrides });
      turn.bind(started.turn.id);
      const result = await terminal;
      return { turnId: turn.id, interruptRequested: turn.interrupted, ...result };
    } catch (error) {
      if (this.#failure) return { turnId: turn.id, status: 'failed', error: this.#failure.code };
      throw error;
    } finally {
      clearTimeout(timer);
      this.#turn = null;
    }
  }

  async close() {
    this.#fail(new ProbeError('CLIENT_CLOSED'));
    const signal = name => {
      try { process.platform === 'win32' ? this.#child.kill(name) : process.kill(-this.#child.pid, name); } catch { /* Already gone. */ }
    };
    const exited = () => Promise.race([this.#closed.then(() => true), sleep(this.#options.killGraceMs, false)]);
    if (!this.#child.pid) return this.#closed;
    this.#child.stdin.end();
    if (!await exited()) { signal('SIGTERM'); if (!await exited()) signal('SIGKILL'); }
    await this.#closed;
  }
}

/** Ask a person: the terminal when interactive, otherwise a request/decision file pair. */
function reviewer(decisionFile) {
  return async request => {
    const { signal, ...shown } = request;
    if (process.stdin.isTTY) {
      const prompt = createInterface({ input: process.stdin, output: process.stderr });
      try { return /^y(es)?$/i.test(await prompt.question(`Allow once?\n${JSON.stringify(shown, null, 2)}\n[y/N] `, { signal })) ? 'accept' : 'decline'; }
      finally { prompt.close(); }
    }
    if (!decisionFile) return 'decline';
    await rm(decisionFile, { force: true });
    await writeFile(`${decisionFile}.request.json`, JSON.stringify(shown, null, 2));
    while (!signal.aborted) {
      const answer = await readFile(decisionFile, 'utf8').catch(() => '');
      if (answer.trim()) return answer.trim();
      await sleep(250);
    }
    return 'decline';
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    codex: { type: 'string', default: 'codex' }, cwd: { type: 'string' }, mode: { type: 'string' }, prompt: { type: 'string' },
    'decision-file': { type: 'string' }, 'interrupt-on-tool': { type: 'string' }, effort: { type: 'string', default: 'low' },
    'timeout-ms': { type: 'string', default: '300000' }, 'approval-timeout-ms': { type: 'string', default: '120000' },
    config: { type: 'string', multiple: true, default: [] },
  } });
  if (!values.cwd || !path.isAbsolute(values.cwd)) throw new ProbeError('USAGE', '--cwd must be an absolute scratch directory');
  if (!['handshake', 'approval', 'interrupt'].includes(values.mode)) throw new ProbeError('USAGE', '--mode must be handshake, approval or interrupt');
  if (values.mode !== 'handshake' && !values.prompt) throw new ProbeError('USAGE', '--prompt is required to run a turn');
  const log = value => console.log(JSON.stringify(value));
  const env = { ...process.env };
  delete env.OPENAI_API_KEY; delete env.CODEX_API_KEY;
  const client = new AppServerClient({ command: values.codex, cwd: values.cwd, env,
    args: ['app-server', '--listen', 'stdio://', ...values.config.flatMap(item => ['-c', item])],
    approvalTimeoutMs: Number(values['approval-timeout-ms']), onApproval: reviewer(values['decision-file']), onEvent: log });
  const stop = () => { void client.close(); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    await client.initialize();
    log({ type: 'probe', step: 'initialized' });
    const { account } = await client.request('account/read', { refreshToken: false });
    log({ type: 'probe', step: 'auth', mode: account?.type ?? 'none' });
    if (account?.type !== 'chatgpt') throw new ProbeError('NATIVE_AUTH_REQUIRED', 'Sign in with the native Codex flow first');
    const started = await client.request('thread/start', { cwd: values.cwd, sandbox: 'read-only', ephemeral: true,
      // Eligible sessions otherwise default to automatic review, which is not a user decision.
      approvalPolicy: 'untrusted', approvalsReviewer: 'user' });
    log({ type: 'probe', step: 'thread', approvalPolicy: started.approvalPolicy, approvalsReviewer: started.approvalsReviewer,
      sandbox: started.sandbox.type, cwdMatches: path.resolve(started.cwd) === path.resolve(values.cwd) });
    if (started.approvalsReviewer !== 'user') throw new ProbeError('APPROVAL_NOT_USER_CONTROLLED');
    if (values.mode === 'handshake') return;
    const tool = values['interrupt-on-tool'];
    const result = await client.runTurn({ threadId: started.thread.id, text: values.prompt, effort: values.effort,
      timeoutMs: Number(values['timeout-ms']),
      interruptWhen: values.mode === 'interrupt' ? (method, params) => (tool
        ? method === 'item/completed' && params.item?.tool === tool : method === 'item/agentMessage/delta') : undefined });
    log({ type: 'probe', step: 'terminal', status: result.status, interruptRequested: result.interruptRequested ?? false, error: result.error ?? null });
    if (result.status !== (values.mode === 'interrupt' ? 'interrupted' : 'completed')) process.exitCode = 1;
  } finally {
    await client.close();
    log({ type: 'probe', step: 'closed', pid: client.pid });
  }
}

if (import.meta.main) main().catch(error => { console.error(error instanceof ProbeError ? `${error.code}: ${error.message}` : 'PROBE_FAILED'); process.exitCode = 1; });

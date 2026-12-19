// Client for the installed Codex app-server's stdio protocol. It relies on the user's own
// Codex-managed sign-in and never reads credential files. Protocol evidence: docs/product-plan/m2-native-agents.md.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const MAX_LINE_BYTES = 8 * 1024 * 1024;
const TERMINAL: ReadonlySet<string> = new Set(['completed', 'interrupted', 'failed']);
const APPROVALS: ReadonlyMap<string, string> = new Map([
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'fileChange'],
]);

// The protocol is untrusted JSON; callers narrow each field they use.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ProtocolParams = Record<string, any>;

export class CodexClientError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.code = code;
  }
}

export type NormalizedEvent =
  | { type: 'state'; state: string }
  | { type: 'message'; chars: number }
  | { type: 'activity'; phase: string; item: string; tool?: string; status?: string }
  | { type: 'approval'; phase: string; kind?: string; decision?: string; method?: string }
  | { type: 'error'; willRetry: boolean };

/** Reduce a protocol notification to the fields a UI needs. Commands, output and text stay out of the log. */
export function normalizeEvent(method: string, params: ProtocolParams = {}): NormalizedEvent | null {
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

export interface ApprovalQuestion {
  kind: string;
  command: string | null;
  cwd: string | null;
  reason: string | null;
  /** Set only for an MCP tool call: the arguments Codex wants to send. */
  toolCall?: { server: string; tool: string; params: ProtocolParams };
  signal: AbortSignal;
}

export interface TurnResult {
  turnId: string | null;
  status: string;
  error?: string;
  /** Codex's own failure category, such as `usageLimitExceeded`. Never shown verbatim. */
  errorInfo?: string;
  interruptRequested?: boolean;
  /** How long Codex itself worked, without the time it waited for the person's answers. */
  workedMs?: number;
}

interface ActiveTurn {
  threadId: string;
  id: string | null;
  approvals: Set<AbortController>;
  /** Stops the clock while the person decides, and starts it again. */
  pause(): void;
  resume(): void;
  interrupted: boolean;
  bind(turnId: string): void;
  settle(value: Omit<TurnResult, 'turnId'>): void;
  onNotification?: (method: string, params: ProtocolParams) => void;
}

export interface AppServerClientOptions {
  command: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  requestTimeoutMs?: number;
  approvalTimeoutMs?: number;
  killGraceMs?: number;
  onApproval?: (question: ApprovalQuestion) => Promise<string>;
  /** MCP servers whose tool calls may be put to the user. Every other elicitation is declined. */
  approvableServers?: readonly string[];
  onEvent?: (event: NormalizedEvent & { seq: number; at: string }) => void;
}

function errorCategory(info: unknown): string | undefined {
  if (typeof info === 'string') return info;
  if (info && typeof info === 'object') return Object.keys(info)[0];
  return undefined;
}

/**
 * One owned `codex app-server` child. Approvals are denied unless `onApproval` returns 'accept' in time for
 * the active turn. A lost, malformed or silent server can never produce a completed turn.
 */
export class AppServerClient {
  #child: ChildProcessWithoutNullStreams;
  #buffer = '';
  #nextId = 0;
  #pending = new Map<number, { method: string; resolve(value: ProtocolParams): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  #turn: ActiveTurn | null = null;
  #seq = 0;
  #closed: Promise<void>;
  #failure: CodexClientError | null = null;
  #options: Required<Omit<AppServerClientOptions, 'command' | 'args' | 'env' | 'cwd'>>;

  constructor({ command, args = [], env = process.env, cwd, requestTimeoutMs = 60_000, approvalTimeoutMs = 120_000,
    killGraceMs = 3_000, onApproval = async () => 'decline', approvableServers = [], onEvent = () => {} }: AppServerClientOptions) {
    this.#options = { requestTimeoutMs, approvalTimeoutMs, killGraceMs, onApproval, approvableServers, onEvent };
    // A separate process group lets close() stop this server and its descendants, and nothing else.
    this.#child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    this.#closed = new Promise(resolve => {
      this.#child.once('error', () => { this.#fail(new CodexClientError('SPAWN_FAILED')); resolve(); });
      this.#child.once('exit', () => { this.#fail(new CodexClientError('SERVER_EXITED')); resolve(); });
    });
    this.#child.stdin.on('error', () => this.#fail(new CodexClientError('SERVER_EXITED')));
    this.#child.stderr.resume(); // Host logs can contain private context.
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (chunk: string) => this.#read(chunk));
  }

  get pid(): number { return this.#child.pid ?? 0; }

  #emit(event: NormalizedEvent): void {
    this.#options.onEvent({ seq: ++this.#seq, at: new Date().toISOString(), ...event });
  }

  #fail(error: CodexClientError): void {
    if (this.#failure) return;
    this.#failure = error;
    for (const entry of this.#pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    this.#pending.clear();
    this.#turn?.settle({ status: 'failed', error: error.code });
  }

  #read(chunk: string): void {
    this.#buffer += chunk;
    let newline: number;
    while ((newline = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line || this.#failure) continue;
      let message: ProtocolParams | null;
      try { message = JSON.parse(line); } catch { message = null; }
      if (!message || typeof message !== 'object' || Array.isArray(message)) return this.#abort('PROTOCOL_INVALID');
      this.#dispatch(message);
    }
    if (this.#buffer.length > MAX_LINE_BYTES) this.#abort('MESSAGE_TOO_LARGE');
  }

  #abort(code: string): void { this.#fail(new CodexClientError(code)); void this.close(); }

  #send(message: ProtocolParams): void {
    if (this.#failure) throw this.#failure;
    this.#child.stdin.write(JSON.stringify(message) + '\n');
  }

  #dispatch(message: ProtocolParams): void {
    if (message.method && message.id !== undefined) return void this.#serverRequest(message);
    if (message.method) return this.#notification(message.method, message.params ?? {});
    const entry = this.#pending.get(message.id);
    if (!entry) return;
    this.#pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new CodexClientError('REQUEST_REJECTED', `${entry.method} rejected (${message.error.code})`));
    else {
      // Bind now: the completion can follow in the same chunk, before the awaiting caller resumes.
      const turnId = entry.method === 'turn/start' ? message.result?.turn?.id : undefined;
      if (turnId) this.#turn?.bind(turnId);
      entry.resolve(message.result);
    }
  }

  #notification(method: string, params: ProtocolParams): void {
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
      const errorInfo = errorCategory(params.turn?.error?.codexErrorInfo);
      turn.settle(TERMINAL.has(status)
        ? { status, ...(status === 'failed' ? { error: 'TURN_FAILED', ...(errorInfo && { errorInfo }) } : {}) }
        : { status: 'failed', error: 'UNKNOWN_TERMINAL_STATUS' });
    }
  }

  async #serverRequest({ id, method, params = {} }: ProtocolParams): Promise<void> {
    const reply = (message: ProtocolParams) => { try { this.#send({ id, ...message }); } catch { /* The server has gone. */ } };
    const elicitation = method === 'mcpServer/elicitation/request';
    // Codex asks to run an MCP tool through an elicitation. A server's own form is never a permission.
    const toolCall = elicitation && params._meta?.codex_approval_kind === 'mcp_tool_call' &&
      this.#options.approvableServers.includes(params.serverName) && typeof params._meta.tool_name === 'string'
      ? { server: String(params.serverName), tool: params._meta.tool_name as string, params: (params._meta.tool_params ?? {}) as ProtocolParams }
      : undefined;
    const kind = toolCall ? 'mcpToolCall' : APPROVALS.get(method);
    const answer = (decision: string) => reply({ result: elicitation
      ? { action: decision, content: decision === 'accept' ? {} : null, _meta: null } : { decision } });
    if (!kind) {
      this.#emit({ type: 'approval', phase: 'refused', method });
      if (elicitation) return answer('decline');
      // This includes token refresh: the harness never handles provider credentials.
      return reply({ error: { code: -32601, message: 'Unsupported by this client' } });
    }
    const turn = this.#turn;
    let decision = 'decline';
    if (turn && params.threadId === turn.threadId && params.turnId === turn.id) {
      const controller = new AbortController();
      if (turn.approvals.size === 0) turn.pause();
      turn.approvals.add(controller);
      this.#emit({ type: 'approval', phase: 'requested', kind });
      try {
        const choice = await Promise.race([
          this.#options.onApproval({ kind, command: params.command ?? null, cwd: params.cwd ?? null,
            reason: params.reason ?? null, ...(toolCall && { toolCall }), signal: controller.signal }),
          sleep(this.#options.approvalTimeoutMs, 'decline', { signal: controller.signal }),
        ]);
        if (choice === 'accept' && !controller.signal.aborted) decision = 'accept';
      } catch { /* An interrupted, failed or absent reviewer denies. */ }
      controller.abort();
      turn.approvals.delete(controller);
      if (turn.approvals.size === 0) turn.resume();
    }
    this.#emit({ type: 'approval', phase: 'decided', kind, decision });
    answer(decision);
  }

  request(method: string, params: ProtocolParams = {}): Promise<ProtocolParams> {
    if (this.#failure) return Promise.reject(this.#failure);
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new CodexClientError('REQUEST_TIMEOUT', `${method} timed out`));
      }, this.#options.requestTimeoutMs);
      this.#pending.set(id, { method, resolve, reject, timer });
      this.#send({ id, method, params });
    });
  }

  async initialize(client: { name: string; title: string; version: string } =
    { name: 'motion_studio_m2_probe', title: 'Motion Studio M2 probe', version: '0.0.1' }): Promise<ProtocolParams> {
    const result = await this.request('initialize', { clientInfo: client, capabilities: null });
    this.#send({ method: 'initialized' });
    return result;
  }

  /**
   * `interruptWhen` or `signal` requests one interrupt. Only the server's terminal status is reported.
   * `timeoutMs` limits Codex's own work: the clock stands still while the person is being asked.
   */
  async runTurn({ threadId, text, input, timeoutMs = 300_000, interruptWhen, signal, onNotification, ...overrides }: {
    threadId: string;
    text?: string;
    input?: ProtocolParams[];
    timeoutMs?: number;
    interruptWhen?: (method: string, params: ProtocolParams) => boolean;
    signal?: AbortSignal;
    onNotification?: (method: string, params: ProtocolParams) => void;
    [override: string]: unknown;
  }): Promise<TurnResult> {
    if (this.#failure) throw this.#failure;
    if (this.#turn) throw new CodexClientError('TURN_ACTIVE');
    let timedOut = false;
    let settled = false;
    let settle!: (value: Omit<TurnResult, 'turnId'>) => void;
    let bound!: () => void;
    const terminal = new Promise<Omit<TurnResult, 'turnId'>>(resolve => { settle = resolve; });
    const ready = new Promise<void>(resolve => { bound = resolve; });
    let worked = 0;
    let since: number | null = null;
    let timer: NodeJS.Timeout | undefined;
    const pause = () => {
      clearTimeout(timer);
      if (since !== null) worked += Date.now() - since;
      since = null;
    };
    const turn: ActiveTurn = { threadId, id: null, approvals: new Set(), interrupted: false, pause,
      resume() {
        if (since !== null || settled) return;
        since = Date.now();
        timer = setTimeout(() => { timedOut = true; void stop('TURN_TIMEOUT'); }, Math.max(timeoutMs - worked, 1));
      },
      bind(turnId) { if (!turn.id) { turn.id = turnId; bound(); } },
      settle(value) { settled = true; for (const controller of turn.approvals) controller.abort(); settle(value); bound(); } };
    const interrupt = async () => {
      if (turn.interrupted) return;
      turn.interrupted = true;
      for (const controller of turn.approvals) controller.abort();
      await ready;
      if (turn.id) await this.request('turn/interrupt', { threadId, turnId: turn.id });
    };
    turn.onNotification = (method, params) => {
      onNotification?.(method, params);
      if (interruptWhen?.(method, params)) interrupt().catch(() => {});
    };
    this.#turn = turn;
    const stop = async (error: string) => {
      interrupt().catch(() => {});
      await sleep(this.#options.killGraceMs);
      turn.settle({ status: 'failed', error });
    };
    turn.resume();
    const onAbort = () => void stop('INTERRUPT_IGNORED');
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (signal?.aborted) return { turnId: null, status: 'interrupted', interruptRequested: true };
      const started = await this.request('turn/start', {
        threadId, input: input ?? [{ type: 'text', text, text_elements: [] }], ...overrides });
      turn.bind(started.turn.id);
      const result = await terminal;
      // Codex may confirm our interrupt first; the reason is still the time limit.
      pause();
      return { turnId: turn.id, interruptRequested: turn.interrupted, workedMs: worked, ...result,
        ...(timedOut && result.status !== 'completed' ? { status: 'failed', error: 'TURN_TIMEOUT' } : {}) };
    } catch (error) {
      const failure = this.#failure as CodexClientError | null;
      if (failure) return { turnId: turn.id, status: 'failed', error: failure.code };
      throw error;
    } finally {
      pause();
      signal?.removeEventListener('abort', onAbort);
      this.#turn = null;
    }
  }

  async close(): Promise<void> {
    this.#fail(new CodexClientError('CLIENT_CLOSED'));
    const { pid } = this.#child;
    if (!pid) return this.#closed;
    const signal = (name: NodeJS.Signals) => {
      try { process.platform === 'win32' ? this.#child.kill(name) : process.kill(-pid, name); } catch { /* Already gone. */ }
    };
    const exited = () => Promise.race([this.#closed.then(() => true), sleep(this.#options.killGraceMs, false)]);
    this.#child.stdin.end();
    if (!await exited()) { signal('SIGTERM'); if (!await exited()) signal('SIGKILL'); }
    await this.#closed;
  }
}

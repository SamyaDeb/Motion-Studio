import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { AGENT_RUN_READ_TOOLS, type AgentActivity, type AgentInputItem, type AgentRunError } from '../../../shared/agent-runs.ts';
import {
  activityForRunTool, agentChildEnv, ALL_OPENMOTION_TOOLS, AGENT_RUN_TOOLS, commandKey, describeActionArgs, describeOpenMotionCall, describeSaveArgs,
  findAgentExecutable, fullAccessEnv, messageText, plainText, READ_ONLY_OPENMOTION_TOOLS, type CommandRequest,
  MCP_SERVER_NAME, READ_TOOL, RUN_TOKEN_ENV, SAVE_TOOL,
  type AgentRunInput, type AgentRunner, type AgentRunOutcome, type AgentStatus,
} from './codex-runner.ts';

const run = promisify(execFile);
const STATUS_CACHE_MS = 20_000;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
/** Claude Code keeps its sign-in under this directory when the person moved it. Nothing else of theirs is passed on. */
const CLAUDE_ENV = ['CLAUDE_CONFIG_DIR'] as const;

const mcpTool = (tool: string) => `mcp__${MCP_SERVER_NAME}__${tool}`;
const READ = mcpTool(READ_TOOL);
const SAVE = mcpTool(SAVE_TOOL);
/** Claude Code reads MCP resources, the film guides, through these two built-in tools. They reach only the configured server. */
const RESOURCE_TOOLS = ['ListMcpResourcesTool', 'ReadMcpResourceTool'] as const;
/** Everything the run may use without asking. Saves and other changes are not here: the person is asked for each one. */
const ALLOWED = [...AGENT_RUN_READ_TOOLS.map(mcpTool), ...RESOURCE_TOOLS];
export const CLAUDE_RUN_TOOLS: readonly string[] = [...AGENT_RUN_TOOLS.map(mcpTool), ...RESOURCE_TOOLS];
const PREFIX = mcpTool('');

/**
 * Full access: Claude Code's own tools and the person's skills (user settings), still only OpenMotion's MCP server,
 * the default permission mode and questions on stdio. Reads in the working folder and OpenMotion reads need no answer.
 */
const FULL_ALLOWED = [...READ_ONLY_OPENMOTION_TOOLS.map(mcpTool), ...RESOURCE_TOOLS, 'Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'Skill'];
const FULL_PROCESS_ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--strict-mcp-config', '--setting-sources', 'user', '--no-session-persistence',
  '--permission-mode', 'default', '--permission-prompt-tool', 'stdio',
  '--allowedTools', ...FULL_ALLOWED,
];

/** One of Claude Code's own tools, described for the person. */
export function describeOwnTool(name: string, input: Record<string, unknown>): Omit<CommandRequest, 'signal'> {
  const text = (value: unknown, limit = 600) => plainText(value, limit);
  if (name === 'Bash') {
    const command = text(input.command);
    const remember = commandKey(command);
    return { tool: 'Bash', details: [command], ...(remember && { remember: remember.replace(/^command:/, 'Bash:') }) };
  }
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) return { tool: name, details: [text(input.file_path ?? input.notebook_path, 300)], remember: `${name}: files` };
  if (name === 'WebFetch') return { tool: name, details: [text(input.url, 300)], remember: 'WebFetch: pages' };
  if (name === 'WebSearch') return { tool: name, details: [text(input.query, 300)], remember: 'WebSearch: searches' };
  const shown = text(JSON.stringify(input ?? {}));
  return { tool: name, details: shown && shown !== '{}' ? [shown] : [], remember: `${name}: all` };
}

/**
 * Only OpenMotion's server, none of the person's settings, hooks, plugins, skills, CLAUDE.md or other MCP servers,
 * no shell, files or web. Questions about tools come back to this process on stdio, and nothing is saved to resume later.
 */
const PROCESS_ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--restricted', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
  '--permission-mode', 'default', '--permission-prompt-tool', 'stdio',
  '--tools', RESOURCE_TOOLS.join(','), '--allowedTools', ...ALLOWED,
];

/** The executable comes from the server's own configuration or well-known locations, never from a request. */
export function findClaudeExecutable(env: NodeJS.ProcessEnv = process.env, configured?: string): Promise<string | null> {
  const home = env.HOME ?? env.USERPROFILE;
  return findAgentExecutable('claude', [
    ...home ? [path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude')] : [],
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ], env, configured);
}

const claudeEnv = (env: NodeJS.ProcessEnv, runToken?: string) => agentChildEnv(env, runToken, process.platform, CLAUDE_ENV);

/** Only the person's own claude.ai sign-in counts. A billed API key or a cloud provider is not their plan. */
export function signedInWithPlan(status: unknown): boolean {
  const value = status as { loggedIn?: unknown; authMethod?: unknown; apiProvider?: unknown } | null;
  return value?.loggedIn === true && value.authMethod === 'claude.ai' && (value.apiProvider === undefined || value.apiProvider === 'firstParty');
}

type Message = Record<string, any>;

/** One `claude -p` process speaking stream-json, owned by one run. */
class ClaudeSession {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #killGraceMs: number;
  readonly #closed: Promise<void>;
  #buffer = '';
  #ended = false;
  #listeners = new Set<(message: Message | null) => void>();

  constructor(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; killGraceMs: number }) {
    this.#killGraceMs = options.killGraceMs;
    // A separate process group lets close() stop Claude Code and its descendants, and nothing else.
    this.#child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    this.#closed = new Promise(resolve => {
      this.#child.once('error', () => { this.#end(); resolve(); });
      this.#child.once('exit', () => { this.#end(); resolve(); });
    });
    this.#child.stdin.on('error', () => this.#end());
    this.#child.stderr.resume(); // Its log can contain private context.
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (chunk: string) => this.#read(chunk));
  }

  get ended(): boolean { return this.#ended; }

  /** Every message in order. `null` once the process has gone. */
  listen(listener: (message: Message | null) => void): () => void {
    this.#listeners.add(listener);
    if (this.#ended) listener(null);
    return () => { this.#listeners.delete(listener); };
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const listener of [...this.#listeners]) listener(null);
  }

  #read(chunk: string): void {
    this.#buffer += chunk;
    let newline: number;
    while ((newline = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line || this.#ended) continue;
      let message: Message | null;
      try { message = JSON.parse(line); } catch { message = null; }
      // Anything that is not the protocol ends the session instead of being guessed at.
      if (!message || typeof message !== 'object' || Array.isArray(message)) { void this.close(); return; }
      for (const listener of [...this.#listeners]) listener(message);
    }
    if (this.#buffer.length > MAX_LINE_BYTES) void this.close();
  }

  send(message: Message): void {
    if (this.#ended) return;
    this.#child.stdin.write(JSON.stringify(message) + '\n');
  }

  async close(): Promise<void> {
    this.#end();
    const { pid } = this.#child;
    if (!pid) return this.#closed;
    const signal = (name: NodeJS.Signals) => {
      try { process.platform === 'win32' ? this.#child.kill(name) : process.kill(-pid, name); } catch { /* Already gone. */ }
    };
    const sleep = (ms: number) => new Promise<boolean>(resolve => { setTimeout(() => resolve(false), ms).unref?.(); });
    const exited = () => Promise.race([this.#closed.then(() => true), sleep(this.#killGraceMs)]);
    this.#child.stdin.end();
    if (!await exited()) { signal('SIGTERM'); if (!await exited()) signal('SIGKILL'); }
    await this.#closed;
  }
}

/** Pictures travel inside the request as base64, so Claude Code needs no file access to see them. */
export function userContent(items: AgentInputItem[]): Message[] {
  return items.flatMap((item): Message[] => {
    if (item.type === 'text') return [{ type: 'text', text: item.text }];
    const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(item.url);
    return match ? [{ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } }] : [];
  });
}

export function activityForTool(name: string): AgentActivity {
  const known = name.startsWith(PREFIX) ? activityForRunTool(name.slice(PREFIX.length)) : null;
  if (known) return known;
  if ((RESOURCE_TOOLS as readonly string[]).includes(name)) return 'reading_guide';
  return 'working';
}

/**
 * What Claude Code actually started with: exactly this run's tools, only OpenMotion's server and connected,
 * questions coming to us, and the person's plan rather than a key.
 */
export function safeInit(init: Message, cwd: string, full = false): boolean {
  const tools: unknown[] = Array.isArray(init.tools) ? init.tools : [];
  const servers: Message[] = Array.isArray(init.mcp_servers) ? init.mcp_servers : [];
  const started = init.permissionMode === 'default'
    && typeof init.cwd === 'string' && path.resolve(init.cwd) === cwd
    && (init.apiKeySource === undefined || init.apiKeySource === 'none');
  // Full access: any of its own tools, but OpenMotion's MCP tools only from our server, which must be connected.
  if (full) {
    return started && tools.every(tool => typeof tool === 'string' && (!tool.startsWith('mcp__') || tool.startsWith(PREFIX)))
      && servers.some(server => server?.name === MCP_SERVER_NAME && server.status === 'connected')
      && servers.every(server => server?.name === MCP_SERVER_NAME);
  }
  return started
    && tools.every(tool => typeof tool === 'string' && CLAUDE_RUN_TOOLS.includes(tool))
    && tools.includes(READ) && tools.includes(SAVE)
    && servers.length === 1 && servers[0]?.name === MCP_SERVER_NAME && servers[0]?.status === 'connected';
}

export function failureFor(result: Message | null, limited: boolean): AgentRunError {
  const text = `${result?.subtype ?? ''} ${typeof result?.result === 'string' ? result.result : ''} ${result?.api_error_status ?? ''}`;
  if (limited || /usage limit|rate.?limit|hit your limit|out of (credits|usage)|\b429\b/i.test(text)) return 'USAGE_LIMIT';
  if (/log ?in|sign ?in|authenticat|unauthori[sz]ed|oauth|\b401\b|\b403\b/i.test(text)) return 'SIGN_IN_REQUIRED';
  return 'AGENT_STOPPED';
}

/** Working time runs out only while Claude Code works, not while it waits for the person. */
class WorkClock {
  #left: number;
  #since: number | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  readonly #onTimeout: () => void;
  constructor(ms: number, onTimeout: () => void) { this.#left = Math.max(ms, 1); this.#onTimeout = onTimeout; }
  get left(): number { return this.#since === null ? this.#left : this.#left - (Date.now() - this.#since); }
  set left(ms: number) { this.pause(); this.#left = Math.max(ms, 1); }
  resume(): void {
    if (this.#since !== null) return;
    this.#since = Date.now();
    this.#timer = setTimeout(this.#onTimeout, Math.max(this.#left, 1));
  }
  pause(): void {
    if (this.#since === null) return;
    this.#left -= Date.now() - this.#since;
    this.#since = null;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}

type TurnEnd = { status: 'completed' } | { status: 'failed'; error: AgentRunError } | { status: 'interrupted' };

/**
 * Runs the person's own Claude Code, signed in with their own Claude plan, on this computer. It is started
 * unmodified: OpenMotion never reads, copies or forwards its sign-in, and starts it only behind the local bridge.
 */
export class ClaudeRunner implements AgentRunner {
  private readonly configured?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly killGraceMs: number;
  private readonly model?: string;
  private cached: { at: number; value: Promise<AgentStatus> } | null = null;

  constructor(options: { executable?: string; env?: NodeJS.ProcessEnv; killGraceMs?: number; model?: string } = {}) {
    this.configured = options.executable;
    this.env = options.env ?? process.env;
    this.killGraceMs = options.killGraceMs ?? 3_000;
    this.model = options.model;
  }

  status(): Promise<AgentStatus> {
    if (this.cached && Date.now() - this.cached.at < STATUS_CACHE_MS) return this.cached.value;
    const value = this.readStatus();
    this.cached = { at: Date.now(), value };
    return value;
  }

  private async readStatus(): Promise<AgentStatus> {
    const command = await findClaudeExecutable(this.env, this.configured);
    if (!command) return { problem: 'NOT_INSTALLED', version: null };
    let version: string | null = null;
    try {
      const options = { env: claudeEnv(this.env), timeout: 15_000, maxBuffer: 64 * 1024 };
      const { stdout } = await run(command, ['--version'], options);
      version = /\d+\.\d+\.\d+[\w.-]*/.exec(stdout)?.[0] ?? null;
      // Only whether and how it is signed in is read. The account's email, organization and plan are dropped here.
      const status = await run(command, ['auth', 'status', '--json'], options).then(({ stdout: out }) => JSON.parse(out), () => null);
      return { problem: signedInWithPlan(status) ? null : 'SIGN_IN_REQUIRED', version };
    } catch {
      return { problem: 'UNAVAILABLE', version };
    }
  }

  async run(input: AgentRunInput): Promise<AgentRunOutcome> {
    const command = await findClaudeExecutable(this.env, this.configured);
    if (!command) return { status: 'failed', error: 'NOT_INSTALLED' };
    const full = input.access === 'full' && Boolean(input.workDir && input.onCommand);
    const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'motion-run-')));
    // Full access works in the film's own folder. The MCP settings stay in a folder of their own.
    const cwd = full ? await realpath(input.workDir!) : scratch;
    try {
      // The token stays in the environment. Claude Code puts it into the header itself.
      const config = path.join(scratch, '.motion-mcp.json');
      await writeFile(config, JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: {
        type: 'http', url: input.mcpUrl, headers: { Authorization: `Bearer \${${RUN_TOKEN_ENV}}` },
      } } }), { mode: 0o600 });
      const args = [...full ? FULL_PROCESS_ARGS : PROCESS_ARGS, '--mcp-config', config, '--system-prompt', input.instructions, ...this.model ? ['--model', this.model] : []];
      if (input.signal.aborted) return { status: 'interrupted' };
      const env = claudeEnv(this.env, input.runToken);
      const session = new ClaudeSession(command, args, { cwd, env: full ? fullAccessEnv(env) : env, killGraceMs: this.killGraceMs });
      try {
        return await this.drive(session, cwd, input, full);
      } finally {
        await session.close();
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  private async drive(session: ClaudeSession, cwd: string, input: AgentRunInput, full = false): Promise<AgentRunOutcome> {
    input.onProgress({ type: 'activity', activity: 'starting' });
    let timedOut = false;
    const clock = new WorkClock(input.timeoutMs, () => { timedOut = true; interrupt(); });
    let interrupted = false;
    const interrupt = () => {
      if (interrupted) return;
      interrupted = true;
      session.send({ type: 'control_request', request_id: 'motion-interrupt', request: { subtype: 'interrupt' } });
      // A turn that does not end by itself is stopped.
      setTimeout(() => { void session.close(); }, this.killGraceMs).unref?.();
    };
    input.signal.addEventListener('abort', interrupt, { once: true });

    let checked: boolean | null = null;
    let limited = false;
    let last: AgentActivity | null = null;
    let settleTurn: ((end: TurnEnd) => void) | null = null;
    const questions = new Map<string, AbortController>();
    const report = (activity: AgentActivity) => {
      if (activity === last) return;
      last = activity;
      input.onProgress({ type: 'activity', activity });
    };
    const answer = (id: string, response: Message) => session.send({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });

    const ask = async (id: string, request: Message) => {
      const toolInput = (request.input ?? {}) as Record<string, unknown>;
      // Nothing is put to the person before Claude Code has shown that it started safely.
      const name = String(request.tool_name ?? '');
      const save = checked === true && name === SAVE ? describeSaveArgs(toolInput, input.projectId) : null;
      const action = checked === true && !save && name.startsWith(PREFIX) ? describeActionArgs(name.slice(PREFIX.length), toolInput, input.projectId) : null;
      const plain = name.startsWith(PREFIX) ? name.slice(PREFIX.length) : null;
      // Full access: anything else is put to the person too, except OpenMotion tools that do not exist and other servers.
      const other = checked === true && full && !save && !action
        ? plain === null ? (name.startsWith('mcp__') ? null : describeOwnTool(name, toolInput))
          : !AGENT_RUN_TOOLS.includes(plain) && ALL_OPENMOTION_TOOLS.includes(plain) ? describeOpenMotionCall(plain, toolInput) : null
        : null;
      // In safe mode only a save or an action on this project is ever put to the person. Everything else was never allowed.
      if (!save && !action && !other) return answer(id, { behavior: 'deny', message: 'This tool is not available in Motion Studio.' });
      const controller = new AbortController();
      questions.set(id, controller);
      // Waiting for the person does not use up the working time.
      clock.pause();
      let allowed = false;
      try {
        allowed = save ? await input.onSave({ ...save, signal: controller.signal })
          : action ? await input.onAction({ ...action, signal: controller.signal })
          : await input.onCommand!({ ...other!, signal: controller.signal });
      } catch { allowed = false; } finally {
        questions.delete(id);
        if (!session.ended && !interrupted) clock.resume();
      }
      if (controller.signal.aborted) return;
      answer(id, allowed
        ? { behavior: 'allow', updatedInput: toolInput }
        : { behavior: 'deny', message: save ? 'The person did not allow this save. Stop and do not retry it.' : 'The person did not allow this. Do not retry it.' });
    };

    const stop = session.listen(message => {
      if (message === null) {
        for (const controller of questions.values()) controller.abort();
        settleTurn?.(interrupted && !timedOut ? { status: 'interrupted' } : { status: 'failed', error: timedOut ? 'TIMED_OUT' : 'AGENT_STOPPED' });
        return;
      }
      if (message.type === 'system' && message.subtype === 'init') {
        checked = safeInit(message, cwd, full);
        if (!checked) void session.close();
        return;
      }
      if (message.type === 'rate_limit_event' && message.rate_limit_info?.status === 'rejected') { limited = true; return; }
      if (message.type === 'control_request' && message.request?.subtype === 'can_use_tool') { void ask(String(message.request_id), message.request); return; }
      if (message.type === 'control_request') {
        // Hooks, elicitations and anything newer are not part of a run.
        session.send({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: 'Not supported by Motion Studio.' } });
        return;
      }
      if (message.type === 'control_cancel_request') { questions.get(String(message.request_id))?.abort(); return; }
      if (message.type === 'assistant' && Array.isArray(message.message?.content)) {
        for (const block of message.message.content as Message[]) {
          if (block.type === 'thinking') report('thinking');
          else if (block.type === 'tool_use') report(activityForTool(String(block.name)));
          else if (block.type === 'text') {
            const text = messageText(block.text);
            last = null;
            if (text) input.onProgress({ type: 'message', text });
          }
        }
        return;
      }
      if (message.type === 'result') {
        clock.pause();
        if (interrupted) settleTurn?.(timedOut ? { status: 'failed', error: 'TIMED_OUT' } : { status: 'interrupted' });
        else if (message.is_error || message.subtype !== 'success') settleTurn?.({ status: 'failed', error: failureFor(message, limited) });
        else settleTurn?.({ status: 'completed' });
      }
    });

    const turn = (items: AgentInputItem[]) => new Promise<TurnEnd>(resolve => {
      last = null;
      settleTurn = end => { settleTurn = null; resolve(end); };
      if (session.ended) return settleTurn({ status: 'failed', error: 'AGENT_STOPPED' });
      clock.resume();
      session.send({ type: 'user', message: { role: 'user', content: userContent(items) }, parent_tool_use_id: null, session_id: '' });
    });

    try {
      session.send({ type: 'control_request', request_id: 'motion-init', request: { subtype: 'initialize' } });
      const first = await turn(input.input);
      // Claude Code reports how it started before it works, so a refused start shows up here.
      if (checked === false) return { status: 'failed', error: 'UNSAFE_SETTINGS' };
      if (first.status !== 'completed') return input.signal.aborted ? { status: 'interrupted' } : first;
      if (checked !== true) return { status: 'failed', error: 'UNSAFE_SETTINGS' };
      const deadline = Date.now() + clock.left;
      const more = await input.onReview?.(deadline);
      clock.left = deadline - Date.now();
      const review = more && !input.signal.aborted
        ? await turn(more).then(({ status }) => status === 'completed' ? 'completed' as const : 'failed' as const)
        : undefined;
      return input.signal.aborted ? { status: 'interrupted' } : { status: 'completed', review };
    } catch {
      return input.signal.aborted ? { status: 'interrupted' } : { status: 'failed', error: 'AGENT_STOPPED' };
    } finally {
      clock.pause();
      stop();
      input.signal.removeEventListener('abort', interrupt);
    }
  }
}

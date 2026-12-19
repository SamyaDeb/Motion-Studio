import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AGENT_RUN_ACTION_TOOLS, AGENT_RUN_READ_TOOLS, AGENT_RUN_SAVE_TOOL, AGENT_RUN_TOOLS, isAgentRunActionTool,
  type AgentAccess, type AgentActivity, type AgentInputItem, type AgentRunAction, type AgentRunActionTool, type AgentRunError,
} from '../../../shared/agent-runs.ts';
import { cloudPhase1Tools } from '../../../shared/phase1-tools.ts';
import { AppServerClient, CodexClientError, type ApprovalQuestion, type ProtocolParams } from './codex-client.ts';

const run = promisify(execFile);
export const MCP_SERVER_NAME = 'motion_studio';
export const RUN_TOKEN_ENV = 'MOTION_STUDIO_RUN_TOKEN';
export const READ_TOOL = 'openmotion_get_project';
export const SAVE_TOOL = AGENT_RUN_SAVE_TOOL;
export { AGENT_RUN_TOOLS };
/** Every OpenMotion tool, and the ones that only read. A full-access run may use all of them. */
export const ALL_OPENMOTION_TOOLS: readonly string[] = cloudPhase1Tools().map(tool => tool.name);
export const READ_ONLY_OPENMOTION_TOOLS: readonly string[] = cloudPhase1Tools()
  .filter(tool => (tool as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint === true && !AGENT_RUN_TOOLS.includes(tool.name)
    || (AGENT_RUN_READ_TOOLS as readonly string[]).includes(tool.name)).map(tool => tool.name);
/** How each tool is approved in Codex: reads without asking, every change by the person. */
const approvals = (tools: readonly string[]) => Object.fromEntries(tools.map(tool =>
  [tool, { approval_mode: READ_ONLY_OPENMOTION_TOOLS.includes(tool) ? 'approve' : 'prompt' }]));
const TOOL_APPROVALS = approvals(AGENT_RUN_TOOLS);
const FULL_TOOL_APPROVALS = approvals([...new Set([...ALL_OPENMOTION_TOOLS, ...AGENT_RUN_TOOLS])]);
const STATUS_CACHE_MS = 20_000;
const TOOL_TIMEOUT_SEC = 120;

/** Codex's own sign-in needs HOME; nothing else from the server environment, including app secrets, is passed on. */
const CHILD_ENV = ['HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'CODEX_HOME'] as const;
/** Windows keeps the same things under other names, and no program starts there without SystemRoot. */
const WINDOWS_CHILD_ENV = ['SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP'] as const;

/**
 * Features a film does not need. The shell and sub-agents are off, so Codex can only use OpenMotion's tools.
 * `code_mode_host` stays on: newer models call every tool through it, and it has no process, file or network access.
 */
const DISABLED_FEATURES = [
  'shell_tool', 'unified_exec', 'view_image', 'multi_agent', 'multi_agent_v2', 'plugins', 'hooks', 'apps',
  'memories', 'image_generation', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use',
  'skill_mcp_dependency_install', 'tool_suggest', 'workspace_dependencies', 'shell_snapshot',
];

/** What full access turns back on: the shell, looking at pictures, and the person's own skills. */
const FULL_FEATURES = new Set(['shell_tool', 'unified_exec', 'view_image', 'shell_snapshot']);
/**
 * Full access: commands in the film's working folder, with the network, the person's skills and Codex's own approvals.
 * The person is still asked for every command Codex does not consider safe, and for every file change.
 */
const FULL_PROCESS_CONFIG = [
  ...DISABLED_FEATURES.filter(name => !FULL_FEATURES.has(name)).map(name => `features.${name}=false`),
  'agents.enabled=false',
  'project_doc_max_bytes=0',
  'forced_login_method="chatgpt"',
  'default_permissions="motion_full"',
  'permissions.motion_full.filesystem={":minimal"="read", ":project_roots"={"."="write"}}',
  'permissions.motion_full.network.enabled=true',
  'shell_environment_policy.inherit="core"',
];

const PROCESS_CONFIG = [
  ...DISABLED_FEATURES.map(name => `features.${name}=false`),
  'agents.enabled=false',
  'skills.include_instructions=false',
  'skills.bundled.enabled=false',
  'project_doc_max_bytes=0',
  'web_search="disabled"',
  // Only the user's ChatGPT sign-in. Never a billed API key.
  'forced_login_method="chatgpt"',
  // A second barrier if a future version ignores a switch above: no network, no writes, no personal files.
  'default_permissions="motion_run"',
  'permissions.motion_run.filesystem={":minimal"="read", ":project_roots"={"."="read"}, "/private/tmp"="deny"}',
  'permissions.motion_run.network.enabled=false',
  'shell_environment_policy.inherit="none"',
];

/** `extra` names the agent's own configuration directory, such as CLAUDE_CONFIG_DIR. Never a key or secret. */
export function agentChildEnv(env: NodeJS.ProcessEnv, runToken?: string, platform = process.platform, extra: readonly string[] = []): NodeJS.ProcessEnv {
  const child: NodeJS.ProcessEnv = {};
  for (const name of [...CHILD_ENV, ...extra, ...platform === 'win32' ? WINDOWS_CHILD_ENV : []]) if (env[name]) child[name] = env[name];
  if (runToken) child[RUN_TOKEN_ENV] = runToken;
  return child;
}

/** The executable comes from the server's own configuration or well-known locations, never from a request. */
export function findCodexExecutable(env: NodeJS.ProcessEnv = process.env, configured?: string): Promise<string | null> {
  return findAgentExecutable('codex', [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
  ], env, configured);
}

/** An agent's executable on PATH or at one of its well-known locations, or the configured one only. */
export async function findAgentExecutable(bin: string, wellKnown: string[], env: NodeJS.ProcessEnv = process.env, configured?: string): Promise<string | null> {
  const candidates = configured ? [configured] : [
    ...(env.PATH ?? '').split(path.delimiter).filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, process.platform === 'win32' ? `${bin}.exe` : bin)),
    ...wellKnown,
  ];
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    try {
      const resolved = await realpath(candidate);
      const info = await stat(resolved);
      // A file anyone can rewrite is not the user's installed agent.
      // Windows has no such bits: Node reports every file there as writable by everyone.
      if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o002) !== 0)) continue;
      await access(resolved, constants.X_OK);
      return candidate;
    } catch { /* Try the next location. */ }
  }
  return null;
}

export interface AgentStatus {
  problem: 'NOT_INSTALLED' | 'SIGN_IN_REQUIRED' | 'UNAVAILABLE' | null;
  version: string | null;
}

/** A change other than a save. `details` is what the server read from the arguments, never text written to the person. */
export interface ActionRequest {
  tool: AgentRunActionTool;
  action: AgentRunAction;
  details: string[];
  args: Record<string, unknown>;
  signal: AbortSignal;
}

/**
 * Full access only: one of the agent's own tools, or an OpenMotion tool outside the run's own set. `details` is the
 * command, path, address or arguments exactly as they will be used. `remember` names what "Allow for this run" allows.
 */
export interface CommandRequest {
  tool: string;
  details: string[];
  remember?: string;
  /** Set for an OpenMotion tool: its plain name and arguments, so that the server allows exactly this call. */
  mcp?: { tool: string; args: Record<string, unknown> };
  signal: AbortSignal;
}

/** What "Allow for this run" allows for a command: its program, without arguments. Null for a shell construct. */
export function commandKey(command: string): string | null {
  const program = /^\s*([\w./+-]+)(?:\s|$)/.exec(command)?.[1];
  if (!program || /[;&|`$<>(){}]/.test(command)) return null;
  return `command: ${path.basename(program)}`;
}

/** An OpenMotion tool outside the run's own set, described for the person. */
export function describeOpenMotionCall(tool: string, args: Record<string, unknown>): Omit<CommandRequest, 'signal'> {
  const shown = plainText(JSON.stringify(args ?? {}), 600);
  return { tool, details: shown && shown !== '{}' ? [shown] : [], remember: `openmotion: ${tool}`, mcp: { tool, args: args ?? {} } };
}

export interface SaveRequest {
  summary: string | null;
  files: string[];
  fileCount: number;
  /** Exactly what Codex wants to send, so that the film can still be saved if nobody answers in time. */
  args: Record<string, unknown>;
  signal: AbortSignal;
}

export type AgentProgress =
  | { type: 'activity'; activity: AgentActivity; failed?: boolean }
  | { type: 'message'; text: string };

export interface AgentRunInput {
  runToken: string;
  mcpUrl: string;
  projectId: string;
  instructions: string;
  input: AgentInputItem[];
  /** How long Codex may work. Waiting for the person's answer does not count. */
  timeoutMs: number;
  approvalTimeoutMs: number;
  signal: AbortSignal;
  onProgress(event: AgentProgress): void;
  onSave(request: SaveRequest): Promise<boolean>;
  /** Restore, import, export or cancel an export. Resolves true only when the person allowed it. */
  onAction(request: ActionRequest): Promise<boolean>;
  /** Safe when not given. */
  access?: AgentAccess;
  /** Full access: the film's working folder, which the agent starts in and may write to. */
  workDir?: string;
  /** Full access: a command, file change, web request or other OpenMotion tool. Not called in safe mode. */
  onCommand?(request: CommandRequest): Promise<boolean>;
  /** Called once Codex has finished. Anything it returns is one more turn in the same conversation, within the same time limit. */
  onReview?(deadline: number): Promise<AgentInputItem[] | null>;
}

/** `review` is how the extra turn ended. The first turn was already complete, so it does not fail the run. */
export type AgentRunOutcome = { status: 'completed'; review?: 'completed' | 'failed' } | { status: 'interrupted' } | { status: 'failed'; error: AgentRunError };

export interface AgentRunner {
  status(): Promise<AgentStatus>;
  run(input: AgentRunInput): Promise<AgentRunOutcome>;
}

/** Make agent-supplied text safe to show beside an approval: no control, bidirectional or invisible characters. */
export function plainText(value: unknown, limit: number): string {
  const text = String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]+/gu, ' ').replace(/ {2,}/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function messageText(value: unknown): string {
  const text = String(value ?? '').replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '').trim();
  return text.length > 2_000 ? `${text.slice(0, 1_999)}…` : text;
}

/** Describe the exact save being requested. Returns null when it is not a save to this run's project. */
export function describeSave(question: Pick<ApprovalQuestion, 'toolCall'>, projectId: string): Omit<SaveRequest, 'signal'> | null {
  const call = question.toolCall;
  if (!call || call.server !== MCP_SERVER_NAME || call.tool !== SAVE_TOOL) return null;
  return describeSaveArgs(call.params, projectId);
}

/** The same description from the save tool's arguments alone. Null when they are not a save to this run's project. */
export function describeSaveArgs(params: Record<string, unknown>, projectId: string): Omit<SaveRequest, 'signal'> | null {
  if (!params || typeof params !== 'object' || params.projectId !== projectId) return null;
  const paths = Array.isArray(params.files) ? params.files.map((file: { path?: unknown } | null) => plainText(file?.path, 240)) : [];
  return { summary: plainText(params.summary, 300) || null, files: paths.slice(0, 12), fileCount: paths.length, args: params };
}

/** Describe the exact action being requested. Null when it is not one of the run's actions on its own project. */
export function describeAction(question: Pick<ApprovalQuestion, 'toolCall'>, projectId: string): Omit<ActionRequest, 'signal'> | null {
  const call = question.toolCall;
  if (!call || call.server !== MCP_SERVER_NAME) return null;
  return describeActionArgs(call.tool, call.params, projectId);
}

/** The same from the tool's name and arguments alone. */
export function describeActionArgs(tool: unknown, params: Record<string, unknown>, projectId: string): Omit<ActionRequest, 'signal'> | null {
  if (!isAgentRunActionTool(tool) || !params || typeof params !== 'object' || params.projectId !== projectId) return null;
  const action = AGENT_RUN_ACTION_TOOLS[tool];
  const text = (value: unknown) => plainText(value, 240);
  let details: string[] = [];
  if (action === 'restore') details = [text(params.versionId)];
  else if (action === 'import') {
    if (params.action !== undefined && params.action !== 'import') return null;
    const items = Array.isArray(params.items) ? params.items as { name?: unknown; source?: Record<string, unknown> }[] : [];
    details = items.map(item => text(item?.name ?? item?.source?.url ?? item?.source?.assetId ?? item?.source?.ticketId));
  } else if (action === 'export') details = [text(params.compositionPath ?? 'index.html'), ...params.versionId ? [text(params.versionId)] : []];
  else details = [text(params.jobId)];
  return { tool, action, details: details.filter(Boolean).slice(0, 12), args: params };
}

/** A Codex question in full access, described for the person. Null for anything else, which is declined. */
export function describeCodexQuestion(question: Pick<ApprovalQuestion, 'kind' | 'command' | 'reason' | 'toolCall'>): Omit<CommandRequest, 'signal'> | null {
  if (question.kind === 'command' && question.command) {
    const command = plainText(question.command, 600);
    const remember = commandKey(command);
    return { tool: 'command', details: [command], ...(remember && { remember }) };
  }
  if (question.kind === 'fileChange') return { tool: 'file change', details: question.reason ? [plainText(question.reason, 300)] : [] };
  const call = question.toolCall;
  if (call && call.server === MCP_SERVER_NAME && !AGENT_RUN_TOOLS.includes(call.tool) && ALL_OPENMOTION_TOOLS.includes(call.tool)) {
    return describeOpenMotionCall(call.tool, call.params);
  }
  return null;
}

/** Programs the person installed, which a full-access run may want: Homebrew, /usr/local and ~/.local/bin. */
export function fullAccessEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = env.HOME ?? env.USERPROFILE;
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', ...home ? [path.join(home, '.local', 'bin')] : []];
  const PATH = [...new Set([...(env.PATH ?? '').split(path.delimiter).filter(Boolean), ...extra])].join(path.delimiter);
  return { ...env, PATH };
}

const READ_ACTIVITY: Record<string, AgentActivity> = {
  openmotion_get_project: 'reading_project', openmotion_list_versions: 'reading_project',
  openmotion_list_skills: 'reading_guide', openmotion_get_skill: 'reading_guide',
  openmotion_list_templates: 'reading_guide', openmotion_get_template: 'reading_guide',
};
/** What a call to one of the run's tools is doing, by its plain tool name. */
export function activityForRunTool(tool: string): AgentActivity | null {
  if (tool === SAVE_TOOL) return 'saving';
  return READ_ACTIVITY[tool] ?? null;
}

function activityFor(item: ProtocolParams): AgentActivity | null {
  if (item.type === 'reasoning') return 'thinking';
  if (item.type === 'userMessage' || item.type === 'agentMessage') return null;
  if (item.type === 'mcpToolCall') {
    const known = activityForRunTool(String(item.tool));
    if (known) return known;
    if (/resource/.test(String(item.tool))) return 'reading_guide';
  }
  return 'working';
}

function failureFor(result: { error?: string; errorInfo?: string }): AgentRunError {
  if (result.error === 'TURN_TIMEOUT') return 'TIMED_OUT';
  if (/usageLimit|rateLimit|credits/i.test(result.errorInfo ?? '')) return 'USAGE_LIMIT';
  if (/unauthorized/i.test(result.errorInfo ?? '')) return 'SIGN_IN_REQUIRED';
  return 'AGENT_STOPPED';
}

export class CodexRunner implements AgentRunner {
  private readonly configured?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly killGraceMs: number;
  private cached: { at: number; value: Promise<AgentStatus> } | null = null;

  constructor(options: { executable?: string; env?: NodeJS.ProcessEnv; killGraceMs?: number } = {}) {
    this.configured = options.executable;
    this.env = options.env ?? process.env;
    this.killGraceMs = options.killGraceMs ?? 3_000;
  }

  private open(command: string, cwd: string, extra: Partial<ConstructorParameters<typeof AppServerClient>[0]> = {}, full = false): AppServerClient {
    return new AppServerClient({
      command, cwd, killGraceMs: this.killGraceMs,
      args: ['app-server', '--listen', 'stdio://', ...(full ? FULL_PROCESS_CONFIG : PROCESS_CONFIG).flatMap(item => ['-c', item])],
      env: agentChildEnv(this.env), ...extra,
    });
  }

  /** An empty directory: Codex works through OpenMotion's tools and has no project folder on disk. */
  private async inScratch<T>(use: (cwd: string) => Promise<T>): Promise<T> {
    const cwd = await realpath(await mkdtemp(path.join(tmpdir(), 'motion-run-')));
    try {
      return await use(cwd);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  private static async handshake(client: AppServerClient): Promise<boolean> {
    await client.initialize({ name: 'motion_studio', title: 'Motion Studio', version: '1' });
    // Only the sign-in type is used; the account's email and plan are dropped here.
    try {
      const { account } = await client.request('account/read', { refreshToken: false });
      return account?.type === 'chatgpt';
    } catch (error) {
      // Codex answers with an error when a saved sign-in has expired.
      if (error instanceof CodexClientError && error.code === 'REQUEST_REJECTED') return false;
      throw error;
    }
  }

  status(): Promise<AgentStatus> {
    if (this.cached && Date.now() - this.cached.at < STATUS_CACHE_MS) return this.cached.value;
    const value = this.readStatus();
    this.cached = { at: Date.now(), value };
    return value;
  }

  private async readStatus(): Promise<AgentStatus> {
    const command = await findCodexExecutable(this.env, this.configured);
    if (!command) return { problem: 'NOT_INSTALLED', version: null };
    let version: string | null = null;
    try {
      const { stdout } = await run(command, ['--version'], { env: agentChildEnv(this.env), timeout: 10_000, maxBuffer: 64 * 1024 });
      version = /\d+\.\d+\.\d+[\w.-]*/.exec(stdout)?.[0] ?? null;
      return await this.inScratch(async cwd => {
        const client = this.open(command, cwd, { requestTimeoutMs: 15_000 });
        try {
          return { problem: await CodexRunner.handshake(client) ? null : 'SIGN_IN_REQUIRED', version };
        } finally {
          await client.close();
        }
      });
    } catch {
      return { problem: 'UNAVAILABLE', version };
    }
  }

  async run(input: AgentRunInput): Promise<AgentRunOutcome> {
    const command = await findCodexExecutable(this.env, this.configured);
    if (!command) return { status: 'failed', error: 'NOT_INSTALLED' };
    const full = input.access === 'full' && Boolean(input.workDir && input.onCommand);
    const inFolder = <T>(use: (cwd: string) => Promise<T>) => full ? realpath(input.workDir!).then(use) : this.inScratch(use);
    return inFolder(async cwd => {
      const client = this.open(command, cwd, {
        env: full ? fullAccessEnv(agentChildEnv(this.env, input.runToken)) : agentChildEnv(this.env, input.runToken),
        approvalTimeoutMs: input.approvalTimeoutMs,
        approvableServers: [MCP_SERVER_NAME],
        onApproval: async question => {
          const save = describeSave(question, input.projectId);
          if (save) return await input.onSave({ ...save, signal: question.signal }) ? 'accept' : 'decline';
          const action = describeAction(question, input.projectId);
          if (action) return await input.onAction({ ...action, signal: question.signal }) ? 'accept' : 'decline';
          if (!full) return 'decline';
          const asked = describeCodexQuestion(question);
          return asked && await input.onCommand!({ ...asked, signal: question.signal }) ? 'accept' : 'decline';
        },
      }, full);
      // Cancelling during startup must not wait for the handshake to finish.
      const stop = () => { if (!turnStarted) void client.close(); };
      let turnStarted = false;
      input.signal.addEventListener('abort', stop, { once: true });
      try {
        input.onProgress({ type: 'activity', activity: 'starting' });
        if (!await CodexRunner.handshake(client)) return { status: 'failed', error: 'SIGN_IN_REQUIRED' };
        const threadId = await this.startThread(client, cwd, input, full);
        if (!threadId) return { status: 'failed', error: 'UNSAFE_SETTINGS' };
        turnStarted = true;
        let last = '';
        let left = input.timeoutMs;
        const turn = (items: AgentInputItem[]) => client.runTurn({
          threadId, signal: input.signal, timeoutMs: Math.max(left, 1), approvalsReviewer: 'user',
          // Pictures travel inside the request, so Codex needs no file access to see them.
          input: items.map(item => item.type === 'text' ? { ...item, text_elements: [] } : { ...item, detail: 'high' }),
          onNotification: (method, params) => {
            const item = params.item as ProtocolParams | undefined;
            if (!item) return;
            if (method === 'item/completed' && item.type === 'agentMessage') {
              const text = messageText(item.text);
              last = '';
              if (text) input.onProgress({ type: 'message', text });
              return;
            }
            const activity = activityFor(item);
            const failed = method === 'item/completed' && item.status === 'failed';
            // Report each change of activity once; a long thought is not repeated progress.
            if (!activity || (method === 'item/completed' && !failed) || (activity === last && !failed)) return;
            last = activity;
            input.onProgress({ type: 'activity', activity, ...(failed && { failed }) });
          },
        });
        const result = await turn(input.input);
        left -= result.workedMs ?? 0;
        if (result.status === 'completed') {
          const deadline = Date.now() + left;
          const more = await input.onReview?.(deadline);
          left = deadline - Date.now();
          const review = more ? await turn(more).then(({ status }) => status === 'completed' ? 'completed' as const : 'failed' as const, () => 'failed' as const) : undefined;
          return input.signal.aborted ? { status: 'interrupted' } : { status: 'completed', review };
        }
        if (input.signal.aborted) return { status: 'interrupted' };
        return { status: 'failed', error: failureFor(result) };
      } catch {
        return input.signal.aborted ? { status: 'interrupted' } : { status: 'failed', error: 'AGENT_STOPPED' };
      } finally {
        input.signal.removeEventListener('abort', stop);
        await client.close();
      }
    });
  }

  /**
   * Start a thread that can reach only this run's two tools, then verify what Codex actually applied.
   * The user's other MCP servers would otherwise be available to the run.
   */
  private async startThread(client: AppServerClient, cwd: string, input: AgentRunInput, full = false): Promise<string | null> {
    const { config } = await client.request('config/read', { includeLayers: false });
    const others = Object.keys(config?.mcp_servers ?? {}).map(name => [name, { enabled: false }]);
    const started = await client.request('thread/start', {
      cwd, ephemeral: true, approvalPolicy: 'untrusted',
      // Eligible sessions otherwise default to automatic review, which is not a user decision.
      approvalsReviewer: 'user',
      developerInstructions: input.instructions,
      config: { mcp_servers: { ...Object.fromEntries(others), [MCP_SERVER_NAME]: {
        url: input.mcpUrl, bearer_token_env_var: RUN_TOKEN_ENV, enabled: true, required: true,
        // For one call. The person's answer comes before the call, so it is not part of this.
        tool_timeout_sec: TOOL_TIMEOUT_SEC,
        ...(!full && { enabled_tools: [...AGENT_RUN_TOOLS] }),
        tools: full ? FULL_TOOL_APPROVALS : TOOL_APPROVALS,
      } } },
    });
    const { data } = await client.request('mcpServerStatus/list', { threadId: started.thread?.id });
    // Full access may write in its folder, never everywhere; its tools are checked by the server on every call.
    const sandbox = full ? ['readOnly', 'workspaceWrite'].includes(started.sandbox?.type) : started.sandbox?.type === 'readOnly' && started.sandbox.networkAccess !== true;
    const safe = started.approvalsReviewer === 'user' && started.approvalPolicy === 'untrusted' && sandbox &&
      path.resolve(String(started.cwd)) === cwd && Array.isArray(data) && data.every(server => {
        const tools = Object.keys(server.tools ?? {});
        if (server.name !== MCP_SERVER_NAME) return tools.length === 0;
        return full ? tools.every(tool => ALL_OPENMOTION_TOOLS.includes(tool) || AGENT_RUN_TOOLS.includes(tool))
          : tools.length === AGENT_RUN_TOOLS.length && tools.every(tool => AGENT_RUN_TOOLS.includes(tool));
      }) && data.some(server => server.name === MCP_SERVER_NAME);
    return safe ? String(started.thread.id) : null;
  }
}

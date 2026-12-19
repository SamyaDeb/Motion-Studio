import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AgentActivity, AgentInputItem, AgentRunError } from '../../../shared/agent-runs.ts';
import { AppServerClient, CodexClientError, type ApprovalQuestion, type ProtocolParams } from './codex-client.ts';

const run = promisify(execFile);
export const MCP_SERVER_NAME = 'motion_studio';
const RUN_TOKEN_ENV = 'MOTION_STUDIO_RUN_TOKEN';
const READ_TOOL = 'openmotion_get_project';
const SAVE_TOOL = 'openmotion_edit_project';
export const AGENT_RUN_TOOLS: readonly string[] = [READ_TOOL, SAVE_TOOL];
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

export function agentChildEnv(env: NodeJS.ProcessEnv, runToken?: string, platform = process.platform): NodeJS.ProcessEnv {
  const child: NodeJS.ProcessEnv = {};
  for (const name of [...CHILD_ENV, ...platform === 'win32' ? WINDOWS_CHILD_ENV : []]) if (env[name]) child[name] = env[name];
  if (runToken) child[RUN_TOKEN_ENV] = runToken;
  return child;
}

/** The executable comes from the server's own configuration or well-known locations, never from a request. */
export async function findCodexExecutable(env: NodeJS.ProcessEnv = process.env, configured?: string): Promise<string | null> {
  const candidates = configured ? [configured] : [
    ...(env.PATH ?? '').split(path.delimiter).filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex')),
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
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

function messageText(value: unknown): string {
  const text = String(value ?? '').replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '').trim();
  return text.length > 2_000 ? `${text.slice(0, 1_999)}…` : text;
}

/** Describe the exact save being requested. Returns null when it is not a save to this run's project. */
export function describeSave(question: Pick<ApprovalQuestion, 'toolCall'>, projectId: string): Omit<SaveRequest, 'signal'> | null {
  const call = question.toolCall;
  if (!call || call.server !== MCP_SERVER_NAME || call.tool !== SAVE_TOOL || call.params.projectId !== projectId) return null;
  const paths = Array.isArray(call.params.files) ? call.params.files.map((file: { path?: unknown } | null) => plainText(file?.path, 240)) : [];
  return { summary: plainText(call.params.summary, 300) || null, files: paths.slice(0, 12), fileCount: paths.length, args: call.params };
}

function activityFor(item: ProtocolParams): AgentActivity | null {
  if (item.type === 'reasoning') return 'thinking';
  if (item.type === 'userMessage' || item.type === 'agentMessage') return null;
  if (item.type === 'mcpToolCall') {
    if (item.tool === SAVE_TOOL) return 'saving';
    if (item.tool === READ_TOOL) return 'reading_project';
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

  private open(command: string, cwd: string, extra: Partial<ConstructorParameters<typeof AppServerClient>[0]> = {}): AppServerClient {
    return new AppServerClient({
      command, cwd, killGraceMs: this.killGraceMs,
      args: ['app-server', '--listen', 'stdio://', ...PROCESS_CONFIG.flatMap(item => ['-c', item])],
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
    return this.inScratch(async cwd => {
      const client = this.open(command, cwd, {
        env: agentChildEnv(this.env, input.runToken),
        approvalTimeoutMs: input.approvalTimeoutMs,
        approvableServers: [MCP_SERVER_NAME],
        onApproval: async question => {
          const save = describeSave(question, input.projectId);
          return save && await input.onSave({ ...save, signal: question.signal }) ? 'accept' : 'decline';
        },
      });
      // Cancelling during startup must not wait for the handshake to finish.
      const stop = () => { if (!turnStarted) void client.close(); };
      let turnStarted = false;
      input.signal.addEventListener('abort', stop, { once: true });
      try {
        input.onProgress({ type: 'activity', activity: 'starting' });
        if (!await CodexRunner.handshake(client)) return { status: 'failed', error: 'SIGN_IN_REQUIRED' };
        const threadId = await this.startThread(client, cwd, input);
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
  private async startThread(client: AppServerClient, cwd: string, input: AgentRunInput): Promise<string | null> {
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
        enabled_tools: [...AGENT_RUN_TOOLS],
        tools: { [READ_TOOL]: { approval_mode: 'approve' }, [SAVE_TOOL]: { approval_mode: 'prompt' } },
      } } },
    });
    const { data } = await client.request('mcpServerStatus/list', { threadId: started.thread?.id });
    const safe = started.approvalsReviewer === 'user' && started.approvalPolicy === 'untrusted' &&
      started.sandbox?.type === 'readOnly' && started.sandbox.networkAccess !== true &&
      path.resolve(String(started.cwd)) === cwd && Array.isArray(data) && data.every(server => {
        const tools = Object.keys(server.tools ?? {});
        return server.name === MCP_SERVER_NAME
          ? tools.length === AGENT_RUN_TOOLS.length && tools.every(tool => AGENT_RUN_TOOLS.includes(tool))
          : tools.length === 0;
      }) && data.some(server => server.name === MCP_SERVER_NAME);
    return safe ? String(started.thread.id) : null;
  }
}

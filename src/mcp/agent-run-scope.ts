import { createHash } from 'node:crypto';
import type { AuthContext } from '../contracts/auth.ts';
import { CloudError } from '../contracts/errors.ts';

export type AgentRunScope = NonNullable<AuthContext['agentRun']>;

/** Credits that came with a template or font. They have to stay with the film. */
const LICENCE_FILE = /(?:^|[/_-])(?:licen[cs]e|notice|copying|ofl)(?:\.(?:txt|md))?$/i;

const TOOL_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  openmotion_get_project: ['projectId', 'inspect', 'file', 'expectedRevision'],
  openmotion_edit_project: ['projectId', 'requestId', 'expectedRevision', 'expectedVersionId', 'files', 'edit', 'canvas',
    'assetNames', 'namingLanguage', 'summary'],
};

export function isAgentRunTool(name: string): boolean {
  return Object.hasOwn(TOOL_ARGUMENTS, name);
}

/** Describe only what a run may send. Offering more makes the agent ask for saves that are then refused. */
export function agentRunInputSchema(name: string, schema: unknown): unknown {
  const full = schema as { properties?: Record<string, unknown>; required?: readonly string[] } | null;
  if (!isAgentRunTool(name) || !full?.properties) return schema;
  const allowed = TOOL_ARGUMENTS[name];
  return {
    ...full,
    properties: Object.fromEntries(Object.entries(full.properties).filter(([key]) => allowed.includes(key))),
    ...(full.required && { required: full.required.filter(key => allowed.includes(key)) }),
  };
}

/** Every version saved by a run carries this prefix, so its work can be found again after a crash. */
export function agentRunRequestPrefix(runId: string): string {
  return `ar-${runId}-`;
}

/**
 * The project boundary for a run. Workspace services only check the workspace, so the single
 * project is enforced here, before any tool code: other tools, projects, selectors and arguments are refused.
 */
export function scopeAgentRunCall(run: AgentRunScope, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const allowed = isAgentRunTool(tool) ? TOOL_ARGUMENTS[tool] : undefined;
  if (!allowed) {
    throw new CloudError('NOT_FOUND', `MCP_TOOL_NOT_EXPOSED: ${tool}`, { status: 404, applied: false });
  }
  if (args.projectId !== undefined && args.projectId !== run.projectId) {
    throw new CloudError('FORBIDDEN', 'This run can only use its own project.', { status: 403, applied: false });
  }
  const extra = Object.keys(args).filter(key => !allowed.includes(key));
  if (extra.length > 0) {
    throw new CloudError('INVALID_ARGUMENT', `Not available in this run: ${extra.slice(0, 10).join(', ')}`, { status: 400, applied: false });
  }
  if (Array.isArray(args.files) && args.files.some(item => LICENCE_FILE.test(String((item as { path?: unknown } | null)?.path)))) {
    throw new CloudError('FORBIDDEN', 'Licence and notice files stay as they are. Save again without them.', { status: 403, applied: false });
  }
  const file = args.file as { mode?: unknown } | undefined;
  if (file?.mode !== undefined && file.mode !== 'read') {
    throw new CloudError('INVALID_ARGUMENT', 'This run can only use file mode "read".', { status: 400, applied: false });
  }
  const scoped = { ...args, projectId: run.projectId };
  if (typeof args.requestId !== 'string') return scoped;
  const digest = createHash('sha256').update(args.requestId).digest('hex').slice(0, 24);
  return { ...scoped, requestId: agentRunRequestPrefix(run.runId) + digest };
}

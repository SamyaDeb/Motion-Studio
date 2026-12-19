import { createHash } from 'node:crypto';
import type { AgentRunActionTool } from '../../shared/agent-runs.ts';
import type { AuthContext } from '../contracts/auth.ts';
import { CloudError } from '../contracts/errors.ts';

export type AgentRunScope = NonNullable<AuthContext['agentRun']>;

/** Credits that came with a template or font. They have to stay with the film. */
const LICENCE_FILE = /(?:^|[/_-])(?:licen[cs]e|notice|copying|ofl)(?:\.(?:txt|md))?$/i;

/** Every tool a run can call, with the arguments it may send. Must list exactly AGENT_RUN_TOOLS. */
const TOOL_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  openmotion_get_project: ['projectId', 'inspect', 'file', 'expectedRevision', 'exportJobId', 'atProjectVersion', 'referenceVideo'],
  openmotion_edit_project: ['projectId', 'requestId', 'expectedRevision', 'expectedVersionId', 'files', 'edit', 'canvas',
    'assetNames', 'namingLanguage', 'summary'],
  openmotion_list_versions: ['projectId', 'cursor'],
  openmotion_list_skills: [],
  openmotion_get_skill: ['skillId'],
  openmotion_list_templates: [],
  openmotion_get_template: ['templateId'],
  openmotion_restore_version: ['projectId', 'requestId', 'versionId', 'expectedRevision', 'expectedVersionId'],
  // Only `import`: a run has no files of its own to upload.
  openmotion_import_assets: ['action', 'projectId', 'requestId', 'items'],
  openmotion_export_request: ['action', 'projectId', 'requestId', 'expectedRevision', 'versionId', 'jobId', 'compositionPath', 'audio', 'review'],
  openmotion_export_cancel: ['projectId', 'requestId', 'jobId'],
};

/** What full access adds: an agent with files of its own may stage them for upload. */
const FULL_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  openmotion_import_assets: ['files'],
};
const allowedFor = (tool: string, full = false): readonly string[] =>
  [...TOOL_ARGUMENTS[tool] ?? [], ...full ? FULL_ARGUMENTS[tool] ?? [] : []];

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => [key, canonical(item)]));
}

/** Names one exact call, so that the person's answer allows that call and no other. */
export function agentRunActionDigest(tool: AgentRunActionTool | string, args: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify([tool, canonical(args)])).digest('hex');
}

export function isAgentRunTool(name: string): boolean {
  return Object.hasOwn(TOOL_ARGUMENTS, name);
}

/** Describe only what a run may send. Offering more makes the agent ask for saves that are then refused. */
export function agentRunInputSchema(name: string, schema: unknown, fullAccess = false): unknown {
  const full = schema as { properties?: Record<string, unknown>; required?: readonly string[] } | null;
  if (!isAgentRunTool(name) || !full?.properties) return schema;
  const allowed = allowedFor(name, fullAccess);
  const properties = Object.fromEntries(Object.entries(full.properties).filter(([key]) => allowed.includes(key)));
  if (name === 'openmotion_import_assets' && !fullAccess && properties.action) properties.action = { ...properties.action as object, enum: ['import'] };
  return {
    ...full,
    properties,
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
  const allowed = isAgentRunTool(tool) ? allowedFor(tool, run.full) : undefined;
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
  // With full access the agent has files of its own, so it may upload them.
  if (tool === 'openmotion_import_assets' && !run.full && args.action !== undefined && args.action !== 'import') {
    throw new CloudError('INVALID_ARGUMENT', 'This run can only use action "import".', { status: 400, applied: false });
  }
  // Catalog tools take no project at all.
  const scoped = allowed.includes('projectId') ? { ...args, projectId: run.projectId } : { ...args };
  if (typeof args.requestId !== 'string') return scoped;
  const digest = createHash('sha256').update(args.requestId).digest('hex').slice(0, 24);
  return { ...scoped, requestId: agentRunRequestPrefix(run.runId) + digest };
}

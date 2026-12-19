import { Server } from '@modelcontextprotocol/server';
import { createToolRegistry } from '../../shared/mcp-registry.ts';
import {
  cloudMcpLocalMigrationInstructions,
  cloudMcpPostAuthorizationInstructions,
} from '../../shared/integration.ts';
import { cloudPhase1Tools, finalVideoTool } from '../../shared/phase1-tools.ts';
import { VERSION } from '../../shared/version.ts';
import type { AuthContext } from '../contracts/auth.ts';
import {
  listCloudMcpResources,
  readCloudMcpResource,
  type McpTemplatePresentation,
} from './resources.ts';
import { agentRunInputSchema, isAgentRunTool } from './agent-run-scope.ts';
import type { McpToolDispatcher } from './tool-dispatcher.ts';

export interface McpSessionState {
  sessionId: string;
  workspaceId: string;
  userId: string;
  protocolVersion: string;
  clientInfo?: { name?: string; version?: string };
  supportsMcpAppsUi: boolean;
  templatePresentationUri?: string;
  boundSessionId?: string;
  boundProjectId?: string;
  createdAt: number;
  lastSeenAt: number;
}

const AGENT_RUN_INSTRUCTIONS = 'One OpenMotion project for one run. Read it with openmotion_get_project and its versions with openmotion_list_versions, read authoring guidance through resources and the library with openmotion_list_skills, openmotion_get_skill, openmotion_list_templates and openmotion_get_template, and save with openmotion_edit_project. openmotion_restore_version, openmotion_import_assets (action import), openmotion_export_request and openmotion_export_cancel work on this project only, and the person is asked to allow each call, as for every save.';
const AGENT_RUN_FULL_INSTRUCTIONS = 'One OpenMotion project for one run, with full access. The project tools (get, edit, versions, restore, import, export) work on this project only. Every other OpenMotion tool is available too. Reads need no answer; the person is asked to allow every save and every other change.';

export interface CreatePerRequestMcpServerOptions {
  auth: AuthContext;
  sessionState: McpSessionState | null;
  dispatcher: McpToolDispatcher;
  publicOrigin: string;
  templatePresentation?: McpTemplatePresentation | null;
  onBindSelection?: (selection: { projectId: string; sessionId: string }) => Promise<void> | void;
}

let cachedTemplatePresentation: McpTemplatePresentation | null | undefined;
let cachedShowTemplateRecommendations:
  | ((
      presentation: McpTemplatePresentation,
      args: { templateIds: string[]; onboarding?: boolean; language?: string },
    ) => Record<string, unknown> & { recommendationId: string; onboarding?: boolean })
  | null = null;

/**
 * Lazily loads optional prebuilt template recommendation presentation assets at runtime
 * without creating a static compile-time dependency on legacy `template-library.ts`/`hyperframes.ts`.
 */
export async function loadOptionalTemplatePresentation(): Promise<McpTemplatePresentation | null> {
  if (cachedTemplatePresentation !== undefined) return cachedTemplatePresentation;
  if (process.env.OPENMOTION_TEMPLATE_CARDS === '0') {
    cachedTemplatePresentation = null;
    return null;
  }
  try {
    const modPath = '../../shared/mcp-template-recommendations' + '.ts';
    const mod = (await import(modPath)) as {
      loadTemplatePresentation: () => McpTemplatePresentation;
      showTemplateRecommendations: (
        presentation: McpTemplatePresentation,
        args: { templateIds: string[]; onboarding?: boolean; language?: string },
      ) => Record<string, unknown> & { recommendationId: string; onboarding?: boolean };
    };
    cachedShowTemplateRecommendations = mod.showTemplateRecommendations;
    cachedTemplatePresentation = mod.loadTemplatePresentation();
  } catch {
    cachedTemplatePresentation = null;
  }
  return cachedTemplatePresentation;
}

export function getCachedTemplatePresentation(): McpTemplatePresentation | null {
  return cachedTemplatePresentation ?? null;
}

export function getTemplateRecommendationRenderer() {
  return cachedShowTemplateRecommendations;
}

export function detectMcpAppsUiSupport(capabilities: unknown): boolean {
  if (!capabilities || typeof capabilities !== 'object') return false;
  const extensions = (capabilities as Record<string, unknown>).extensions;
  if (!extensions || typeof extensions !== 'object') return false;
  const ui = (extensions as Record<string, unknown>)['io.modelcontextprotocol/ui'];
  if (!ui || typeof ui !== 'object') return false;
  const mimeTypes = (ui as Record<string, unknown>).mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes('text/html;profile=mcp-app');
}

/**
 * Constructs a lightweight per-request `@modelcontextprotocol/server@2.4.0` `Server`
 * hydrated with `(auth, sessionState)` so multi-replica `api` pods need ZERO sticky sessions
 * while preserving negotiated MCP Apps UI extensions and HostContext.
 */
export function createPerRequestMcpServer(options: CreatePerRequestMcpServerOptions): Server {
  const supportsUi = !options.auth.agentRun && options.sessionState?.supportsMcpAppsUi === true;
  const templatePresentation = supportsUi
    ? (options.templatePresentation ?? getCachedTemplatePresentation())
    : null;

  const extensions = supportsUi
    ? [...(templatePresentation ? [templatePresentation.tool] : []), finalVideoTool]
    : [];

  const fullRegistry = createToolRegistry(cloudPhase1Tools(options.publicOrigin), 'phase1', extensions);
  const run = options.auth.agentRun;
  // Full access lists every tool; the run's own tools still describe only what the run may send.
  const registry = run
    ? { ...fullRegistry, tools: fullRegistry.tools.filter(tool => run.full || isAgentRunTool(tool.name))
        .map(tool => ({ ...tool, inputSchema: agentRunInputSchema(tool.name, tool.inputSchema, run.full) as typeof tool.inputSchema })) }
    : fullRegistry;
  const envLine = `Connected cloud server origin: ${options.publicOrigin.replace(/\/+$/, '')} (workspace: ${options.auth.workspaceId}, auth: ${options.auth.authMode}).`;
  const instructions = run ? (run.full ? AGENT_RUN_FULL_INSTRUCTIONS : AGENT_RUN_INSTRUCTIONS) : [
    registry.instructions,
    envLine,
    cloudMcpLocalMigrationInstructions(options.publicOrigin),
    cloudMcpPostAuthorizationInstructions(options.publicOrigin),
  ].filter(Boolean).join('\n\n');

  const server = new Server(
    {
      name: 'openmotion',
      title: 'OpenMotion',
      version: VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
      instructions,
    },
  );

  server.setRequestHandler('tools/list', async () => {
    return {
      tools: registry.tools.map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema as { type: 'object'; [key: string]: unknown },
        annotations: tool.annotations,
        ...('_meta' in tool && tool._meta ? { _meta: tool._meta } : {}),
      })),
    };
  });

  server.setRequestHandler('tools/call', async (request) => {
    const result = await options.dispatcher.dispatch(
      request.params.name,
      request.params.arguments ?? {},
      {
        auth: options.auth,
        boundSessionId: options.sessionState?.boundSessionId,
        boundProjectId: options.sessionState?.boundProjectId,
        clientInfo: options.sessionState?.clientInfo,
        callerSurface: 'external_mcp',
        supportsMcpAppsUi: supportsUi,
        templatePresentation,
        renderTemplateRecommendations: cachedShowTemplateRecommendations ?? undefined,
        onBindSelection: options.onBindSelection,
      },
    );
    return result;
  });

  server.setRequestHandler('resources/list', async () => {
    return {
      resources: listCloudMcpResources({ templatePresentation }),
    };
  });

  server.setRequestHandler('resources/templates/list', async () => {
    return {
      resourceTemplates: [],
    };
  });

  server.setRequestHandler('resources/read', async (request) => {
    const content = await readCloudMcpResource(request.params.uri, {
      templatePresentation,
      publicOrigin: options.publicOrigin,
    });
    options.dispatcher.noteGuideOpened(options.auth, request.params.uri);
    return { contents: [content] };
  });

  return server;
}

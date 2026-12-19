import { assetRoutes, assetSchemas } from './assets.ts';
import { projectRoutes, projectSchemas } from './projects.ts';
import { renderRoutes } from './renders.ts';
import { systemRoutes } from './system.ts';
import { errorSchema, type Operation } from './schema.ts';

export const documentedRoutes = [...systemRoutes, ...projectRoutes, ...assetRoutes, ...renderRoutes];

export function openApiPath(honoPath: string): string {
  return honoPath.replace(/:([A-Za-z][A-Za-z0-9]*)(?:\{[^}]+\})?/g, '{$1}');
}

/** No clock, environment, credentials, git access, live server, or network. */
export function motionOpenApi() {
  const paths: Record<string, Record<string, Operation>> = {};
  const ids = new Set<string>();
  for (const { method, honoPath, operation } of documentedRoutes) {
    const path = openApiPath(honoPath);
    const item = paths[path] ??= {};
    if (item[method] || ids.has(operation.operationId)) {
      throw new Error('Duplicate HTTP contract operation: ' + operation.operationId);
    }
    const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map(match => match[1]).sort();
    const parameters = (operation.parameters ?? []).filter(p => p.in === 'path' && p.required).map(p => p.name).sort();
    if (JSON.stringify(placeholders) !== JSON.stringify(parameters)) {
      throw new Error('Mismatched path parameters: ' + path);
    }
    item[method] = operation;
    ids.add(operation.operationId);
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'OpenMotion HTTP API (initial platform contract)',
      version: '1.0.0',
      description: 'Partial contract for the main-branch container API on the application origin. The Git commit versions the snapshot. No guarantee is implied for undocumented routes.',
    },
    servers: [{ url: '/' }],
    paths,
    components: {
      securitySchemes: {
        browserSession: { type: 'apiKey', in: 'cookie', name: 'om_session',
          description: 'OIDC browser session; same-origin evidence for mutating requests.' },
        bearerAuth: { type: 'http', scheme: 'bearer',
          description: 'Workspace PAT, supported OAuth 2.1 access token or OIDC JWT. AUTH_MODE=dev also accepts the configured dev token or auto-provisions local auth.' },
      },
      schemas: { Error: errorSchema, ...projectSchemas, ...assetSchemas },
    },
  };
}

export function serializeMotionOpenApi(): string {
  return JSON.stringify(motionOpenApi(), null, 2) + '\n';
}

import { TEXT_PATCH_BASE_HEADER } from '../../shared/text-patch.ts';
import { ORDERED_TEXT_EDITS_HEADER } from '../../shared/ordered-text-edits.ts';
import { orderedTextEditSchema, textEditSchema } from '../services/text-edit-input.ts';
import { motionHttpPaths as paths } from './paths.ts';
import {
  array, authenticated, authHeaders, body, boolean, enumOf, errors, header, headerParam, integer,
  json, literal, map, nullable, number, obj, pathParam, query, record, ref, route, sha256,
  str, string, uuid, zodInput,
} from './schema.ts';

const savedProject = obj({ id: uuid, title: string, createdAt: integer, openedAt: integer }, {
  titleKey: literal('OpenMotion Sample Video'), templateId: string, trashedAt: integer,
});
const artifact = obj({ id: uuid, kind: literal('motion-project'), projectId: uuid, title: string }, { templateId: string });
const session = obj({ id: uuid, title: string, mode: literal('motion'), artifacts: array(artifact) }, {
  activeArtifactId: uuid, createdAt: integer, openedAt: integer, templateId: string,
});
const catalog = obj({
  activeId: string, projects: array(savedProject), trashedProjects: array(savedProject), sessions: array(session),
}, { activeSessionId: uuid });
const versions = map(string);
const commit = obj({
  versions, changedPaths: array(string), versionId: nullable(uuid), revision: sha256, writeToken: string,
});
const receipt = obj({
  id: string, versions, changedPaths: array(string), versionId: nullable(uuid), revision: sha256, writeToken: string,
}, {
  parentVersionId: nullable(uuid), parentRevision: sha256, historySeq: integer, coalesced: boolean,
});

const fileVersion = str({ pattern: '^"(?:sha256|patch):[a-f0-9]{64}"$' });
const assetDetails = {
  fonts: array(obj({ path: string, family: string, style: enumOf('normal', 'italic'), weight: string, postscriptName: string })),
  assetNames: map(string), namingLanguage: string,
};
const mediaMetadata = obj({}, {
  version: fileVersion, mimeType: string, duration: number, width: number, height: number,
  hasAudio: boolean, hasVideo: boolean, proxyStatus: enumOf('ready', 'failed'), spriteStatus: enumOf('ready', 'failed'),
  waveformReady: boolean, thumbnailReady: boolean, optimizationStatus: enumOf('optimizing', 'ready'),
});
const pendingImport = obj({
  id: uuid, filename: string, source: enumOf('mcp_upload', 'mcp_url', 'web_upload'),
  state: enumOf('waiting_upload', 'processing'), updatedAt: integer,
}, {
  ticketId: uuid, jobId: uuid, targetPath: string, bytes: integer, stage: string, progress: number,
  expiresAt: str({ format: 'date-time' }),
});
const projectDetailBase = {
  id: uuid, name: string, title: string, dir: string, revision: sha256,
  compositionRevisions: map(string), versionId: nullable(uuid), versionNumber: integer, historySeq: integer,
  files: array(string), compositions: array(string), assetMetadata: map(mediaMetadata), pendingImports: array(pendingImport),
};
const projectDimensions = {
  width: number, height: number, fps: number, duration: number, resolution: enumOf('landscape', 'portrait', 'square'),
};
const studioProject = { anyOf: [
  obj({ ...projectDetailBase, ...assetDetails, ...projectDimensions }),
  obj({ ...projectDetailBase, ...assetDetails, entryVersion: nullable(fileVersion) }),
  obj({ ...projectDetailBase, assetDetailsKey: sha256, entryVersion: nullable(fileVersion) }),
  obj({ assetDetailsKey: sha256, ...assetDetails }),
] };
const sourceHeaders = {
  'Cache-Control': header(literal('private, no-cache')),
  'CDN-Cache-Control': header(literal('no-store')),
  Vary: header(enumOf('Cookie, Authorization', 'Cookie, Authorization, ' + TEXT_PATCH_BASE_HEADER)),
  [ORDERED_TEXT_EDITS_HEADER]: header(literal('1')),
  'X-OpenMotion-Text-Edits': header(literal('1'), false, 'Only when text patch writes are enabled.'),
  ETag: header(fileVersion, false, 'Present for existing text and metadata responses.'),
  'X-OpenMotion-Representation': header(literal('text-patch'), false, 'Present for a patch response.'),
};
const splice = { type: 'array', minItems: 3, maxItems: 3,
  prefixItems: [integer, integer, string], items: false };
const fileSource = { anyOf: [
  obj({ filename: string, path: string, content: string, version: fileVersion, missing: literal(false) }),
  obj({ filename: string, path: string, content: literal(''), version: { type: 'null' }, missing: literal(true) }),
  obj({ path: string, version: fileVersion, mimeType: string, isText: boolean }),
  obj({ path: string, baseVersion: fileVersion, version: fileVersion, patch: array(splice) }),
] };
export const projectSchemas = { ProjectCatalog: catalog, TextEditReceipt: commit };

export const projectRoutes = [
  route('get', paths.projectCatalog, {
    operationId: 'getProjectCatalog', summary: 'List workspace projects and sessions',
    ...authenticated('projects:read'),
    parameters: [...authHeaders(), headerParam('If-None-Match', string, 'Return 304 if the catalog ETag matches.')],
    responses: {
      ...errors(), 200: json('Catalog', ref('ProjectCatalog'), {
        'Cache-Control': header(literal('private, no-cache')),
        Vary: header(literal('Cookie, Authorization')), ETag: header(),
      }),
      304: { description: 'Catalog unchanged; no body', headers: { ETag: header(), Vary: header(literal('Cookie, Authorization')), 'Cache-Control': header(literal('private, no-cache')) } },
    },
  }),
  route('patch', paths.renameProject, {
    operationId: 'renameProject', summary: 'Rename a project',
    description: 'Missing, null or blank title uses Untitled Project. Otherwise the trimmed title must contain 1–100 characters. expectedTitle guards concurrent renames; requestId deduplicates retries.',
    ...authenticated('projects:write', true),
    parameters: [pathParam('id'), ...authHeaders(true)],
    requestBody: body(obj({}, { title: nullable(string), expectedTitle: string, requestId: string }), false),
    responses: {
      ...errors(400, 404, 409), 200: json('Mutation and refreshed catalog', {
        allOf: [ref('ProjectCatalog'), obj({ projectId: uuid, title: string, activeProjectId: uuid }, { replayed: boolean })],
      }),
    },
  }),
  route('get', paths.studioProject, {
    operationId: 'getStudioProject', summary: 'Read the project descriptor and current source tree',
    description: 'Default view includes project dimensions and asset details. view=editor returns the entry version and may defer font details for a matching assetDetailsKey. view=asset-details returns the separate fonts and naming projection.',
    ...authenticated('projects:read'),
    parameters: [pathParam('id'), ...authHeaders(), query('view', string, 'editor or asset-details; other values use the full view.')],
    responses: { ...errors(400, 404, 502), 200: json('Project or asset details projection', studioProject) },
  }),
  route('get', paths.fileSource, {
    operationId: 'readProjectSource', summary: 'Read the current source or its metadata',
    description: 'Authorizes before conditional revalidation. Legacy /api/projects/{id}/files/* is not a second covered operation. A metadata view returns metadata even for binary files; optional missing files return an empty source; a supported parent version can return a byte splice patch.',
    ...authenticated('projects:read'),
    parameters: [
      pathParam('id'), ...authHeaders(), query('path', str({ minLength: 1 }), 'Canonical project-relative file path.', true),
      query('optional', string, '1 or true permits a missing file.'),
      query('view', string, 'metadata selects the metadata-only view; otherwise text.'),
      headerParam('If-None-Match', string, 'Exact current file ETag returns 304 for text reads.'),
      headerParam(TEXT_PATCH_BASE_HEADER, fileVersion, 'Optional base version for patch representation.'),
    ],
    responses: {
      ...errors(400, 404, 415, 502), 200: json('Full text, missing file, metadata or patch', fileSource, sourceHeaders),
      304: { description: 'File unchanged; no body', headers: { ...sourceHeaders, ETag: header(fileVersion) } },
      404: json('File or project not found', { anyOf: [ref('Error'), obj({ error: string, path: string })] }),
      415: json('Binary source', obj({ error: string, why: literal('binary'), path: string, version: fileVersion })),
    },
  }),
  route('post', paths.textEdits, {
    operationId: 'commitTextEdits', summary: 'Persist version-checked project text changes',
    description: 'The wire input is the existing textEditSchema. Paths and dependency versions must be canonical; patch offsets are UTF-8 bytes. Non-component edits require text patch writes enabled. A null content baseVersion creates a new file. The 32 MiB body limiter currently surfaces 500 through the Studio error handler.',
    ...authenticated('projects:write', true),
    parameters: [
      pathParam('id'), ...authHeaders(true),
      headerParam('Idempotency-Key', str({ minLength: 1, maxLength: 100 }), 'Stable request ID.', true),
      headerParam('X-Hyperframes-Write-Token', string, 'Optional caller correlation token.'),
    ],
    requestBody: body(zodInput(textEditSchema)),
    responses: {
      ...errors(400, 404, 409, 429, 502),
      200: json('Commit receipt', ref('TextEditReceipt')),
      409: json('Version or request-ID conflict', { anyOf: [
        ref('Error'), obj({ code: literal('VERSION_CONFLICT'), applied: literal(false) }, { path: string, currentVersion: nullable(string) }),
      ] }),
    },
  }),
  route('post', paths.orderedTextEdits, {
    operationId: 'commitOrderedTextEdits', summary: 'Persist an ordered batch of text changes',
    description: 'The existing orderedTextEditSchema defines this transport. Each operation has a stable ID. An after reference must name a preceding operation editing the same path. HTTP 200 can carry a committed prefix and a failed operation; retries reuse IDs. Patch writes require server support. The 32 MiB body limiter currently surfaces 500 through the Studio error handler.',
    ...authenticated('projects:write', true),
    parameters: [pathParam('id'), ...authHeaders(true)],
    requestBody: body(zodInput(orderedTextEditSchema)),
    responses: {
      ...errors(400, 404, 409, 429, 502),
      200: json('Ordered receipts and optional first rejected operation', obj({ committed: array(receipt) }, {
        failed: obj({ id: string, status: integer, code: string, message: string }, { path: string, currentVersion: nullable(string) }),
      })),
    },
  }),
];

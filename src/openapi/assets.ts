import { MAX_ASSET_BYTES, MAX_FONT_LICENSE_BYTES } from '../../shared/asset-limits.ts';
import { STABLE_REQUEST_ID_REGEX } from '../../shared/project-validation.ts';
import { AUDIO_KINDS } from '../../shared/audio-kind.ts';
import { motionHttpPaths as paths } from './paths.ts';
import {
  array, authenticated, authHeaders, body, boolean, enumOf, errors, header, int, integer, json, literal,
  map, nullable, number, obj, pathParam, query, record, ref, route, sha256, str, string, uuid, dateTime,
} from './schema.ts';

const modality = enumOf('image', 'video', 'audio');
const source = enumOf('upload', 'generated');
const purpose = enumOf('library_asset', 'project_asset', 'project_archive');
const audioKind = enumOf(...AUDIO_KINDS);
const byteCount = int({ minimum: 1, maximum: MAX_ASSET_BYTES });
const coercedBytes = { anyOf: [byteCount, str({ description: 'A string whose Number conversion is a safe positive integer within the byte limit.' })] };
const filename = str({ minLength: 1, maxLength: 256 });
const mimeType = str({ pattern: '^[a-zA-Z0-9][a-zA-Z0-9.+-]*/[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,100}$' });
const requestId = str({ pattern: STABLE_REQUEST_ID_REGEX.source });

const version = obj({
  id: uuid, createdAt: integer, source, filename: string, mimeType: string, bytes: integer,
  sha256, references: array(obj({ assetId: uuid, versionId: uuid })),
}, {
  name: string, width: number, height: number, duration: number, audioKind,
  prompt: string, model: string, parameters: record, parentVersionId: uuid, jobId: uuid,
  requestId: string, requestHash: string, result: record,
});
const asset = obj({
  id: uuid, name: string, modality, createdAt: integer, updatedAt: integer,
  currentVersionId: string, versions: array(ref('AssetVersion')),
}, { trashedAt: integer });

const ticketInputs = {
  ...obj({ filename, mimeType }, {
    purpose: { ...purpose, default: 'library_asset' }, sizeBytes: nullable(coercedBytes), bytes: coercedBytes,
    expectedModality: modality, expectedSha256: sha256, allowInstantCommit: boolean,
    multipart: boolean, partSize: { anyOf: [number, string] },
    targetProjectId: uuid, targetAssetId: uuid, targetPath: string, requestId,
    licenseFilename: filename, licenseBytes: { anyOf: [int({ minimum: 1, maximum: MAX_FONT_LICENSE_BYTES }), string] },
  }),
  anyOf: [
    { type: 'object', required: ['sizeBytes'], properties: { sizeBytes: coercedBytes } },
    { type: 'object', required: ['bytes'], properties: { bytes: coercedBytes, sizeBytes: { type: 'null' } } },
  ],
  dependentRequired: { licenseFilename: ['licenseBytes'], licenseBytes: ['licenseFilename'] },
};

const ticketBase = {
  ticketId: uuid, uploadId: uuid, purpose, s3StagingKey: string,
  method: literal('PUT'), expiresAt: dateTime, maxBytes: integer,
};
const signedHeaders = obj({ 'Content-Type': string, 'Content-Length': string });
const singleTicket = obj({
  ...ticketBase, uploadUrl: str({ format: 'uri' }), headers: signedHeaders, mode: literal('single'),
}, { licenseUpload: obj({ s3StagingKey: string, filename: string, uploadUrl: str({ format: 'uri' }),
  method: literal('PUT'), headers: signedHeaders, maxBytes: integer }) });
const multipartTicket = obj({
  ...ticketBase, uploadUrl: literal(''), headers: obj({ 'Content-Type': string }), mode: literal('multipart'),
  partSize: integer, totalParts: integer,
});
const instantTicket = obj({
  ...ticketBase, uploadUrl: literal(''), headers: map(string), mode: literal('single'),
  instantCommitted: literal(true), projectPath: string, sha256,
});
// Replayed tickets return worker/instant-commit payloads (or the intermediate multipart receipt).
const confirmResult = obj({}, {
  jobId: uuid, assetId: uuid, versionId: uuid, projectPath: string, sha256, sizeBytes: integer, mimeType: string,
  modality: enumOf('image', 'video', 'audio', 'font'), licenseProjectPath: string, instantCommitted: boolean,
  projectRevision: sha256, projectVersionId: uuid, projectVersionNumber: integer,
  mode: literal('multipart'), partSize: integer, totalParts: integer,
});
const confirmation = (replayed: boolean) => obj({
  ticketId: uuid, jobId: replayed ? nullable(uuid) : uuid, state: replayed ? enumOf('uploaded', 'processing', 'committed') : literal('queued'),
  replayed: literal(replayed),
}, { result: nullable(confirmResult) });

const assetPath = (path: string) => paths.assetsMount + (path === '/' ? '' : path);
const params = [pathParam('assetId'), pathParam('versionId'), ...authHeaders()];
const redirectHeaders = {
  Location: header(str({ format: 'uri' }), true, 'Presigned GET; follow to object storage for binary bytes.'),
  ETag: header(), Vary: header(literal('Origin, Cookie')),
  'Cache-Control': header(enumOf('private, max-age=60', 'no-store')),
};
const headHeaders = {
  'Content-Type': header(), 'Content-Length': header(integer),
  'Accept-Ranges': header(literal('bytes')), ETag: header(),
  'Cache-Control': header(literal('private, max-age=60')),
  'X-Content-Type-Options': header(literal('nosniff')),
};

export const assetSchemas = { Asset: asset, AssetVersion: version };

export const assetRoutes = [
  route('get', assetPath(paths.assets), {
    operationId: 'listAssets', summary: 'List workspace library assets',
    ...authenticated('assets:read'),
    parameters: [
      ...authHeaders(), query('modality', modality), query('audioKind', audioKind), query('source', source),
      query('query', str({ maxLength: 200 })), query('trash', string, 'Only true or 1 selects trashed assets.'),
      query('sort', enumOf('newest', 'oldest', 'name')),
      query('offset', int({ minimum: 0, default: 0 })), query('limit', int({ minimum: 1, maximum: 100, default: 60 })),
    ],
    responses: { ...errors(400), 200: json('Filtered asset page', obj({
      assets: array(ref('Asset')), total: integer, nextOffset: nullable(integer),
    })) },
  }),
  route('post', assetPath(paths.uploadTicket), {
    operationId: 'createUploadTicket', summary: 'Prepare direct object storage upload',
    description: 'sizeBytes takes precedence over the legacy bytes alias unless null or absent; the server applies Number conversion and checks the range. Multipart mode returns an empty uploadUrl and requires separate parts and complete-multipart requests. Instant commit can return 200 without an upload. Both license fields are required together. Invalid stable request IDs currently surface as 500.',
    ...authenticated('assets:write', true),
    parameters: authHeaders(true),
    requestBody: body(ticketInputs),
    responses: {
      ...errors(400, 404, 409, 429, 502),
      200: json('Existing CAS bytes committed immediately to the project', instantTicket),
      201: json('Single or multipart ticket issued', { anyOf: [singleTicket, multipartTicket] }),
    },
  }),
  ...([paths.confirmUpload, paths.completeUpload] as const).map((path, index) => route('post', assetPath(path), {
    operationId: index ? 'completeUploadAlias' : 'confirmUpload', summary: 'Confirm a staged upload',
    description: 'The complete path is a compatibility alias of confirm. Caller must own the ticket or be an admin/owner. An empty or non-JSON body is treated as no options. Repeating confirmation polls the existing ticket; it does not enqueue a second job.',
    ...authenticated('assets:write', true),
    parameters: [pathParam('uploadId'), ...authHeaders(true)],
    requestBody: body(obj({}, {
      name: str({ minLength: 1, maxLength: 200 }), parentVersionId: uuid, requestId, expectedSha256: sha256,
    }), false),
    responses: {
      ...errors(400, 404, 409, 410, 413, 502),
      200: json('Previously confirmed ticket', confirmation(true)),
      202: json('Upload commit queued', confirmation(false)),
    },
  })),
  route('get', assetPath(paths.asset), {
    operationId: 'getAsset', summary: 'Read asset and immutable version metadata',
    ...authenticated('assets:read'),
    parameters: [pathParam('assetId'), ...authHeaders(), query('versionId', uuid, 'When supplied, include the selected version in addition to the asset.')],
    responses: { ...errors(404), 200: json('Asset detail', obj({ asset: ref('Asset') }, { version: ref('AssetVersion') })) },
  }),
  route('get', assetPath(paths.assetFile), {
    operationId: 'getAssetFile', summary: 'Redirect to a version-specific asset file',
    description: 'Returns no bytes directly. Trashed assets remain readable. download takes precedence over frame. Video frame retry bypasses the presigned cache window and returns no-store.',
    ...authenticated('assets:read'),
    parameters: [
      ...params, query('download', string, 'Present other than 0 or false selects attachment (including an empty string).'),
      query('frame', string, 'Present other than 0 or false selects inline video frame mode unless downloading.'),
      query('retry', string, 'A positive decimal integer enables fresh signing for video frame mode.'),
    ],
    responses: { ...errors(404, 502), 302: { description: 'Presigned object URL; no body', headers: redirectHeaders } },
  }),
  route('head', assetPath(paths.assetFile), {
    operationId: 'headAssetFile', summary: 'Read asset file headers without a storage redirect',
    ...authenticated('assets:read'),
    parameters: params,
    responses: {
      ...Object.fromEntries(Object.entries(errors(404)).map(([status, response]) => [status, { description: response.description }])),
      200: { description: 'Metadata only; no body', headers: headHeaders },
    },
  }),
];

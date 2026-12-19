import { JOB_STATES } from '../contracts/jobs.ts';
import { motionHttpPaths as paths } from './paths.ts';
import {
  array, authenticated, authHeaders, body, boolean, enumOf, errors, header, int, integer, json, literal,
  nullable, number, obj, pathParam, query, record, route, str, string, uuid,
} from './schema.ts';

const format = enumOf('mp4', 'mov', 'webm', 'gif');
const state = enumOf(...JOB_STATES);
const bitrate = str({ pattern: '^\\d+(\\.\\d+)?[kKmMgG]?$' });
const encoder = {
  gifLoop: nullable(int({ minimum: 0, maximum: 65535 })),
  crf: nullable(int({ minimum: 0, maximum: 63, description: 'MP4 range is 0–51; WebM is 0–63. Ignored for MOV and GIF.' })),
  videoBitrate: nullable(bitrate),
  videoFrameFormat: nullable(enumOf('auto', 'jpg', 'png')),
  hdrMode: nullable(enumOf('auto', 'force-hdr', 'force-sdr')),
  proresProfile: nullable(enumOf('4444', 'hq', '422', 'lt', 'proxy')),
  keyframeIntervalSeconds: nullable({ type: 'number', exclusiveMinimum: 0 }),
  maxBitrate: nullable(bitrate), bufferSize: nullable(bitrate),
};
const settings = obj({ format }, {
  quality: string, fps: number, variables: record, ...encoder,
});
const renderBase = {
  id: uuid, jobId: uuid, nativeJobId: uuid, filename: string, createdAt: integer,
  status: enumOf('rendering', 'cancelling', 'complete', 'failed', 'cancelled', 'unknown'),
  state, progress: number,
};
const renderAttempt = obj({ ...renderBase, fileAvailable: boolean }, {
  requestId: string, workerActive: boolean, stage: string, durationMs: integer,
  error: string, settings: record, bytes: number, sizeBytes: number, sha256: string,
});
const newRender = obj({ ...renderBase, status: literal('rendering'), state: literal('queued'),
  stage: literal('queued'), settings });
const renderParams = [
  pathParam('jobId'), pathParam('action', enumOf('view', 'download')), ...authHeaders(),
];
const cacheHeader = enumOf('private, max-age=60', 'no-store');

export const renderRoutes = [
  route('post', paths.render, {
    operationId: 'startStudioRender', summary: 'Queue an asynchronous export of the current saved project',
    description: 'An omitted or unsupported format defaults to mp4. compositionPath takes precedence over composition when nonblank. A valid requestId retries the same job; invalid IDs are ignored. Rate control for mp4/webm accepts either crf or videoBitrate, not both. Delivery overrides are mp4-only and bufferSize requires maxBitrate. Encoder values are validated by the pinned Hyperframes encoder parser. This route returns 200, unlike /motion-api/projects/{projectId}/exports.',
    ...authenticated('exports:write', true),
    parameters: [pathParam('id'), ...authHeaders(true)],
    requestBody: body(obj({}, {
      format: { ...string, default: 'mp4', description: 'mp4, mov, webm or gif. Other values default to mp4.' },
      quality: string, fps: number, compositionPath: string, composition: string, variables: record,
      requestId: str({ pattern: '^[A-Za-z0-9_-]{1,128}$' }), telemetryOptOut: boolean,
      ...encoder,
    }), false),
    responses: {
      ...errors(400, 404, 409),
      200: json('New render or existing attempt replay', { anyOf: [
        newRender, { allOf: [renderAttempt, obj({ replayed: literal(true) })] },
      ] }),
      409: json('An export is already active', obj({ code: literal('EXPORT_BUSY'), error: string, applied: literal(false) },
        { activeJobId: uuid })),
    },
  }),
  route('get', paths.renders, {
    operationId: 'listStudioRenders', summary: 'List the latest 100 non-deleted render attempts',
    ...authenticated('projects:read'),
    parameters: [pathParam('id'), ...authHeaders()],
    responses: { ...errors(400, 404), 200: json('Render attempts', obj({ renders: array(renderAttempt) })) },
  }),
  route('get', paths.renderFile, {
    operationId: 'getStudioRenderFile', summary: 'Redirect to a completed render for viewing or downloading',
    description: 'Only view and download are recognized actions. The response has no body; follow the presigned URL for the final binary. Video frame retry on view bypasses the signing cache window.',
    ...authenticated('projects:read'),
    parameters: [
      ...renderParams, query('frame', string, 'Present other than 0 or false selects video frame mode for view.'),
      query('retry', string, 'Positive decimal integer selects fresh signing in frame mode.'),
      query('projectId', string, 'Client may append project context; this handler resolves by jobId.'),
    ],
    responses: {
      ...errors(502),
      302: { description: 'Presigned object URL', headers: {
        Location: header(str({ format: 'uri' })), ETag: header(string, false),
        'Cache-Control': header(cacheHeader), Vary: header(literal('Origin, Cookie')),
      } },
      404: { description: 'Job or completed artifact not found', content: { 'text/plain': { schema: string } } },
    },
  }),
  route('head', paths.renderFile, {
    operationId: 'headStudioRenderFile', summary: 'Read completed render file metadata without redirect',
    ...authenticated('projects:read'),
    parameters: renderParams,
    responses: {
      ...Object.fromEntries(Object.entries(errors(404)).map(([status, response]) => [status, { description: response.description }])),
      200: { description: 'Metadata only', headers: {
        'Content-Type': header(), 'Content-Length': header(integer), 'Accept-Ranges': header(literal('bytes')),
        ETag: header(string, false), 'Cache-Control': header(literal('private, max-age=60')),
        Vary: header(literal('Origin, Cookie')),
        'Content-Disposition': header(string, false, 'Present for download action only.'),
      } },
    },
  }),
];

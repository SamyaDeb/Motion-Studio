import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import https, { type RequestOptions } from 'node:https';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MAX_RENDER_MANIFEST_BYTES } from './contract.ts';

const REQUEST_IDLE_MS = 15_000;

export async function readBoundedJson(
  input: Readable,
  maxBytes = MAX_RENDER_MANIFEST_BYTES,
): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const value of input) {
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
    size += buf.byteLength;
    if (size > maxBytes) throw new Error('Render protocol JSON exceeds limit');
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value));
  if (body.byteLength > MAX_RENDER_MANIFEST_BYTES) throw new Error('Render protocol response exceeds limit');
  res.writeHead(status, {
    'Content-Type': 'application/json', 'Content-Length': body.length,
    'Cache-Control': 'no-store', 'Connection': 'close',
  });
  res.end(body);
}

export function requireExactLength(message: IncomingMessage, bytes: number): void {
  if (message.headers['transfer-encoding'] !== undefined ||
      message.headers['content-encoding'] !== undefined ||
      message.headers['content-length'] !== String(bytes)) {
    throw new Error('Render protocol content length does not match manifest');
  }
}

export async function receiveVerifiedFile(params: {
  input: Readable;
  target: string;
  bytes: number;
  sha256: string;
  signal?: AbortSignal;
}): Promise<void> {
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.byteLength;
      if (size > params.bytes) {
        callback(new Error('Render transfer exceeds declared size'));
      } else {
        hash.update(chunk);
        callback(null, chunk);
      }
    },
  });
  let created = false;
  const output = createWriteStream(params.target, { flags: 'wx', mode: 0o600 });
  output.once('open', () => { created = true; });
  try {
    await pipeline(params.input, meter, output, { signal: params.signal });
    if (size !== params.bytes || hash.digest('hex') !== params.sha256) {
      throw new Error('Render transfer size or digest mismatch');
    }
  } catch (error) {
    if (created) await rm(params.target, { force: true }).catch(() => {});
    throw error;
  }
}

export interface WireClient {
  readonly options: RequestOptions;
  readonly idleMs?: number;
}

export function responseRequest(
  client: WireClient,
  method: string,
  route: string,
  body: Buffer | Readable | undefined,
  bytes: number,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    // Routes are built by the local protocol; no redirect or arbitrary target handling.
    const req = https.request({
      ...client.options, method, path: route, agent: false, signal,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': bytes,
        Connection: 'close',
      },
    }, res => {
      res.setTimeout(client.idleMs ?? REQUEST_IDLE_MS, () => res.destroy(new Error('Render response idle timeout')));
      if (res.statusCode !== 200 && res.statusCode !== 202) {
        res.destroy();
        reject(new Error(`Render protocol request failed (${res.statusCode ?? 0})`));
      } else {
        resolve(res);
      }
    });
    req.setTimeout(client.idleMs ?? REQUEST_IDLE_MS, () => req.destroy(new Error('Render request idle timeout')));
    req.on('error', reject);
    if (Buffer.isBuffer(body) || body === undefined) {
      req.end(body);
    } else {
      void pipeline(body, req, { signal }).catch(error => req.destroy(error));
    }
  });
}

export async function jsonRequest(
  client: WireClient,
  method: string,
  route: string,
  value: unknown | undefined,
  signal: AbortSignal,
): Promise<unknown> {
  const data = value === undefined ? undefined : Buffer.from(JSON.stringify(value));
  if (data && data.byteLength > MAX_RENDER_MANIFEST_BYTES) throw new Error('Render protocol request exceeds limit');
  const response = await responseRequest(client, method, route, data, data?.length ?? 0, signal);
  return readBoundedJson(response);
}

export async function uploadFile(
  client: WireClient,
  route: string,
  file: string,
  bytes: number,
  signal: AbortSignal,
): Promise<void> {
  const response = await responseRequest(client, 'PUT', route, createReadStream(file), bytes, signal);
  await readBoundedJson(response, 1024);
}

export async function downloadFile(params: {
  client: WireClient;
  route: string;
  target: string;
  bytes: number;
  sha256: string;
  signal: AbortSignal;
}): Promise<void> {
  const response = await responseRequest(params.client, 'GET', params.route, undefined, 0, params.signal);
  try {
    requireExactLength(response, params.bytes);
    await receiveVerifiedFile({ ...params, input: response });
  } finally {
    response.destroy();
  }
}

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { StorageService } from '../../src/infra/storage.ts';

const ORIGINS = ['http://127.0.0.1:4173', 'http://preview.localhost:4173'];

/** A small S3 that answers the bucket rules with one fixed error and has its own list of allowed pages. */
async function withStorage(rules: { status: number; code: string }, allowed: string[], run: (storage: StorageService, log: string[]) => Promise<void>) {
  const log: string[] = [], objects = new Map<string, string>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://s3'), origin = req.headers.origin;
    log.push(`${req.method} ${url.search.startsWith('?cors') ? 'cors' : url.pathname === '/b' || url.pathname === '/b/' ? 'bucket' : 'object'}`);
    let body = ''; for await (const part of req) body += part;
    if (origin && allowed.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Expose-Headers', 'ETag, Content-Range');
      if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', 'PUT'); res.setHeader('Access-Control-Allow-Headers', 'content-type'); }
    }
    if (url.searchParams.has('cors')) { res.writeHead(rules.status, { 'Content-Type': 'application/xml' }).end(`<Error><Code>${rules.code}</Code><Message>no</Message></Error>`); return; }
    if (req.method === 'PUT' && !url.search.includes('lifecycle')) objects.set(url.pathname, body);
    if (req.method === 'GET') { res.writeHead(206).end((objects.get(url.pathname) ?? '').slice(0, 7)); return; }
    if (req.method === 'DELETE') objects.delete(url.pathname);
    res.writeHead(req.method === 'DELETE' ? 204 : 200).end();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const storage = new StorageService({ bucket: 'b', region: 'us-east-1', endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, accessKeyId: 'a', secretAccessKey: 'b', forcePathStyle: true, publicOrigin: ORIGINS[0] });
  try { await run(storage, log); assert.equal(objects.size, 0, 'the check leaves nothing behind'); } finally { storage.close(); server.closeAllConnections(); server.close(); }
}

describe('storage without CORS rules per bucket', () => {
  it('is accepted when a browser upload really works for every page', async () => {
    await withStorage({ status: 501, code: 'NotImplemented' }, ORIGINS, async (storage, log) => {
      await storage.ensureBucketAndCors(ORIGINS);
      assert.equal(log.filter(line => line === 'OPTIONS object').length, 2);
      assert.equal(log.filter(line => line === 'PUT object').length, 2);
    });
  });
  it('is refused when one page may not upload', async () => {
    await withStorage({ status: 501, code: 'NotImplemented' }, [ORIGINS[0]], storage =>
      assert.rejects(storage.ensureBucketAndCors(ORIGINS), /does not allow http:\/\/preview\.localhost:4173 \(permission to upload\)/));
  });
  it('does not hide any other storage error', async () => {
    for (const rules of [{ status: 403, code: 'AccessDenied' }, { status: 400, code: 'MalformedXML' }, { status: 501, code: 'SomethingElse' }]) {
      await withStorage(rules, ORIGINS, async (storage, log) => {
        await assert.rejects(storage.ensureBucketAndCors(ORIGINS), { name: rules.code });
        assert.ok(!log.includes('OPTIONS object'), rules.code);
      });
    }
  });
});

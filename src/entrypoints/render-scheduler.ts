import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import https from 'node:https';
import type { TLSSocket } from 'node:tls';
import { z } from 'zod';
import { attemptIdSchema } from '../render-execution/contract.ts';
import { createKubeClient } from '../render-execution/kubernetes.ts';
import { allocationSchema, parseSchedulerConfig, RenderJobScheduler } from '../render-execution/scheduler.ts';
import { readBoundedJson, sendJson } from '../render-execution/wire.ts';

async function main() {
  const config = parseSchedulerConfig(process.env);
  const scheduler = new RenderJobScheduler(config, createKubeClient());
  const dir = '/var/run/openmotion-render-tls';
  const expectedClient = 'render-broker.openmotion.internal';
  const loadIdentity = async () => {
    const [key, cert, ca] = await Promise.all(['tls.key', 'tls.crt', 'ca.crt'].map(file => readFile(`${dir}/${file}`)));
    const parsed = new X509Certificate(cert!);
    if (!parsed.checkHost('render-scheduler.openmotion.internal', { subject: 'never', wildcards: false }) ||
        Date.parse(parsed.validTo) <= Date.now()) throw new Error('Invalid scheduler TLS identity');
    return { key, cert, ca };
  };
  let identity = await loadIdentity();
  let accepting = true;
  const server = https.createServer({
    ...identity, minVersion: 'TLSv1.3', requestCert: true, rejectUnauthorized: true,
    maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 120_000,
  }, (req, res) => void (async () => {
    const socket = req.socket as TLSSocket;
    const peer = socket.getPeerCertificate();
    if (!accepting || !socket.authorized || !peer.raw ||
        !new X509Certificate(peer.raw).checkHost(expectedClient, { subject: 'never', wildcards: false })) {
      sendJson(res, 403, { ok: false }); return;
    }
    if (req.method === 'GET' && req.url === '/readiness') {
      sendJson(res, 200, scheduler.readiness()); return;
    }
    if (req.method === 'POST' && req.url === '/allocate') {
      const request = allocationSchema.parse(await readBoundedJson(req, 8192));
      const controller = new AbortController();
      let allocated: Awaited<ReturnType<RenderJobScheduler['allocate']>> | undefined;
      res.once('close', () => {
        if (res.writableFinished) return;
        controller.abort();
        if (allocated) void scheduler.dispose(allocated.attempt, allocated.jobUid).catch(() => {});
      });
      allocated = await scheduler.allocate(request, controller.signal);
      controller.signal.throwIfAborted();
      sendJson(res, 200, allocated); return;
    }
    if (req.method === 'POST' && req.url === '/dispose') {
      const request = z.strictObject({
        attempt: attemptIdSchema, jobUid: z.string().min(1).max(128),
      }).parse(await readBoundedJson(req, 1024));
      await scheduler.dispose(request.attempt, request.jobUid);
      sendJson(res, 200, { ok: true }); return;
    }
    sendJson(res, 404, { ok: false });
  })().catch(() => {
    if (!res.headersSent) sendJson(res, 400, { ok: false });
    else res.destroy();
  }));
  server.maxConnections = 32;
  server.setTimeout(110_000, socket => socket.destroy());
  let sweeping = false;
  const sweep = () => {
    if (sweeping) return;
    sweeping = true;
    void scheduler.sweepExpiredJobs().then(count => {
      if (count) console.warn('Render scheduler reclaimed expired Jobs:', count);
    }).catch(() => console.warn('Render scheduler cleanup check failed'))
      .finally(() => { sweeping = false; });
  };
  sweep();
  const sweepTimer = setInterval(sweep, 30_000);
  sweepTimer.unref();
  const reload = setInterval(() => {
    void loadIdentity().then(next => {
      server.setSecureContext({ ...next, minVersion: 'TLSv1.3' });
      identity = next;
      accepting = true;
    }).catch(() => {
      // Retain last valid material only until expiration; never accept an unauthenticated caller.
      accepting = Date.parse(new X509Certificate(identity.cert!).validTo) > Date.now();
    });
  }, 30_000);
  reload.unref();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(8443, '0.0.0.0', resolve);
  });
  const shutdown = () => {
    accepting = false;
    clearInterval(reload);
    clearInterval(sweepTimer);
    server.closeAllConnections();
    server.close();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

main().catch(() => {
  console.error('Render scheduler failed closed');
  process.exitCode = 1;
});

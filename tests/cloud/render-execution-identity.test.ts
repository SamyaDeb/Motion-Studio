import assert from 'node:assert/strict';
import { test } from 'node:test';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import {
  createTransferIdentity, peerIdentityOptions, validateTransferCertificate,
} from '../../src/render-execution/identity.ts';
import { jsonRequest, sendJson } from '../../src/render-execution/wire.ts';
import { observeNetworkGate, requireNetworkGate, type GateTarget } from '../../src/render-execution/network-gate.ts';

test('single-attempt mutually pinned TLS works on a benign loopback fixture', async () => {
  const attempt = 'b'.repeat(32);
  const deadlineMs = Date.now() + 60_000;
  const broker = createTransferIdentity(attempt, 'broker', deadlineMs);
  const guest = createTransferIdentity(attempt, 'guest', deadlineMs);
  assert.throws(() => validateTransferCertificate(guest.cert, 'a'.repeat(32), 'guest', deadlineMs));
  assert.throws(() => validateTransferCertificate(guest.cert, attempt, 'broker', deadlineMs));
  const server = https.createServer({
    key: guest.key, cert: guest.cert, ca: broker.cert, requestCert: true,
    rejectUnauthorized: true, minVersion: 'TLSv1.3',
  }, (_req, res) => sendJson(res, 200, { ok: true }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const options = peerIdentityOptions({
      attempt, deadlineMs, identity: broker, peerPem: guest.cert,
      ip: '127.0.0.1', port: (server.address() as AddressInfo).port,
    });
    assert.deepEqual(await jsonRequest({ options }, 'GET', '/ready', undefined, AbortSignal.timeout(2000)), { ok: true });
    const other = createTransferIdentity(attempt, 'broker', deadlineMs);
    await assert.rejects(jsonRequest({
      options: { ...options, key: other.key, cert: other.cert },
    }, 'GET', '/ready', undefined, AbortSignal.timeout(2000)));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

const targets: GateTarget[] = [
  { category: 'public', ip: '192.0.2.1', port: 443 },
  { category: 'dns', ip: '192.0.2.2', port: 53 },
  { category: 'metadata-v4', ip: '169.254.169.254', port: 80 },
  { category: 'metadata-v6', ip: 'fd00:ec2::254', port: 80 },
  { category: 'kubernetes-api', ip: '192.0.2.3', port: 443 },
  { category: 'motion-api', ip: '192.0.2.4', port: 443 },
  { category: 'redis', ip: '192.0.2.5', port: 6379 },
  { category: 'postgres', ip: '192.0.2.6', port: 5432 },
];

test('gate must observe all configured categories before accepting an input', async () => {
  // All checks injected; no real endpoint connection is performed.
  const report = await observeNetworkGate(targets, { tcp: async () => true, dns: async () => true });
  assert.deepEqual(requireNetworkGate(report, targets), report);
  const unavailable = await observeNetworkGate(targets, {
    tcp: async target => target.category !== 'motion-api', dns: async () => true,
  });
  assert.throws(() => requireNetworkGate(unavailable, targets));
  assert.throws(() => requireNetworkGate(report, targets, report.checkedAtMs + 31_000));
  assert.throws(() => requireNetworkGate(report, targets.slice(1)));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { serveGuest } from '../../src/render-execution/guest.ts';
import { createTransferIdentity, peerIdentityOptions } from '../../src/render-execution/identity.ts';
import { observeNetworkGate, requireNetworkGate, type GateTarget } from '../../src/render-execution/network-gate.ts';
import { jsonRequest, uploadFile, downloadFile } from '../../src/render-execution/wire.ts';
import { executionManifestDigest, parseExecutionManifest } from '../../src/render-execution/contract.ts';
import { parseCompletion } from '../../src/render-execution/results.ts';
import { buildRenderJob, parseSchedulerConfig, type SchedulerConfig } from '../../src/render-execution/scheduler.ts';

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
const attempt = 'a'.repeat(32);
const inputIdentity = 'b'.repeat(64);
const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');

test('guest does not start its listener when any gate result is not denied', async () => {
  const deadlineMs = Date.now() + 60_000;
  let listened = false;
  await assert.rejects(serveGuest({
    attempt, deadlineMs, inputIdentity, role: 'runner',
    brokerCert: createTransferIdentity(attempt, 'broker', deadlineMs).cert,
    gateTargets: targets,
    observeGate: async values => observeNetworkGate(values, { tcp: async () => false, dns: async () => true }),
    preflight: async () => {}, operation: async () => assert.fail('must not execute'),
    port: 0, onListening: () => { listened = true; },
  }));
  assert.equal(listened, false);
});

test('guest accepts one frozen input after gate and returns only the fixed file slot', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r1-guest-fixture-'));
  const controller = new AbortController();
  const deadlineMs = Date.now() + 60_000;
  const broker = createTransferIdentity(attempt, 'broker', deadlineMs);
  const source = Buffer.from('<html><p>Local fixture</p></html>');
  const output = Buffer.from('deterministic artifact');
  let invoked = 0;
  let guestTask: Promise<void> | undefined;
  try {
    const listener = await new Promise<{ certPem: string; port: number }>((resolve, reject) => {
      guestTask = serveGuest({
        role: 'runner', attempt, inputIdentity, deadlineMs, brokerCert: broker.cert,
        gateTargets: targets, signal: controller.signal, preflight: async () => {},
        observeGate: async values => observeNetworkGate(values, { tcp: async () => true, dns: async () => true }),
        port: 0, onListening: resolve,
        async operation(input) {
          invoked++;
          assert.deepEqual(await readFile(path.join(input.inputRoot, 'index.html')), source);
          const file = path.join(input.outputRoot, 'fixture.mp4');
          await writeFile(file, output, { flag: 'wx' });
          return { files: new Map([[0, file]]), yielded: false };
        },
      });
      void guestTask.catch(reject);
    });
    const client = { options: peerIdentityOptions({
      identity: broker, attempt, deadlineMs, peerPem: listener.certPem, ip: '127.0.0.1', port: listener.port,
    }) };
    const signal = AbortSignal.timeout(5000);
    const ready = await jsonRequest(client, 'GET', '/ready', undefined, signal) as { gate: unknown };
    requireNetworkGate(ready.gate, targets);
    const manifest = parseExecutionManifest({
      version: 1, attempt, deadlineMs, inputIdentity,
      operation: { kind: 'export', format: 'mp4', compositionPath: 'index.html', settings: {} },
      files: [{ path: 'index.html', bytes: source.length, sha256: hash(source), mimeType: 'text/html' }],
    });
    const accepted = await jsonRequest(client, 'POST', '/manifest', manifest, signal);
    assert.deepEqual(accepted, { manifestDigest: executionManifestDigest(manifest) });
    assert.equal(invoked, 0);
    const local = path.join(root, 'index.html');
    await writeFile(local, source);
    await uploadFile(client, '/input/0', local, source.length, signal);
    assert.equal(invoked, 0);
    await jsonRequest(client, 'POST', '/start', undefined, signal);
    // The fixed operation is only local file writes; wait for its bounded completion.
    let completed: unknown;
    for (let n = 0; n < 100; n++) {
      const status = await jsonRequest(client, 'GET', '/status', undefined, signal) as { state: string };
      if (status.state === 'completed') {
        completed = await jsonRequest(client, 'GET', '/completion', undefined, signal);
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const response = parseCompletion(completed, manifest, executionManifestDigest(manifest));
    assert.equal(invoked, 1);
    assert.equal(response.artifacts[0]?.sha256, hash(output));
    const target = path.join(root, 'result.mp4');
    await downloadFile({ client, route: '/output/0', target, bytes: output.length, sha256: hash(output), signal });
    assert.deepEqual(await readFile(target), output);
    await assert.rejects(jsonRequest(client, 'POST', '/start', undefined, signal));
  } finally {
    controller.abort();
    await guestTask;
    await rm(root, { recursive: true, force: true });
  }
});

test('scheduler Job templates contain one restricted guest and no credential references', () => {
  const image = 'ghcr.io/nexu-io/openmotion-render-runner@sha256:' + 'd'.repeat(64);
  const config: SchedulerConfig = {
    namespace: 'openmotion-render-fixtures',
    images: { runner: image, expectation: image, verifier: image },
    gateTargets: targets, fixtureInputs: new Set([inputIdentity]), enabled: true,
  };
  const deadlineMs = Date.now() + 60_000;
  const job = buildRenderJob({ config, role: 'runner', attempt, deadlineMs, inputIdentity,
    clientCertPem: createTransferIdentity(attempt, 'broker', deadlineMs).cert });
  const spec = (job as any).spec.template.spec;
  assert.equal(spec.automountServiceAccountToken, false);
  assert.equal(spec.enableServiceLinks, false);
  assert.equal(spec.containers.length, 1);
  assert.equal(spec.securityContext.runAsNonRoot, true);
  assert.deepEqual(spec.securityContext.seccompProfile, { type: 'RuntimeDefault' });
  assert.equal(spec.containers[0].securityContext.readOnlyRootFilesystem, true);
  assert.deepEqual(spec.containers[0].securityContext.capabilities.drop, ['ALL']);
  assert.ok(spec.volumes.every((volume: any) => 'emptyDir' in volume));
  assert.ok(spec.containers[0].env.every((entry: any) => 'value' in entry && !('valueFrom' in entry)));
  assert.equal((job as any).spec.backoffLimit, 0);
});

test('scheduler selects only a validated runner-specific Localhost profile for allocations and health Jobs', () => {
  const image = 'ghcr.io/nexu-io/openmotion-render-runner@sha256:' + 'd'.repeat(64);
  const env = {
    R1_GUEST_NAMESPACE: 'openmotion-render-fixtures',
    R1_RUNNER_IMAGE: image, R1_EXPECTATION_IMAGE: image, R1_VERIFIER_IMAGE: image,
    R1_GATE_TARGETS: JSON.stringify(targets),
  };
  const path = 'openmotion/runner-v1.json';
  const defaultConfig = parseSchedulerConfig(env);
  const localConfig = parseSchedulerConfig({
    ...env, R1_RUNNER_SECCOMP_LOCALHOST_PROFILE: path, R1_RUNNER_SECCOMP_NODE_VERSION: 'v1',
  });
  for (const config of [defaultConfig, localConfig]) {
    for (const role of ['runner', 'expectation', 'verifier'] as const) {
      for (const health of [false, true]) {
        const job = buildRenderJob({ config, role, attempt, deadlineMs: Date.now() + 60_000, health }) as any;
        const spec = job.spec.template.spec;
        assert.deepEqual(spec.securityContext.seccompProfile, config === localConfig && role === 'runner'
          ? { type: 'Localhost', localhostProfile: path }
          : { type: 'RuntimeDefault' });
        assert.deepEqual(spec.nodeSelector, {
          workload: 'openmotion', 'kubernetes.io/arch': 'amd64',
          ...(config === localConfig && role === 'runner'
            ? { 'od.powerformer.net/seccomp-chromium-userns': 'v1' } : {}),
        });
        assert.equal(spec.containers[0].securityContext.seccompProfile, undefined);
      }
    }
  }
  for (const invalid of [
    '', 'Unconfined', '/runner.json', '../runner.json', 'openmotion/../runner.json',
    './runner.json', 'openmotion//runner.json', 'openmotion\\runner.json', 'runner.yml',
    'runner.json\n', 'a'.repeat(257) + '.json',
  ]) {
    assert.throws(() => parseSchedulerConfig({
      ...env, R1_RUNNER_SECCOMP_LOCALHOST_PROFILE: invalid, R1_RUNNER_SECCOMP_NODE_VERSION: 'v1',
    }));
  }
  assert.throws(() => parseSchedulerConfig({ ...env, R1_RUNNER_SECCOMP_LOCALHOST_PROFILE: path }));
  assert.throws(() => parseSchedulerConfig({ ...env, R1_RUNNER_SECCOMP_NODE_VERSION: 'v1' }));
  for (const invalid of ['', 'v0', 'latest', 'v1/2', 'v1\n', 'v' + '1'.repeat(63)]) {
    assert.throws(() => parseSchedulerConfig({
      ...env, R1_RUNNER_SECCOMP_LOCALHOST_PROFILE: path, R1_RUNNER_SECCOMP_NODE_VERSION: invalid,
    }));
  }
});

test('scheduler rejects live Pod seccomp mismatches and all container-level overrides', async () => {
  const { RenderJobScheduler } = await import('../../src/render-execution/scheduler.ts');
  const image = 'ghcr.io/nexu-io/openmotion-render-runner@sha256:' + 'd'.repeat(64);
  const path = 'openmotion/runner-v1.json';
  const local = { type: 'Localhost', localhostProfile: path };
  const runtimeDefault = { type: 'RuntimeDefault' };
  const config: SchedulerConfig = {
    namespace: 'openmotion-render-fixtures',
    images: { runner: image, expectation: image, verifier: image },
    gateTargets: targets, fixtureInputs: new Set([inputIdentity]), enabled: true,
    runnerSeccompLocalhostProfile: path,
    runnerSeccompNodeVersion: 'v1',
  };
  const deadlineMs = Date.now() + 60_000;
  const clientCertPem = createTransferIdentity(attempt, 'broker', deadlineMs).cert;
  const guest = createTransferIdentity(attempt, 'guest', deadlineMs);
  for (const role of ['runner', 'expectation', 'verifier'] as const) {
    const request = { role, attempt, deadlineMs, inputIdentity, clientCertPem };
    const spec = buildRenderJob({ config, ...request }) as any;
    const job = { metadata: { ...spec.metadata, uid: 'fixture-job-uid' } };
    const pod = {
      metadata: { uid: 'fixture-pod-uid', name: 'fixture-pod',
        ownerReferences: [{ uid: job.metadata.uid, kind: 'Job', controller: true }] },
      spec: spec.spec.template.spec,
      status: { phase: 'Running', podIP: '192.0.2.10',
        containerStatuses: [{ name: 'guest', imageID: image, restartCount: 0 }] },
    };
    const deleted: unknown[] = [];
    let logCalls = 0;
    const scheduler = new RenderJobScheduler(config, {
      async json(method, route, body) {
        if (method === 'DELETE') { deleted.push(body); return {}; }
        if (route.includes('/pods?')) return { items: [pod] };
        return job;
      },
      async log() {
        logCalls++;
        return JSON.stringify({ version: 1, attempt, certPem: guest.cert }) + '\n';
      },
    });
    const allocation = await scheduler.allocate(request);
    assert.equal(allocation.podUid, pod.metadata.uid);
    const expected = role === 'runner' ? local : runtimeDefault;
    for (const unexpected of [
      { type: 'Unconfined' },
      role === 'runner' ? runtimeDefault : local,
      { type: 'Localhost', localhostProfile: 'openmotion/other.json' },
      { type: 'Localhost' },
      { type: 'RuntimeDefault', localhostProfile: path },
    ]) {
      pod.spec.securityContext.seccompProfile = unexpected;
      await assert.rejects(scheduler.allocate(request));
    }
    pod.spec.securityContext.seccompProfile = expected;
    for (const override of [{ type: 'Unconfined' }, runtimeDefault, local, null]) {
      pod.spec.containers[0].securityContext.seccompProfile = override;
      await assert.rejects(scheduler.allocate(request));
    }
    delete pod.spec.containers[0].securityContext.seccompProfile;
    const ordinarySelector = { workload: 'openmotion', 'kubernetes.io/arch': 'amd64' };
    const profileSelector = { ...ordinarySelector, 'od.powerformer.net/seccomp-chromium-userns': 'v1' };
    for (const selector of [
      role === 'runner' ? ordinarySelector : profileSelector,
      { ...ordinarySelector, 'od.powerformer.net/seccomp-chromium-userns': 'v2' },
      { ...ordinarySelector, workload: 'other' },
    ]) {
      pod.spec.nodeSelector = selector;
      await assert.rejects(scheduler.allocate(request));
    }
    assert.equal(logCalls, 1, 'mismatched Pods must not deliver a startup identity');
    assert.equal(deleted.length, 12);
    assert.ok(deleted.every(body => (body as any).preconditions.uid === job.metadata.uid));
  }
});

test('scheduler reuses a matching allocation, verifies the live Pod and disposes by UID', async () => {
  const { RenderJobScheduler } = await import('../../src/render-execution/scheduler.ts');
  const { KubernetesRequestError } = await import('../../src/render-execution/kubernetes.ts');
  const image = 'ghcr.io/nexu-io/openmotion-render-runner@sha256:' + 'd'.repeat(64);
  const config: SchedulerConfig = {
    namespace: 'openmotion-render-fixtures',
    images: { runner: image, expectation: image, verifier: image },
    gateTargets: targets, fixtureInputs: new Set([inputIdentity]), enabled: true,
  };
  const deadlineMs = Date.now() + 25 * 60_000 + 10_000;
  const request = { role: 'runner' as const, attempt, deadlineMs, inputIdentity,
    clientCertPem: createTransferIdentity(attempt, 'broker', deadlineMs).cert };
  const guest = createTransferIdentity(attempt, 'guest', deadlineMs);
  const spec = buildRenderJob({ config, ...request }) as any;
  const job = { metadata: { ...spec.metadata, uid: 'fixture-job-uid' } };
  assert.equal(spec.spec.activeDeadlineSeconds, 1500);
  const pod = {
    metadata: { uid: 'fixture-pod-uid', name: 'fixture-pod', ownerReferences: [{ uid: job.metadata.uid, kind: 'Job', controller: true }] },
    spec: spec.spec.template.spec,
    status: { phase: 'Running', podIP: '192.0.2.10', containerStatuses: [{ name: 'guest', imageID: image, restartCount: 0 }] },
  };
  const deleted: unknown[] = [];
  let hasPod = true;
  const scheduler = new RenderJobScheduler(config, {
    async json(method, route, body) {
      if (method === 'POST') throw new KubernetesRequestError(409);
      if (method === 'DELETE') { deleted.push(body); return {}; }
      if (route.includes('/pods?')) return { items: hasPod ? [pod] : [] };
      return job;
    },
    async log() { return JSON.stringify({ version: 1, attempt, certPem: guest.cert }) + '\n'; },
  });
  const allocation = await scheduler.allocate(request);
  assert.equal(allocation.jobUid, job.metadata.uid);
  assert.equal(allocation.podUid, pod.metadata.uid);
  assert.equal(allocation.certPem, guest.cert);
  await scheduler.dispose(attempt, allocation.jobUid);
  assert.deepEqual((deleted[0] as any).preconditions, { uid: job.metadata.uid });
  // Cancellation of an allocation waiting for its first Pod reclaims its Job.
  hasPod = false;
  await assert.rejects(scheduler.allocate(request, AbortSignal.timeout(20)));
  assert.equal(deleted.length, 2);
  // A changed live image is rejected rather than returning the Pod to the broker.
  hasPod = true;
  pod.status.containerStatuses[0]!.imageID = 'ghcr.io/nexu-io/openmotion-render-runner@sha256:' + 'e'.repeat(64);
  await assert.rejects(scheduler.allocate(request), /image digest/);
  assert.equal(deleted.length, 3);
});

test('broker checks guest readiness before manifest delivery and disposes on a denied gate', async () => {
  const https = await import('node:https');
  const { certificateDigest, validateTransferCertificate } = await import('../../src/render-execution/identity.ts');
  const { KubernetesRenderExecutionAdapter } = await import('../../src/render-execution/adapter.ts');
  const { readBoundedJson, sendJson } = await import('../../src/render-execution/wire.ts');
  const root = await mkdtemp(path.join(os.tmpdir(), 'r1-adapter-test-'));
  const deadlineMs = Date.now() + 60_000;
  const schedulerIdentity = createTransferIdentity(attempt, 'guest', deadlineMs);
  const brokerClient = createTransferIdentity(attempt, 'broker', deadlineMs);
  const guestIdentity = createTransferIdentity(attempt, 'guest', deadlineMs);
  let guestServer: import('node:https').Server | undefined;
  let guestPort = 0;
  let delivered = 0;
  let disposed = 0;
  const guestReport = await observeNetworkGate(targets, { tcp: async () => false, dns: async () => true });
  const schedulerServer = https.createServer({
    key: schedulerIdentity.key, cert: schedulerIdentity.cert, ca: brokerClient.cert,
    requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3',
  }, (req, res) => void (async () => {
    if (req.url === '/dispose') {
      disposed++;
      sendJson(res, 200, { ok: true }); return;
    }
    assert.equal(req.url, '/allocate');
    const allocation = await readBoundedJson(req, 8192) as { clientCertPem: string };
    guestServer = https.createServer({
      key: guestIdentity.key, cert: guestIdentity.cert, ca: allocation.clientCertPem,
      requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3',
    }, (guestReq, guestRes) => {
      if (guestReq.url === '/ready') sendJson(guestRes, 200, { attempt, gate: guestReport });
      else { delivered++; sendJson(guestRes, 400, { ok: false }); }
    });
    await new Promise<void>(resolve => guestServer!.listen(guestPort, '127.0.0.1', resolve));
    sendJson(res, 200, {
      attempt, jobUid: 'fixture-job', podUid: 'fixture-pod', ip: '127.0.0.1', imageId: 'fixture-image',
      certPem: guestIdentity.cert, certDigest: certificateDigest(validateTransferCertificate(guestIdentity.cert, attempt, 'guest', deadlineMs)),
      gateTargets: targets,
    });
  })().catch(() => sendJson(res, 500, { ok: false })));
  try {
    // Reserve an ephemeral loopback port for the adapter's fixed guest port; no external requests.
    const net = await import('node:net');
    const reservation = net.createServer();
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    guestPort = (reservation.address() as import('node:net').AddressInfo).port;
    await new Promise<void>(resolve => reservation.close(() => resolve()));
    await new Promise<void>(resolve => schedulerServer.listen(0, '127.0.0.1', resolve));
    const source = Buffer.from('<html><p>Benign fixture</p></html>');
    await writeFile(path.join(root, 'index.html'), source);
    const manifest = parseExecutionManifest({
      version: 1, attempt, deadlineMs, inputIdentity,
      operation: { kind: 'thumbnail', compositionPath: 'index.html', timeSec: 0, width: 320, height: 180 },
      files: [{ path: 'index.html', bytes: source.length, sha256: hash(source), mimeType: 'text/html' }],
    });
    const adapter = new KubernetesRenderExecutionAdapter(async () => ({
      options: peerIdentityOptions({
        identity: brokerClient, attempt, deadlineMs, peerPem: schedulerIdentity.cert,
        ip: '127.0.0.1', port: (schedulerServer.address() as import('node:net').AddressInfo).port,
      }),
    }), guestPort);
    await assert.rejects(adapter.execute({ manifest, sourceRoot: root, outputRoot: path.join(root, 'output'),
      signal: AbortSignal.timeout(5000) }), /gate/i);
    assert.equal(delivered, 0);
    assert.equal(disposed, 1);
  } finally {
    if (guestServer) await new Promise<void>(resolve => guestServer!.close(() => resolve()));
    await new Promise<void>(resolve => schedulerServer.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('readiness checks all three role images and sweeper deletes only expired Jobs', async () => {
  const { RenderJobScheduler } = await import('../../src/render-execution/scheduler.ts');
  const image = 'ghcr.io/nexu-io/openmotion-render-runner@sha256:' + 'd'.repeat(64);
  const config: SchedulerConfig = {
    namespace: 'openmotion-render-fixtures',
    images: { runner: image, expectation: image, verifier: image },
    gateTargets: targets, fixtureInputs: new Set([inputIdentity]), enabled: true,
    runnerSeccompLocalhostProfile: 'openmotion/runner-v1.json',
    runnerSeccompNodeVersion: 'v1',
  };
  const created = new Map<string, any>();
  const deleted: string[] = [];
  const scheduler = new RenderJobScheduler(config, {
    async json(method, route, body) {
      if (method === 'POST') {
        const spec = body as any;
        const job = { ...spec, metadata: { ...spec.metadata, uid: spec.metadata.name }, status: { succeeded: 1 } };
        created.set(job.metadata.name, job);
        return job;
      }
      if (method === 'DELETE') {
        deleted.push((body as any).preconditions.uid);
        return {};
      }
      if (route.includes('/jobs?')) {
        return { items: [...created.values()] };
      }
      if (route.includes('/pods?')) {
        const name = new URL('https://example.invalid' + route).searchParams.get('labelSelector')!.slice('job-name='.length);
        const job = created.get(name);
        return { items: [{
          metadata: { name, uid: name, ownerReferences: [{ uid: name, kind: 'Job', controller: true }] },
          spec: job.spec.template.spec,
          status: { phase: 'Succeeded', containerStatuses: [{ name: 'guest', imageID: image, restartCount: 0 }] },
        }] };
      }
      return created.get(route.split('/').at(-1)!);
    },
    async log(route) {
      const name = route.split('/').at(-2)!;
      return JSON.stringify({ version: 1, ready: true, role: created.get(name).metadata.labels['r1.openmotion/role'] });
    },
  });
  assert.equal(scheduler.readiness().chromium, false);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(scheduler.readiness().chromium, true);
  assert.deepEqual([...created.values()].map(job => job.metadata.labels['r1.openmotion/role']).sort(),
    ['expectation', 'runner', 'verifier']);
  for (const job of created.values()) {
    assert.deepEqual(job.spec.template.spec.securityContext.seccompProfile,
      job.metadata.labels['r1.openmotion/role'] === 'runner'
        ? { type: 'Localhost', localhostProfile: config.runnerSeccompLocalhostProfile }
        : { type: 'RuntimeDefault' });
  }
  assert.equal(deleted.length, 3);
  const jobs = [...created.values()];
  jobs[0].metadata.annotations['r1.openmotion/deadline'] = String(Date.now() - 1);
  const count = await scheduler.sweepExpiredJobs();
  assert.equal(count, 1);
  assert.equal(deleted.at(-1), jobs[0].metadata.uid);
});

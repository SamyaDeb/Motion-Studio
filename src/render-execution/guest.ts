import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import {
  assertExecutionDeadline, executionManifestDigest, executionOutputBudget, executionRole,
  MAX_RENDER_LOG_BYTES, parseExecutionManifest, type ExecutionManifest, type ExecutionRole,
} from './contract.ts';
import { createTransferIdentity, validateTransferCertificate } from './identity.ts';
import { observeNetworkGate, requireNetworkGate, type GateTarget, type GateReport } from './network-gate.ts';
import { type ExecutionCompletion, type RenderArtifact } from './results.ts';
import type { LocalOperationInput, LocalOperationResult } from './runner.ts';
import { readBoundedJson, receiveVerifiedFile, requireExactLength, sendJson } from './wire.ts';

export const GUEST_PORT = 8443;
type GuestState = 'ready' | 'receiving' | 'running' | 'completed' | 'failed';
export interface GuestOptions {
  role: ExecutionRole;
  attempt: string;
  deadlineMs: number;
  brokerCert: string;
  inputIdentity: string;
  gateTargets: GateTarget[];
  operation: (input: LocalOperationInput) => Promise<LocalOperationResult>;
  preflight: (signal: AbortSignal) => Promise<void>;
  // Deterministic local fixture seams; the guest entrypoint never passes overrides.
  signal?: AbortSignal;
  observeGate?: (targets: GateTarget[]) => Promise<GateReport>;
  onListening?: (identity: { certPem: string; port: number }) => void;
  port?: number;
}

async function fileDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function boundedLog(value: string): string {
  return Buffer.from(value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ''))
    .subarray(0, MAX_RENDER_LOG_BYTES).toString('utf8');
}

/** One state machine per Pod. No project input is accepted until trusted preflight and gate succeed. */
export async function serveGuest(options: GuestOptions): Promise<void> {
  assertExecutionDeadline(options.deadlineMs);
  const deadline = AbortSignal.timeout(options.deadlineMs - Date.now());
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  const broker = validateTransferCertificate(options.brokerCert, options.attempt, 'broker', options.deadlineMs);
  const identity = createTransferIdentity(options.attempt, 'guest', options.deadlineMs);
  await options.preflight(signal);
  const gate = requireNetworkGate(await (options.observeGate ?? observeNetworkGate)(options.gateTargets), options.gateTargets);
  signal.throwIfAborted();

  const root = await mkdtemp(path.join(os.tmpdir(), 'om-guest-'));
  const inputRoot = path.join(root, 'input');
  const outputRoot = path.join(root, 'output');
  const workRoot = path.join(root, 'work');
  await Promise.all([mkdir(inputRoot, { mode: 0o700 }), mkdir(outputRoot, { mode: 0o700 })]);
  let state: GuestState = 'ready';
  let manifest: ExecutionManifest | undefined;
  let digest: string | undefined;
  let nextFile = 0;
  let busy = false;
  let yielded = false;
  let line = '';
  let completion: ExecutionCompletion | undefined;
  const outputs = new Map<number, string>();
  let runTask: Promise<void> | undefined;

  const run = async (frozen: ExecutionManifest) => {
    try {
      const result = await options.operation({
        manifest: frozen, inputRoot, workRoot, outputRoot, signal,
        onLine: value => { line = boundedLog(value).slice(0, 4096); },
        shouldYield: () => yielded,
      });
      signal.throwIfAborted();
      const artifacts: RenderArtifact[] = [];
      for (const [slot, file] of result.files) {
        const info = await lstat(file);
        if (!info.isFile() || info.size <= 0 || info.size > executionOutputBudget(frozen.operation, slot)) {
          throw new Error('Guest artifact exceeds output budget');
        }
        artifacts.push({ slot, bytes: info.size, sha256: await fileDigest(file) });
        outputs.set(slot, file);
      }
      completion = {
        manifestDigest: digest!, artifacts, yielded: result.yielded,
        log: boundedLog(result.log ?? ''),
        ...(result.expectation ? { expectation: result.expectation } : {}),
        ...(result.verifications ? { verifications: result.verifications } : {}),
      };
      state = 'completed';
    } catch {
      state = 'failed';
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const peer = (req.socket as TLSSocket).getPeerCertificate();
    if (!(req.socket as TLSSocket).authorized || !peer.raw?.equals(broker.raw)) {
      sendJson(res, 403, { ok: false }); return;
    }
    signal.throwIfAborted();
    const route = req.url ?? '';
    if (req.method === 'GET' && route === '/ready' && state === 'ready') {
      sendJson(res, 200, { attempt: options.attempt, gate }); return;
    }
    if (req.method === 'GET' && route === '/status') {
      sendJson(res, 200, { state, line, ...(digest ? { manifestDigest: digest } : {}) }); return;
    }
    if (req.method === 'POST' && route === '/yield' && state === 'running' && manifest?.operation.kind === 'filmstrip') {
      yielded = true; sendJson(res, 200, { ok: true }); return;
    }
    if (req.method === 'GET' && route === '/completion' && state === 'completed' && completion) {
      sendJson(res, 200, completion); return;
    }
    const artifactMatch = /^\/output\/(\d{1,3})$/.exec(route);
    if (req.method === 'GET' && artifactMatch && state === 'completed') {
      const slot = Number(artifactMatch[1]);
      const artifact = completion?.artifacts.find(value => value.slot === slot);
      const output = outputs.get(slot);
      if (!artifact || !output) throw new Error('Unknown artifact slot');
      res.writeHead(200, { 'Content-Length': artifact.bytes, 'Content-Type': 'application/octet-stream', Connection: 'close' });
      await pipeline(createReadStream(output), res, { signal });
      return;
    }
    if (busy) throw new Error('Render guest already receiving input');
    busy = true;
    try {
      if (req.method === 'POST' && route === '/manifest' && state === 'ready') {
        // Refuse stale gate evidence before accepting even the manifest.
        requireNetworkGate(gate, options.gateTargets);
        const candidate = parseExecutionManifest(await readBoundedJson(req));
        if (candidate.attempt !== options.attempt || candidate.inputIdentity !== options.inputIdentity || candidate.deadlineMs !== options.deadlineMs ||
            executionRole(candidate.operation) !== options.role) throw new Error('Manifest does not match allocated guest');
        manifest = candidate;
        digest = executionManifestDigest(manifest);
        state = 'receiving';
        sendJson(res, 200, { manifestDigest: digest }); return;
      }
      if (req.method === 'PUT' && route === `/input/${nextFile}` && manifest && state === 'receiving') {
        const file = manifest.files[nextFile];
        if (!file) throw new Error('Unknown input slot');
        requireExactLength(req, file.bytes);
        const target = path.join(inputRoot, file.path);
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await receiveVerifiedFile({ input: req, target, bytes: file.bytes, sha256: file.sha256, signal });
        await chmod(target, 0o400);
        nextFile++;
        sendJson(res, 200, { ok: true }); return;
      }
      if (req.method === 'POST' && route === '/start' && manifest && state === 'receiving' && nextFile === manifest.files.length) {
        state = 'running';
        sendJson(res, 202, { ok: true });
        runTask = run(manifest);
        return;
      }
      throw new Error('Invalid render guest operation or state');
    } finally {
      busy = false;
    }
  };

  const server = https.createServer({
    key: identity.key, cert: identity.cert, ca: options.brokerCert,
    requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3',
    maxHeaderSize: 8192, requestTimeout: 0, headersTimeout: 5000,
  }, (req, res) => void handle(req, res).catch(() => {
    if (!res.headersSent) sendJson(res, 400, { ok: false });
    else res.destroy();
  }));
  server.maxConnections = 4;
  server.setTimeout(15_000, socket => socket.destroy());
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? GUEST_PORT, options.port === 0 ? '127.0.0.1' : '0.0.0.0', resolve);
    });
    // Public certificate record only, written before any project bytes are admitted.
    if (options.onListening) {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Guest TCP listener unavailable');
      options.onListening({ certPem: identity.cert, port: address.port });
    } else {
      process.stdout.write(JSON.stringify({ version: 1, attempt: options.attempt, certPem: identity.cert }) + '\n');
    }
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    // The Job controller supplies the independent hard deadline, even if a child stops responding.
    await runTask?.catch(() => {});
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

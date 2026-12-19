import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { isTextProjectPath } from '../../shared/project-validation.ts';
import {
  assertExecutionDeadline, executionManifestDigest, executionRole, newExecutionAttempt,
  parseExecutionManifest, type ExecutionManifest, type ExecutionOperation, type ExecutionFile,
} from './contract.ts';
import { certificateDigest, createTransferIdentity, peerIdentityOptions, validateTransferCertificate } from './identity.ts';
import { parseGateTargets, requireNetworkGate } from './network-gate.ts';
import { parseCompletion, type ExecutionCompletion } from './results.ts';
import { downloadFile, jsonRequest, uploadFile, type WireClient } from './wire.ts';

export interface ExecuteIsolatedInput {
  manifest: ExecutionManifest;
  sourceRoot: string;
  outputRoot: string;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  shouldYield?: () => Promise<boolean> | boolean;
}
export interface RenderExecutionAdapter {
  execute(input: ExecuteIsolatedInput): Promise<ExecutionCompletion>;
  readiness(): Promise<{ ffmpeg: boolean; ffprobe: boolean; chromium: boolean }>;
}

export async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function prepareExecutionManifest(params: {
  root: string;
  operation: ExecutionOperation;
  inputIdentity: string;
  deadlineMs: number;
  mimeTypes?: ReadonlyMap<string, string>;
}): Promise<ExecutionManifest> {
  assertExecutionDeadline(params.deadlineMs);
  const files: ExecutionFile[] = [];
  for (const entry of await readdir(params.root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error('Render spool contains a non-regular entry');
    const file = path.join(entry.parentPath, entry.name);
    const rel = path.relative(params.root, file).split(path.sep).join('/');
    if (params.operation.kind === 'expectation' && !isTextProjectPath(rel)) continue;
    files.push({
      path: rel, bytes: (await lstat(file)).size, sha256: await hashFile(file),
      mimeType: params.mimeTypes?.get(rel) ?? 'application/octet-stream',
    });
  }
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  if (params.operation.kind === 'verify') {
    const byPath = new Map(files.map(file => [file.path, file]));
    const ordered = params.operation.slots.map(slot => byPath.get(`artifact-${slot.slot}.${slot.format}`));
    if (ordered.some(file => !file) || ordered.length !== files.length) throw new Error('Verifier spool does not match slots');
    files.splice(0, files.length, ...(ordered as ExecutionFile[]));
  }
  return parseExecutionManifest({
    version: 1, attempt: newExecutionAttempt(), deadlineMs: params.deadlineMs,
    inputIdentity: params.inputIdentity, operation: params.operation, files,
  });
}

export function artifactFilename(slot: number, operation: ExecutionOperation): string {
  const format = operation.kind === 'export' ? operation.format : operation.kind === 'thumbnail' ? 'png' : 'jpeg';
  if (operation.kind === 'expectation' || operation.kind === 'verify') throw new Error('Operation has no output artifact');
  return `artifact-${slot}.${format}`;
}

const allocationSchema = z.strictObject({
  attempt: z.string().regex(/^[a-f0-9]{32}$/),
  jobUid: z.string().min(1).max(128),
  podUid: z.string().min(1).max(128),
  ip: z.string().refine(ip => isIP(ip) !== 0),
  imageId: z.string().min(1).max(512),
  certPem: z.string().max(4096),
  certDigest: z.string().regex(/^[a-f0-9]{64}$/),
  gateTargets: z.unknown(),
});
const statusSchema = z.strictObject({
  state: z.enum(['ready', 'receiving', 'running', 'completed', 'failed']),
  line: z.string().max(4096),
  manifestDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

async function schedulerClient(): Promise<WireClient> {
  const root = '/var/run/openmotion-render-tls';
  const [key, cert, ca] = await Promise.all(['tls.key', 'tls.crt', 'ca.crt'].map(name => readFile(`${root}/${name}`)));
  return {
    idleMs: 100_000,
    options: {
      hostname: 'openmotion-render-scheduler.openmotion.svc.cluster.local', port: 8443,
      servername: 'render-scheduler.openmotion.internal', key, cert, ca,
      rejectUnauthorized: true, minVersion: 'TLSv1.3',
    },
  };
}

/** Replaceable scheduler/transport adapter. It has no ability to execute user code locally. */
export class KubernetesRenderExecutionAdapter implements RenderExecutionAdapter {
  private readonly connect: () => Promise<WireClient>;
  private readonly guestPort: number;
  constructor(connect: () => Promise<WireClient> = schedulerClient, guestPort = 8443) {
    this.connect = connect;
    this.guestPort = guestPort;
  }

  async readiness() {
    try {
      return z.strictObject({ ffmpeg: z.boolean(), ffprobe: z.boolean(), chromium: z.boolean() }).parse(
        await jsonRequest(await this.connect(), 'GET', '/readiness', undefined, AbortSignal.timeout(5000)),
      );
    } catch {
      return { ffmpeg: false, ffprobe: false, chromium: false };
    }
  }

  async execute(input: ExecuteIsolatedInput): Promise<ExecutionCompletion> {
    const manifest = parseExecutionManifest(input.manifest);
    assertExecutionDeadline(manifest.deadlineMs);
    const deadlineSignal = AbortSignal.timeout(manifest.deadlineMs - Date.now());
    const signal = input.signal ? AbortSignal.any([input.signal, deadlineSignal]) : deadlineSignal;
    signal.throwIfAborted();
    const identity = createTransferIdentity(manifest.attempt, 'broker', manifest.deadlineMs);
    const scheduler = await this.connect();
    const allocation = allocationSchema.parse(await jsonRequest(scheduler, 'POST', '/allocate', {
      attempt: manifest.attempt, role: executionRole(manifest.operation), deadlineMs: manifest.deadlineMs,
      inputIdentity: manifest.inputIdentity, clientCertPem: identity.cert,
    }, AbortSignal.any([signal, AbortSignal.timeout(95_000)])));
    try {
      if (allocation.attempt !== manifest.attempt || allocation.certDigest !== certificateDigest(
        validateTransferCertificate(allocation.certPem, manifest.attempt, 'guest', manifest.deadlineMs),
      )) throw new Error('Allocated render instance identity mismatch');
      const client = { options: peerIdentityOptions({
        identity, peerPem: allocation.certPem, attempt: manifest.attempt,
        deadlineMs: manifest.deadlineMs, ip: allocation.ip, port: this.guestPort,
      }) };
      const ready = z.strictObject({ attempt: z.string(), gate: z.unknown() }).parse(
        await jsonRequest(client, 'GET', '/ready', undefined, signal),
      );
      if (ready.attempt !== manifest.attempt) throw new Error('Unexpected render guest identity');
      requireNetworkGate(ready.gate, parseGateTargets(allocation.gateTargets));
      const digest = executionManifestDigest(manifest);
      // This is the first request containing project metadata. The gate must pass beforehand.
      const accepted = z.strictObject({ manifestDigest: z.string() }).parse(
        await jsonRequest(client, 'POST', '/manifest', manifest, signal),
      );
      if (accepted.manifestDigest !== digest) throw new Error('Guest did not seal the expected manifest');
      for (let index = 0; index < manifest.files.length; index++) {
        const file = manifest.files[index]!;
        await uploadFile(client, `/input/${index}`, path.join(input.sourceRoot, file.path), file.bytes, signal);
      }
      await jsonRequest(client, 'POST', '/start', undefined, signal);
      let lastLine = '';
      let yieldRequested = false;
      while (!signal.aborted) {
        const status = statusSchema.parse(await jsonRequest(client, 'GET', '/status', undefined, signal));
        if (status.manifestDigest !== digest) throw new Error('Unexpected render status identity');
        if (status.line && status.line !== lastLine) {
          lastLine = status.line;
          input.onLine?.(lastLine);
        }
        if (status.state === 'failed') throw new Error('Isolated render guest failed');
        if (status.state === 'completed') {
          const completion = parseCompletion(await jsonRequest(client, 'GET', '/completion', undefined, signal), manifest, digest);
          await mkdir(input.outputRoot, { recursive: true, mode: 0o700 });
          for (const artifact of completion.artifacts) {
            await downloadFile({
              client, route: `/output/${artifact.slot}`, target: path.join(input.outputRoot, artifactFilename(artifact.slot, manifest.operation)),
              bytes: artifact.bytes, sha256: artifact.sha256, signal,
            });
          }
          return completion;
        }
        if (status.state !== 'running') throw new Error('Unexpected render execution state');
        if (!yieldRequested && manifest.operation.kind === 'filmstrip' && await input.shouldYield?.()) {
          // Guest may finish naturally between status and yield; poll again on the next iteration.
          await jsonRequest(client, 'POST', '/yield', undefined, signal).catch(() => {});
          yieldRequested = true;
        }
        await delay(500, undefined, { signal });
      }
      signal.throwIfAborted();
      throw new Error('Render execution stopped');
    } finally {
      await jsonRequest(scheduler, 'POST', '/dispose', {
        attempt: manifest.attempt, jobUid: allocation.jobUid,
      }, AbortSignal.timeout(5000)).catch(() => {});
    }
  }
}

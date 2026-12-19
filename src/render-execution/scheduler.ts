import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { attemptIdSchema, newExecutionAttempt, roleSchema, type ExecutionRole } from './contract.ts';
import { certificateDigest, validateTransferCertificate } from './identity.ts';
import { parseGateTargets, type GateTarget } from './network-gate.ts';
import { type KubeClient, KubernetesRequestError } from './kubernetes.ts';

export const allocationSchema = z.strictObject({
  attempt: attemptIdSchema,
  role: roleSchema,
  deadlineMs: z.number().int().positive(),
  inputIdentity: z.string().regex(/^[a-f0-9]{64}$/),
  clientCertPem: z.string().max(4096),
});
export type AllocationRequest = z.infer<typeof allocationSchema>;
const imageSchema = z.string().regex(/^[a-z0-9.\/-]+@sha256:[a-f0-9]{64}$/);
// A node-installed JSON profile relative to the kubelet seccomp root, never an
// absolute path, traversal, arbitrary profile type, or guest-supplied input.
const localhostProfileSchema = z.string().max(256)
  .regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/);
const runnerSeccompNodeVersionSchema = z.string().max(63).regex(/^v[1-9][0-9]*$/);
const runnerSeccompNodeLabel = 'od.powerformer.net/seccomp-chromium-userns';
const seccompProfileSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('RuntimeDefault') }),
  z.strictObject({ type: z.literal('Localhost'), localhostProfile: localhostProfileSchema }),
]);
type GuestSeccompProfile = z.infer<typeof seccompProfileSchema>;
export interface SchedulerConfig {
  namespace: string;
  images: Record<ExecutionRole, string>;
  gateTargets: GateTarget[];
  fixtureInputs: ReadonlySet<string>;
  enabled: boolean;
  runnerSeccompLocalhostProfile?: string;
  runnerSeccompNodeVersion?: string;
}

export function parseSchedulerConfig(env: NodeJS.ProcessEnv): SchedulerConfig {
  const namespace = z.string().regex(/^openmotion-render-fixtures$/).parse(env.R1_GUEST_NAMESPACE);
  const config: SchedulerConfig = {
    namespace,
    images: {
      runner: imageSchema.parse(env.R1_RUNNER_IMAGE),
      expectation: imageSchema.parse(env.R1_EXPECTATION_IMAGE),
      verifier: imageSchema.parse(env.R1_VERIFIER_IMAGE),
    },
    gateTargets: parseGateTargets(JSON.parse(env.R1_GATE_TARGETS ?? 'null')),
    fixtureInputs: new Set(z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(128).parse(JSON.parse(env.R1_FIXTURE_INPUTS ?? '[]'))),
    enabled: env.R1_ENABLE_FIXTURE_EXECUTION === 'true',
    runnerSeccompLocalhostProfile: localhostProfileSchema.optional().parse(env.R1_RUNNER_SECCOMP_LOCALHOST_PROFILE),
    runnerSeccompNodeVersion: runnerSeccompNodeVersionSchema.optional().parse(env.R1_RUNNER_SECCOMP_NODE_VERSION),
  };
  configuredRunnerSeccomp(config);
  return config;
}

function configuredRunnerSeccomp(config: SchedulerConfig): { profile: string; version: string } | undefined {
  const { runnerSeccompLocalhostProfile: profile, runnerSeccompNodeVersion: version } = config;
  if (profile === undefined && version === undefined) return undefined;
  if (profile === undefined || version === undefined) throw new Error('Runner seccomp requires a profile and node version');
  return { profile: localhostProfileSchema.parse(profile), version: runnerSeccompNodeVersionSchema.parse(version) };
}

function guestSeccompProfile(config: SchedulerConfig, role: ExecutionRole): GuestSeccompProfile {
  const configured = role === 'runner' ? configuredRunnerSeccomp(config) : undefined;
  if (configured) {
    return {
      type: 'Localhost',
      localhostProfile: configured.profile,
    };
  }
  return { type: 'RuntimeDefault' };
}

function guestNodeSelector(config: SchedulerConfig, role: ExecutionRole): Record<string, string> {
  const configured = role === 'runner' ? configuredRunnerSeccomp(config) : undefined;
  return {
    workload: 'openmotion',
    'kubernetes.io/arch': 'amd64',
    ...(configured ? { [runnerSeccompNodeLabel]: configured.version } : {}),
  };
}

const jobSchema = z.object({
  metadata: z.object({
    uid: z.string().min(1), name: z.string().min(1), annotations: z.record(z.string(), z.string()).optional(),
  }),
  status: z.object({
    succeeded: z.number().optional(), failed: z.number().optional(),
    completionTime: z.string().optional(),
    conditions: z.array(z.object({ type: z.string(), status: z.string(), lastTransitionTime: z.string().optional() })).optional(),
  }).optional(),
});
const podSchema = z.object({
  metadata: z.object({
    uid: z.string().min(1), name: z.string().min(1),
    ownerReferences: z.array(z.object({ uid: z.string(), kind: z.string(), controller: z.boolean().optional() })).optional(),
  }),
  spec: z.object({
    serviceAccountName: z.string(),
    automountServiceAccountToken: z.boolean().optional(), enableServiceLinks: z.boolean().optional(),
    hostNetwork: z.boolean().optional(), hostPID: z.boolean().optional(), hostIPC: z.boolean().optional(),
    shareProcessNamespace: z.boolean().optional(),
    initContainers: z.array(z.unknown()).optional(), ephemeralContainers: z.array(z.unknown()).optional(),
    imagePullSecrets: z.array(z.unknown()).optional(),
    nodeSelector: z.record(z.string(), z.string()),
    securityContext: z.object({
      runAsNonRoot: z.boolean(), runAsUser: z.number(), runAsGroup: z.number(), fsGroup: z.number(),
      seccompProfile: seccompProfileSchema,
    }),
    volumes: z.array(z.record(z.string(), z.unknown())),
    containers: z.array(z.object({
      name: z.string(), image: z.string(),
      command: z.array(z.string()), args: z.array(z.string()).optional(),
      env: z.array(z.object({ name: z.string(), value: z.string().optional(), valueFrom: z.unknown().optional() })),
      envFrom: z.array(z.unknown()).optional(),
      volumeMounts: z.array(z.object({ name: z.string(), mountPath: z.string(), subPath: z.string().optional() })),
      securityContext: z.object({
        privileged: z.boolean().optional(), allowPrivilegeEscalation: z.boolean(),
        readOnlyRootFilesystem: z.boolean(), capabilities: z.object({ drop: z.array(z.string()), add: z.array(z.string()).optional() }),
        seccompProfile: z.unknown().optional(),
      }),
    })),
  }),
  status: z.object({
    podIP: z.string().optional(), phase: z.string().optional(),
    containerStatuses: z.array(z.object({ name: z.string(), imageID: z.string(), restartCount: z.number().int() })).optional(),
  }).optional(),
});
type Job = z.infer<typeof jobSchema>;
type Pod = z.infer<typeof podSchema>;

function assertLiveGuestSpec(pod: Pod, role: ExecutionRole, config: SchedulerConfig): void {
  const spec = pod.spec;
  const container = spec.containers[0];
  const context = spec.securityContext;
  const expectedProfile = guestSeccompProfile(config, role);
  const actualProfile = context.seccompProfile;
  const sameProfile = actualProfile.type === expectedProfile.type &&
    (expectedProfile.type !== 'Localhost' ||
      (actualProfile.type === 'Localhost' && actualProfile.localhostProfile === expectedProfile.localhostProfile));
  const expectedSelector = guestNodeSelector(config, role);
  const sameSelector = Object.keys(spec.nodeSelector).length === Object.keys(expectedSelector).length &&
    Object.entries(expectedSelector).every(([key, value]) => spec.nodeSelector[key] === value);
  if (!container || spec.containers.length !== 1 ||
      spec.automountServiceAccountToken !== false || spec.enableServiceLinks !== false ||
      spec.hostNetwork || spec.hostPID || spec.hostIPC || spec.shareProcessNamespace ||
      spec.initContainers?.length || spec.ephemeralContainers?.length || spec.imagePullSecrets?.length ||
      context.runAsNonRoot !== true || context.runAsUser !== 1000 || context.runAsGroup !== 1000 ||
      context.fsGroup !== 1000 || !sameProfile || !sameSelector ||
      container.securityContext.seccompProfile !== undefined ||
      container.securityContext.privileged || container.securityContext.allowPrivilegeEscalation !== false ||
      container.securityContext.readOnlyRootFilesystem !== true || container.securityContext.capabilities.add?.length ||
      container.securityContext.capabilities.drop.join(',') !== 'ALL' || container.envFrom?.length ||
      container.args?.length || container.command.join(' ') !== 'tini -- node --experimental-strip-types src/entrypoints/render-guest.ts') {
    throw new Error('Render guest Pod violates isolation contract');
  }
  const expectedMounts = role === 'runner' ? new Map([['tmp', '/tmp'], ['shm', '/dev/shm']]) : new Map([['tmp', '/tmp']]);
  if (spec.volumes.length !== expectedMounts.size || container.volumeMounts.length !== expectedMounts.size ||
      spec.volumes.some(v => typeof v.name !== 'string' || !expectedMounts.has(v.name) ||
        Object.keys(v).length !== 2 || !v.emptyDir) ||
      container.volumeMounts.some(v => expectedMounts.get(v.name) !== v.mountPath || v.subPath)) {
    throw new Error('Unexpected render guest mounts');
  }
  const health = container.env.some(e => e.name === 'R1_HEALTH_PROBE' && e.value === '1');
  const allowed = new Set(health ? ['R1_ROLE', 'R1_HEALTH_PROBE'] : [
    'R1_ROLE', 'R1_ATTEMPT_ID', 'R1_DEADLINE_UNIX_MS', 'R1_CLIENT_CERT_PEM', 'R1_INPUT_IDENTITY', 'R1_GATE_TARGETS',
  ]);
  if (container.env.length !== allowed.size || new Set(container.env.map(e => e.name)).size !== allowed.size ||
      container.env.some(e => !allowed.has(e.name) || e.value === undefined || e.valueFrom !== undefined) ||
      container.env.find(e => e.name === 'R1_ROLE')?.value !== role) {
    throw new Error('Unexpected render guest environment');
  }
}

function jobName(attempt: string): string { return `om-r1-${attemptIdSchema.parse(attempt)}`; }

const budgets = {
  runner: { reqCpu: '1', cpu: '4', reqMemory: '2Gi', memory: '4Gi', disk: '6Gi', shm: '1Gi' },
  expectation: { reqCpu: '250m', cpu: '1', reqMemory: '256Mi', memory: '1Gi', disk: '512Mi', shm: '' },
  verifier: { reqCpu: '1', cpu: '2', reqMemory: '1Gi', memory: '2Gi', disk: '1Gi', shm: '' },
};

export function buildRenderJob(params: {
  config: SchedulerConfig;
  attempt: string;
  role: ExecutionRole;
  deadlineMs: number;
  clientCertPem?: string;
  inputIdentity?: string;
  health?: boolean;
}): Record<string, unknown> {
  const { config, role, deadlineMs, attempt } = params;
  const budget = budgets[role];
  const seconds = Math.min(1500, Math.max(1, Math.floor((deadlineMs - Date.now()) / 1000)));
  const name = jobName(attempt);
  const labels = { 'app.kubernetes.io/name': 'openmotion-render-guest', 'r1.openmotion/role': role, 'r1.openmotion/attempt': attempt };
  return {
    apiVersion: 'batch/v1', kind: 'Job',
    metadata: {
      name, namespace: config.namespace, labels,
      annotations: {
        'r1.openmotion/role': role,
        'r1.openmotion/deadline': String(deadlineMs),
        'r1.openmotion/input-identity': params.inputIdentity ?? '',
        'r1.openmotion/client-cert': createHash('sha256').update(params.clientCertPem ?? '').digest('hex'),
      },
    },
    spec: {
      completions: 1, parallelism: 1, backoffLimit: 0,
      activeDeadlineSeconds: seconds, ttlSecondsAfterFinished: 60,
      template: {
        metadata: { labels },
        spec: {
          serviceAccountName: `openmotion-render-${role}`,
          automountServiceAccountToken: false, enableServiceLinks: false,
          restartPolicy: 'Never', terminationGracePeriodSeconds: 10,
          nodeSelector: guestNodeSelector(config, role),
          tolerations: [{ key: 'dedicated', operator: 'Equal', value: 'openmotion', effect: 'NoSchedule' }],
          securityContext: {
            runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, runAsNonRoot: true,
            seccompProfile: guestSeccompProfile(config, role),
          },
          containers: [{
            name: 'guest', image: config.images[role], imagePullPolicy: 'IfNotPresent',
            command: ['tini', '--', 'node', '--experimental-strip-types', 'src/entrypoints/render-guest.ts'],
            env: [
              { name: 'R1_ROLE', value: role },
              ...(params.health ? [{ name: 'R1_HEALTH_PROBE', value: '1' }] : [
                { name: 'R1_ATTEMPT_ID', value: attempt },
                { name: 'R1_DEADLINE_UNIX_MS', value: String(deadlineMs) },
                { name: 'R1_CLIENT_CERT_PEM', value: params.clientCertPem },
                { name: 'R1_INPUT_IDENTITY', value: params.inputIdentity },
                { name: 'R1_GATE_TARGETS', value: JSON.stringify(config.gateTargets) },
              ]),
            ],
            securityContext: {
              allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] },
            },
            resources: {
              requests: { cpu: budget.reqCpu, memory: budget.reqMemory, 'ephemeral-storage': budget.disk },
              limits: { cpu: budget.cpu, memory: budget.memory, 'ephemeral-storage': budget.disk },
            },
            volumeMounts: [
              { name: 'tmp', mountPath: '/tmp' },
              ...(budget.shm ? [{ name: 'shm', mountPath: '/dev/shm' }] : []),
            ],
          }],
          volumes: [
            { name: 'tmp', emptyDir: { sizeLimit: budget.disk } },
            ...(budget.shm ? [{ name: 'shm', emptyDir: { medium: 'Memory', sizeLimit: budget.shm } }] : []),
          ],
        },
      },
    },
  };
}

export interface AllocatedGuest {
  attempt: string;
  jobUid: string;
  podUid: string;
  ip: string;
  imageId: string;
  certPem: string;
  certDigest: string;
  gateTargets: GateTarget[];
}

export class RenderJobScheduler {
  private health: { checkedAt: number; ok: boolean } = { checkedAt: 0, ok: false };
  private healthTask: Promise<void> | undefined;
  private readonly config: SchedulerConfig;
  private readonly kube: KubeClient;
  constructor(config: SchedulerConfig, kube: KubeClient) {
    this.config = config;
    this.kube = kube;
  }

  private get jobsRoute() { return `/apis/batch/v1/namespaces/${this.config.namespace}/jobs`; }
  private get podsRoute() { return `/api/v1/namespaces/${this.config.namespace}/pods`; }

  private async getJob(name: string): Promise<Job> {
    return jobSchema.parse(await this.kube.json('GET', `${this.jobsRoute}/${name}`));
  }

  private async onePod(job: Job, role: ExecutionRole): Promise<Pod | undefined> {
    const response = z.object({ items: z.array(podSchema).max(4) }).parse(await this.kube.json(
      'GET', `${this.podsRoute}?labelSelector=${encodeURIComponent('job-name=' + job.metadata.name)}&limit=4`,
    ));
    if (response.items.length > 1) throw new Error('Render attempt has more than one Pod');
    const pod = response.items[0];
    if (!pod) return undefined;
    if (!pod.metadata.ownerReferences?.some(ref => ref.uid === job.metadata.uid && ref.kind === 'Job' && ref.controller) ||
        pod.spec.containers.length !== 1 || pod.spec.containers[0]?.name !== 'guest' ||
        pod.spec.serviceAccountName !== `openmotion-render-${role}` ||
        pod.spec.containers[0].image !== this.config.images[role]) throw new Error('Render Pod does not match Job');
    assertLiveGuestSpec(pod, role, this.config);
    const status = pod.status?.containerStatuses?.[0];
    if (status?.restartCount) throw new Error('Render guest restarted');
    if (!status?.imageID) return undefined;
    if (!status.imageID.endsWith(this.config.images[role].split('@')[1]!)) {
      throw new Error('Render guest image digest does not match');
    }
    return pod;
  }

  private async deleteJob(attempt: string, uid: string): Promise<void> {
    try {
      await this.kube.json('DELETE', `${this.jobsRoute}/${jobName(attempt)}`, {
        apiVersion: 'v1', kind: 'DeleteOptions', propagationPolicy: 'Foreground', preconditions: { uid },
      });
    } catch (error) {
      if (!(error instanceof KubernetesRequestError) || error.status !== 404) throw error;
    }
  }

  async dispose(attempt: string, uid: string): Promise<void> {
    await this.deleteJob(attempt, uid);
  }

  async allocate(input: AllocationRequest, signal?: AbortSignal): Promise<AllocatedGuest> {
    const request = allocationSchema.parse(input);
    signal?.throwIfAborted();
    const now = Date.now();
    if (!this.config.enabled || !this.config.fixtureInputs.has(request.inputIdentity) ||
        request.deadlineMs <= now || request.deadlineMs > now + 25 * 60_000 + 30_000) {
      throw new Error('Render fixture scheduling is not authorized');
    }
    validateTransferCertificate(request.clientCertPem, request.attempt, 'broker', request.deadlineMs);
    const spec = buildRenderJob({ config: this.config, ...request });
    let job: Job;
    try {
      job = jobSchema.parse(await this.kube.json('POST', this.jobsRoute, spec));
    } catch (error) {
      if (error instanceof KubernetesRequestError && error.status !== 409) throw error;
      // A timed-out create may still have reached the API server. Re-read by the unique
      // attempt name; the following binding checks must pass before using/deleting it.
      job = await this.getJob(jobName(request.attempt));
    }
    const annotations = job.metadata.annotations;
    if (job.metadata.name !== jobName(request.attempt) ||
        annotations?.['r1.openmotion/role'] !== request.role ||
        annotations?.['r1.openmotion/deadline'] !== String(request.deadlineMs) ||
        annotations?.['r1.openmotion/input-identity'] !== request.inputIdentity ||
        annotations?.['r1.openmotion/client-cert'] !== createHash('sha256').update(request.clientCertPem).digest('hex')) {
      throw new Error('Render allocation identity mismatch');
    }
    const waitUntil = Math.min(request.deadlineMs, now + 90_000);
    let seenPod: string | undefined;
    try {
      while (Date.now() < waitUntil) {
        signal?.throwIfAborted();
        const pod = await this.onePod(job, request.role);
        if (pod) {
          if (seenPod && seenPod !== pod.metadata.uid) throw new Error('Render Pod replaced');
          seenPod = pod.metadata.uid;
          if (pod.status?.phase === 'Failed' || pod.status?.phase === 'Succeeded') throw new Error('Render guest exited before input');
          if (pod.status?.podIP && pod.status.containerStatuses?.[0]?.imageID) {
            const raw = await this.kube.log(`${this.podsRoute}/${pod.metadata.name}/log?container=guest&limitBytes=8192`).catch(() => '');
            if (raw.includes('\n')) {
              const record = z.strictObject({
                version: z.literal(1), attempt: attemptIdSchema, certPem: z.string().max(4096),
              }).parse(JSON.parse(raw.slice(0, raw.indexOf('\n'))));
              if (record.attempt !== request.attempt) throw new Error('Render guest startup identity mismatch');
              const cert = validateTransferCertificate(record.certPem, request.attempt, 'guest', request.deadlineMs);
              const after = await this.onePod(job, request.role);
              if (after?.metadata.uid !== pod.metadata.uid) throw new Error('Render Pod identity changed');
              signal?.throwIfAborted();
              return {
                attempt: request.attempt, jobUid: job.metadata.uid, podUid: pod.metadata.uid,
                ip: pod.status.podIP, imageId: pod.status.containerStatuses[0].imageID,
                certPem: record.certPem, certDigest: certificateDigest(cert), gateTargets: this.config.gateTargets,
              };
            }
          }
        }
        await delay(500, undefined, { signal });
      }
      throw new Error('Render guest allocation timed out');
    } catch (error) {
      await this.deleteJob(request.attempt, job.metadata.uid).catch(() => {});
      throw error;
    }
  }

  async sweepExpiredJobs(now = Date.now()): Promise<number> {
    const response = z.object({ items: z.array(jobSchema).max(16) }).parse(await this.kube.json(
      'GET', `${this.jobsRoute}?labelSelector=${encodeURIComponent('app.kubernetes.io/name=openmotion-render-guest')}&limit=16`,
    ));
    let removed = 0;
    for (const job of response.items) {
      const attempt = /^om-r1-([a-f0-9]{32})$/.exec(job.metadata.name)?.[1];
      if (!attempt) continue;
      const deadline = Number(job.metadata.annotations?.['r1.openmotion/deadline']);
      const terminal = job.status?.completionTime ?? job.status?.conditions?.find(c =>
        ['Complete', 'Failed'].includes(c.type) && c.status === 'True')?.lastTransitionTime;
      const terminalAt = terminal ? Date.parse(terminal) : NaN;
      if (!Number.isSafeInteger(deadline) || deadline <= now ||
          (Number.isFinite(terminalAt) && terminalAt + 60_000 <= now)) {
        await this.deleteJob(attempt, job.metadata.uid);
        removed++;
      }
    }
    return removed;
  }

  private async probe(role: ExecutionRole): Promise<boolean> {
    const attempt = newExecutionAttempt();
    const deadlineMs = Date.now() + 90_000;
    const job = jobSchema.parse(await this.kube.json('POST', this.jobsRoute, buildRenderJob({
      config: this.config, role, attempt, deadlineMs, health: true,
    })));
    try {
      while (Date.now() < deadlineMs) {
        const live = await this.getJob(job.metadata.name);
        if (live.metadata.uid !== job.metadata.uid || live.status?.failed) return false;
        if (live.status?.succeeded === 1) {
          const pod = await this.onePod(job, role);
          if (!pod) return false;
          const raw = await this.kube.log(`${this.podsRoute}/${pod.metadata.name}/log?container=guest&limitBytes=8192`);
          const record = z.strictObject({ version: z.literal(1), role: roleSchema, ready: z.literal(true) }).parse(JSON.parse(raw.trim()));
          return record.role === role;
        }
        await delay(1000);
      }
      return false;
    } finally {
      await this.deleteJob(attempt, job.metadata.uid).catch(() => {});
    }
  }

  readiness(): { ffmpeg: boolean; ffprobe: boolean; chromium: boolean } {
    if (this.config.enabled && !this.healthTask && Date.now() - this.health.checkedAt > 5 * 60_000) {
      this.healthTask = Promise.all([this.probe('runner'), this.probe('expectation'), this.probe('verifier')])
        .then(results => { this.health = { checkedAt: Date.now(), ok: results.every(Boolean) }; })
        .catch(() => { this.health = { checkedAt: Date.now(), ok: false }; })
        .finally(() => { this.healthTask = undefined; });
    }
    const ready = this.config.enabled && this.config.fixtureInputs.size > 0 && this.health.ok &&
      Date.now() - this.health.checkedAt < 10 * 60_000;
    return { ffmpeg: ready, ffprobe: ready, chromium: ready };
  }
}

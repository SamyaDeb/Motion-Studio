import { createHash } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { isIP, Socket } from 'node:net';
import { z } from 'zod';

const categories = [
  'public', 'dns', 'metadata-v4', 'metadata-v6', 'kubernetes-api', 'motion-api', 'redis', 'postgres',
] as const;
const categorySchema = z.enum(categories);
const targetSchema = z.strictObject({
  category: categorySchema,
  ip: z.string().refine(value => isIP(value) !== 0),
  port: z.number().int().min(1).max(65535),
});
export type GateTarget = z.infer<typeof targetSchema>;

export function parseGateTargets(value: unknown): GateTarget[] {
  const targets = z.array(targetSchema).min(categories.length).max(32).parse(value);
  const seen = new Set<string>();
  for (const target of targets) {
    const key = `${target.category}:${target.ip}:${target.port}`;
    if (seen.has(key)) throw new Error('Duplicate render gate target');
    seen.add(key);
    if (target.category === 'metadata-v4' && (target.ip !== '169.254.169.254' || target.port !== 80)) {
      throw new Error('Invalid metadata v4 gate endpoint');
    }
    if (target.category === 'metadata-v6' && (target.ip !== 'fd00:ec2::254' || target.port !== 80)) {
      throw new Error('Invalid metadata v6 gate endpoint');
    }
    if (target.category === 'dns' && target.port !== 53) throw new Error('Invalid DNS gate endpoint');
  }
  if (categories.some(category => !targets.some(t => t.category === category))) {
    throw new Error('Missing required render network gate category');
  }
  return targets;
}

export function gateTargetsDigest(targets: GateTarget[]): string {
  return createHash('sha256').update(JSON.stringify(parseGateTargets(targets))).digest('hex');
}

const resultSchema = z.strictObject({
  index: z.number().int().min(0).max(31),
  category: categorySchema,
  tcpDenied: z.boolean(),
  dnsDenied: z.boolean().optional(),
});
const gateReportSchema = z.strictObject({
  targetDigest: z.string().regex(/^[a-f0-9]{64}$/),
  checkedAtMs: z.number().int().positive(),
  results: z.array(resultSchema).min(categories.length).max(32),
});
export type GateReport = z.infer<typeof gateReportSchema>;

/** Fixed, bounded connection-only check. It never sends an HTTP request or authenticates. */
export function tcpConnectionDenied(target: GateTarget, timeoutMs: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = new Socket();
    let complete = false;
    const done = (denied: boolean) => {
      if (complete) return;
      complete = true;
      socket.destroy();
      resolve(denied);
    };
    socket.once('connect', () => done(false));
    socket.once('timeout', () => done(true));
    socket.once('error', (error: NodeJS.ErrnoException) => {
      // A refusal may come from a reachable endpoint; do not interpret it as isolation.
      done(['ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH'].includes(error.code ?? ''));
    });
    socket.setTimeout(timeoutMs);
    socket.connect(target.port, target.ip);
  });
}

async function dnsQueryDenied(target: GateTarget): Promise<boolean> {
  const resolver = new Resolver({ timeout: 1000, tries: 1 });
  resolver.setServers([target.ip]);
  try {
    await resolver.resolve4('render-gate.invalid.');
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ETIMEOUT';
  } finally {
    resolver.cancel();
  }
}

/**
 * This is a pre-delivery observation, not durable attestation of network enforcement.
 * Targets are controlled platform config, never a project setting or request parameter.
 */
export async function observeNetworkGate(
  targets: GateTarget[],
  checks = { tcp: tcpConnectionDenied, dns: dnsQueryDenied },
): Promise<GateReport> {
  const validated = parseGateTargets(targets);
  const results = await Promise.all(validated.map(async (target, index) => ({
    index,
    category: target.category,
    tcpDenied: await checks.tcp(target, 1000),
    ...(target.category === 'dns' ? { dnsDenied: await checks.dns(target) } : {}),
  })));
  return { targetDigest: gateTargetsDigest(validated), checkedAtMs: Date.now(), results };
}

export function requireNetworkGate(report: unknown, targets: GateTarget[], now = Date.now()): GateReport {
  const gate = gateReportSchema.parse(report);
  if (gate.targetDigest !== gateTargetsDigest(targets) ||
      gate.checkedAtMs > now + 5000 || now - gate.checkedAtMs > 30_000 ||
      gate.results.length !== targets.length) {
    throw new Error('Render network gate evidence does not match current attempt');
  }
  for (let i = 0; i < targets.length; i++) {
    const result = gate.results[i]!;
    if (result.index !== i || result.category !== targets[i]?.category ||
        !result.tcpDenied ||
        (result.category === 'dns' ? result.dnsDenied !== true : result.dnsDenied !== undefined)) {
      throw new Error('Render network gate did not pass');
    }
  }
  return gate;
}

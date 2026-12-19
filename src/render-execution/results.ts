import { z } from 'zod';
import { verifyFailureReasons, verificationCheckNames } from '../../tracking/tool-fields.ts';
import {
  expectationSchema, executionOutputBudget, MAX_FILMSTRIP_SLOTS, MAX_RENDER_LOG_BYTES,
  type ExecutionManifest, type VerificationSlot,
} from './contract.ts';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const artifactSchema = z.strictObject({
  slot: z.number().int().min(0).max(MAX_FILMSTRIP_SLOTS - 1),
  bytes: z.number().int().positive(),
  sha256: digest,
});
export type RenderArtifact = z.infer<typeof artifactSchema>;

const technicalReportSchema = z.strictObject({
  scope: z.literal('technical'),
  status: z.enum(['passed', 'failed', 'blocked']),
  file: z.string().max(512),
  sha256: digest.optional(),
  expected: expectationSchema,
  checks: z.array(z.strictObject({
    name: z.enum(verificationCheckNames),
    status: z.enum(['passed', 'failed', 'not_run']),
    details: z.string().max(2048),
    reason: z.enum(verifyFailureReasons).optional(),
  })).max(32),
  remainingChecks: z.array(z.string().max(512)).max(16),
});

const verificationSchema = z.strictObject({
  slot: z.number().int().min(0).max(MAX_FILMSTRIP_SLOTS - 1),
  sha256: digest,
  bytes: z.number().int().positive(),
  passed: z.boolean(),
  report: technicalReportSchema.optional(),
});
export type ArtifactVerification = z.infer<typeof verificationSchema>;
const completionSchema = z.strictObject({
  manifestDigest: digest,
  artifacts: z.array(artifactSchema).max(MAX_FILMSTRIP_SLOTS),
  yielded: z.boolean(),
  log: z.string().max(MAX_RENDER_LOG_BYTES),
  expectation: expectationSchema.optional(),
  verifications: z.array(verificationSchema).max(MAX_FILMSTRIP_SLOTS).optional(),
});

export type ExecutionCompletion = z.infer<typeof completionSchema>;

const REQUIRED_MP4_CHECKS = verificationCheckNames.filter(name => name !== 'decode-and-seek');

export function requireVerifiedSlot(slot: VerificationSlot, result: ArtifactVerification): void {
  if (!result.passed || result.slot !== slot.slot || result.bytes !== slot.bytes || result.sha256 !== slot.sha256) {
    throw new Error('Independent artifact verification did not pass');
  }
  if (slot.format === 'mp4') {
    const report = result.report;
    if (report?.status !== 'passed' || report.sha256 !== slot.sha256 ||
        (!slot.expected || (['width', 'height', 'fps', 'duration', 'audio'] as const).some(key => report.expected[key] !== slot.expected?.[key])) ||
        report.checks.length !== REQUIRED_MP4_CHECKS.length ||
        REQUIRED_MP4_CHECKS.some(name => report.checks.filter(c => c.name === name && c.status === 'passed').length !== 1)) {
      throw new Error('Incomplete MP4 technical verification report');
    }
  } else if (result.report) {
    throw new Error('Unexpected MP4 verification report');
  }
}

export function parseCompletion(value: unknown, manifest: ExecutionManifest, manifestDigest: string): ExecutionCompletion {
  const response = completionSchema.parse(value);
  if (response.manifestDigest !== manifestDigest || Buffer.byteLength(response.log) > MAX_RENDER_LOG_BYTES) {
    throw new Error('Render completion does not match frozen manifest');
  }
  const op = manifest.operation;
  if (op.kind === 'expectation') {
    if (!response.expectation || response.verifications || response.artifacts.length || response.yielded) {
      throw new Error('Invalid expectation completion');
    }
  } else if (op.kind === 'verify') {
    if (!response.verifications || response.verifications.length !== op.slots.length ||
        response.artifacts.length || response.expectation || response.yielded) throw new Error('Invalid verification completion');
    for (let i = 0; i < op.slots.length; i++) {
      const slot = op.slots[i]!;
      const result = response.verifications[i]!;
      if (result.slot !== slot.slot || result.sha256 !== slot.sha256 || result.bytes !== slot.bytes) {
        throw new Error('Verification report does not match artifact slot');
      }
      if (result.passed) requireVerifiedSlot(slot, result);
    }
  } else {
    if (response.expectation || response.verifications ||
        (op.kind !== 'filmstrip' && (response.yielded || response.artifacts.length !== 1))) {
      throw new Error('Invalid runner completion');
    }
    const slots = new Set<number>();
    for (const artifact of response.artifacts) {
      if (slots.has(artifact.slot) || artifact.bytes > executionOutputBudget(op, artifact.slot)) {
        throw new Error('Invalid or repeated render output slot');
      }
      slots.add(artifact.slot);
    }
  }
  return response;
}

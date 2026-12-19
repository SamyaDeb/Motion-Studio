import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { isTextProjectPath, projectPath } from '../../shared/project-validation.ts';
import type { ExportExpectation } from '../../shared/export-spec.ts';

export const RENDER_EXECUTION_VERSION = 1 as const;
export const MAX_RENDER_MANIFEST_BYTES = 1024 * 1024;
export const MAX_RENDER_INPUT_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_RENDER_TEXT_BYTES = 16 * 1024 * 1024;
export const MAX_EXPORT_OUTPUT_BYTES = 512 * 1024 * 1024;
export const MAX_THUMBNAIL_OUTPUT_BYTES = 8 * 1024 * 1024;
export const MAX_FILMSTRIP_OUTPUT_BYTES = 512 * 1024;
export const MAX_FILMSTRIP_SLOTS = 128;
export const MAX_RENDER_LOG_BYTES = 256 * 1024;

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const attemptIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
export const roleSchema = z.enum(['runner', 'expectation', 'verifier']);
export type ExecutionRole = z.infer<typeof roleSchema>;

export const exportFormatSchema = z.enum(['mp4', 'mov', 'webm', 'gif']);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

function isCanonicalInputPath(value: string): boolean {
  try {
    return Buffer.byteLength(value) <= 512 &&
      value.split('/').length <= 32 &&
      projectPath(value, true) === value;
  } catch {
    return false;
  }
}

const inputPath = z.string().min(1).max(512).refine(isCanonicalInputPath);
const manifestFileSchema = z.strictObject({
  path: inputPath,
  bytes: z.number().int().min(0).max(MAX_RENDER_INPUT_BYTES),
  sha256,
  mimeType: z.string().min(1).max(128),
});
export type ExecutionFile = z.infer<typeof manifestFileSchema>;

export const expectationSchema = z.strictObject({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().min(1).max(240),
  duration: z.number().positive(),
  audio: z.enum(['silent', 'optional', 'required']),
}) satisfies z.ZodType<ExportExpectation>;

function boundedVariables(value: unknown): boolean {
  let nodes = 0;
  const visit = (item: unknown, depth: number): boolean => {
    if (++nodes > 1024 || depth > 8) return false;
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (Array.isArray(item)) return item.every(child => visit(child, depth + 1));
    if (typeof item !== 'object') return false;
    if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false;
    return Object.entries(item).every(([key, child]) =>
      !['__proto__', 'prototype', 'constructor'].includes(key) && visit(child, depth + 1));
  };
  return visit(value, 0) && Buffer.byteLength(JSON.stringify(value)) <= 64 * 1024;
}

function validFps(value: string | number): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 1 && value <= 240;
  const [numerator, denominator = '1'] = value.split('/');
  const rate = Number(numerator) / Number(denominator);
  return Number.isFinite(rate) && rate >= 1 && rate <= 240;
}

export const executionSettingsSchema = z.strictObject({
  fps: z.union([z.number(), z.string().regex(/^\d{1,6}(?:\/\d{1,6})?$/)]).refine(validFps).optional(),
  quality: z.enum(['draft', 'looks', 'delivery', 'standard', 'high']).optional(),
  resolution: z.string().regex(/^[a-z0-9-]{2,32}$/i).optional(),
  crf: z.number().int().min(0).max(51).optional(),
  videoBitrate: z.string().regex(/^\d+(?:\.\d+)?[kKmM]?$/).max(32).optional(),
  gifLoop: z.number().int().min(0).max(65535).optional(),
  variables: z.record(z.string(), z.unknown()).refine(boundedVariables).optional(),
});
export type ExecutionSettings = z.infer<typeof executionSettingsSchema>;

const exportInputSchema = z.strictObject({
  kind: z.literal('export'),
  format: exportFormatSchema,
  compositionPath: inputPath,
  settings: executionSettingsSchema,
});
const expectationInputSchema = z.strictObject({
  kind: z.literal('expectation'),
  compositionPath: inputPath,
  settings: executionSettingsSchema,
});
const thumbnailInputSchema = z.strictObject({
  kind: z.literal('thumbnail'),
  compositionPath: inputPath,
  timeSec: z.number().min(0),
  width: z.number().int().min(32).max(1920),
  height: z.number().int().min(32).max(1080),
});
const filmstripInputSchema = z.strictObject({
  kind: z.literal('filmstrip'),
  compositionPaths: z.array(inputPath).min(1).max(MAX_FILMSTRIP_SLOTS),
});

const verificationSlotSchema = z.strictObject({
  slot: z.number().int().min(0).max(MAX_FILMSTRIP_SLOTS - 1),
  bytes: z.number().int().positive().max(MAX_EXPORT_OUTPUT_BYTES),
  sha256,
  format: z.enum(['mp4', 'mov', 'webm', 'gif', 'png', 'jpeg']),
  expected: expectationSchema.optional(),
  imageBounds: z.strictObject({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    exact: z.boolean(),
  }).optional(),
});
export type VerificationSlot = z.infer<typeof verificationSlotSchema>;
const verifierInputSchema = z.strictObject({
  kind: z.literal('verify'),
  slots: z.array(verificationSlotSchema).min(1).max(MAX_FILMSTRIP_SLOTS),
});
export type ExecutionOperation = z.infer<
  typeof exportInputSchema | typeof expectationInputSchema | typeof thumbnailInputSchema |
  typeof filmstripInputSchema | typeof verifierInputSchema
>;

const operationSchema = z.discriminatedUnion('kind', [
  exportInputSchema, expectationInputSchema, thumbnailInputSchema, filmstripInputSchema, verifierInputSchema,
]);
const executionManifestSchema = z.strictObject({
  version: z.literal(RENDER_EXECUTION_VERSION),
  attempt: attemptIdSchema,
  deadlineMs: z.number().int().positive(),
  inputIdentity: sha256,
  operation: operationSchema,
  files: z.array(manifestFileSchema).max(4096),
});
export type ExecutionManifest = z.infer<typeof executionManifestSchema>;

export function newExecutionAttempt(): string {
  return randomBytes(16).toString('hex');
}

export function executionRole(operation: ExecutionOperation): ExecutionRole {
  if (operation.kind === 'expectation') return 'expectation';
  if (operation.kind === 'verify') return 'verifier';
  return 'runner';
}

export function executionOutputBudget(operation: ExecutionOperation, slot: number): number {
  if (operation.kind === 'export' && slot === 0) return MAX_EXPORT_OUTPUT_BYTES;
  if (operation.kind === 'thumbnail' && slot === 0) return MAX_THUMBNAIL_OUTPUT_BYTES;
  if (operation.kind === 'filmstrip' && Number.isInteger(slot) && slot >= 0 && slot < operation.compositionPaths.length) {
    return MAX_FILMSTRIP_OUTPUT_BYTES;
  }
  throw new Error('Unexpected render output slot');
}

export function parseExecutionManifest(input: unknown): ExecutionManifest {
  const manifest = executionManifestSchema.parse(input);
  if (Buffer.byteLength(JSON.stringify(manifest)) > MAX_RENDER_MANIFEST_BYTES) {
    throw new Error('Render manifest exceeds byte budget');
  }
  const paths = new Set<string>();
  let total = 0;
  for (const file of manifest.files) {
    if (paths.has(file.path)) throw new Error('Duplicate render input path');
    paths.add(file.path);
    total += file.bytes;
    if (total > MAX_RENDER_INPUT_BYTES ||
        (isTextProjectPath(file.path) && file.bytes > MAX_RENDER_TEXT_BYTES)) {
      throw new Error('Render input exceeds byte budget');
    }
    if (manifest.operation.kind === 'expectation' && !isTextProjectPath(file.path)) {
      throw new Error('Expectation inputs must be text files');
    }
  }
  for (const file of manifest.files) {
    const segments = file.path.split('/');
    for (let i = 1; i < segments.length; i++) {
      if (paths.has(segments.slice(0, i).join('/'))) throw new Error('Conflicting render input paths');
    }
  }

  const op = manifest.operation;
  if (op.kind === 'verify') {
    if (manifest.files.length !== op.slots.length) throw new Error('Verifier inputs do not match slots');
    const slots = new Set<number>();
    for (let i = 0; i < op.slots.length; i++) {
      const slot = op.slots[i]!;
      const file = manifest.files[i]!;
      if (slots.has(slot.slot) || file.path !== `artifact-${slot.slot}.${slot.format}` ||
          file.bytes !== slot.bytes || file.sha256 !== slot.sha256) {
        throw new Error('Verifier input slot does not match frozen artifact');
      }
      slots.add(slot.slot);
      const image = slot.format === 'png' || slot.format === 'jpeg';
      if ((slot.format === 'mp4') !== Boolean(slot.expected) || image !== Boolean(slot.imageBounds)) {
        throw new Error('Missing or unexpected verifier expectations');
      }
    }
  } else if (op.kind === 'filmstrip') {
    if (new Set(op.compositionPaths).size !== op.compositionPaths.length ||
        op.compositionPaths.some(p => !paths.has(p))) {
      throw new Error('Filmstrip targets must be unique manifest files');
    }
  } else if (!paths.has(op.compositionPath)) {
    throw new Error('Render composition must be a manifest file');
  }
  return manifest;
}

export function executionManifestDigest(manifest: ExecutionManifest): string {
  const normalized = parseExecutionManifest(manifest);
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function assertExecutionDeadline(deadlineMs: number, nowMs = Date.now()): void {
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs <= nowMs) throw new Error('Render execution deadline elapsed');
}

export function normalizeExecutionSettings(format: ExportFormat, settings: Record<string, unknown> = {}): ExecutionSettings {
  const normalized: Record<string, unknown> = {};
  const copy = (key: string, predicate: (value: unknown) => boolean) => {
    const raw = settings[key];
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (predicate(value)) normalized[key] = value;
  };
  copy('fps', value => (typeof value === 'number' || (typeof value === 'string' && /^\d{1,6}(?:\/\d{1,6})?$/.test(value))) && validFps(value));
  copy('quality', v => typeof v === 'string' && ['draft', 'looks', 'delivery', 'standard', 'high'].includes(v));
  copy('resolution', v => typeof v === 'string' && /^[a-z0-9-]{2,32}$/i.test(v) && v.toLowerCase() !== 'auto');
  if (format !== 'mov') {
    copy('crf', v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 51);
    copy('videoBitrate', v => typeof v === 'string' && /^\d+(?:\.\d+)?[kKmM]?$/.test(v));
    if ('crf' in normalized && 'videoBitrate' in normalized) {
      delete normalized.crf;
      delete normalized.videoBitrate;
    }
  }
  if (format === 'gif') copy('gifLoop', v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 65535);
  if (settings.variables && typeof settings.variables === 'object' && !Array.isArray(settings.variables)) {
    normalized.variables = settings.variables;
  }
  return executionSettingsSchema.parse(normalized);
}

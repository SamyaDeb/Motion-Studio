import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ExportExpectation } from '../../shared/export-spec.ts';
import type { VerificationReport } from '../../scripts/verify-export.ts';
import { extractFilmstripMeta, MAX_FILMSTRIP_FRAME_HEIGHT, MAX_FILMSTRIP_FRAMES } from '../studio/engine/composition-filmstrip-sprite.ts';
import type { BakeVirtualCompositionsResult, CompositionCaptureOutcome, VirtualPreviewServerInput } from '../workers/filmstrip-renderer.ts';
import { normalizeExecutionSettings, MAX_RENDER_INPUT_BYTES, type ExportFormat, type VerificationSlot } from './contract.ts';
import { prepareExecutionManifest, type RenderExecutionAdapter } from './adapter.ts';
import { requireVerifiedSlot, type ExecutionCompletion, type ArtifactVerification } from './results.ts';

interface BrokerInput {
  adapter: RenderExecutionAdapter;
  projectDir: string;
  outputDir: string;
  inputIdentity: string;
  deadlineMs: number;
  signal?: AbortSignal;
}

export async function runIsolatedExport(input: BrokerInput & {
  compositionPath: string;
  format: ExportFormat;
  settings?: Record<string, unknown>;
  onLine?: (line: string) => void;
}): Promise<ExecutionCompletion> {
  const manifest = await prepareExecutionManifest({
    root: input.projectDir, inputIdentity: input.inputIdentity, deadlineMs: input.deadlineMs,
    operation: {
      kind: 'export', compositionPath: input.compositionPath, format: input.format,
      settings: normalizeExecutionSettings(input.format, input.settings),
    },
  });
  return input.adapter.execute({
    manifest, sourceRoot: input.projectDir, outputRoot: input.outputDir, signal: input.signal, onLine: input.onLine,
  });
}

async function verifySlots(input: BrokerInput, slots: VerificationSlot[]): Promise<ArtifactVerification[]> {
  if (!slots.length) return [];
  const manifest = await prepareExecutionManifest({
    root: input.outputDir, inputIdentity: input.inputIdentity,
    deadlineMs: Math.min(input.deadlineMs, Date.now() + 120_000),
    operation: { kind: 'verify', slots },
  });
  const completion = await input.adapter.execute({
    manifest, sourceRoot: input.outputDir, outputRoot: input.outputDir, signal: input.signal,
  });
  if (!completion.verifications) throw new Error('Independent verification result missing');
  return completion.verifications;
}

export async function verifyIsolatedExport(input: BrokerInput & {
  compositionPath: string;
  format: ExportFormat;
  settings?: Record<string, unknown>;
  expected?: ExportExpectation;
  completion: ExecutionCompletion;
}): Promise<VerificationReport | undefined> {
  let expected = input.expected;
  if (input.format === 'mp4' && !expected) {
    const expectationManifest = await prepareExecutionManifest({
      root: input.projectDir, inputIdentity: input.inputIdentity,
      deadlineMs: Math.min(input.deadlineMs, Date.now() + 120_000),
      operation: {
        kind: 'expectation', compositionPath: input.compositionPath,
        settings: normalizeExecutionSettings(input.format, input.settings),
      },
    });
    const response = await input.adapter.execute({
      manifest: expectationManifest, sourceRoot: input.projectDir, outputRoot: input.outputDir, signal: input.signal,
    });
    expected = response.expectation;
    if (!expected) throw new Error('Independent export expectation missing');
  }
  const artifact = input.completion.artifacts[0];
  if (!artifact || artifact.slot !== 0) throw new Error('Export artifact missing');
  const slot: VerificationSlot = {
    ...artifact, format: input.format, ...(input.format === 'mp4' && expected ? { expected } : {}),
  };
  const [result] = await verifySlots(input, [slot]);
  if (!result) throw new Error('Independent export verification missing');
  // Preserve the existing MP4 technical failure report so worker error semantics remain consistent.
  if (input.format === 'mp4' && result.report?.status !== 'passed' && result.report) return result.report;
  requireVerifiedSlot(slot, result);
  return result.report;
}

export async function runIsolatedThumbnail(input: BrokerInput & {
  compositionPath: string;
  timeSec: number;
  width: number;
  height: number;
}): Promise<Buffer> {
  const manifest = await prepareExecutionManifest({
    root: input.projectDir, inputIdentity: input.inputIdentity, deadlineMs: input.deadlineMs,
    operation: {
      kind: 'thumbnail', compositionPath: input.compositionPath, timeSec: input.timeSec,
      width: input.width, height: input.height,
    },
  });
  const completion = await input.adapter.execute({
    manifest, sourceRoot: input.projectDir, outputRoot: input.outputDir, signal: input.signal,
  });
  const artifact = completion.artifacts[0];
  if (!artifact || artifact.slot !== 0) throw new Error('Thumbnail artifact missing');
  const slot: VerificationSlot = {
    ...artifact, format: 'png', imageBounds: { width: input.width, height: input.height, exact: false },
  };
  const [result] = await verifySlots(input, [slot]);
  if (!result) throw new Error('Independent thumbnail verification missing');
  requireVerifiedSlot(slot, result);
  return readFile(path.join(input.outputDir, 'artifact-0.png'));
}

export async function runIsolatedFilmstrip(input: {
  adapter: RenderExecutionAdapter;
  server: VirtualPreviewServerInput;
  targetCompositions: readonly string[];
  inputIdentity: string;
  shouldYield?: () => Promise<boolean> | boolean;
  signal?: AbortSignal;
  tmpBaseDir?: string;
}): Promise<BakeVirtualCompositionsResult> {
  const root = await mkdtemp(path.join(input.tmpBaseDir ?? os.tmpdir(), 'om-filmstrip-'));
  const projectDir = path.join(root, 'project');
  const outputDir = path.join(root, 'output');
  const deadlineMs = Date.now() + 10 * 60_000;
  const broker = { ...input, projectDir, outputDir, deadlineMs };
  try {
    await Promise.all([mkdir(projectDir, { mode: 0o700 }), mkdir(outputDir, { mode: 0o700 })]);
    let bytes = 0;
    const mimeTypes = new Map<string, string>();
    for (const file of input.server.files) {
      input.signal?.throwIfAborted();
      bytes += file.sizeBytes;
      if (bytes > MAX_RENDER_INPUT_BYTES) throw new Error('Catalog input exceeds render budget');
      const asset = await input.server.resolveAsset(file.path);
      if (!asset || asset.bytes.byteLength !== file.sizeBytes) throw new Error('Catalog input is unavailable');
      const target = path.join(projectDir, file.path);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, asset.bytes, { flag: 'wx', mode: 0o600 });
      mimeTypes.set(file.path, file.mimeType);
    }
    const manifest = await prepareExecutionManifest({
      root: projectDir, inputIdentity: input.inputIdentity, deadlineMs, mimeTypes,
      operation: { kind: 'filmstrip', compositionPaths: [...input.targetCompositions] },
    });
    const completion = await input.adapter.execute({
      manifest, sourceRoot: projectDir, outputRoot: outputDir, signal: input.signal, shouldYield: input.shouldYield,
    });
    const slots: VerificationSlot[] = completion.artifacts.map(artifact => ({
      ...artifact, format: 'jpeg', imageBounds: { width: 160 * MAX_FILMSTRIP_FRAMES, height: MAX_FILMSTRIP_FRAME_HEIGHT, exact: false },
    }));
    const results = new Map<string, CompositionCaptureOutcome>();
    const verification = await verifySlots(broker, slots);
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i]!;
      const comp = input.targetCompositions[slot.slot]!;
      try {
        requireVerifiedSlot(slot, verification[i]!);
        const jpeg = await readFile(path.join(outputDir, `artifact-${slot.slot}.jpeg`));
        // This bounded marker read is pure TypeScript; actual image decoding is verifier-only.
        const meta = extractFilmstripMeta(jpeg);
        if (!meta) throw new Error('Missing filmstrip metadata');
        results.set(comp, { ok: true, sprite: { jpeg, ...meta } });
      } catch {
        results.set(comp, { ok: false, error: 'Independent filmstrip verification failed' });
      }
    }
    return { results, yielded: completion.yielded };
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

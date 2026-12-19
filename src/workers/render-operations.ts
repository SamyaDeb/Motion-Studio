import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  CANVAS_DIMENSIONS,
  checkOutputResolutionCompatibility,
  fpsToNumber,
  isAspectAgnosticResolutionAlias,
  normalizeResolutionFlag,
  parseFps,
  suggestMatchingPreset,
} from '@hyperframes/core';
import { extractStandaloneEntryFromIndex } from '@hyperframes/core/compiler';
import { validateExportExpectation, type ExportExpectation } from '../../shared/export-spec.ts';
import { runHyperframesIsolated } from '../../hyperframes.ts';
import { projectPath } from '../../shared/project-validation.ts';
import { CloudError } from '../contracts/errors.ts';

const THUMBNAIL_TIMEOUT_MS = 90_000;
const MAX_CAPTURE_WORKERS = 8;
const AUTO_CAPTURE_WORKERS_CAP = 6;
const CAPTURE_WORKER_BASE_OVERHEAD_MB = 1024;
const CAPTURE_WORKER_PER_BROWSER_MB = 1280;
const CGROUP_V2_CPU_MAX_PATH = '/sys/fs/cgroup/cpu.max';
const CGROUP_V1_CPU_QUOTA_PATH = '/sys/fs/cgroup/cpu/cpu.cfs_quota_us';
const CGROUP_V1_CPU_PERIOD_PATH = '/sys/fs/cgroup/cpu/cpu.cfs_period_us';
const CGROUP_V2_MEMORY_MAX_PATH = '/sys/fs/cgroup/memory.max';
const CGROUP_V1_MEMORY_LIMIT_PATH = '/sys/fs/cgroup/memory/memory.limit_in_bytes';
const UNLIMITED_CGROUP_MEMORY_BYTES = 1_000_000_000_000_000; // ~1 PB sentinel used by cgroup v1


export interface RenderCaptureTuning {
  workers: number;
  disableLowMemoryMode: boolean;
  disableBrowserGpu: boolean;
  cpuLimit: number;
  memoryLimitMb: number;
  source: 'env' | 'auto';
}

function readOptionalProcFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function parseCgroupCpuLimit(
  v2CpuMax: string | null,
  v1Quota: string | null,
  v1Period: string | null,
): number | null {
  if (v2CpuMax) {
    const parts = v2CpuMax.trim().split(/\s+/);
    if (parts.length >= 2 && parts[0] !== 'max') {
      const quota = Number.parseFloat(parts[0]);
      const period = Number.parseFloat(parts[1]);
      if (Number.isFinite(quota) && Number.isFinite(period) && quota > 0 && period > 0) {
        return quota / period;
      }
    }
  }
  if (v1Quota && v1Period) {
    const quota = Number.parseFloat(v1Quota.trim());
    const period = Number.parseFloat(v1Period.trim());
    if (Number.isFinite(quota) && Number.isFinite(period) && quota > 0 && period > 0) {
      return quota / period;
    }
  }
  return null;
}

export function parseCgroupMemoryLimitMb(v2MemoryMax: string | null, v1MemoryLimit: string | null): number | null {
  const parseRawBytes = (raw: string | null): number | null => {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'max') return null;
    const bytes = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(bytes) || bytes <= 0 || bytes >= UNLIMITED_CGROUP_MEMORY_BYTES) return null;
    return Math.floor(bytes / (1024 * 1024));
  };
  return parseRawBytes(v2MemoryMax) ?? parseRawBytes(v1MemoryLimit);
}

function detectContainerCpuLimit(): number {
  const hostCpus = Math.max(1, os.cpus().length || 1);
  if (process.platform !== 'linux') return hostCpus;
  const v2 = readOptionalProcFile(CGROUP_V2_CPU_MAX_PATH);
  const cgroupCpus =
    v2 !== null
      ? parseCgroupCpuLimit(v2, null, null)
      : parseCgroupCpuLimit(
          null,
          readOptionalProcFile(CGROUP_V1_CPU_QUOTA_PATH),
          readOptionalProcFile(CGROUP_V1_CPU_PERIOD_PATH),
        );
  return cgroupCpus !== null ? Math.max(0.1, Math.min(hostCpus, cgroupCpus)) : hostCpus;
}

function detectContainerMemoryLimitMb(): number {
  const hostMemMb = Math.max(512, Math.floor(os.totalmem() / (1024 * 1024)));
  if (process.platform !== 'linux') return hostMemMb;
  const v2 = readOptionalProcFile(CGROUP_V2_MEMORY_MAX_PATH);
  const cgroupMemMb = parseCgroupMemoryLimitMb(
    v2,
    v2 === null ? readOptionalProcFile(CGROUP_V1_MEMORY_LIMIT_PATH) : null,
  );
  return cgroupMemMb !== null ? Math.max(256, Math.min(hostMemMb, cgroupMemMb)) : hostMemMb;
}

function parseExplicitCaptureWorkers(value: 'auto' | number | string | undefined): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_CAPTURE_WORKERS) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed || trimmed === 'auto') return null;
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (parsed >= 1 && parsed <= MAX_CAPTURE_WORKERS) return parsed;
    }
  }
  return null;
}

/**
 * Determine safe parallel capture worker count and headless container flags for `hyperframes render`.
 * Hyperframes pins containers with `<= 8 GiB` cgroup RAM to a single worker unless `--workers` is
 * explicitly passed, leaving multi-core pods mostly idle. Sizing from both cgroup CPU and memory
 * budgets keeps `<= 2 GiB` containers at 1 worker while unlocking 2–3 workers on 4–8 GiB pods.
 */
export function resolveRenderCaptureTuning(options: {
  captureWorkers?: 'auto' | number | string;
  concurrency?: number;
  sourceEnv?: NodeJS.ProcessEnv;
  cpuLimit?: number;
  memoryLimitMb?: number;
} = {}): RenderCaptureTuning {
  const sourceEnv = options.sourceEnv ?? process.env;
  const cpuLimit = Math.max(0.1, options.cpuLimit ?? detectContainerCpuLimit());
  const memoryLimitMb = Math.max(256, options.memoryLimitMb ?? detectContainerMemoryLimitMb());
  const jobConcurrency = Math.max(1, Math.floor(options.concurrency ?? 1));

  const explicit = parseExplicitCaptureWorkers(options.captureWorkers ?? sourceEnv.RENDER_CAPTURE_WORKERS);
  let workers: number;
  let source: 'env' | 'auto';
  if (explicit !== null) {
    workers = explicit;
    source = 'env';
  } else {
    const effectiveCpu = cpuLimit / jobConcurrency;
    const effectiveMemMb = memoryLimitMb / jobConcurrency;
    const memWorkers = Math.max(
      1,
      Math.floor((effectiveMemMb - CAPTURE_WORKER_BASE_OVERHEAD_MB) / CAPTURE_WORKER_PER_BROWSER_MB),
    );
    const cpuWorkers = Math.max(
      1,
      Math.min(
        AUTO_CAPTURE_WORKERS_CAP,
        effectiveCpu >= 4 ? Math.floor(effectiveCpu) - 1 : Math.floor(effectiveCpu),
      ),
    );
    workers = Math.max(1, Math.min(MAX_CAPTURE_WORKERS, Math.min(cpuWorkers, memWorkers)));
    source = 'auto';
  }

  // Only operator-controlled container env may opt into hardware Chrome GPU probing.
  const hardwareBrowserGpu = sourceEnv.PRODUCER_BROWSER_GPU_MODE?.trim().toLowerCase() === 'hardware';

  return {
    workers,
    disableLowMemoryMode: workers > 1,
    disableBrowserGpu: !hardwareBrowserGpu,
    cpuLimit,
    memoryLimitMb,
    source,
  };
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

const ALLOWED_RENDER_QUALITIES: ReadonlySet<string> = new Set(['draft', 'looks', 'delivery', 'standard', 'high']);
const SAFE_FPS_STRING = /^\d{1,6}(?:\/\d{1,6})?$/;
const SAFE_RESOLUTION_PRESET = /^[a-z0-9-]{2,32}$/i;
const SAFE_BITRATE_STRING = /^\d+(?:\.\d+)?[kKmM]?$/;

export function extractValidFpsSetting(settings?: Record<string, unknown>): string | undefined {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return undefined;
  if (typeof settings.fps === 'number' && Number.isFinite(settings.fps) && settings.fps >= 1 && settings.fps <= 240) {
    return String(settings.fps);
  }
  if (typeof settings.fps === 'string' && SAFE_FPS_STRING.test(settings.fps.trim())) {
    return settings.fps.trim();
  }
  return undefined;
}

/**
 * Build validated CLI arguments for `hyperframes@0.9.7 render`, forwarding only safe
 * allowlisted `payload.settings` (`fps`, `quality`, `resolution`, `crf`, `videoBitrate`,
 * `gifLoop`, `variables`) plus optional worker/runtime capture tuning flags.
 *
 * Intentionally omits `--json`: in `hyperframes@0.9.7`, `--json` implies `quiet` and
 * suppresses all incremental `@hf-progress` and progress-bar stdout updates.
 */
export function buildRenderExportArgs(params: {
  compositionPath: string;
  outputFilePath: string;
  format: 'mp4' | 'mov' | 'webm' | 'gif';
  settings?: Record<string, unknown>;
  workers?: number;
  disableLowMemoryMode?: boolean;
  disableBrowserGpu?: boolean;
}): string[] {
  const args: string[] = [
    'render',
    '.',
    ...(params.compositionPath !== 'index.html' ? ['--composition', params.compositionPath] : []),
    '--output',
    params.outputFilePath,
    '--format',
    params.format,
  ];

  const settings = params.settings;
  if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
    const explicitFps = extractValidFpsSetting(settings);
    if (explicitFps) {
      args.push('--fps', explicitFps);
    }

    if (typeof settings.quality === 'string' && ALLOWED_RENDER_QUALITIES.has(settings.quality.trim())) {
      args.push('--quality', settings.quality.trim());
    }

    if (
      typeof settings.resolution === 'string' &&
      settings.resolution.trim().toLowerCase() !== 'auto' &&
      SAFE_RESOLUTION_PRESET.test(settings.resolution.trim())
    ) {
      args.push('--resolution', settings.resolution.trim());
    }

    const hasCrf =
      params.format !== 'mov' &&
      typeof settings.crf === 'number' &&
      Number.isInteger(settings.crf) &&
      settings.crf >= 0 &&
      settings.crf <= 51;
    const hasBitrate =
      params.format !== 'mov' &&
      typeof settings.videoBitrate === 'string' &&
      SAFE_BITRATE_STRING.test(settings.videoBitrate.trim());

    // --crf and --video-bitrate are mutually exclusive in hyperframes@0.9.7.
    if (hasCrf && !hasBitrate) {
      args.push('--crf', String(settings.crf));
    } else if (hasBitrate && !hasCrf) {
      args.push('--video-bitrate', (settings.videoBitrate as string).trim());
    }

    if (
      params.format === 'gif' &&
      typeof settings.gifLoop === 'number' &&
      Number.isInteger(settings.gifLoop) &&
      settings.gifLoop >= 0 &&
      settings.gifLoop <= 65_535
    ) {
      args.push('--gif-loop', String(settings.gifLoop));
    }

    if (settings.variables && typeof settings.variables === 'object' && !Array.isArray(settings.variables)) {
      args.push('--variables', JSON.stringify(settings.variables));
    }
  }

  if (
    typeof params.workers === 'number' &&
    Number.isInteger(params.workers) &&
    params.workers >= 1 &&
    params.workers <= MAX_CAPTURE_WORKERS
  ) {
    args.push('--workers', String(params.workers));
  }
  if (params.disableLowMemoryMode === true) {
    args.push('--no-low-memory-mode');
  }
  if (params.disableBrowserGpu === true) {
    args.push('--no-browser-gpu');
  }

  return args;
}

/**
 * Apply explicit CLI render overrides (`--fps`, `--resolution`) from `payload.settings` onto the
 * HTML-derived `ExportExpectation` so post-render verification matches the actual rendered output.
 */
export function applyRenderSettingsToExpectation(
  base: ExportExpectation,
  settings?: Record<string, unknown>,
): ExportExpectation {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return base;
  }

  let { width, height, fps } = base;

  const rawFps = extractValidFpsSetting(settings);
  if (rawFps) {
    const parsedFps = parseFps(rawFps);
    if (parsedFps.ok) {
      fps = fpsToNumber(parsedFps.value);
    }
  }

  const rawResolution =
    typeof settings.resolution === 'string' &&
    settings.resolution.trim().toLowerCase() !== 'auto' &&
    SAFE_RESOLUTION_PRESET.test(settings.resolution.trim())
      ? settings.resolution.trim()
      : undefined;
  if (rawResolution) {
    let preset = normalizeResolutionFlag(rawResolution);
    if (preset && isAspectAgnosticResolutionAlias(rawResolution)) {
      const adapted = suggestMatchingPreset(width, height, preset);
      if (adapted) preset = adapted;
    }
    if (preset) {
      const compat = checkOutputResolutionCompatibility({
        compositionWidth: width,
        compositionHeight: height,
        outputResolution: preset,
      });
      if (compat.ok) {
        const target = CANVAS_DIMENSIONS[preset];
        const scale = Math.max(target.width / width, target.height / height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
    }
  }

  return validateExportExpectation({
    ...base,
    width,
    height,
    fps,
  });
}

/**
 * Build valid `hyperframes@0.9.7 snapshot` CLI arguments for capturing a single composition
 * thumbnail PNG at `timeSec` (never passing unsupported `--format png` or `--start/--end`).
 */
export function buildThumbnailSnapshotArgs(params: {
  framesDir: string;
  timeSec: number;
  compositionId?: string | null;
}): string[] {
  const safeTime = Number.isFinite(params.timeSec) && params.timeSec >= 0 ? params.timeSec : 0;
  const sample = params.compositionId
    ? ['--composition', params.compositionId, '--frames', '1']
    : ['--at', String(safeTime)];
  return ['snapshot', '.', '--output', params.framesDir, ...sample, '--no-end', '--json'];
}

/** Render a subscene on its own clock inside the disposable snapshot directory. */
async function prepareThumbnailEntry(projectDir: string, compositionPath: string): Promise<string | null> {
  const normalized = projectPath(compositionPath);
  if (normalized === 'index.html') return null;
  const indexPath = path.join(projectDir, 'index.html');
  const [index, scene] = await Promise.all([
    readFile(indexPath, 'utf8'), readFile(path.join(projectDir, normalized), 'utf8'),
  ]);
  const shell = extractStandaloneEntryFromIndex(index, normalized, scene);
  if (shell) {
    await writeFile(indexPath, shell);
    return null;
  }
  // Nested scenes may only have a mount inside another composition.
  const id = /\bdata-composition-id\s*=\s*["']([^"']+)["']/i.exec(scene)?.[1]?.trim();
  if (!id) throw new Error(`No composition found for thumbnail: ${normalized}`);
  return id;
}

export async function verifyContainerHeader(filePath: string, format: string): Promise<void> {
  const info = await stat(filePath);
  if (!info.isFile() || info.size <= 16) {
    throw new CloudError('STORAGE_ERROR', 'Render output file is missing or empty', { status: 500 });
  }
  if (format === 'mp4' || format === 'mov') {
    const fh = await open(filePath, 'r');
    try {
      const header = Buffer.alloc(12);
      await fh.read(header, 0, 12, 0);
      if (header.subarray(4, 8).toString('ascii') !== 'ftyp') {
        throw new CloudError('STORAGE_ERROR', 'Render subprocess did not produce a valid MP4/MOV container', {
          status: 500,
        });
      }
    } finally {
      await fh.close();
    }
  }
}

export async function defaultRenderCompositionThumbnail(params: {
  runtimeRoot: string;
  projectDir: string;
  compositionPath: string;
  outputPngPath: string;
  timeSec: number;
  width: number;
  height: number;
  env: Record<string, string>;
  signal?: AbortSignal;
}): Promise<void> {
  // Use hyperframes@0.9.7 built-in `snapshot` subcommand in stripped env so Chromium executes
  // strictly inside the allowlisted env without leaking worker secrets.
  const framesDir = path.join(path.dirname(params.outputPngPath), 'frames');
  await mkdir(framesDir, { recursive: true, mode: 0o700 });
  const compositionId = await prepareThumbnailEntry(params.projectDir, params.compositionPath);
  const args = buildThumbnailSnapshotArgs({
    framesDir,
    timeSec: params.timeSec,
    compositionId,
  });

  const result = await runHyperframesIsolated(params.runtimeRoot, params.projectDir, args, {
    env: params.env,
    timeoutMs: THUMBNAIL_TIMEOUT_MS,
    signal: params.signal,
  });
  if (result.code !== 0) {
    throw new Error(`Composition thumbnail snapshot failed: ${(result.stderr || result.stdout).slice(-1000)}`);
  }

  const allPngs = (await readdir(framesDir))
    .filter((name) => name.toLowerCase().endsWith('.png') && !name.includes('contact'))
    .sort();
  const targetPng = allPngs.find((name) => name.startsWith('at-')) ?? allPngs[0];
  if (!targetPng) {
    throw new Error('Composition thumbnail snapshot produced no PNG frames');
  }

  const rawFrame = await readFile(path.join(framesDir, targetPng));
  const resized = await sharp(rawFrame)
    .resize({
      width: params.width,
      height: params.height,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .png()
    .toBuffer();
  await writeFile(params.outputPngPath, resized, { mode: 0o600 });
}

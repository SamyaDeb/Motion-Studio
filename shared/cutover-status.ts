export const CUTOVER_PHASES = ['normal', 'announced', 'migrating', 'completed'] as const;
export type CutoverPhase = (typeof CUTOVER_PHASES)[number];

export type AppGeneration = 'openmotion' | 'opengame-cloud';

export interface CutoverStatusPayload {
  phase: CutoverPhase;
  generation: AppGeneration;
  scheduledStartAt: string | null;
  estimatedDurationMinutes: number;
  message: string | null;
  targetUrl: string | null;
  reloadJitterMaxSec: number;
}

export const CUTOVER_STATUS_PATH = '/api/cutover-status';
export const CUTOVER_GENERATION_HEADER = 'X-App-Generation';
export const CUTOVER_PHASE_HEADER = 'X-Cutover-Phase';
export const MAINTENANCE_MIGRATION_CODE = 'MAINTENANCE_MIGRATION';

export function parseCutoverPhase(raw: unknown): CutoverPhase {
  if (typeof raw !== 'string') return 'normal';
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'normal' ||
    normalized === 'announced' ||
    normalized === 'migrating' ||
    normalized === 'completed'
  ) {
    return normalized;
  }
  return 'normal';
}

export function normalizeCutoverStatusPayload(raw: unknown): CutoverStatusPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const phase = parseCutoverPhase(record.phase);
  const generation: AppGeneration =
    record.generation === 'opengame-cloud' ? 'opengame-cloud' : 'openmotion';
  const scheduledStartAt =
    typeof record.scheduledStartAt === 'string' && record.scheduledStartAt.trim().length > 0
      ? record.scheduledStartAt.trim()
      : null;
  const durationNum =
    typeof record.estimatedDurationMinutes === 'number' && Number.isFinite(record.estimatedDurationMinutes)
      ? Math.max(1, Math.min(240, Math.round(record.estimatedDurationMinutes)))
      : 15;
  const message =
    typeof record.message === 'string' && record.message.trim().length > 0
      ? record.message.trim()
      : null;
  const targetUrl =
    typeof record.targetUrl === 'string' && record.targetUrl.trim().length > 0
      ? record.targetUrl.trim()
      : null;
  const jitterNum =
    typeof record.reloadJitterMaxSec === 'number' && Number.isFinite(record.reloadJitterMaxSec)
      ? Math.max(0, Math.min(60, Math.round(record.reloadJitterMaxSec)))
      : 10;

  return {
    phase,
    generation,
    scheduledStartAt,
    estimatedDurationMinutes: durationNum,
    message,
    targetUrl,
    reloadJitterMaxSec: jitterNum,
  };
}

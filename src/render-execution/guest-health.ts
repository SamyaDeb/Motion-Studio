import { roleSchema } from './contract.ts';

export type GuestHealthStage = 'env-check' | 'chromium-sandbox' | 'oopif' |
  'ffmpeg' | 'ffprobe' | 'expectation-import' | 'health-probe';

// Only fixed classifications may cross the platform logging boundary.
const errorNames = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError',
  'AbortError', 'TimeoutError', 'ZodError']);
const errorCodes = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'ENOMEM', 'ETIMEDOUT']);

function classify(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown';
  const code = (error as NodeJS.ErrnoException).code;
  if (typeof code === 'string' && errorCodes.has(code)) return code;
  return errorNames.has(error.name) ? error.name : 'Error';
}

export class GuestHealthFailure extends Error {
  readonly stage: GuestHealthStage;
  readonly errorClass: string;

  constructor(stage: GuestHealthStage, error: unknown) {
    const errorClass = classify(error);
    super('Render guest health check failed');
    this.stage = stage;
    this.errorClass = errorClass;
  }
}

export function guestHealthFailure(stage: GuestHealthStage, error: unknown): GuestHealthFailure {
  return error instanceof GuestHealthFailure ? error : new GuestHealthFailure(stage, error);
}

export async function runGuestHealthStage<T>(stage: GuestHealthStage, check: () => T | Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    throw guestHealthFailure(stage, error);
  }
}

export function guestHealthFailureRecord(error: unknown, role: unknown) {
  const parsedRole = roleSchema.safeParse(role);
  const failure = guestHealthFailure('health-probe', error);
  return {
    version: 1,
    role: parsedRole.success ? parsedRole.data : 'unknown',
    ready: false,
    stage: failure.stage,
    errorClass: failure.errorClass,
  } as const;
}

/** Emit the same bounded, fixed-field record to the log and Kubernetes termination message. */
export async function reportGuestHealthFailure(
  error: unknown,
  role: unknown,
  log: (record: string) => void,
  writeTermination: (record: string) => Promise<void>,
): Promise<void> {
  const record = JSON.stringify(guestHealthFailureRecord(error, role));
  log(record);
  // A missing/unwritable termination-log mount must never turn a failure into readiness.
  try { await writeTermination(record + '\n'); } catch { /* the safe log record remains */ }
}

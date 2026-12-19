import { randomUUID } from 'node:crypto';
import {
  closeSync, fchmodSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';

function assertNotSymlink(target: string): void {
  try {
    if (lstatSync(target).isSymbolicLink()) throw new Error('Symlinked telemetry path');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Keep all local telemetry state files behind the same directory and symlink guard. */
export function readTelemetryStateFile(file: string): string {
  assertNotSymlink(path.dirname(file));
  assertNotSymlink(file);
  return readFileSync(file, 'utf8');
}

export function writeTelemetryStateFile(file: string, state: unknown): void {
  const dir = path.dirname(file);
  assertNotSymlink(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNotSymlink(dir);
  assertNotSymlink(file);
  const temporary = file + '.' + randomUUID() + '.tmp';
  let created = false;
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    created = true;
    try {
      writeFileSync(fd, JSON.stringify(state, null, 2) + '\n', 'utf8');
      try { fchmodSync(fd, 0o600); } catch { /* Non-POSIX filesystems. */ }
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
  } finally {
    if (created) {
      try { rmSync(temporary, { force: true }); } catch { /* Best-effort cleanup. */ }
    }
  }
}

export function removeTelemetryStateFile(file: string): void {
  assertNotSymlink(path.dirname(file));
  assertNotSymlink(file);
  rmSync(file, { force: true });
}

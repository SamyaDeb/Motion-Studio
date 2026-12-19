import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertExecutionDeadline,
  executionManifestDigest,
  executionOutputBudget,
  executionRole,
  MAX_EXPORT_OUTPUT_BYTES,
  MAX_RENDER_INPUT_BYTES,
  newExecutionAttempt,
  parseExecutionManifest,
} from '../../src/render-execution/contract.ts';

const digest = 'a'.repeat(64);
function fixture() {
  return {
    version: 1,
    attempt: newExecutionAttempt(),
    deadlineMs: 1_800_000_000_000,
    inputIdentity: digest,
    operation: {
      kind: 'export',
      format: 'mp4',
      compositionPath: 'index.html',
      settings: { fps: '24', crf: 21, variables: { caption: 'Hello' } },
    },
    files: [{ path: 'index.html', bytes: 32, sha256: digest, mimeType: 'text/html' }],
  };
}

test('execution manifest has a stable digest and a fixed role and output budget', () => {
  const input = parseExecutionManifest(fixture());
  assert.equal(executionManifestDigest(input), executionManifestDigest(JSON.parse(JSON.stringify(input))));
  assert.equal(executionRole(input.operation), 'runner');
  assert.equal(executionOutputBudget(input.operation, 0), MAX_EXPORT_OUTPUT_BYTES);
  assert.throws(() => executionOutputBudget(input.operation, 1));
  assert.notEqual(newExecutionAttempt(), newExecutionAttempt());
});

test('manifest validation enforces bounded file metadata and unique file identities', () => {
  const input = fixture();
  assert.throws(() => parseExecutionManifest({ ...input, files: [...input.files, ...input.files] }));
  assert.throws(() => parseExecutionManifest({
    ...input,
    files: [...input.files, { ...input.files[0], path: 'video.mp4', bytes: MAX_RENDER_INPUT_BYTES }],
  }));
  assert.throws(() => parseExecutionManifest({ ...input, files: [] }));
  assert.throws(() => parseExecutionManifest({ ...input, operation: { ...input.operation, outputPath: 'output.mp4' } }));
});

test('expectation stage only accepts frozen source text; verifier binds artifact metadata', () => {
  const input = fixture();
  assert.throws(() => parseExecutionManifest({
    ...input,
    operation: { kind: 'expectation', compositionPath: 'index.html', settings: {} },
    files: [...input.files, { path: 'media.mp4', bytes: 100, sha256: digest, mimeType: 'video/mp4' }],
  }));
  const slot = { slot: 0, bytes: 100, sha256: digest, format: 'png', imageBounds: { width: 320, height: 180, exact: false } };
  const verification = {
    ...input,
    operation: { kind: 'verify', slots: [slot] },
    files: [{ path: 'artifact-0.png', bytes: 100, sha256: digest, mimeType: 'image/png' }],
  };
  assert.equal(executionRole(parseExecutionManifest(verification).operation), 'verifier');
  assert.throws(() => parseExecutionManifest({
    ...verification, files: [{ ...verification.files[0], sha256: 'b'.repeat(64) }],
  }));
});

test('variables and deadline have independent limits', () => {
  const input = fixture();
  assert.throws(() => parseExecutionManifest({
    ...input,
    operation: { ...input.operation, settings: { variables: { caption: 'x'.repeat(65536) } } },
  }));
  assert.doesNotThrow(() => assertExecutionDeadline(100, 99));
  assert.throws(() => assertExecutionDeadline(100, 100));
});

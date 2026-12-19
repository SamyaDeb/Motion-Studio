import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareOpenApi, OASDIFF_VERSION } from '../scripts/openapi-shadow.mjs';

test('shadow distinguishes a valid advisory finding from missing, invalid and failed comparisons', t => {
  const directory = mkdtempSync(join(tmpdir(), 'motion-openapi-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const base = join(directory, 'base.json');
  const head = join(directory, 'head.json');
  const executable = join(directory, 'oasdiff');
  writeFileSync(base, '{}');
  writeFileSync(head, '{}');

  const fake = (validation, diff) => writeFileSync(executable, [
    '#!/bin/sh',
    'case "$1" in',
    `--version) echo 'oasdiff version ${OASDIFF_VERSION}' ;;`,
    `validate) ${validation} ;;`,
    `breaking) ${diff} ;;`,
    'esac',
  ].join('\n'), { mode: 0o700 });
  const check = (expected, basePath = base, headPath = head, timeout = 5000) =>
    assert.equal(compareOpenApi(basePath, headPath, { executable, timeout }).phase, expected);

  fake("echo '[]'", "echo '[]'");
  check('compatible');
  check('indeterminate', join(directory, 'missing.json'));
  check('indeterminate', base, join(directory, 'missing.json'));
  fake("echo '[]'", "echo '[{\"id\":\"removed\",\"text\":\"removed\",\"level\":3}]'; exit 1");
  check('breaking');
  fake("echo '[]'", "echo 'invalid'; exit 1");
  check('indeterminate');
  fake("echo '[]'", "echo '[]'; exit 1");
  check('indeterminate');
  fake("echo '[]'", "echo '[]'; exit 102");
  check('indeterminate');
  fake("echo '[{\"id\":\"invalid-doc\"}]'; exit 1", "echo '[]'");
  check('indeterminate');
  fake("echo '[]'", 'exec sleep 10');
  check('indeterminate', base, head, 250);
});

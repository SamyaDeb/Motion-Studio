import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { it } from 'node:test';

const root = new URL('../', import.meta.url);

it('lists every licence file and installed package as they are now', () => {
  execFileSync(process.execPath, ['scripts/third-party-notices.mjs', '--check'], { cwd: root, stdio: 'pipe' });
  for (const [, file] of readFileSync(new URL('THIRD_PARTY_NOTICES.md', root), 'utf8').matchAll(/^- \[([^\]]+)\]/gm)) assert.ok(existsSync(new URL(encodeURI(file), root)), file);
});

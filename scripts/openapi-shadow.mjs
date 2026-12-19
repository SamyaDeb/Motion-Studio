import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

export const OASDIFF_VERSION = '1.42.0';
const config = fileURLToPath(new URL('../openapi/oasdiff.yaml', import.meta.url));

function run(executable, args, timeout) {
  const start = performance.now();
  const result = spawnSync(executable, args, { encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 });
  return { args, status: result.status, signal: result.signal, stdout: result.stdout ?? '',
    stderr: result.stderr ?? '', error: result.error?.message, elapsedMs: performance.now() - start };
}

function parseFindings(result, validItem) {
  if (result.error || result.signal || ![0, 1].includes(result.status)) return null;
  try {
    const findings = JSON.parse(result.stdout);
    if (!Array.isArray(findings) || !findings.every(validItem)) return null;
    return findings;
  } catch {
    return null;
  }
}

/** Only a successful and structurally valid comparison may give a compatibility conclusion. */
export function compareOpenApi(base, head, { executable = 'oasdiff', timeout = 30_000 } = {}) {
  const version = run(executable, ['--version'], timeout);
  const result = { phase: 'indeterminate', reason: '', version, validation: [], diff: null, findings: [] };
  if (version.error || version.status !== 0 || version.stdout.trim() !== 'oasdiff version ' + OASDIFF_VERSION) {
    result.reason = 'Expected oasdiff ' + OASDIFF_VERSION;
    return result;
  }
  const flags = ['--config', config, '--allow-external-refs=false', '--format', 'json'];
  for (const [label, path] of [['head', head], ['base', base]]) {
    if (!existsSync(path)) {
      result.reason = label === 'base' ? 'No base snapshot (initial baseline or missing historical document)' : 'No head snapshot';
      return result;
    }
    const validation = run(executable, ['validate', path, ...flags, '--fail-on', 'ERR'], timeout);
    result.validation.push({ label, ...validation });
    if (validation.status !== 0 || !parseFindings(validation, item =>
      item && typeof item === 'object' && typeof item.id === 'string')) {
      result.reason = label + ' snapshot validation failed';
      return result;
    }
  }
  result.diff = run(executable, ['breaking', base, head, ...flags, '--fail-on', 'WARN'], timeout);
  const findings = parseFindings(result.diff, item => item && typeof item.id === 'string' &&
    typeof item.text === 'string' && [2, 3].includes(item.level));
  if (!findings || (result.diff.status === 0) !== (findings.length === 0)) {
    result.reason = 'Diff execution or output validation failed';
    return result;
  }
  result.findings = findings;
  result.phase = findings.length ? 'breaking' : 'compatible';
  return result;
}

function main() {
  const [base, head, output] = process.argv.slice(2);
  if (!base || !head || !output) throw new Error('Usage: node scripts/openapi-shadow.mjs BASE HEAD OUTPUT_DIR');
  const report = compareOpenApi(base, head);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  const summary = [
    '## Motion OpenAPI compatibility (shadow only)',
    '',
    '**Result:** ' + report.phase,
    ...(report.reason ? [report.reason] : []),
    '',
    report.phase === 'indeterminate' ? 'No compatibility conclusion.' : report.findings.length + ' breaking finding(s), WARN or ERR.',
    'See the openapi-shadow artifact for the full findings, validator output, exit codes and timing.',
    'This comparison is advisory; it does not block merging. A compatible result covers only the documented contract.',
  ].join('\n') + '\n';
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

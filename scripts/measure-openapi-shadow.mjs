// Synthetic mutations of the real versioned contract. Expected compatibility is fixed
// before invoking oasdiff, in the old-client -> new-server direction.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { compareOpenApi } from './openapi-shadow.mjs';

const basePath = new URL('../openapi/motion.openapi.json', import.meta.url);
const base = JSON.parse(readFileSync(basePath, 'utf8'));
const assetList = s => s.paths['/motion-api/assets'].get;
const ticket = s => s.paths['/motion-api/assets/uploads/tickets'].post;
const runtime = s => s.paths['/api/motion/runtime-config'].get;
const field = (operation, name) => operation.parameters.find(p => p.name === name);
const response = (operation, status = 200) => operation.responses[String(status)].content['application/json'].schema;
const ticketBody = s => ticket(s).requestBody.content['application/json'].schema;
const cases = [
  ['B01', 'breaking', 'Remove asset list operation', s => delete s.paths['/motion-api/assets']],
  ['B02', 'breaking', 'Remove required runtime projectDir response field', s => {
    const schema = response(runtime(s)); delete schema.properties.projectDir;
    schema.required = schema.required.filter(x => x !== 'projectDir');
  }],
  ['B03', 'breaking', 'Require previously optional upload expectedSha256', s => ticketBody(s).required.push('expectedSha256')],
  ['B04', 'breaking', 'Make previously optional limit query required', s => {
    const limit = field(assetList(s), 'limit'); limit.required = true; delete limit.schema.default;
  }],
  ['B05', 'breaking', 'Narrow asset page limit from 100 to 10', s => {
    const limit = field(assetList(s), 'limit'); limit.schema.maximum = 10; delete limit.schema.default;
  }],
  ['B06', 'breaking', 'Change upload ticket issued HTTP status from 201 to 202', s => {
    ticket(s).responses['202'] = ticket(s).responses['201']; delete ticket(s).responses['201'];
  }],
  ['B07', 'breaking', 'Remove bearer-auth alternative from catalog', s => {
    s.paths['/motion-api/projects'].get.security = [{ browserSession: [] }];
  }],
  ['B08', 'breaking', 'Change runtime version field type from string to number', s => {
    response(runtime(s)).properties.version = { type: 'number' };
  }],
  ['B09', 'breaking', 'Remove audio kind filter value speech', s => {
    field(assetList(s), 'audioKind').schema.enum = ['music', 'sfx', 'upload'];
  }],
  ['C01', 'compatible', 'Add optional runtime response field', s => {
    response(runtime(s)).properties.buildLabel = { type: 'string' };
  }],
  ['C02', 'compatible', 'Add optional upload request property', s => {
    ticketBody(s).properties.clientLabel = { type: 'string' };
  }],
  ['C03', 'compatible', 'Add new independent health operation', s => {
    const op = structuredClone(s.paths['/api/health/ready'].get); op.operationId = 'getExtraHealth';
    s.paths['/api/motion/extra-health'] = { get: op };
  }],
  ['C04', 'compatible', 'Add optional asset query parameter', s => {
    assetList(s).parameters.push({ name: 'label', in: 'query', required: false, schema: { type: 'string' } });
  }],
  ['C05', 'compatible', 'Widen accepted asset page limit to 200', s => { field(assetList(s), 'limit').schema.maximum = 200; }],
  ['C06', 'compatible', 'Widen accepted audio kind filter', s => { field(assetList(s), 'audioKind').schema.enum.push('other'); }],
  ['C07', 'compatible', 'Make upload filename optional', s => {
    ticketBody(s).required = ticketBody(s).required.filter(x => x !== 'filename');
  }],
  ['C08', 'compatible', 'Add alternative authentication scheme to catalog', s => {
    s.components.securitySchemes.extra = { type: 'http', scheme: 'basic' };
    s.paths['/motion-api/projects'].get.security.push({ extra: [] });
  }],
  ['C09', 'compatible', 'Edit operation prose only', s => { runtime(s).summary += ' for Studio startup'; }],
];

const output = process.argv[2];
if (!output) throw new Error('Usage: node scripts/measure-openapi-shadow.mjs OUTPUT_DIR');
mkdirSync(output, { recursive: true });
const old = join(output, 'base.json');
writeFileSync(old, JSON.stringify(base, null, 2));
const rows = cases.map(([id, expected, description, mutate]) => {
  const start = performance.now();
  const candidate = structuredClone(base);
  mutate(candidate);
  const path = join(output, id + '.json');
  writeFileSync(path, JSON.stringify(candidate, null, 2));
  const prepareMs = performance.now() - start;
  const report = compareOpenApi(old, path);
  writeFileSync(join(output, id + '.result.json'), JSON.stringify(report, null, 2));
  return { id, expected, description, actual: report.phase, reason: report.reason,
    findings: report.findings.map(f => f.id), prepareMs,
    validationMs: report.validation.reduce((sum, r) => sum + r.elapsedMs, 0),
    diffMs: report.diff?.elapsedMs ?? null };
});
writeFileSync(join(output, 'samples.json'), JSON.stringify(rows, null, 2) + '\n');
console.table(rows.map(({ id, expected, actual, validationMs, diffMs, findings }) => ({
  id, expected, actual, validationMs: validationMs.toFixed(2), diffMs: diffMs?.toFixed(2), findings: findings.join(', '),
})));

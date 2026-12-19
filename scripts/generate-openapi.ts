import { readFileSync, writeFileSync } from 'node:fs';
import { serializeMotionOpenApi } from '../src/openapi/document.ts';

const destination = new URL('../openapi/motion.openapi.json', import.meta.url);
const expected = serializeMotionOpenApi();

if (process.argv.length === 2) {
  writeFileSync(destination, expected);
} else if (process.argv.length === 3 && process.argv[2] === '--check') {
  if (readFileSync(destination, 'utf8') !== expected) {
    console.error('OpenAPI snapshot is stale. Run npm run openapi:generate and commit the result.');
    process.exitCode = 1;
  }
} else {
  throw new Error('Usage: npm run openapi:generate [-- --check]');
}

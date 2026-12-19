import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { motionOpenApi } from '../../src/openapi/document.ts';
import type { Schema } from '../../src/openapi/schema.ts';

const spec = JSON.parse(readFileSync(new URL('../../openapi/motion.openapi.json', import.meta.url), 'utf8')) as ReturnType<typeof motionOpenApi>;

function inlineRefs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inlineRefs);
  if (!value || typeof value !== 'object') return value;
  const entry = value as Schema;
  if (typeof entry.$ref === 'string') {
    const name = entry.$ref.replace('#/components/schemas/', '') as keyof typeof spec.components.schemas;
    assert.ok(spec.components.schemas[name], 'Unknown schema reference: ' + entry.$ref);
    return inlineRefs(spec.components.schemas[name]);
  }
  return Object.fromEntries(Object.entries(entry).map(([key, item]) => [key, inlineRefs(item)]));
}

function validate(schema: Schema, value: unknown, description: string) {
  // Zod's JSON Schema importer does not implement dependentRequired. Preserve
  // the 2020-12 wire schema and evaluate that top-level keyword in the test
  // before importing the remaining supported schema.
  const { dependentRequired, ...wire } = schema;
  if (dependentRequired && value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [present, dependencies] of Object.entries(dependentRequired as Record<string, string[]>)) {
      if (Object.hasOwn(value, present)) {
        for (const required of dependencies) {
          assert.ok(Object.hasOwn(value, required), description + ': ' + present + ' requires ' + required);
        }
      }
    }
  }
  const result = z.fromJSONSchema(inlineRefs(wire) as Parameters<typeof z.fromJSONSchema>[0]).safeParse(value);
  assert.ok(result.success, description + ': ' + (result.success ? '' : JSON.stringify(result.error.issues)));
}

export function assertContractRequest(method: string, path: string, requestBody: unknown) {
  const operation = spec.paths[path]?.[method.toLowerCase()];
  assert.ok(operation?.requestBody, method + ' ' + path + ' request is not documented');
  validate(operation.requestBody.content['application/json']!.schema, requestBody, operation.operationId + ' request');
}

/** Verify against the checked-in snapshot without consuming the test's response body. */
export async function assertContractResponse(method: string, path: string, response: Response) {
  const operation = spec.paths[path]?.[method.toLowerCase()];
  assert.ok(operation, method + ' ' + path + ' is not documented');
  const contract = operation.responses[String(response.status)];
  assert.ok(contract, operation.operationId + ' returned undocumented ' + response.status);
  for (const [name, header] of Object.entries(contract.headers ?? {})) {
    const value = response.headers.get(name);
    if (header.required) assert.notEqual(value, null, operation.operationId + ' missing ' + name);
    if (value !== null) validate(header.schema, header.schema.type === 'integer' ? Number(value) : value, operation.operationId + ' ' + name);
  }
  if (contract.content) {
    const mediaType = response.headers.get('content-type')?.split(';')[0];
    const content = mediaType && contract.content[mediaType];
    assert.ok(content, operation.operationId + ' returned undocumented content type ' + mediaType);
    const value = mediaType === 'application/json' ? await response.clone().json() : await response.clone().text();
    validate(content.schema, value, operation.operationId + ' response ' + response.status);
  } else {
    assert.equal(await response.clone().text(), '', operation.operationId + ' returned an undocumented body');
  }
}

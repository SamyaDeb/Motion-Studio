// Declarative HTTP wire schemas. These do not introduce runtime validation.
import { z } from 'zod';

export type Schema = Record<string, unknown>;
export type Response = { description: string; content?: Record<string, { schema: Schema }>; headers?: Record<string, Header> };
export type Header = { required?: boolean; description?: string; schema: Schema };
export type Parameter = { name: string; in: 'path' | 'query' | 'header'; required: boolean; description?: string; schema: Schema };
export type Operation = {
  operationId: string;
  summary: string;
  description?: string;
  security: Record<string, string[]>[];
  parameters?: Parameter[];
  requestBody?: { required: boolean; content: Record<string, { schema: Schema }> };
  responses: Record<string, Response>;
  'x-motion-scope'?: string;
  'x-motion-minimum-role'?: string;
};

export const string = { type: 'string' };
export const number = { type: 'number' };
export const integer = { type: 'integer' };
export const boolean = { type: 'boolean' };
export const record = { type: 'object', additionalProperties: true };
export const str = (options: Schema = {}): Schema => ({ ...string, ...options });
export const int = (options: Schema = {}): Schema => ({ ...integer, ...options });
export const enumOf = (...values: string[]): Schema => ({ type: 'string', enum: values });
export const literal = (value: string | boolean): Schema => ({ type: typeof value, const: value });
export const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: 'null' }] });
export const array = (items: Schema): Schema => ({ type: 'array', items });
export const map = (values: Schema): Schema => ({ type: 'object', additionalProperties: values });
export const obj = (required: Record<string, Schema>, optional: Record<string, Schema> = {}): Schema => ({
  type: 'object',
  properties: { ...required, ...optional },
  ...(Object.keys(required).length ? { required: Object.keys(required) } : {}),
});
export const ref = (name: string): Schema => ({ $ref: '#/components/schemas/' + name });
export const sha256 = str({ pattern: '^[a-f0-9]{64}$' });
export const uuid = str({ pattern: '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' });
export const dateTime = str({ format: 'date-time' });
export const zodInput = (schema: z.ZodType): Schema => {
  const { $schema: _dialect, ...wire } = z.toJSONSchema(schema, { io: 'input' });
  return wire;
};

export const pathParam = (name: string, schema: Schema = uuid): Parameter => ({ name, in: 'path', required: true, schema });
export const query = (name: string, schema: Schema = string, description?: string, required = false): Parameter =>
  ({ name, in: 'query', required, schema, ...(description ? { description } : {}) });
export const headerParam = (name: string, schema: Schema = string, description?: string, required = false): Parameter =>
  ({ name, in: 'header', required, schema, ...(description ? { description } : {}) });
export const header = (schema: Schema = string, required = true, description?: string): Header =>
  ({ schema, required, ...(description ? { description } : {}) });
export const json = (description: string, schema: Schema, headers?: Record<string, Header>): Response =>
  ({ description, content: { 'application/json': { schema } }, ...(headers ? { headers } : {}) });
export const body = (schema: Schema, required = true): NonNullable<Operation['requestBody']> =>
  ({ required, content: { 'application/json': { schema } } });

export const errorSchema = obj({ error: string }, {
  code: string, errorCode: string, applied: { anyOf: [boolean, literal('unknown')] }, details: record,
  sessionExpired: boolean,
});
const defaultErrors = {
  400: 'Invalid input or project state',
  401: 'Authentication required or expired',
  403: 'Insufficient access, scope, role or cookie origin',
  404: 'Resource not found or inaccessible',
  409: 'Conflict',
  410: 'Expired upload ticket',
  413: 'Payload exceeds size limit',
  415: 'Source is not a text file',
  429: 'Rate or quota limit exceeded',
  500: 'Unexpected server error',
  502: 'Storage error',
  503: 'Service or authentication unavailable',
} as const;
type ErrorStatus = keyof typeof defaultErrors;
export function errors(...additional: ErrorStatus[]): Record<string, Response> {
  return Object.fromEntries([...new Set<ErrorStatus>([401, 403, 500, 503, ...additional])].map(
    status => [String(status), json(defaultErrors[status], ref('Error'))],
  ));
}

export function authenticated(scope: string, write = false): Pick<Operation, 'security' | 'x-motion-scope' | 'x-motion-minimum-role'> {
  return {
    security: [{ browserSession: [] }, { bearerAuth: [] }],
    'x-motion-scope': scope,
    ...(write ? { 'x-motion-minimum-role': 'editor' } : {}),
  };
}

export const authHeaders = (write = false): Parameter[] => [
  headerParam('X-OpenMotion-Workspace-Id', string, 'Optional workspace selection; membership is verified.'),
  ...(write ? [
    headerParam('Origin', string, 'Cookie-authenticated writes require same-origin evidence.'),
    headerParam('Sec-Fetch-Site', string, 'Same-origin fallback when Origin is absent.'),
    headerParam('Referer', string, 'Same-origin fallback when Origin is absent.'),
  ] : []),
];

export type Route = { method: 'get' | 'head' | 'post' | 'patch'; honoPath: string; operation: Operation };
export const route = (method: Route['method'], honoPath: string, operation: Operation): Route =>
  ({ method, honoPath, operation });

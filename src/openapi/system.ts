import { motionHttpPaths as paths } from './paths.ts';
import { boolean, enumOf, json, literal, nullable, obj, query, route, string, array } from './schema.ts';

function readiness(ready: boolean) {
  return obj({
    ok: literal(ready),
    status: literal(ready ? 'ready' : 'not_ready'),
    version: string,
    checks: obj({ postgres: boolean, redis: boolean, storage: boolean }),
  }, { errors: array(string) });
}
const runtime = obj({
  isHyperframes: literal(true), version: string, mode: enumOf('cloud-diskless'),
  diskless: literal(true), multiProject: literal(true), projectDir: string,
  previewOrigin: nullable(string),
});

export const systemRoutes = [
  route('get', paths.ready, {
    operationId: 'getReadiness',
    summary: 'Check PostgreSQL, Redis and object storage readiness',
    security: [],
    responses: { 200: json('Ready', readiness(true)), 503: json('One or more dependencies are unavailable', readiness(false)) },
  }),
  ...([paths.runtimeConfig, paths.legacyRuntimeConfig] as const).map((path, index) => route('get', path, {
    operationId: index ? 'getLegacyRuntimeConfig' : 'getRuntimeConfig',
    summary: 'Read the public Studio runtime descriptor',
    description: index ? 'Compatibility alias of /api/motion/runtime-config.' : 'The legacy /__hyperframes_config path returns the same descriptor.',
    security: [],
    parameters: [query('projectId', string, 'Optional virtual project directory suffix; does not look up the project.')],
    responses: { 200: json('Runtime descriptor', runtime) },
  })),
];

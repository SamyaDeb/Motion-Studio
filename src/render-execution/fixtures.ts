import { z } from 'zod';
import type { RenderExportJobName, RenderExportPayloadMap } from '../contracts/jobs.ts';

export const FIXTURE_RENDER_QUEUE = 'render-export-fixtures';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const fixtureSchema = z.array(z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('project'), workspaceId: z.string().uuid(), revision: digest }),
  z.strictObject({ kind: z.literal('catalog'), templateBakeHash: digest }),
])).max(128);
export type RenderFixture = z.infer<typeof fixtureSchema>[number];

export function parseRenderFixtures(raw: string | undefined): RenderFixture[] {
  return fixtureSchema.parse(JSON.parse(raw ?? '[]'));
}

export function isApprovedRenderFixture(
  fixtures: readonly RenderFixture[], name: RenderExportJobName,
  payload: RenderExportPayloadMap[RenderExportJobName],
): boolean {
  if (name === 'bake_catalog_filmstrips') {
    const bake = payload as RenderExportPayloadMap['bake_catalog_filmstrips'];
    return fixtures.some(fixture => fixture.kind === 'catalog' && fixture.templateBakeHash === bake.templateBakeHash);
  }
  const project = payload as RenderExportPayloadMap['export_render'] | RenderExportPayloadMap['render_thumbnail'];
  return fixtures.some(fixture => fixture.kind === 'project' && fixture.workspaceId === project.workspaceId &&
    fixture.revision === project.revision);
}

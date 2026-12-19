import { z } from 'zod';
import {
  BRIEF_DOCUMENTS, BRIEF_FACT_KINDS, BRIEF_FONT_PATH, BRIEF_FONTS, BRIEF_INPUT_ROLES, BRIEF_LIMITS, BRIEF_PACES, BRIEF_RATIOS, BRIEF_ROLE_RULES, BRIEF_SCHEMA_VERSION, BRIEF_TRAITS,
  MAX_BRIEF_INPUTS, MAX_BRIEF_WEBSITES, isPlainText, type BriefAnalysisView, type BriefProvenance, type CreativeBrief,
} from '../../../shared/creative-brief.ts';
import { FILM_STYLES } from '../../../shared/film-styles.ts';
import { isVideoPart } from '../../../shared/video-link.ts';
import { CloudError } from '../../contracts/errors.ts';

const L = BRIEF_LIMITS;
const string = (max: number) => z.string().max(max).refine(value => !value.includes('\0'), 'must not contain null characters');
const id = z.string().regex(/^[A-Za-z0-9:_-]{1,100}$/);
const uuid = z.uuid();
/** The browser only says which finding a statement came from. The server fills in the rest from its own record. */
const provenance = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('user') }),
  z.object({ source: z.enum(['website', 'reference']), analysisId: uuid, itemId: id }),
]);

const schema = z.strictObject({
  schemaVersion: z.literal(BRIEF_SCHEMA_VERSION),
  prompt: string(L.prompt),
  objective: string(L.short),
  audience: string(L.short),
  durationSec: z.number().min(1).max(300).nullable(),
  aspectRatio: z.enum(BRIEF_RATIOS).nullable(),
  styleTags: z.array(string(L.tag)).max(L.tags),
  /** Accepted so a draft can be sent back as it was received. The server reads the real one from the project. */
  template: z.object({ id: string(200), title: string(200) }).optional(),
  styleId: z.enum(FILM_STYLES.map(style => style.id)).optional(),
  pace: z.enum(BRIEF_PACES),
  inputs: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    role: z.enum(BRIEF_INPUT_ROLES),
    name: string(200),
    notes: string(L.notes),
    assetId: uuid.optional(),
    versionId: uuid.optional(),
    url: string(2_048).optional(),
    text: string(BRIEF_DOCUMENTS.maxBytes).optional(),
    path: string(240).optional(),
    part: z.strictObject({ startSec: z.number(), endSec: z.number() }).refine(isVideoPart, 'must be 1 to 60 seconds long').optional(),
    rightsConfirmed: z.boolean().optional(),
    analysisId: uuid.optional(),
  })).max(MAX_BRIEF_INPUTS),
  websiteFacts: z.array(z.strictObject({ id, kind: z.enum(BRIEF_FACT_KINDS), text: string(L.fact), provenance })).max(L.facts),
  referenceObservations: z.array(z.strictObject({
    id, trait: z.enum(BRIEF_TRAITS), text: string(L.fact), frames: z.array(z.number()).max(24),
    certainty: z.enum(['measured', 'estimated', 'not_measured']), follow: z.boolean(), provenance,
  })).max(L.observations),
  brandRules: string(L.rules),
  avoid: z.array(string(L.tag * 3)).max(L.avoid),
});

function invalid(message: string): CloudError {
  return new CloudError('INVALID_ARGUMENT', message, { status: 400, applied: false });
}

/**
 * Check a draft from the browser. Anything said to come from a website or reference must match a finding this
 * server recorded for this project, so typed text cannot pose as a sourced fact or the other way round.
 */
export function parseBrief(value: unknown, analyses: readonly BriefAnalysisView[]): CreativeBrief {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw invalid(`Brief is not valid at ${issue?.path.join('.') || 'the top level'}: ${issue?.message ?? 'unknown problem'}`);
  }
  const brief = parsed.data;
  const ids = brief.inputs.map(input => input.id);
  if (new Set(ids).size !== ids.length) throw invalid('Two inputs have the same ID.');
  for (const input of brief.inputs) {
    const { role, url, text, assetId, versionId } = input;
    const matches = role === 'website' ? url && text === undefined && !assetId && !versionId
      : role === 'document' ? text !== undefined && !url && !assetId && !versionId && !input.analysisId
        : role === 'font' ? input.path && BRIEF_FONT_PATH.test(input.path) && text === undefined && !url && !assetId && !versionId && !input.analysisId
          : role === 'reference' && url ? text === undefined && !assetId && !versionId
            : assetId && versionId && !url && text === undefined;
    if (!matches || (input.part && !(role === 'reference' && url))) throw invalid(`Input ${input.id} does not match its role.`);
    // Other paths are set by the server when it copies the file.
    if (role !== 'font') delete input.path;
    if (role !== 'font' && !(role === 'reference' && url)) delete input.rightsConfirmed;
  }
  const fonts = brief.inputs.filter(input => input.role === 'font');
  if (fonts.length > BRIEF_FONTS.maxCount || new Set(fonts.map(input => input.path)).size !== fonts.length) throw invalid(`Use at most ${BRIEF_FONTS.maxCount} different fonts.`);
  const documents = brief.inputs.filter(input => input.role === 'document');
  if (documents.length > BRIEF_DOCUMENTS.maxCount) throw invalid(`Use at most ${BRIEF_DOCUMENTS.maxCount} text files.`);
  if (documents.some(input => !isPlainText(input.text!))) throw invalid('A text file contains characters that are not text.');
  if (brief.inputs.filter(input => input.role === 'website').length > MAX_BRIEF_WEBSITES) throw invalid(`Use at most ${MAX_BRIEF_WEBSITES} websites.`);
  for (const [role, rule] of Object.entries(BRIEF_ROLE_RULES)) {
    if (brief.inputs.filter(input => input.role === role).length > rule.maxCount) throw invalid(`Too many files are marked as ${role}.`);
  }
  const source = (claim: z.infer<typeof provenance>, text: string, kind: 'facts' | 'observations'): BriefProvenance => {
    if (claim.source === 'user') return { source: 'user' };
    const analysis = analyses.find(item => item.id === claim.analysisId && item.kind === claim.source && item.status === 'ready');
    const found = analysis?.result?.[kind].find(item => item.id === claim.itemId);
    if (!analysis?.result || !found) throw invalid('A statement names a source that was not found for this project.');
    return {
      source: claim.source, analysisId: analysis.id, itemId: found.id, original: found.text, edited: found.text !== text,
      capturedAt: analysis.result.capturedAt, contentHash: analysis.result.contentHash, ...(analysis.result.url && { url: analysis.result.url }),
    };
  };
  return {
    ...brief,
    websiteFacts: brief.websiteFacts.map(fact => ({ ...fact, provenance: source(fact.provenance, fact.text, 'facts') })),
    referenceObservations: brief.referenceObservations.map(item => {
      const recorded = item.provenance.source === 'user' ? undefined
        : analyses.find(analysis => analysis.id === (item.provenance as { analysisId: string }).analysisId)?.result?.observations
          .find(found => found.id === (item.provenance as { itemId: string }).itemId);
      const checked = source(item.provenance, item.text, 'observations');
      // A corrected measurement is no longer a measurement.
      return { ...item, provenance: checked, frames: recorded?.frames ?? [],
        certainty: !recorded ? 'not_measured' as const : checked.source !== 'user' && checked.edited ? 'estimated' as const : recorded.certainty };
    }),
  } as CreativeBrief;
}

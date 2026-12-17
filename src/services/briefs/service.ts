import path from 'node:path';
import type { AgentInputItem } from '../../../shared/agent-runs.ts';
import {
  BRIEF_FONTS, BRIEF_ROLE_RULES, briefSections, briefText, emptyBrief, type RunRequest,
  type AgentBriefView, type ApprovedBrief, type BriefAnalysisView, type BriefInput, type BriefProblem, type BriefView, type CreativeBrief, type OpenBrief, type StartTemplate,
} from '../../../shared/creative-brief.ts';
import { isUuid } from '../../../shared/project-validation.ts';
import { MAX_FILM_DECISIONS, memorySentence, type FilmDecisionView } from '../../../shared/memory.ts';
import type { AuthContext } from '../../contracts/auth.ts';
import { CloudError } from '../../contracts/errors.ts';
import type { Logger } from '../../infra/logger.ts';
import { parseBrief } from './schema.ts';
import type { BriefAnalysisRow, BriefStore, BriefVersionRow, ProjectKey } from './store.ts';

/** One fixed library version, as the server measured it. */
export interface BriefAsset { name: string; mimeType: string; sizeBytes: number; durationSec: number | null }

/** The existing project and asset services, reduced to what a brief needs. */
export interface BriefProjects {
  /** Throws unless this person may use the project. */
  assertAccess(auth: AuthContext, projectId: string): Promise<void>;
  asset(auth: AuthContext, assetId: string, versionId: string): Promise<BriefAsset | null>;
  /** Copy a library version into the project unless the same bytes are already there. Returns its project path. */
  attach(auth: AuthContext, projectId: string, input: { assetId: string; versionId: string; name: string }): Promise<string>;
  /** The editable template this project is a copy of. Null for any other project. */
  template(auth: AuthContext, projectId: string): Promise<{ id: string; title: string } | null>;
  /** A file already in the project, as the server measured it. */
  file(auth: AuthContext, projectId: string, path: string): Promise<{ mimeType: string; sizeBytes: number } | null>;
  /** Into the trash, where the person can restore it. Never a permanent deletion. */
  trash(auth: AuthContext, projectId: string): Promise<void>;
  /** A small copy of an image for the agent to look at. */
  imageForAgent(auth: AuthContext, assetId: string, versionId: string): Promise<string>;
  analysisImage(workspaceId: string, projectId: string, analysisId: string, name: string): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
}

export interface ReferencePictures { frameTimes: number[]; changeTimes: number[]; images: { kind: 'frame' | 'change'; timeSec: number; mimeType: string; data: string }[] }

export interface BriefServiceDeps {
  readonly store: BriefStore;
  readonly projects: BriefProjects;
  readonly enqueue: (kind: 'reference' | 'website', payload: { jobId: string; workspaceId: string }) => Promise<void>;
  /** The templates a film may start from: every file is there and the project can be edited. */
  readonly templates: () => Promise<StartTemplate[]>;
  readonly websiteCapture: boolean;
  readonly normalizeUrl: (raw: string) => string;
  readonly logger: Pick<Logger, 'warn' | 'error'>;
}

/** Longer than any check can run. A check still marked as running after this lost its worker. */
const STALE_ANALYSIS_MS = { link: 10 * 60_000, reference: 5 * 60_000, website: 90_000 };

const key = (auth: AuthContext, projectId: string): ProjectKey => ({ workspaceId: auth.workspaceId, projectId });
const approvedView = (row: BriefVersionRow): ApprovedBrief => ({ revision: row.revision, approvedAt: row.approvedAt.toISOString(), brief: row.brief });

function conflict(message: string, details?: Record<string, unknown>): CloudError {
  return new CloudError('VERSION_CONFLICT', message, { status: 409, applied: false, ...(details && { details }) });
}
function notReady(problem: BriefProblem, inputId?: string): CloudError {
  return new CloudError('BRIEF_NOT_READY', 'Fix or remove this before approving the brief.', {
    status: 422, applied: false, details: { problem, ...(inputId && { inputId }) },
  });
}

/** The one brief service. Studio edits and approves through it; runs and MCP read the approved copy through it. */
export class BriefService {
  private readonly deps: BriefServiceDeps;
  constructor(deps: BriefServiceDeps) { this.deps = deps; }

  private async analyses(project: ProjectKey): Promise<BriefAnalysisView[]> {
    const rows = await this.deps.store.analyses(project);
    for (const row of rows) {
      if (row.status !== 'processing' || Date.now() - row.createdAt.getTime() < STALE_ANALYSIS_MS[row.kind === 'reference' && row.url ? 'link' : row.kind]) continue;
      if (await this.deps.store.finishAnalysis(row.id, { status: 'failed', errorCode: 'TIMED_OUT' })) Object.assign(row, { status: 'failed', errorCode: 'TIMED_OUT' });
    }
    return rows.map(row => ({ id: row.id, inputId: row.inputId, kind: row.kind, status: row.status, error: row.errorCode,
      result: row.result, createdAt: row.createdAt.toISOString() }));
  }

  async view(auth: AuthContext, projectId: string): Promise<BriefView> {
    await this.deps.projects.assertAccess(auth, projectId);
    const project = key(auth, projectId);
    const [row, approved, analyses] = await Promise.all([this.deps.store.get(project), this.deps.store.approved(project), this.analyses(project)]);
    return { projectId, revision: row?.revision ?? 0, draft: row?.draft ?? await this.withTemplate(auth, projectId, emptyBrief()), approved: approved && approvedView(approved), analyses };
  }

  /** The approved copy only. A draft, or the fact that it contains something, is never shown to an agent in detail. */
  async forAgent(auth: AuthContext, projectId: string): Promise<AgentBriefView | null> {
    const project = key(auth, projectId);
    const approved = await this.deps.store.approved(project);
    if (!approved) return null;
    const row = await this.deps.store.get(project);
    return { ...approvedView(approved), hasUnapprovedChanges: row?.revision !== approved.revision, filmDecisions: await this.decisionsFor(auth, projectId) };
  }

  async assertProject(auth: AuthContext, projectId: unknown): Promise<void> {
    if (!isUuid(projectId)) throw new CloudError('INVALID_ARGUMENT', 'projectId must be a UUID.', { status: 400, applied: false });
    await this.deps.projects.assertAccess(auth, projectId);
  }

  async decisionsFor(auth: AuthContext, projectId: string): Promise<string[]> {
    return (await this.deps.store.decisions(auth.workspaceId, projectId)).map(row => row.text);
  }
  async decisions(auth: AuthContext): Promise<FilmDecisionView[]> {
    return (await this.deps.store.decisions(auth.workspaceId)).map(({ id, text, projectId, title }) => ({ id, text, film: { projectId, title } }));
  }
  /** Saved only when the person confirms it for this film. It is never sent to the hosted memory service. */
  async addDecision(auth: AuthContext, projectId: unknown, value: unknown): Promise<void> {
    await this.assertProject(auth, projectId);
    const text = memorySentence(value);
    if (!text) throw new CloudError('INVALID_ARGUMENT', 'Send one sentence of plain text, up to 300 characters.', { status: 400, applied: false });
    const saved = await this.decisionsFor(auth, projectId as string);
    if (saved.length >= MAX_FILM_DECISIONS && !saved.includes(text)) {
      throw new CloudError('QUOTA_EXCEEDED', `A film holds up to ${MAX_FILM_DECISIONS} decisions.`, { status: 409, applied: false });
    }
    await this.deps.store.addDecision(key(auth, projectId as string), text);
  }
  async removeDecision(auth: AuthContext, id: string): Promise<void> {
    if (isUuid(id)) await this.deps.store.removeDecision(auth.workspaceId, id);
  }

  async open(auth: AuthContext): Promise<OpenBrief[]> {
    const rows = await this.deps.store.open(auth.workspaceId, 20);
    return rows.map(row => ({ projectId: row.projectId, title: row.title, updatedAt: row.updatedAt.toISOString() }));
  }

  /** Start over: only for a project that has no film and no run in progress. */
  async discard(auth: AuthContext, projectId: string): Promise<void> {
    await this.deps.projects.assertAccess(auth, projectId);
    const project = key(auth, projectId);
    if (await this.deps.store.hasActiveRun(project)) {
      throw new CloudError('AGENT_RUN_ACTIVE', 'Codex is already working. Wait for it or cancel it first.', { status: 409, applied: false });
    }
    if ((await this.deps.store.open(project.workspaceId, 1, projectId)).length === 0) {
      throw new CloudError('INVALID_ARGUMENT', 'This project has a film, so it was kept.', { status: 409, applied: false });
    }
    for (const check of await this.analyses(project)) if (check.status === 'processing') await this.deps.store.finishAnalysis(check.id, { status: 'cancelled' });
    await this.deps.projects.trash(auth, projectId);
  }

  async save(auth: AuthContext, projectId: string, body: unknown): Promise<BriefView> {
    await this.deps.projects.assertAccess(auth, projectId);
    const { baseRevision, brief, ...extra } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (Object.keys(extra).length > 0 || !Number.isSafeInteger(baseRevision) || (baseRevision as number) < 0) {
      throw new CloudError('INVALID_ARGUMENT', 'Send a brief and the revision it was based on.', { status: 400, applied: false });
    }
    const project = key(auth, projectId);
    const analyses = await this.analyses(project);
    const draft = await this.withTemplate(auth, projectId, parseBrief(brief, analyses));
    const saved = await this.deps.store.save(project, baseRevision as number, draft);
    if (saved === null) throw conflict('This brief was changed somewhere else.', { currentRevision: (await this.deps.store.get(project))?.revision ?? 0 });
    // A check whose input is gone must not keep working.
    for (const analysis of analyses) {
      if (analysis.status === 'processing' && !draft.inputs.some(input => input.id === analysis.inputId)) {
        await this.deps.store.finishAnalysis(analysis.id, { status: 'cancelled' });
      }
    }
    return this.view(auth, projectId);
  }

  /** The project itself says what it started from. What the browser sent about it is not used. */
  private async withTemplate(auth: AuthContext, projectId: string, { template: _sent, ...brief }: CreativeBrief): Promise<CreativeBrief> {
    const template = await this.deps.projects.template(auth, projectId);
    return template ? { ...brief, template } : brief;
  }

  templates(): Promise<StartTemplate[]> { return this.deps.templates(); }

  private async current(auth: AuthContext, projectId: string, revision: unknown): Promise<CreativeBrief> {
    await this.deps.projects.assertAccess(auth, projectId);
    const row = await this.deps.store.get(key(auth, projectId));
    if (!row || row.revision !== revision) throw conflict('This brief was changed somewhere else.', { currentRevision: row?.revision ?? 0 });
    return row.draft;
  }

  private async attach(auth: AuthContext, projectId: string, input: BriefInput): Promise<BriefInput> {
    if (input.role === 'font' && !await this.deps.projects.file(auth, projectId, input.path!)) throw notReady('INPUT_MISSING', input.id);
    // A website or document has no library file, and the reference video is guidance: it never enters the film's project.
    if (input.role === 'website' || input.role === 'reference' || !input.assetId || !input.versionId) return input;
    return { ...input, path: await this.deps.projects.attach(auth, projectId, { assetId: input.assetId, versionId: input.versionId, name: input.name }) };
  }

  /** Called only from the browser route. Nothing in MCP reaches this method. */
  async approve(auth: AuthContext, projectId: string, revision: unknown): Promise<BriefView> {
    const draft = await this.current(auth, projectId, revision);
    const project = key(auth, projectId);
    if (await this.deps.store.hasActiveRun(project)) {
      throw new CloudError('AGENT_RUN_ACTIVE', 'Codex is already working. Wait for it or cancel it first.', { status: 409, applied: false });
    }
    if (!draft.prompt.trim()) throw notReady('PROMPT_REQUIRED');
    const analyses = await this.analyses(project);
    const inputs: BriefInput[] = [];
    for (const input of draft.inputs) {
      if (input.role === 'website' || input.role === 'reference') {
        const latest = analyses.find(item => item.inputId === input.id);
        if (!latest || latest.status === 'processing') throw notReady('INPUT_NOT_CHECKED', input.id);
        if (latest.status !== 'ready') throw notReady('INPUT_FAILED', input.id);
        // Approve only results the person has been shown.
        if (input.analysisId !== latest.id) throw notReady('INPUT_NOT_CHECKED', input.id);
      }
      if (input.role === 'document' && !input.text?.trim()) throw notReady('INPUT_INVALID', input.id);
      if (input.role === 'font') {
        if (!input.rightsConfirmed) throw notReady('FONT_RIGHTS', input.id);
        const font = await this.deps.projects.file(auth, projectId, input.path!);
        if (!font) throw notReady('INPUT_MISSING', input.id);
        if (!(BRIEF_FONTS.mimeTypes as readonly string[]).includes(font.mimeType) || font.sizeBytes > BRIEF_FONTS.maxBytes) throw notReady('INPUT_INVALID', input.id);
        inputs.push({ ...input, mimeType: font.mimeType });
        continue;
      }
      if (input.role === 'reference' && input.url) {
        if (!input.rightsConfirmed) throw notReady('INPUT_INVALID', input.id);
        inputs.push(input); // Nothing of the video is kept but the frames and findings of its check.
        continue;
      }
      if (input.role === 'website' || input.role === 'document') { inputs.push(input); continue; }
      const asset = await this.deps.projects.asset(auth, input.assetId!, input.versionId!);
      if (!asset) throw notReady('INPUT_MISSING', input.id);
      const rule = BRIEF_ROLE_RULES[input.role];
      if (!rule.mimeTypes.includes(asset.mimeType) || asset.sizeBytes > rule.maxBytes ||
        (rule.maxSeconds && !(asset.durationSec && asset.durationSec <= rule.maxSeconds + 0.5))) throw notReady('INPUT_INVALID', input.id);
      inputs.push({ ...input, mimeType: asset.mimeType });
    }
    const brief = { ...draft, prompt: draft.prompt.trim(), inputs: await this.attachAll(auth, projectId, inputs) };
    if (!await this.deps.store.approve(project, revision as number, brief, auth.userId)) throw conflict('This brief was changed somewhere else.');
    return this.view(auth, projectId);
  }

  private async attachAll(auth: AuthContext, projectId: string, inputs: BriefInput[]): Promise<BriefInput[]> {
    const attached: BriefInput[] = [];
    for (const input of inputs) attached.push(await this.attach(auth, projectId, input)); // Each copy is a project version, so one at a time.
    return attached;
  }

  /** The approved brief a run may start from. It must be the newest edit, and its files must still be in the project. */
  async forRun(auth: AuthContext, projectId: string, revision: number, options?: { change: boolean }): Promise<ApprovedBrief>;
  async forRun(auth: AuthContext, projectId: string, revision: number | null, options?: { change: boolean }): Promise<ApprovedBrief | null>;
  async forRun(auth: AuthContext, projectId: string, revision: number | null, { change } = { change: false }): Promise<ApprovedBrief | null> {
    await this.deps.projects.assertAccess(auth, projectId);
    const project = key(auth, projectId);
    if (revision === null) {
      // Only a film that never had an approved brief may be changed without one.
      const newest = await this.deps.store.approved(project);
      if (change && !newest) return null;
      throw new CloudError('BRIEF_NOT_APPROVED', 'Approve the current brief before starting.', { status: 409, applied: false, details: { currentRevision: newest?.revision ?? 0 } });
    }
    const [row, approved] = await Promise.all([this.deps.store.get(project), this.deps.store.approved(project, revision)]);
    // A change keeps the approved brief, so an unapproved edit made since then does not matter.
    const newest = change ? (await this.deps.store.approved(project))?.revision : row?.revision;
    if (!row || !approved || newest !== revision) {
      throw new CloudError('BRIEF_NOT_APPROVED', 'Approve the current brief before starting.', { status: 409, applied: false, details: { currentRevision: row?.revision ?? 0 } });
    }
    if (change && !await this.deps.store.hasFilm(project)) {
      throw new CloudError('INVALID_ARGUMENT', 'This project has no film to change yet.', { status: 409, applied: false });
    }
    await this.attachAll(auth, projectId, approved.brief.inputs);
    return approvedView(approved);
  }

  /** Everything the agent is given, read again from storage. Nothing here comes from the browser. */
  async agentInput(auth: AuthContext, projectId: string, revision: number | null, run: RunRequest = {}): Promise<AgentInputItem[]> {
    const approved = revision === null ? null : await this.deps.store.approved(key(auth, projectId), revision);
    if (revision !== null && !approved) throw new Error('The approved brief is missing');
    const items: AgentInputItem[] = briefText(briefSections(approved, { ...run, decisions: await this.decisionsFor(auth, projectId) })).map(text => ({ type: 'text', text }));
    if (!approved) return items;
    for (const input of approved.brief.inputs) {
      if (!input.mimeType?.startsWith('image/') || !input.assetId || !input.versionId) continue;
      items.push({ type: 'text', text: `Image ${JSON.stringify(input.path)} (${input.role}):` },
        { type: 'image', url: await this.deps.projects.imageForAgent(auth, input.assetId, input.versionId) });
    }
    const reference = approved.brief.inputs.find(input => input.role === 'reference');
    if (reference?.analysisId) {
      const analysis = await this.deps.store.getAnalysis(reference.analysisId);
      const frames = analysis?.workspaceId === auth.workspaceId ? analysis.result?.images.filter(image => image.kind === 'frame') ?? [] : [];
      if (frames.length === 0) throw new Error('The reference frames are missing');
      for (const frame of [...frames, ...analysis!.result!.images.filter(image => image.kind === 'change')]) {
        const image = await this.deps.projects.analysisImage(auth.workspaceId, projectId, reference.analysisId, frame.name);
        if (!image) throw new Error('A reference frame is missing');
        items.push({ type: 'text', text: frame.kind === 'change' ? `Reference video, six moments from left to right around the change at ${frame.timeSec}s:`
          : `Reference video frame at ${frame.timeSec}s${frame.sceneChange ? ' (a new shot starts here)' : ''}:` },
          { type: 'image', url: `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString('base64')}` });
      }
    }
    return items;
  }

  /** Saved pictures of the approved reference video, for an agent outside the app. The video itself may be gone. */
  async referencePictures(auth: AuthContext, projectId: string, wanted: { frames?: readonly number[]; changes?: readonly number[] }): Promise<ReferencePictures> {
    await this.deps.projects.assertAccess(auth, projectId);
    const approved = await this.deps.store.approved(key(auth, projectId));
    const reference = approved?.brief.inputs.find(input => input.role === 'reference' && input.analysisId);
    const analysis = reference && await this.deps.store.getAnalysis(reference.analysisId!);
    if (!analysis?.result || analysis.workspaceId !== auth.workspaceId || analysis.projectId !== projectId) {
      throw new CloudError('NOT_FOUND', 'The approved brief has no reference video.', { status: 404, applied: false });
    }
    const of = (kind: 'frame' | 'change') => analysis.result!.images.filter(image => image.kind === kind);
    const nearest = (kind: 'frame' | 'change', times: readonly number[] = []) => times.flatMap(time =>
      of(kind).sort((a, b) => Math.abs(a.timeSec! - time) - Math.abs(b.timeSec! - time)).slice(0, 1));
    const images: ReferencePictures['images'] = [];
    for (const image of new Set([...nearest('frame', wanted.frames), ...nearest('change', wanted.changes)])) {
      const stored = await this.deps.projects.analysisImage(auth.workspaceId, projectId, analysis.id, image.name);
      if (stored) images.push({ kind: image.kind as 'frame' | 'change', timeSec: image.timeSec!, mimeType: stored.mimeType, data: Buffer.from(stored.bytes).toString('base64') });
    }
    return { frameTimes: of('frame').map(image => image.timeSec!), changeTimes: of('change').map(image => image.timeSec!), images };
  }

  /** Start or retry a check of one saved reference or website input. */
  async analyze(auth: AuthContext, projectId: string, inputId: string, revision: unknown): Promise<BriefView> {
    const draft = await this.current(auth, projectId, revision);
    const input = draft.inputs.find(item => item.id === inputId);
    if (!input || (input.role !== 'website' && input.role !== 'reference')) {
      throw new CloudError('NOT_FOUND', 'This input has nothing to check.', { status: 404, applied: false });
    }
    let url: string | null = null;
    if (input.role === 'website' && !this.deps.websiteCapture) throw new CloudError('FEATURE_DISABLED', 'This server does not read websites.', { status: 422, applied: false });
    if (input.role === 'reference' && input.url && !input.rightsConfirmed) {
      throw new CloudError('INVALID_ARGUMENT', 'Say that you may use this video first.', { status: 400, applied: false });
    }
    if (input.role === 'website' || input.url) {
      try { url = this.deps.normalizeUrl(input.url ?? ''); } catch {
        throw new CloudError('SSRF_BLOCKED', 'Enter a public https:// address.', { status: 400, applied: false });
      }
    }
    const project = key(auth, projectId);
    await this.analyses(project); // Lets go of a check that lost its worker.
    const row = await this.deps.store.startAnalysis({ ...project, inputId, kind: input.role, url,
      assetId: input.assetId ?? null, versionId: input.versionId ?? null, part: input.part ?? null });
    if (!row) throw new CloudError('ANALYSIS_BUSY', 'Another check is still running.', { status: 409, applied: false });
    try {
      await this.deps.enqueue(row.kind, { jobId: row.id, workspaceId: row.workspaceId });
    } catch (error) {
      this.deps.logger.error('Brief check could not be queued', { analysisId: row.id, error });
      await this.deps.store.finishAnalysis(row.id, { status: 'failed', errorCode: 'SERVER_ERROR' });
    }
    return this.view(auth, projectId);
  }

  private async ownAnalysis(auth: AuthContext, projectId: string, id: string): Promise<BriefAnalysisRow> {
    await this.deps.projects.assertAccess(auth, projectId);
    const row = isUuid(id) ? await this.deps.store.getAnalysis(id) : null;
    if (!row || row.workspaceId !== auth.workspaceId || row.projectId !== projectId) {
      throw new CloudError('NOT_FOUND', 'Check not found.', { status: 404, applied: false });
    }
    return row;
  }

  async cancelAnalysis(auth: AuthContext, projectId: string, id: string): Promise<BriefView> {
    const row = await this.ownAnalysis(auth, projectId, id);
    await this.deps.store.finishAnalysis(row.id, { status: 'cancelled' });
    return this.view(auth, projectId);
  }

  async image(auth: AuthContext, projectId: string, id: string, name: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const row = await this.ownAnalysis(auth, projectId, id);
    // Only names the server recorded itself, so a request can never choose a storage key.
    const known = row.result?.images.some(image => image.name === name) && path.basename(name) === name;
    const image = known ? await this.deps.projects.analysisImage(auth.workspaceId, projectId, row.id, name) : null;
    if (!image) throw new CloudError('NOT_FOUND', 'Image not found.', { status: 404, applied: false });
    return image;
  }
}

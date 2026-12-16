import { randomUUID } from 'node:crypto';
import {
  isActiveAgentRun,
  type AgentApprovalOutcome, type AgentBridgeStatus, type AgentRunError, type AgentRunEvent, type AgentRunEventBody,
  MAX_CHANGE_LENGTH, type FilmSelection, type FilmSelectionRef, type AgentInputItem, type AgentRunRollback, type AgentRunState, type AgentRunView, type FilmCheck, type FilmFrame,
} from '../../../shared/agent-runs.ts';
import { claudeCodeBrief, emptyBrief, isPlainText, type ApprovedBrief, type CreativeBrief, type RunRequest } from '../../../shared/creative-brief.ts';
import { filmRoute } from '../../../shared/film-route.ts';
import type { FilmStyle } from '../../../shared/film-styles.ts';
import { isUuid } from '../../../shared/project-validation.ts';
import { agentRunRequestPrefix } from '../../mcp/agent-run-scope.ts';
import type { AgentRunGrants } from '../../auth/agent-run-grants.ts';
import type { AuthContext, AuthMode } from '../../contracts/auth.ts';
import { CloudError, isCloudError } from '../../contracts/errors.ts';
import type { Logger } from '../../infra/logger.ts';
import type { HandoffView } from '../../../shared/memory.ts';
import type { MemoryService } from '../memory-service.ts';
import type { AgentRunner, AgentRunOutcome, SaveRequest } from './codex-runner.ts';
import { loadStyle } from '../briefs/styles.ts';
import { addedFaults } from './projects.ts';
import { routeGuides, withOpened } from './guides.ts';
import type { FilmFrames, RenderedFrame } from './film-frames.ts';
import { reviewRequest, runInstructions } from './prompt.ts';
import type { AgentRunRow, AgentRunStore, RunVersion } from './store.ts';

export interface AgentRunProject { projectId: string; versionId: string; revision: string }

/** The existing project services, reduced to what a run needs. */
export interface AgentRunProjects {
  current(auth: AuthContext, projectId: string): Promise<AgentRunProject>;
  /** What would stop the current project from playing or exporting, once per occurrence, and the fonts it names but does not have. */
  inspect(auth: AuthContext, projectId: string): Promise<FilmFindings>;
  /** What the person selected, read from the current project. Null when it is not there. */
  select(auth: AuthContext, projectId: string, wanted: FilmSelectionRef): Promise<FilmSelection | null>;
  /** False for a project that still holds the empty film it started with. */
  hasFilm(auth: AuthContext, projectId: string): Promise<boolean>;
  restore(auth: AuthContext, projectId: string, input: { targetVersionId: string; expected: AgentRunProject; requestId: string }): Promise<void>;
}

export interface FilmFindings { faults: string[]; fonts: string[] }

/** The approved brief is the only source of what a run is asked to make. */
export interface AgentRunBriefs {
  /**
   * Throws unless `revision` is approved and still the newest edit. Puts its files in the project.
   * A change to a finished film uses the newest approved brief as it is, whatever the draft says now.
   * Null only for a change to a film that never had a brief.
   */
  forRun(auth: AuthContext, projectId: string, revision: number | null, options?: { change: boolean }): Promise<ApprovedBrief | null>;
  /** What the person decided for this film only. */
  decisionsFor(auth: AuthContext, projectId: string): Promise<string[]>;
  agentInput(auth: AuthContext, projectId: string, revision: number | null, run?: RunRequest): Promise<AgentInputItem[]>;
}

export interface AgentRunServiceDeps {
  readonly briefs: AgentRunBriefs;
  readonly store: AgentRunStore;
  readonly projects: AgentRunProjects;
  readonly runner: AgentRunner;
  readonly frames: FilmFrames;
  readonly grants: AgentRunGrants;
  readonly memory: MemoryService;
  readonly mcpUrl: string;
  readonly authMode: AuthMode;
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  readonly timeoutMs?: number;
  readonly minRepairMs?: number;
  readonly approvalTimeoutMs?: number;
  readonly disconnectGraceMs?: number;
}

interface PendingApproval { id: string; settle(outcome: AgentApprovalOutcome): void }

interface LiveRun {
  readonly row: AgentRunRow;
  readonly brief: CreativeBrief;
  readonly style: FilmStyle | null;
  /** What was already there before a change, or came with a template. The run may keep it but not add to it. */
  known: FilmFindings;
  /** The valid film that Codex is looking at. Every save from then on is the one repair. */
  firstFilm: RunVersion | null;
  repair: 'none' | 'denied' | 'allowed';
  check: FilmCheck | null;
  readonly auth: AuthContext;
  state: AgentRunState;
  seq: number;
  writes: Promise<void>;
  readonly stop: AbortController;
  stopReason: 'cancelled' | 'interrupted' | null;
  denied: boolean;
  approval: PendingApproval | null;
  readonly listeners: Set<(event: AgentRunEvent) => void>;
  disconnectTimer: NodeJS.Timeout | null;
  done: Promise<void>;
}

const MAX_ACTIVE_RUNS = 2;
const POLL_MS = 500;
const MAX_FRAMES_MS = 60_000;
/** With less time left than this, the frames are shown to the person but Codex is not asked to repair anything. */
const MIN_REPAIR_MS = 60_000;
/** How long a stored final state may wait for its event before the page is told directly. */
const FINAL_EVENT_POLLS = 10;

const isFinal = (event: AgentRunEvent | undefined): boolean => event?.type === 'state' && !isActiveAgentRun(event.state);

function invalid(message: string): CloudError {
  return new CloudError('INVALID_ARGUMENT', message, { status: 400, applied: false });
}

const stored = ({ timeSec, shows, key, flat }: RenderedFrame): FilmFrame => ({ timeSec, shows, key, flat });

function view(row: AgentRunRow): AgentRunView {
  return {
    id: row.id, projectId: row.projectId, briefRevision: row.briefRevision, prompt: row.prompt,
    change: row.changeRequest, selection: row.selection, route: row.route, guides: row.guides, recalled: row.recalled, baseVersionId: row.baseVersionId, check: row.check, state: row.state, memory: row.memoryStatus,
    error: row.errorCode, rollback: row.rollback, resultVersionId: row.resultVersionId,
    createdAt: row.createdAt.toISOString(), finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/** `briefRevision` is null only for a change to a film that was made without a brief. */
export interface StartAgentRunInput {
  requestId: string; projectId: string; briefRevision: number | null; memory: boolean; change: string | null;
  /** The version the person was looking at. When given, nothing starts from any other one. */
  expectedVersionId: string | null;
  selection: FilmSelectionRef | null;
}

const sameSelection = (stored: FilmSelection | null, asked: FilmSelectionRef | null): boolean =>
  stored?.file === asked?.file && stored?.elementId === asked?.elementId && stored?.timeSec === asked?.timeSec;

function parseChange(change: unknown): string | null {
  if (change === undefined || change === null) return null;
  const text = typeof change === 'string' ? change.replace(/\r\n?/g, '\n').trim() : '';
  if (!text || text.length > MAX_CHANGE_LENGTH || !isPlainText(text)) throw invalid(`change must be 1 to ${MAX_CHANGE_LENGTH} characters of plain text.`);
  return text;
}

const SELECTION_KEYS = ['elementId', 'file', 'timeSec'];
const isShortText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value);

function parseSelection(value: unknown): FilmSelectionRef | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== SELECTION_KEYS.join()) {
    throw invalid('selection must hold exactly file, elementId and timeSec.');
  }
  const { file, elementId, timeSec } = value as Record<string, unknown>;
  if (!isShortText(file, 300) || !/\.html?$/i.test(file) || /^\/|\\|(?:^|\/)\.{1,2}(?:\/|$)/.test(file)) throw invalid('selection.file must be a composition in this project.');
  if (!isShortText(elementId, 200)) throw invalid('selection.elementId is not valid.');
  if (typeof timeSec !== 'number' || !Number.isFinite(timeSec) || timeSec < 0 || timeSec > 86_400) throw invalid('selection.timeSec is not valid.');
  return { file, elementId, timeSec: Math.round(timeSec * 1000) / 1000 };
}

export function parseStartAgentRun(body: unknown): StartAgentRunInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Expected a JSON object.');
  const { requestId, ...rest } = body as Record<string, unknown>;
  if (!isUuid(requestId)) throw invalid('requestId must be a UUID.');
  return { requestId: requestId.toLowerCase(), ...parseAgentRequest(rest) };
}

export function parseAgentRequest(body: unknown): Omit<StartAgentRunInput, 'requestId'> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Expected a JSON object.');
  const { projectId, briefRevision, memory, change, expectedVersionId, selection, ...extra } = body as Record<string, unknown>;
  // Anything else, including a prompt, executable, flag or path, is refused instead of ignored.
  if (Object.keys(extra).length > 0) throw invalid(`Unknown field: ${Object.keys(extra)[0]}`);
  if (!isUuid(projectId)) throw invalid('projectId must be a UUID.');
  const wanted = parseChange(change);
  if (!(briefRevision === null && wanted !== null) && (!Number.isSafeInteger(briefRevision) || (briefRevision as number) < 1)) throw invalid('briefRevision must be an approved revision.');
  if (memory !== undefined && typeof memory !== 'boolean') throw invalid('memory must be true or false.');
  if (expectedVersionId !== undefined && expectedVersionId !== null && !isUuid(expectedVersionId)) throw invalid('expectedVersionId must be a UUID.');
  const selected = parseSelection(selection);
  if (selected && (wanted === null || !expectedVersionId)) throw invalid('selection needs a change and the version it was made in.');
  return { projectId, briefRevision: briefRevision as number | null, memory: memory === true, change: wanted, expectedVersionId: expectedVersionId as string | null ?? null, selection: selected };
}

/**
 * Owns browser-started agent runs. Codex reporting "completed" is never success: a run succeeds only
 * when it saved a new version that can be rendered. Any other ending puts back the last version that
 * the run did not write.
 */
export class AgentRunService {
  private readonly deps: AgentRunServiceDeps;
  private readonly live = new Map<string, LiveRun>();
  private accepting = false;
  private readonly timeoutMs: number;
  private readonly approvalTimeoutMs: number;
  private readonly disconnectGraceMs: number;

  constructor(deps: AgentRunServiceDeps) {
    this.deps = deps;
    this.timeoutMs = deps.timeoutMs ?? 15 * 60_000;
    this.approvalTimeoutMs = deps.approvalTimeoutMs ?? 120_000;
    this.disconnectGraceMs = deps.disconnectGraceMs ?? 10_000;
  }

  /** Runs left active by a previous process cannot be resumed: settle them before accepting new ones. */
  async open(): Promise<void> {
    for (const row of await this.deps.store.active()) {
      const run = this.track(row, await this.deps.store.lastSeq(row.id));
      await this.finish(run, 'interrupted', 'SERVER_ERROR').catch(error => {
        this.deps.logger.error('Could not settle an interrupted agent run', { runId: row.id, error });
      });
    }
    this.accepting = true;
  }

  async close(): Promise<void> {
    this.accepting = false;
    await Promise.allSettled([...this.live.values()].map(run => {
      this.requestStop(run, 'interrupted');
      return run.done;
    }));
  }

  async status(): Promise<Omit<AgentBridgeStatus, 'websiteCapture'>> {
    const memoryAvailable = this.deps.memory.available;
    if (!this.accepting) return { enabled: true, problem: 'UNAVAILABLE', version: null, memoryAvailable };
    const { problem, version } = await this.deps.runner.status();
    return { enabled: true, problem, version, memoryAvailable };
  }

  private owned(row: AgentRunRow | null, auth: AuthContext): AgentRunRow {
    if (!row || row.workspaceId !== auth.workspaceId || row.userId !== auth.userId) {
      throw new CloudError('NOT_FOUND', 'Run not found.', { status: 404, applied: false });
    }
    return row;
  }

  async get(auth: AuthContext, id: string): Promise<AgentRunView> {
    if (!isUuid(id)) throw invalid('Invalid run ID.');
    return view(this.owned(await this.deps.store.get(id), auth));
  }

  /** One of the frames this run was checked with. */
  async frame(auth: AuthContext, id: string, key: string): Promise<Buffer> {
    const row = this.owned(isUuid(id) ? await this.deps.store.get(id) : null, auth);
    const known = [...row.check?.frames ?? [], ...row.check?.after ?? []].some(frame => frame.key === key);
    const png = known ? await this.deps.frames.read(auth, row.projectId, key) : null;
    if (!png) throw new CloudError('NOT_FOUND', 'This frame is no longer stored.', { status: 404, applied: false });
    return png;
  }

  async recent(auth: AuthContext): Promise<AgentRunView[]> {
    return (await this.deps.store.recent(auth.workspaceId, auth.userId, 10)).map(view);
  }

  async start(auth: AuthContext, input: StartAgentRunInput): Promise<AgentRunView> {
    const existing = await this.deps.store.findByRequest(auth.workspaceId, input.requestId);
    if (existing) {
      this.owned(existing, auth);
      if (existing.projectId !== input.projectId || existing.briefRevision !== input.briefRevision || existing.changeRequest !== input.change
        || !sameSelection(existing.selection, input.selection)) {
        throw new CloudError('REQUEST_ID_CONFLICT', 'This requestId was used for a different run.', { status: 409, applied: false });
      }
      return view(existing);
    }
    const { problem } = await this.status();
    if (problem) throw new CloudError('AGENT_UNAVAILABLE', 'Codex is not ready.', { status: 503, applied: false, details: { problem } });
    if (this.live.size >= MAX_ACTIVE_RUNS) throw this.busy();
    if ([...this.live.values()].some(run => run.row.projectId === input.projectId)) throw this.busy();
    const approved = await this.approvedFor(auth, input);
    const brief = approved?.brief ?? emptyBrief();
    const route = filmRoute(brief, input.change !== null);
    const style = route === 'change' || !brief.styleId ? null : await loadStyle(brief.styleId);
    const guides = [...await routeGuides(route), ...style ? [{ id: `library/skills/${style.id}`, version: style.version, named: true, opened: true }] : []];
    // Read after the brief's files are in place, so undoing a run keeps them.
    const { base, selection } = await this.startingPoint(auth, input);
    const row = await this.deps.store.create({
      workspaceId: auth.workspaceId, userId: auth.userId, projectId: base.projectId, requestId: input.requestId,
      briefRevision: input.briefRevision, prompt: brief.prompt, changeRequest: input.change, selection, memoryEnabled: input.memory, route, guides, baseVersionId: base.versionId, baseRevision: base.revision,
    });
    if (!row) {
      // Either a concurrent duplicate of this request, or the project is already being changed.
      const duplicate = await this.deps.store.findByRequest(auth.workspaceId, input.requestId);
      if (duplicate) return view(this.owned(duplicate, auth));
      throw this.busy();
    }
    const run = this.track(row, 0, brief, style);
    run.done = this.execute(run).catch(error => {
      this.deps.logger.error('Agent run could not be settled', { runId: row.id, error });
    }).finally(() => { this.live.delete(row.id); });
    return view(row);
  }

  /** The exact version a request is about, with the selected element as that version has it. */
  private async startingPoint(auth: AuthContext, input: Omit<StartAgentRunInput, 'requestId'>): Promise<{ base: AgentRunProject; selection: FilmSelection | null }> {
    const base = await this.deps.projects.current(auth, input.projectId);
    const moved = () => new CloudError('VERSION_CONFLICT', 'The film was saved again since you looked at it.', { status: 409, applied: false });
    if (input.expectedVersionId && base.versionId !== input.expectedVersionId.toLowerCase()) throw moved();
    if (!input.selection) return { base, selection: null };
    const selection = await this.deps.projects.select(auth, input.projectId, input.selection);
    // The element was read from the newest files, so they have to be that same version still.
    if ((await this.deps.projects.current(auth, input.projectId)).versionId !== base.versionId) throw moved();
    if (!selection) throw new CloudError('INVALID_ARGUMENT', 'The selected element is no longer in the film.', { status: 409, applied: false, details: { problem: 'SELECTION_GONE' } });
    return { base, selection };
  }

  private async approvedFor(auth: AuthContext, input: Omit<StartAgentRunInput, 'requestId'>): Promise<ApprovedBrief | null> {
    const approved = await this.deps.briefs.forRun(auth, input.projectId, input.briefRevision, { change: input.change !== null });
    if (!approved && !await this.deps.projects.hasFilm(auth, input.projectId)) {
      throw new CloudError('INVALID_ARGUMENT', 'This project has no film to change yet.', { status: 409, applied: false });
    }
    return approved;
  }

  private busy(): CloudError {
    return new CloudError('AGENT_RUN_ACTIVE', 'Codex is already working. Wait for it or cancel it first.', { status: 409, applied: false });
  }

  /** The same request, brief, decisions and memory as a run, as text for the person to paste into another agent. */
  async handoff(auth: AuthContext, input: Omit<StartAgentRunInput, 'requestId'>): Promise<HandoffView> {
    const approved = await this.approvedFor(auth, input);
    const { selection } = await this.startingPoint(auth, input);
    const brief = approved?.brief ?? emptyBrief();
    const { status, recalled } = input.memory
      ? await this.deps.memory.recall({ userId: auth.userId, cue: input.change ?? brief.prompt }) : { status: 'off' as const, recalled: [] };
    const text = claudeCodeBrief(input.projectId, approved, {
      style: input.change === null && brief.styleId ? await loadStyle(brief.styleId) : null,
      change: input.change, selection, decisions: await this.deps.briefs.decisionsFor(auth, input.projectId), recalled: recalled.map(item => item.text),
    });
    return { text, route: filmRoute(brief, input.change !== null), memory: status, recalled };
  }

  async cancel(auth: AuthContext, id: string): Promise<AgentRunView> {
    const row = this.owned(isUuid(id) ? await this.deps.store.get(id) : null, auth);
    const run = this.live.get(id);
    if (run && !run.stopReason) {
      this.requestStop(run, 'cancelled');
      this.emit(run, { type: 'cancel_requested' });
    }
    return view(row);
  }

  async decide(auth: AuthContext, id: string, approvalId: string, allow: boolean): Promise<void> {
    this.owned(isUuid(id) ? await this.deps.store.get(id) : null, auth);
    const approval = this.live.get(id)?.approval;
    if (!approval || approval.id !== approvalId) {
      throw new CloudError('NOT_FOUND', 'This request is no longer waiting for an answer.', { status: 409, applied: false });
    }
    approval.settle(allow ? 'allowed' : 'denied');
  }

  /**
   * Replays stored events after `afterSeq`, then follows new ones. Every event is delivered once, in order.
   * A run this server does not hold yet, or that another server settles, is followed through the store.
   */
  async subscribe(auth: AuthContext, id: string, afterSeq: number, deliver: (event: AgentRunEvent) => void): Promise<{ ended: boolean; close(): void }> {
    const row = this.owned(isUuid(id) ? await this.deps.store.get(id) : null, auth);
    const run = this.live.get(id);
    let last = afterSeq;
    let ended = false;
    const forward = (event: AgentRunEvent) => {
      if (event.seq <= last) return;
      last = event.seq;
      ended ||= isFinal(event);
      deliver(event);
    };
    let waiting: AgentRunEvent[] | null = [];
    const listener = (event: AgentRunEvent) => { if (waiting) waiting.push(event); else forward(event); };
    if (run) {
      run.listeners.add(listener);
      if (run.disconnectTimer) { clearTimeout(run.disconnectTimer); run.disconnectTimer = null; }
      await run.writes;
    }
    for (const event of await this.deps.store.eventsAfter(id, afterSeq)) forward(event);
    for (const event of waiting) forward(event);
    waiting = null;
    // A page that already has the final event gets nothing new, but its run is over.
    if (!ended && !isActiveAgentRun(row.state)) ended = isFinal((await this.deps.store.eventsAfter(id, 0)).at(-1));
    const unfollow = ended ? () => {} : this.followStore(id, () => last, () => ended, forward);
    return {
      ended,
      close: () => {
        unfollow();
        if (!run?.listeners.delete(listener)) return;
        this.watchConnection(run);
      },
    };
  }

  private followStore(id: string, position: () => number, ended: () => boolean, forward: (event: AgentRunEvent) => void): () => void {
    let misses = 0;
    let stopped = false;
    let timer: NodeJS.Timeout;
    const poll = async () => {
      try {
        if (!this.live.has(id)) {
          const row = await this.deps.store.get(id);
          const events = await this.deps.store.eventsAfter(id, position());
          if (stopped) return;
          for (const event of events) forward(event);
          // The server that ended the run may have died between storing the state and its event.
          if (!ended() && row && !isActiveAgentRun(row.state) && ++misses >= FINAL_EVENT_POLLS) {
            forward({ type: 'state', state: row.state, seq: position() + 1, at: (row.finishedAt ?? new Date()).toISOString(),
              ...(row.errorCode && { error: row.errorCode }), ...(row.rollback && { rollback: row.rollback }) });
          }
        }
      } catch (error) {
        this.deps.logger.warn('Agent run events could not be read; trying again', { runId: id, error });
      }
      if (!stopped && !ended()) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }

  private track(row: AgentRunRow, seq: number, brief: CreativeBrief = emptyBrief(), style: FilmStyle | null = null): LiveRun {
    const run: LiveRun = {
      row, brief, style, known: { faults: [], fonts: [] }, firstFilm: null, repair: 'none', check: row.check, state: row.state, seq, writes: Promise.resolve(), stop: new AbortController(), stopReason: null, denied: false,
      approval: null, listeners: new Set(), disconnectTimer: null, done: Promise.resolve(),
      auth: {
        workspaceId: row.workspaceId, userId: row.userId, role: 'owner', authMode: this.deps.authMode, authMethod: 'dev_bypass',
        scopes: ['projects:read', 'projects:write'], entry: 'web',
      },
    };
    this.live.set(row.id, run);
    return run;
  }

  private emit(run: LiveRun, body: AgentRunEventBody): void {
    const event: AgentRunEvent = { ...body, seq: ++run.seq, at: new Date().toISOString() };
    // Store before showing, so a reconnecting browser never misses something another one saw.
    run.writes = run.writes.then(() => this.deps.store.appendEvent(run.row.id, event)).then(
      () => { for (const listener of run.listeners) listener(event); },
      error => {
        this.deps.logger.error('Agent run event could not be stored', { runId: run.row.id, error });
        this.requestStop(run, 'interrupted');
      },
    );
  }

  private async move(run: LiveRun, to: AgentRunState, patch: Parameters<AgentRunStore['transition']>[3] = {}): Promise<boolean> {
    const from = run.state;
    if (!await this.deps.store.transition(run.row.id, from, to, patch)) return false;
    run.state = to;
    this.emit(run, {
      type: 'state', state: to, ...(patch.errorCode && { error: patch.errorCode }), ...(patch.rollback && { rollback: patch.rollback }),
    });
    return true;
  }

  private requestStop(run: LiveRun, reason: 'cancelled' | 'interrupted'): void {
    if (run.stopReason) return;
    run.stopReason = reason;
    run.approval?.settle('cancelled');
    run.stop.abort();
  }

  private watchConnection(run: LiveRun): void {
    if (!run.approval || run.listeners.size > 0 || run.disconnectTimer) return;
    run.disconnectTimer = setTimeout(() => {
      run.disconnectTimer = null;
      if (run.listeners.size === 0) run.approval?.settle('disconnected');
    }, this.disconnectGraceMs);
  }

  /** Resolves true only for an explicit answer while the run is still waiting. Everything else denies. */
  private async askToSave(run: LiveRun, request: SaveRequest): Promise<boolean> {
    if (run.approval || run.stopReason || request.signal.aborted || run.state !== 'running') return false;
    const repair = run.firstFilm !== null;
    if (repair && run.repair !== 'none') return false;
    // A save by anyone else ends this run's right to save, even if it has read that newer version since.
    const { mine, others } = await this.deps.store.versions(run.row);
    if (others && others.versionId !== run.row.baseVersionId) return false;
    const onVersion = mine?.versionId ?? run.row.baseVersionId;
    if (run.approval || run.stopReason || request.signal.aborted || run.state !== 'running') return false;
    if (repair) run.repair = 'denied';
    const id = randomUUID();
    let settle!: (outcome: AgentApprovalOutcome) => void;
    const decided = new Promise<AgentApprovalOutcome>(resolve => { settle = resolve; });
    run.approval = { id, settle };
    const timer = setTimeout(() => settle('timed_out'), this.approvalTimeoutMs);
    request.signal.addEventListener('abort', () => settle('cancelled'), { once: true });
    let outcome: AgentApprovalOutcome = 'cancelled';
    try {
      await this.move(run, 'awaiting_approval');
      this.emit(run, { type: 'approval_requested', approval: {
        id, kind: 'save', summary: request.summary, files: request.files, fileCount: request.fileCount,
        expiresAt: new Date(Date.now() + this.approvalTimeoutMs).toISOString(), ...(repair && { repair }),
      } });
      this.watchConnection(run);
      outcome = await decided;
    } finally {
      clearTimeout(timer);
      if (run.disconnectTimer) { clearTimeout(run.disconnectTimer); run.disconnectTimer = null; }
      run.approval = null;
    }
    this.emit(run, { type: 'approval_resolved', approvalId: id, outcome });
    if (run.stopReason || !await this.move(run, 'running')) return false;
    if (outcome !== 'allowed') {
      run.denied = true;
      return false;
    }
    if (repair) run.repair = 'allowed';
    this.deps.grants.allowSave(run.row.id, onVersion);
    return true;
  }

  private async recall(run: LiveRun): Promise<string[]> {
    const { id, userId, memoryEnabled, changeRequest, prompt } = run.row;
    const found = memoryEnabled
      ? await this.deps.memory.recall({ userId, cue: changeRequest ?? prompt, signal: run.stop.signal })
      : { status: 'off' as const, recalled: [] };
    await this.deps.store.setMemory(id, found.status, found.recalled);
    // Forgetting cleans stored runs, but something forgotten just before this one was stored is still in it.
    const recalled = await this.deps.memory.stillKnown(userId, found.recalled);
    if (recalled.length < found.recalled.length) await this.deps.store.setMemory(id, found.status, recalled);
    // The text stays out of the event, which is never rewritten. The page reads it from the run.
    this.emit(run, { type: 'memory', status: found.status });
    return recalled.map(item => item.text);
  }

  private async execute(run: LiveRun): Promise<void> {
    const { row } = run;
    let outcome: AgentRunOutcome;
    try {
      await this.move(run, 'running');
      if (run.brief.template || row.changeRequest !== null) run.known = await this.deps.projects.inspect(run.auth, row.projectId);
      const recalled = await this.recall(run);
      const input = await this.deps.briefs.agentInput(run.auth, row.projectId, row.briefRevision, { change: row.changeRequest, selection: row.selection, style: run.style, recalled });
      const runToken = this.deps.grants.issue({
        // The token outlives the turn limit only long enough to finish stopping.
        runId: row.id, projectId: row.projectId, owner: run.auth, ttlMs: this.timeoutMs + 60_000,
      });
      outcome = run.stopReason ? { status: 'interrupted' } : await this.deps.runner.run({
        runToken, mcpUrl: this.deps.mcpUrl, projectId: row.projectId,
        instructions: runInstructions(row.projectId, row.briefRevision === null ? null : run.brief, row.changeRequest !== null), input,
        timeoutMs: this.timeoutMs, approvalTimeoutMs: this.approvalTimeoutMs + 5_000, signal: run.stop.signal,
        onProgress: event => this.emit(run, event),
        onSave: request => this.askToSave(run, request),
        onReview: deadline => this.review(run, deadline),
      });
    } catch (error) {
      this.deps.logger.error('Agent run failed', { runId: row.id, error });
      outcome = { status: 'failed', error: 'SERVER_ERROR' };
    }
    const opened = this.deps.grants.opened(row.id);
    // From here the agent can no longer change the project, so the result below is final.
    await this.deps.grants.revoke(row.id);
    await withOpened(row.guides, opened).then(guides => this.deps.store.setGuides(row.id, guides))
      .catch(error => { this.deps.logger.warn('The guides a run opened could not be stored', { runId: row.id, error }); });
    if (run.stopReason) return this.finish(run, run.stopReason, run.stopReason === 'interrupted' ? 'SERVER_ERROR' : undefined);
    if (outcome.status === 'failed') {
      if (outcome.error !== 'USAGE_LIMIT' || !await this.savedPlayableFilm(run)) return this.finish(run, 'failed', outcome.error);
      await this.setCheck(run, { status: 'not_run', reason: 'usage_limit' }).catch(error => { this.deps.logger.error('The visual check could not be stored', { runId: row.id, error }); });
      return this.settleCompleted(run, false);
    }
    if (outcome.status === 'interrupted') return this.finish(run, 'failed', 'AGENT_STOPPED');
    await this.settleCompleted(run, outcome.review === 'completed');
  }

  private async setCheck(run: LiveRun, change: Partial<FilmCheck>): Promise<void> {
    const check: FilmCheck = { ...run.check ?? { status: 'not_run', frames: [], repair: null, after: [] }, ...change };
    await this.deps.store.setCheck(run.row.id, check);
    run.check = check;
    this.emit(run, { type: 'check', status: check.status });
  }

  private async look(run: LiveRun, film: RunVersion, timeoutMs: number): Promise<{ frames: RenderedFrame[]; wanted: number }> {
    return this.deps.frames.capture(run.auth, run.row.projectId, film, { signal: run.stop.signal, timeoutMs: Math.max(timeoutMs, 1) }).catch(error => {
      this.deps.logger.warn('Frames of a film could not be rendered', { runId: run.row.id, error });
      return { frames: [], wanted: 0 };
    });
  }

  /** Codex is done. Show it, and the person, real frames of the film it saved. Nothing here can fail the run. */
  private async review(run: LiveRun, deadline: number): Promise<AgentInputItem[] | null> {
    try {
      const { mine } = await this.deps.store.versions(run.row);
      if (run.stopReason || !mine || mine.revision === run.row.baseRevision) return null;
      const added = await this.added(run);
      if (added.faults.length > 0) return null;
      this.emit(run, { type: 'activity', activity: 'checking_frames' });
      const { frames, wanted } = await this.look(run, mine, Math.min(MAX_FRAMES_MS, deadline - Date.now() - 5_000));
      if (run.stopReason) return null;
      await this.setCheck(run, { status: frames.length === 0 ? 'not_run' : frames.length < wanted ? 'partial' : 'checked', frames: frames.map(stored) });
      if (frames.length === 0 || deadline - Date.now() < (this.deps.minRepairMs ?? MIN_REPAIR_MS)) return null;
      run.firstFilm = mine;
      return reviewRequest(frames, added.fonts.length > 0);
    } catch (error) {
      this.deps.logger.error('The visual check did not run', { runId: run.row.id, error });
      return null;
    }
  }

  /** Keeps a repair only if Codex finished it and it plays. Otherwise the film from before it comes back as the newest version. */
  private async settleRepair(run: LiveRun, finished: boolean): Promise<void> {
    const first = run.firstFilm;
    if (!first || run.stopReason) return;
    const { mine } = await this.deps.store.versions(run.row);
    if (!mine || mine.revision === first.revision) {
      return this.setCheck(run, { repair: run.repair === 'none' ? finished ? 'not_needed' : 'failed' : run.repair === 'denied' ? 'denied' : 'failed' });
    }
    const worse = (await this.added(run)).faults.length > 0;
    if (finished && !worse) {
      await this.setCheck(run, { repair: 'saved', after: (await this.look(run, mine, MAX_FRAMES_MS)).frames.map(stored) });
      return;
    }
    const head = await this.deps.projects.current(run.auth, run.row.projectId);
    if (head.versionId === mine.versionId) {
      // Named like the run's own saves, so cancelling or a crash still goes back to before the run.
      await this.deps.projects.restore(run.auth, run.row.projectId, { targetVersionId: first.versionId, expected: head, requestId: `${agentRunRequestPrefix(run.row.id)}keep` });
    }
    await this.setCheck(run, { repair: worse ? 'worse' : 'failed' });
  }

  /** What this run is responsible for. What was there before is not, but a run may not add any. */
  private async added(run: LiveRun): Promise<FilmFindings & { allFonts: string[] }> {
    const { faults, fonts } = await this.deps.projects.inspect(run.auth, run.row.projectId);
    return { faults: addedFaults(faults, run.known.faults), fonts: fonts.filter(font => !run.known.fonts.includes(font)), allFonts: fonts };
  }

  /** The plan can run out between an approved save and Codex's last words. The person allowed that film, so it is kept if it plays. */
  private async savedPlayableFilm(run: LiveRun): Promise<boolean> {
    try {
      const { mine } = await this.deps.store.versions(run.row);
      if (!mine || mine.revision === run.row.baseRevision) return false;
      const head = await this.deps.projects.current(run.auth, run.row.projectId);
      return head.versionId === mine.versionId && (await this.added(run)).faults.length === 0;
    } catch (error) {
      this.deps.logger.error('A film saved before the usage limit could not be checked', { runId: run.row.id, error });
      return false;
    }
  }

  private async settleCompleted(run: LiveRun, reviewed: boolean): Promise<void> {
    await this.move(run, 'validating');
    let problem: AgentRunError | null = null;
    let versionId: string | undefined;
    try {
      await this.settleRepair(run, reviewed).catch(error => { this.deps.logger.error('A repair could not be settled', { runId: run.row.id, error }); });
      const { mine, others } = await this.deps.store.versions(run.row);
      versionId = mine?.versionId;
      if (!mine || mine.revision === run.row.baseRevision) {
        // Somebody saved while the run worked, so its own save was refused as out of date.
        problem = run.denied ? 'SAVE_DENIED' : !mine && others && others.versionId !== run.row.baseVersionId ? 'PROJECT_CHANGED' : 'NO_CHANGES';
      }
      else {
        const { faults, allFonts } = await this.added(run);
        if (faults.length > 0) problem = 'INVALID_RESULT';
        else if (allFonts.length > 0) await this.setCheck(run, { missingFonts: allFonts });
      }
    } catch (error) {
      this.deps.logger.error('Agent run result could not be checked', { runId: run.row.id, error });
      problem = 'SERVER_ERROR';
    }
    if (run.stopReason) return this.finish(run, run.stopReason, run.stopReason === 'interrupted' ? 'SERVER_ERROR' : undefined);
    if (problem || !versionId) return this.finish(run, 'failed', problem ?? 'NO_CHANGES');
    await this.move(run, 'succeeded', { resultVersionId: versionId });
    await run.writes;
  }

  private async finish(run: LiveRun, state: 'failed' | 'cancelled' | 'interrupted', error?: AgentRunError): Promise<void> {
    const rollback = await this.rollBack(run);
    await this.move(run, state, { errorCode: error ?? null, rollback });
    await run.writes;
    this.live.delete(run.row.id);
  }

  /** Restore the newest version this run did not write, unless somebody has already continued from its work. */
  private async rollBack(run: LiveRun): Promise<AgentRunRollback> {
    const { row, auth } = run;
    try {
      const { mine, others } = await this.deps.store.versions(row);
      if (!mine) return 'not_needed';
      const head = await this.deps.projects.current(auth, row.projectId);
      if (head.versionId !== mine.versionId) return 'kept_newer_changes';
      if (!others) return 'failed';
      await this.deps.projects.restore(auth, row.projectId, {
        targetVersionId: others.versionId, expected: head, requestId: `agent-undo-${row.id}`,
      });
      return 'restored';
    } catch (error) {
      if (isCloudError(error) && error.code === 'VERSION_CONFLICT') return 'kept_newer_changes';
      this.deps.logger.error('Agent run changes could not be undone', { runId: row.id, error });
      return 'failed';
    }
  }
}

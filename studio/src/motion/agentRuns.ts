import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  isActiveAgentRun, isFinalAgentRun, type AgentActivity, type AgentApprovalRequest, type AgentBridgeStatus, type AgentMemoryStatus,
  type AgentRunError, type AgentRunEvent, type AgentRunRollback, type AgentRunState, type AgentRunView,
} from '../../../shared/agent-runs';
import type { FilmSelectionRef } from '../../../shared/agent-runs';
import type { BriefView } from '../../../shared/creative-brief';
import { agentRunChanged } from './agentQuestion';
import { motionApi } from './useWorkspace';

const BASE = '/agent-runs';
/** The run on screen, so a finished film can still be changed after a reload. */
const OPEN_RUN = 'om-agent-run';
const remember = (key: string, id: string | null) => {
  try { if (id) localStorage.setItem(key, id); else localStorage.removeItem(key); } catch { /* Only this page knows, then. */ }
};
const remembered = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Everything on screen comes from events the server recorded. Nothing is estimated or animated ahead of them. */
export interface AgentRunProgress {
  runId: string;
  seq: number;
  state: AgentRunState;
  activity: AgentActivity | null;
  stepFailed: boolean;
  steps: AgentActivity[];
  message: string | null;
  memory: AgentMemoryStatus;
  approval: AgentApprovalRequest | null;
  cancelling: boolean;
  /** Codex has ended and the person decides about, or is saving, the film it left behind. */
  late: boolean;
  error: AgentRunError | null;
  rollback: AgentRunRollback | null;
}

export function startProgress(run: AgentRunView): AgentRunProgress {
  return {
    runId: run.id, seq: 0, state: run.state, activity: null, stepFailed: false, steps: [], message: null,
    memory: run.memory, approval: null, cancelling: false, late: run.state === 'unsaved', error: run.error, rollback: run.rollback,
  };
}

export function applyRunEvent(progress: AgentRunProgress, event: AgentRunEvent): AgentRunProgress {
  // A reconnect can replay what is already shown.
  if (event.seq <= progress.seq) return progress;
  const next = { ...progress, seq: event.seq };
  switch (event.type) {
    case 'state':
      return { ...next, state: event.state, late: next.late || event.state === 'unsaved',
        // Saving an unsaved film leaves the reason it was not saved behind.
        ...(event.state === 'validating' || event.state === 'succeeded' ? { error: null, rollback: null } : { error: event.error ?? next.error, rollback: event.rollback ?? next.rollback }),
        ...(!isActiveAgentRun(event.state) && { approval: null, cancelling: false }) };
    case 'activity':
      return { ...next, activity: event.activity, stepFailed: event.failed === true,
        steps: next.steps.includes(event.activity) ? next.steps : [...next.steps, event.activity] };
    case 'message': return { ...next, message: event.text };
    case 'memory': return { ...next, memory: event.status };
    case 'approval_requested': return { ...next, approval: event.approval };
    case 'approval_resolved': return { ...next, approval: next.approval?.id === event.approvalId ? null : next.approval };
    case 'cancel_requested': return { ...next, cancelling: true };
    default: return next;
  }
}

type Action = { type: 'open'; run: AgentRunView } | { type: 'event'; runId: string; event: AgentRunEvent } | { type: 'close' };
function reduce(current: AgentRunProgress | null, action: Action): AgentRunProgress | null {
  if (action.type === 'close') return null;
  if (action.type === 'open') return startProgress(action.run);
  return current?.runId === action.runId ? applyRunEvent(current, action.event) : current;
}

/** The film follows the brief that was approved last, whatever has been typed since. Null for a film made without one. */
export const approvedRevision = async (projectId: string): Promise<number | null> =>
  (await motionApi<BriefView>(`/projects/${encodeURIComponent(projectId)}/brief`)).approved?.revision ?? null;

/** Which runs a place shows: every one, only those of one project, or only those of the other projects. */
export type RunScope = { only: string } | { except: string } | null;
const inScope = (scope: RunScope, run: AgentRunView) => !scope || ('only' in scope ? run.projectId === scope.only : run.projectId !== scope.except);

export interface StartRunInput {
  projectId: string; briefRevision: number | null; memory: boolean; change?: string;
  expectedVersionId?: string; selection?: FilmSelectionRef;
}

export function useAgentRun(scope: RunScope = null, enabled = true) {
  const only = scope && 'only' in scope ? scope.only : null;
  const except = scope && 'except' in scope ? scope.except : null;
  const openKey = only ? `${OPEN_RUN}:${only}` : OPEN_RUN;
  const [status, setStatus] = useState<AgentBridgeStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [anyRun, setRun] = useState<AgentRunView | null>(null);
  // Opening another project shows nothing of the one before, not even for a moment.
  const run = anyRun && inScope(scope, anyRun) ? anyRun : null;
  const [connected, setConnected] = useState(true);
  /** Finished films that still wait for an answer, also while another run is on screen. */
  const [unsaved, setUnsaved] = useState<AgentRunView[]>([]);
  /** Counts up to follow a run again from its first event. */
  const [follow, setFollow] = useState(0);
  const [anyProgress, dispatch] = useReducer(reduce, null);
  const progress = run && anyProgress?.runId === run.id ? anyProgress : null;
  const pendingRequest = useRef<{ key: string; id: string } | null>(null);

  const refresh = useCallback(async () => {
    setStatusFailed(false);
    try { setStatus(await motionApi<AgentBridgeStatus>(`${BASE}/status`)); } catch { setStatusFailed(true); }
  }, []);

  const open = useCallback((next: AgentRunView) => {
    dispatch({ type: 'open', run: next });
    setConnected(true);
    setRun(next);
    setFollow(count => count + 1);
    agentRunChanged();
    if (!except) remember(openKey, next.id);
  }, [except, openKey]);

  useEffect(() => { if (enabled) void refresh(); }, [enabled, refresh]);
  /** Unsaved films the person put aside for now. They come back with a reload. */
  const later = useRef(new Set<string>());
  /** The run on screen that is still going, so that looking again never replaces it. */
  const busyWith = useRef<string | null>(null);
  busyWith.current = progress && isActiveAgentRun(progress.state) ? progress.runId : null;
  const onScreen = useRef<AgentRunView | null>(null);
  onScreen.current = run && progress ? { ...run, state: progress.state } : run;
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const scoped: RunScope = only ? { only } : except ? { except } : null;
    // Come back after a reload to a run that is still going, or else to the finished one that was on screen.
    const look = async (again: boolean) => {
      const { runs } = await motionApi<{ runs: AgentRunView[] }>(BASE);
      const mine = runs.filter(item => inScope(scoped, item));
      if (!current) return;
      setUnsaved(mine.filter(item => item.state === 'unsaved'));
      const id = again || except ? null : remembered(openKey);
      const shown = onScreen.current;
      const found = mine.find(item => isActiveAgentRun(item.state)) ?? mine.find(item => item.id === shown?.id && shown.state === 'unsaved' && item.state !== 'unsaved')
        ?? (shown && again ? undefined : mine.find(item => item.state === 'unsaved' && !later.current.has(item.id))) ?? mine.find(item => item.id === id)
        ?? (id && only ? await motionApi<AgentRunView>(`${BASE}/${encodeURIComponent(id)}`).catch(() => null) : null);
      if (current && found && inScope(scoped, found) && busyWith.current === null) open(found);
    };
    void look(false).catch(() => {});
    if (!scoped) return () => { current = false; };
    // Another window may have started one in the meantime.
    const onFocus = () => { if (busyWith.current === null) void look(true).catch(() => {}); };
    window.addEventListener('focus', onFocus);
    return () => { current = false; window.removeEventListener('focus', onFocus); };
  }, [enabled, except, only, open, openKey]);

  const runId = run?.id;
  const reload = useCallback(async () => {
    if (!runId) return;
    const latest = await motionApi<AgentRunView>(`${BASE}/${encodeURIComponent(runId)}`);
    setRun(shown => shown?.id === latest.id ? latest : shown);
  }, [runId]);
  useEffect(() => {
    if (!runId) return;
    // The browser reconnects by itself and sends the last event it received.
    const stream = new EventSource(`/motion-api${BASE}/${encodeURIComponent(runId)}/events`);
    let settle: ReturnType<typeof setTimeout> | undefined;
    stream.onopen = () => setConnected(true);
    stream.onerror = () => setConnected(false);
    stream.addEventListener('run', message => {
      const event = JSON.parse((message as MessageEvent<string>).data) as AgentRunEvent;
      setConnected(true);
      dispatch({ type: 'event', runId, event });
      const ended = event.type === 'state' && !isActiveAgentRun(event.state);
      clearTimeout(settle);
      if (event.type === 'state' && isFinalAgentRun(event.state)) stream.close();
      // Nothing follows an unsaved film until somebody answers. What already followed it arrives together with it.
      else if (ended) settle = setTimeout(() => stream.close(), 1_000);
      if (ended || event.type === 'approval_requested' || event.type === 'approval_resolved') agentRunChanged();
      // The run itself holds what an event does not: the version it saved, its frames and the text it was given from memory.
      if (ended || event.type === 'memory' || event.type === 'check') void reload().catch(() => {});
    });
    return () => { clearTimeout(settle); stream.close(); };
  }, [follow, reload, runId]);

  const start = useCallback(async (input: StartRunInput) => {
    // Repeating a request that may have been received must not start a second run.
    const key = JSON.stringify(input);
    if (pendingRequest.current?.key !== key) pendingRequest.current = { key, id: crypto.randomUUID() };
    const started = await motionApi<AgentRunView>(BASE, json({ requestId: pendingRequest.current.id, ...input }));
    pendingRequest.current = null;
    open(started);
  }, [open]);

  const cancel = useCallback(async () => {
    if (runId) await motionApi(`${BASE}/${runId}/cancel`, json({}));
  }, [runId]);
  const decide = useCallback(async (approvalId: string, decision: 'allow' | 'deny') => {
    if (runId) await motionApi(`${BASE}/${runId}/approvals/${approvalId}`, json({ decision }));
  }, [runId]);
  /** Save or discard a film that Codex finished but that is not in the project. */
  const settleUnsaved = useCallback(async (decision: 'save' | 'discard') => {
    if (!runId) return;
    const answered = await motionApi<AgentRunView>(`${BASE}/${runId}/unsaved`, json({ decision }));
    setUnsaved(list => list.filter(item => item.id !== runId));
    open(answered);
  }, [open, runId]);
  const close = useCallback(() => {
    const left = onScreen.current;
    if (left?.state === 'unsaved') { later.current.add(left.id); setUnsaved(list => list.some(item => item.id === left.id) ? list : [left, ...list]); }
    setRun(null); if (!except) remember(openKey, null); dispatch({ type: 'close' }); }, [except, openKey]);

  return { status, statusFailed, refresh, reload, run, progress, connected, start, cancel, decide, close, unsaved, open, settleUnsaved };
}

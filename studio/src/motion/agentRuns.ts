import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  isActiveAgentRun, type AgentActivity, type AgentApprovalRequest, type AgentBridgeStatus, type AgentMemoryStatus,
  type AgentRunError, type AgentRunEvent, type AgentRunRollback, type AgentRunState, type AgentRunView,
} from '../../../shared/agent-runs';
import { motionApi } from './useWorkspace';

const BASE = '/agent-runs';
/** The run on screen, so a finished film can still be changed after a reload. */
const OPEN_RUN = 'om-agent-run';
const remember = (id: string | null) => {
  try { if (id) localStorage.setItem(OPEN_RUN, id); else localStorage.removeItem(OPEN_RUN); } catch { /* Only this page knows, then. */ }
};
const remembered = () => { try { return localStorage.getItem(OPEN_RUN); } catch { return null; } };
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
  error: AgentRunError | null;
  rollback: AgentRunRollback | null;
}

export function startProgress(run: AgentRunView): AgentRunProgress {
  return {
    runId: run.id, seq: 0, state: run.state, activity: null, stepFailed: false, steps: [], message: null,
    memory: run.memory, approval: null, cancelling: false, error: run.error, rollback: run.rollback,
  };
}

export function applyRunEvent(progress: AgentRunProgress, event: AgentRunEvent): AgentRunProgress {
  // A reconnect can replay what is already shown.
  if (event.seq <= progress.seq) return progress;
  const next = { ...progress, seq: event.seq };
  switch (event.type) {
    case 'state':
      return { ...next, state: event.state, error: event.error ?? next.error, rollback: event.rollback ?? next.rollback,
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

export function useAgentRun() {
  const [status, setStatus] = useState<AgentBridgeStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [run, setRun] = useState<AgentRunView | null>(null);
  const [connected, setConnected] = useState(true);
  const [progress, dispatch] = useReducer(reduce, null);
  const pendingRequest = useRef<{ key: string; id: string } | null>(null);

  const refresh = useCallback(async () => {
    setStatusFailed(false);
    try { setStatus(await motionApi<AgentBridgeStatus>(`${BASE}/status`)); } catch { setStatusFailed(true); }
  }, []);

  const open = useCallback((next: AgentRunView) => {
    dispatch({ type: 'open', run: next });
    setConnected(true);
    setRun(next);
    remember(next.id);
  }, []);

  useEffect(() => {
    let current = true;
    void refresh();
    // Come back after a reload to a run that is still going, or else to the finished one that was on screen.
    void motionApi<{ runs: AgentRunView[] }>(BASE).then(({ runs }) => {
      const found = runs.find(item => isActiveAgentRun(item.state)) ?? runs.find(item => item.id === remembered());
      if (current && found) open(found);
    }).catch(() => {});
    return () => { current = false; };
  }, [open, refresh]);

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
    stream.onopen = () => setConnected(true);
    stream.onerror = () => setConnected(false);
    stream.addEventListener('run', message => {
      const event = JSON.parse((message as MessageEvent<string>).data) as AgentRunEvent;
      setConnected(true);
      dispatch({ type: 'event', runId, event });
      const ended = event.type === 'state' && !isActiveAgentRun(event.state);
      if (ended) stream.close();
      // The run itself holds what an event does not: the version it saved, its frames and the text it was given from memory.
      if (ended || event.type === 'memory' || event.type === 'check') void reload().catch(() => {});
    });
    return () => stream.close();
  }, [reload, runId]);

  const start = useCallback(async (input: { projectId: string; briefRevision: number | null; memory: boolean; change?: string }) => {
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
  const close = useCallback(() => { setRun(null); remember(null); dispatch({ type: 'close' }); }, []);

  return { status, statusFailed, refresh, reload, run, progress, connected, start, cancel, decide, close };
}

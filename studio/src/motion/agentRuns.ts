import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  FILM_LAYOUT_RULE, FILM_SCRIPT_RULE, isActiveAgentRun, type AgentActivity, type AgentApprovalRequest, type AgentBridgeStatus, type AgentMemoryStatus,
  type AgentRunError, type AgentRunEvent, type AgentRunRollback, type AgentRunState, type AgentRunView,
} from '../../../shared/agent-runs';
import { motionApi } from './useWorkspace';

const BASE = '/agent-runs';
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
  }, []);

  useEffect(() => {
    let current = true;
    void refresh();
    // Come back to a run that is still going after a reload.
    void motionApi<{ runs: AgentRunView[] }>(BASE).then(({ runs }) => {
      const active = runs.find(item => isActiveAgentRun(item.state));
      if (current && active) open(active);
    }).catch(() => {});
    return () => { current = false; };
  }, [open, refresh]);

  const runId = run?.id;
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
      if (event.type === 'state' && !isActiveAgentRun(event.state)) stream.close();
    });
    return () => stream.close();
  }, [runId]);

  const start = useCallback(async (input: { prompt: string; memory: boolean }) => {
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
  const close = useCallback(() => { setRun(null); dispatch({ type: 'close' }); }, []);

  return { status, statusFailed, refresh, run, progress, connected, start, cancel, decide, close };
}

/** Text for the user to paste into Claude Code in their own terminal. The app does not start or watch Claude Code. */
export function claudeCodeBrief(prompt: string, projectId: string): string {
  return `Use the connected OpenMotion tools to make this film.

Project ID: ${projectId}
Change only this project.

What I want:
${prompt}

Read openmotion://workflow/production/start, openmotion://workflow/production/native and openmotion://engine/SKILL.md first. Read the project with openmotion_get_project, then save with openmotion_edit_project using the exact revision and version you read. Unless I asked for something else, make it 1920x1080, 30 fps and 5 to 10 seconds, with real, separately editable text and no generated or remote media. ${FILM_SCRIPT_RULE} ${FILM_LAYOUT_RULE} Do not export.`;
}

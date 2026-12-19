import { useEffect, useRef, useState } from 'react';
import { AGENT_NAMES, type AgentProvider, type AgentRunView } from '../../../shared/agent-runs';
import { useAlertDocumentTitle, useI18n } from '../i18n/I18n';
import { agentBridgeOffered } from '../utils/agentBridge';

/** Sent by this window when a run starts or is answered, so that the watch looks at once. */
const CHANGED = 'motion:agent-run-changed';
export const agentRunChanged = () => { window.dispatchEvent(new Event(CHANGED)); };

const NOTIFY = 'om-agent-notify';
const WORKING_MS = 3_000;
const IDLE_MS = 20_000;

export type NotifyState = 'unsupported' | 'blocked' | 'off' | 'on';
function readNotify(): NotifyState {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  try { return Notification.permission === 'granted' && localStorage.getItem(NOTIFY) === 'on' ? 'on' : 'off'; } catch { return 'off'; }
}

/** Off until the person turns it on here. The browser then asks them as well. */
export function useQuestionNotification(): { state: NotifyState; toggle: () => Promise<void> } {
  const [state, setState] = useState(readNotify);
  const toggle = async () => {
    const on = readNotify() !== 'on' && await Notification.requestPermission() === 'granted';
    try { localStorage.setItem(NOTIFY, on ? 'on' : 'off'); } catch { /* Only for this page, then. */ }
    setState(readNotify());
  };
  return { state, toggle };
}

/** Follows every run from any page, so that a question is noticed in another tab or another part of the app. */
export function useAgentQuestionWatch(): void {
  const { t } = useI18n();
  const [waiting, setWaiting] = useState<string | null>(null);
  const [who, setWho] = useState<AgentProvider>('codex');
  const told = useRef<string | null>(null);
  const offered = agentBridgeOffered();
  useEffect(() => {
    if (!offered) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let looking = 0;
    const look = async () => {
      clearTimeout(timer);
      const turn = ++looking;
      let next = IDLE_MS;
      try {
        const res = await fetch('/motion-api/agent-runs');
        const { runs } = await res.json() as { runs?: AgentRunView[] };
        if (stopped || turn !== looking) return;
        if (runs?.some(run => ['queued', 'running', 'awaiting_approval', 'validating'].includes(run.state))) next = WORKING_MS;
        const asking = runs?.find(run => run.state === 'awaiting_approval');
        setWaiting(asking?.id ?? null);
        if (asking?.agent) setWho(asking.agent);
      } catch { /* The next look tries again. */ }
      if (!stopped && turn === looking) timer = setTimeout(look, next);
    };
    const now = () => { void look(); };
    now();
    window.addEventListener(CHANGED, now);
    window.addEventListener('focus', now);
    return () => { stopped = true; clearTimeout(timer); window.removeEventListener(CHANGED, now); window.removeEventListener('focus', now); };
  }, [offered]);

  const names = AGENT_NAMES[who];
  useAlertDocumentTitle(waiting ? `● ${t('{agent} needs your answer', names)}` : null);
  useEffect(() => {
    if (!waiting) { told.current = null; return; }
    if (told.current === waiting) return;
    told.current = waiting;
    if (readNotify() !== 'on' || (document.visibilityState === 'visible' && document.hasFocus())) return;
    try {
      const notice = new Notification(t('{agent} needs your answer', names), { body: t('Your film is finished. {agent} asks whether it may save it.', names), tag: `om-${waiting}` });
      notice.onclick = () => { window.focus(); notice.close(); };
    } catch { /* The tab title still shows it. */ }
  }, [names, t, waiting]);
}

export function AgentQuestionWatch() { useAgentQuestionWatch(); return null; }

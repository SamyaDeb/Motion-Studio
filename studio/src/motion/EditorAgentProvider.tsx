import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AGENT_NAMES, isActiveAgentRun } from '../../../shared/agent-runs';
import { useDockLayoutStore } from '../components/dock/dockLayoutStore';
import { useStudioShellContext } from '../contexts/StudioContext';
import { useI18n } from '../i18n/I18n';
import { agentBridgeOffered } from '../utils/agentBridge';
import { setEditLock, useEditLock } from '../utils/editLock';
import { useAgentRun } from './agentRuns';
import { motionApi } from './useWorkspace';

const LOCKED = '{agent} is changing this film. You can still play it. Editing comes back when {agent} is done.';

export class EditBlockedError extends Error { readonly code = 'EDIT_BLOCKED'; }

interface EditorAgent {
  /** The run of the open project. It lives here, not in the panel, so closing the panel changes nothing. */
  agent: ReturnType<typeof useAgentRun>;
  /** A run the person left behind in another project. Following it keeps its question open for them. */
  elsewhere: ReturnType<typeof useAgentRun>;
  /** A conflict or failed save the person has to solve before an agent may start. */
  blocked: boolean;
  /** Saves everything that is pending, then hands over the exact version to work from. */
  fromSavedVersion: (work: (versionId: string) => Promise<void>) => Promise<void>;
}

const Context = createContext<EditorAgent | null>(null);
export const useEditorAgent = () => useContext(Context);

export function EditorAgentProvider({ children }: { children: ReactNode }) {
  return agentBridgeOffered() ? <Connected>{children}</Connected> : <>{children}</>;
}

function Connected({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { projectId, waitForPendingDomEditSaves, writeBlockedReason, showToast } = useStudioShellContext();
  const agent = useAgentRun({ only: projectId });
  const elsewhere = useAgentRun({ except: projectId });
  const [starting, setStarting] = useState(false);
  const lock = useEditLock(projectId);
  const blocked = writeBlockedReason !== null && writeBlockedReason !== lock;
  const now = useRef({ blocked, projectId });
  now.current = { blocked, projectId };

  const working = starting || Boolean(agent.progress && isActiveAgentRun(agent.progress.state));
  // Shown in several places that know nothing of agents, so it goes there with the name already in it.
  const locked = t(LOCKED, AGENT_NAMES[agent.run?.agent ?? agent.agent]);
  useEffect(() => { setEditLock(projectId, working ? locked : null); }, [locked, projectId, working]);
  useEffect(() => () => setEditLock(projectId, null), [projectId]);

  const fromSavedVersion = useCallback(async (work: (versionId: string) => Promise<void>) => {
    const drain = async () => {
      if (now.current.blocked) throw new EditBlockedError();
      // Leaving the panel's own text field is not an edit of the film.
      await waitForPendingDomEditSaves({ blur: false }).catch(() => { throw new EditBlockedError(); });
      if (now.current.blocked || now.current.projectId !== projectId) throw new EditBlockedError();
    };
    await drain();
    setStarting(true);
    setEditLock(projectId, locked);
    try {
      // The lock takes hold with the next render. Then save anything that slipped in before it.
      await new Promise(resolve => setTimeout(resolve));
      await drain();
      const { currentVersionId } = await motionApi<{ currentVersionId?: string | null }>(`/projects/${encodeURIComponent(projectId)}`);
      if (!currentVersionId) throw new EditBlockedError();
      await work(currentVersionId);
    } finally { setStarting(false); }
  }, [locked, projectId, waitForPendingDomEditSaves]);

  // A question is only useful where it can be seen. This shows the panel and leaves the keyboard focus alone.
  const question = agent.progress?.approval?.id;
  useEffect(() => { if (question) useDockLayoutStore.getState().activatePanel('agent'); }, [question]);
  const questionElsewhere = elsewhere.progress?.approval?.id;
  useEffect(() => {
    if (!questionElsewhere) return;
    showToast(t('{agent} needs your answer about another film. Open the AI panel.', AGENT_NAMES[elsewhere.run?.agent ?? 'codex']), 'info');
    // The message is only for a new question, not for a new language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionElsewhere]);

  const value = useMemo(() => ({ agent, elsewhere, blocked, fromSavedVersion }), [agent, blocked, elsewhere, fromSavedVersion]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

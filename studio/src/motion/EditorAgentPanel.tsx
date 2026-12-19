import { Button } from 'open-design-ui/button';
import { useEffect, useId, useRef, useState } from 'react';
import { AGENT_NAMES, isActiveAgentRun, MAX_CHANGE_LENGTH, type AgentRunView } from '../../../shared/agent-runs';
import type { HandoffView } from '../../../shared/memory';
import { Dock } from '../components/dock/Dock';
import type { DomEditSelection } from '../components/editor/domEditing';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useDomEditActionsContext, useDomEditSelectionContext } from '../contexts/DomEditContext';
import { useStudioShellContext } from '../contexts/StudioContext';
import { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import { usePlayerStore } from '../player/store/playerStore';
import { ClaudeCodeView, PROBLEMS, RunView, UnsavedFilms, type Handoff } from './AgentRunView';
import { AccessToggle, AgentContext, AgentPicker, useAgentT } from './agentNames';
import { agentProblem, approvedRevision } from './agentRuns';
import { useEditorAgent } from './EditorAgentProvider';
import { useGoBack } from './FinishedFilm';
import { MemoryPanel, RememberChange } from './MemoryPanel';
import { Toggle } from './settingsPrimitives';
import { useMemory, type MemoryController } from './useMemory';
import { useRunMemory } from './useRunMemory';
import { motionApi } from './useWorkspace';
import { projectHref } from './workspaceRouting';
import './agentCreatePanel.css';

interface Target { file: string; elementId: string; label: string }

/** Only where the element is. The server looks it up in the saved film and reads the rest there. */
function targetOf(selection: DomEditSelection | null): Target | null {
  if (!selection) return null;
  const isolated = selection.isolatedTarget;
  const file = isolated?.sourceFile || selection.sourceFile;
  const elementId = isolated?.hfId || isolated?.elementId || selection.hfId || selection.id;
  const label = (selection.textContent?.replace(/\s+/g, ' ').trim() || selection.label).slice(0, 80);
  return file && elementId ? { file, elementId, label } : null;
}

/** Its own component, so that playing the film redraws only this. */
function AtTime() {
  const { t } = useI18n();
  const time = usePlayerStore(state => state.currentTime.toFixed(1));
  return <>{t('At {time} s', { time })}</>;
}

/** After a change: keep it, or go back through the version history. */
function ChangedFilm({ run, memory, runMemory, busy, onFail, onClose }: {
  run: AgentRunView; memory: MemoryController; runMemory: ReturnType<typeof useRunMemory>; busy: boolean; onFail: (error: unknown) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const { canGoBack, movedOn, going, wentBack, goBack } = useGoBack(run, onFail);
  const done = run.state === 'succeeded';
  return <>
    {run.change && <p className="om-muted om-agent-change">{t('Your change:')} <q>{run.change}</q></p>}
    {canGoBack && <p className="om-muted">{t('The new version is saved. Keep it, or go back to the version before this change.')}</p>}
    {movedOn && <p className="om-muted">{t('The film was edited after this change. To go back, use undo or the version history.')}</p>}
    {wentBack && <p role="status">{t('The film is back to the version before this change.')}</p>}
    {done && run.change !== null && <RememberChange key={run.id} memory={memory} projectId={run.projectId} change={run.change} run={runMemory} busy={busy} />}
    <div className="om-agent-actions">
      <Button type="button" variant="ghost" className="om-button h-auto" data-primary={done || undefined} disabled={going} onClick={onClose}>
        {t(!done ? 'Back to your request' : wentBack || movedOn ? 'Close' : 'Keep this change')}</Button>
      {canGoBack && <Button type="button" variant="ghost" className="om-button h-auto" disabled={going} onClick={() => void goBack()}>{t('Go back to the version before')}</Button>}
    </div>
  </>;
}

function Body() {
  const { agent, elsewhere, blocked, fromSavedVersion } = useEditorAgent()!;
  const { t } = useAgentT(agent.run?.agent ?? agent.agent);
  const { projectId } = useStudioShellContext();
  const { domEditSelection, domEditGroupSelections } = useDomEditSelectionContext();
  const { clearDomSelection } = useDomEditActionsContext();
  const toast = useToast();
  const { status, statusFailed, refresh, reload, run, progress, connected, start, cancel, decide, close, unsaved, open, settleUnsaved } = agent;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [useSaved, setUseSaved] = useState(true);
  const [showMemory, setShowMemory] = useState(false);
  const [external, setExternal] = useState<Handoff | null>(null);
  const memory = useMemory(Boolean(status?.enabled));
  const runMemory = useRunMemory(memory, setBusy, toast.showToast);
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const memoryButton = useRef<HTMLButtonElement>(null);
  const hint = useId();

  const several = domEditGroupSelections.length > 1;
  const target = several ? null : targetOf(domEditSelection);
  /** What the words in the field were written about. They never move to the whole film by themselves. */
  const [about, setAbout] = useState<Target | null>(null);
  const key = target && `${target.file}\n${target.elementId}\n${target.label}`;
  const empty = !text.trim();
  useEffect(() => { if (target || empty) setAbout(target); }, [key, empty]);
  const lost = !target && !empty && about !== null;

  /** Toasts take whole source sentences, so the agent's name is put in before the sentence is looked up. */
  const named = (message: string) => message.replaceAll('{agent}', AGENT_NAMES[agent.agent].agent);
  const fail = (message: string) => { toast.showToast(t(message), 'error'); };
  const submit = async (work: (versionId: string) => Promise<void>, fallback: string) => {
    setBusy(true);
    try { await fromSavedVersion(work); } catch (error) {
      const { code, details } = error as { code?: string; details?: { problem?: string } };
      if (code === 'AGENT_UNAVAILABLE') await refresh();
      fail(code === 'EDIT_BLOCKED' ? 'Your last edit is not saved. Solve that first, then ask again.'
        : code === 'VERSION_CONFLICT' ? 'The film was just saved somewhere else. Look at it, then ask again.'
        : details?.problem === 'SELECTION_GONE' ? 'The selected element is no longer in the film. Select another one, or ask about the whole film.'
        : code === 'AGENT_RUN_ACTIVE' ? named('{agent} is already working. Wait for it or cancel it first.') : fallback);
    } finally { setBusy(false); }
  };
  const remembers = useSaved && Boolean(memory.view?.enabled && memory.view.available);
  const request = async (versionId: string, timeSec: number) => ({
    projectId, briefRevision: await approvedRevision(projectId), change: text.trim(), expectedVersionId: versionId,
    // Until the settings have loaded, ask for memory: the server knows whether it is on.
    memory: memory.view ? remembers : useSaved,
    ...(target && { selection: { file: target.file, elementId: target.elementId, timeSec } }),
  });
  const focus = (element: { current: HTMLElement | null }) => requestAnimationFrame(() => element.current?.focus());
  const ask = () => {
    const { currentTime } = usePlayerStore.getState();
    void submit(async versionId => { await start(await request(versionId, currentTime)); focus(heading); }, named('Could not start {agent}. Try again.'));
  };
  const handOff = () => {
    const { currentTime } = usePlayerStore.getState();
    void submit(async versionId => {
      const input = await request(versionId, currentTime);
      const view = await motionApi<HandoffView>('/agent-runs/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      setExternal({ ...view, projectId, change: input.change, versionId });
      focus(heading);
    }, 'Could not prepare the request. Try again.');
  };
  const answer = (work: Promise<unknown>) => work.then(() => {}, error => { fail('Your answer was not received. Try again.'); throw error; });

  const unsavedFailed = (error: unknown) => fail((error as { code?: string }).code === 'VERSION_CONFLICT' ? 'The film in your project was changed since then, so nothing was replaced. You can discard this version.'
    : (error as { code?: string }).code === 'AGENT_RUN_ACTIVE' ? named('{agent} is already working. Wait for it or cancel it first.') : 'Your answer was not received. Try again.');

  const problem = statusFailed ? 'UNAVAILABLE' : agentProblem(status, agent.agent);
  const ready = !busy && !empty && !lost && !blocked && !several && !problem && status !== null;
  const other = elsewhere.run && elsewhere.progress && isActiveAgentRun(elsewhere.progress.state) ? elsewhere : null;

  let body;
  if (external) {
    body = <ClaudeCodeView project={external} inEditor onClose={() => { setExternal(null); focus(field); }}
      onCopied={ok => { if (ok) toast.showToast(t('Copied'), 'info'); else fail('Could not copy. Select the text and copy it.'); }}>
      {external.change !== null && <RememberChange memory={memory} projectId={projectId} change={external.change} run={runMemory} busy={busy} />}</ClaudeCodeView>;
  } else if (run && progress) {
    const leave = () => { setText(progress.state === 'succeeded' ? '' : text || run.change || ''); close(); focus(field); };
    body = <RunView progress={progress} run={run} connected={connected} onClose={leave} framesLast
      onCancel={() => answer(cancel())} onDecide={(id, decision) => answer(decide(id, decision))} onUnsaved={decision => settleUnsaved(decision).catch(error => { unsavedFailed(error); throw error; })}
      finished={ended => <ChangedFilm key={ended.id} run={ended} memory={memory} runMemory={runMemory} busy={busy} onClose={leave}
        onFail={error => fail((error as { code?: string }).code === 'VERSION_CONFLICT' ? 'The film was edited after this change, so nothing was replaced.' : 'That did not work. Try again.')} />} />;
  } else {
    body = <form className="om-agent-form" onSubmit={event => { event.preventDefault(); if (ready) ask(); }}>
      <UnsavedFilms runs={unsaved} disabled={busy} onOpen={open} />
      <div className="om-agent-about" id={`${hint}-about`}>
        <p role="status">{lost ? t('“{name}” is no longer selected, or no longer in the film. Select something, or ask about the whole film.', { name: about.label })
          : several ? t('Several elements are selected. Select one, or ask about the whole film.')
          : target ? t('About “{name}”', { name: target.label }) : t('About the whole film')}</p>
        {target && <span className="om-muted"><AtTime /></span>}
        {(target || several || lost) && <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => { setAbout(null); clearDomSelection(); focus(field); }}>{t('Ask about the whole film')}</Button>}
      </div>
      <div className="om-field"><textarea ref={field} rows={4} maxLength={MAX_CHANGE_LENGTH} value={text} aria-label={t('What should change?')} aria-describedby={`${hint}-about ${hint}`}
        placeholder={t('For example: make the title larger and hold the logo longer')} onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); if (ready) ask(); } }} /></div>
      <AgentPicker agent={agent.agent} onChange={agent.chooseAgent} disabled={busy} />
      <AccessToggle access={agent.access} onChange={agent.chooseAccess} disabled={busy} />
      <div className="om-agent-status" id={hint}>
        <p className={problem || blocked ? undefined : 'om-muted'} role="status">{t(blocked ? 'Your last edit is not saved. Solve that first, then ask again.' : problem ? PROBLEMS[problem]
          : status ? '{agent} is ready. It uses your own {plan} plan and asks before saving.' : 'Checking {agent}…')}</p>
        {problem && <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => void refresh()}>{t('Check again')}</Button>}
      </div>
      <div className="om-settings-row">
        <div><span>{t('Use my saved preferences')}</span>
          <p className="om-muted">{t(!memory.view ? 'Loading…' : !memory.view.available ? 'Memory is not set up on this computer.' : memory.view.enabled ? 'Sends this request to Geniffy to look up what you liked before.' : 'Memory is off. Turn it on first to see what is sent.')}</p></div>
        <Toggle label={t('Use my saved preferences')} checked={remembers} disabled={!memory.view?.available} onChange={on => { if (on && !memory.view?.enabled) setShowMemory(true); setUseSaved(on); }} />
      </div>
      <div className="om-agent-actions">
        <Button type="submit" variant="ghost" className="om-button h-auto" data-primary disabled={!ready}>{t('Change film')}</Button>
        {agent.agent !== 'claude' && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || empty || lost || several || blocked} onClick={handOff}>{t('Use Claude Code instead')}</Button>}
      </div>
    </form>;
  }
  return <AgentContext.Provider value={agent.run?.agent ?? agent.agent}><section className="om-agent-panel" aria-labelledby={`${hint}-title`} onKeyDown={event => event.stopPropagation()}>
    <div className="om-agent-panel-head">
      <h2 className="om-subtitle" id={`${hint}-title`} ref={heading} tabIndex={-1}>{t('Change this film')}</h2>
      <Button ref={memoryButton} type="button" variant="ghost" className="om-button h-auto" aria-haspopup="dialog" onClick={() => { setShowMemory(true); void memory.refresh().catch(() => {}); }}>{t('What is remembered')}</Button>
    </div>
    {other && <p className="om-agent-elsewhere">{t(other.progress!.approval ? '{agent} needs your answer about another film.' : '{agent} is working on another film.', AGENT_NAMES[other.run!.agent])}{' '}
      <a href={projectHref(other.run!.projectId)}>{t('Open film')}</a></p>}
    {body}
    {showMemory ? <MemoryPanel memory={memory} run={runMemory} busy={busy} onClose={() => setShowMemory(false)} returnFocus={memoryButton.current}
      onForgotten={() => void reload().catch(() => {})}><StudioToastViewport {...toast} /></MemoryPanel> : <StudioToastViewport {...toast} />}
  </section></AgentContext.Provider>;
}

export function EditorAgentPanel() {
  const { projectId } = useStudioShellContext();
  return useEditorAgent() && <Dock.Panel id="agent"><Body key={projectId} /></Dock.Panel>;
}

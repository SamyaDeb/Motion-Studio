import { Button } from 'open-design-ui/button';
import { useId, useRef, useState } from 'react';
import { AGENT_NAMES } from '../../../shared/agent-runs';
import { BRIEF_LIMITS, type BriefProblem } from '../../../shared/creative-brief';
import type { HandoffView } from '../../../shared/memory';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import { ClaudeCodeView, PROBLEMS, RunView, UnsavedFilms, type Handoff } from './AgentRunView';
import { AccessToggle, AgentContext, AgentPicker, useAgentT } from './agentNames';
import { agentProblem, approvedRevision, useAgentRun } from './agentRuns';
import { isBlocked, needsFontRights, ReviewBrief, Sources, StartFrom } from './BriefComposer';
import { FinishedFilm } from './FinishedFilm';
import { MemoryPanel, RememberChange } from './MemoryPanel';
import { Toggle } from './settingsPrimitives';
import { useBrief, type BriefController } from './useBrief';
import { useMemory } from './useMemory';
import { useRunMemory } from './useRunMemory';
import { motionApi } from './useWorkspace';
import './agentCreatePanel.css';

function UnfinishedRequests({ brief, disabled, onOpen }: { brief: BriefController; disabled: boolean; onOpen: (projectId: string) => void }) {
  const { t, locale } = useI18n();
  if (brief.unfinished.length === 0) return null;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return <details><summary className="om-nav-item">{t('Unfinished requests ({count})', { count: brief.unfinished.length })}</summary>
    <ul className="om-brief-list">{brief.unfinished.map(item => <li key={item.projectId} className="om-brief-row">
      <div className="om-brief-row-copy"><span className="om-brief-name">{item.title}</span><span className="om-muted">{date.format(new Date(item.updatedAt))}</span></div>
      <Button type="button" variant="ghost" className="om-button h-auto" aria-label={t('Continue {name}', { name: item.title })} disabled={disabled} onClick={() => onOpen(item.projectId)}>{t('Continue')}</Button>
    </li>)}</ul></details>;
}

const PROBLEM_MESSAGES: Record<BriefProblem, string> = {
  PROMPT_REQUIRED: 'Describe your film first.',
  INPUT_NOT_CHECKED: 'Something you added is not checked yet. Wait for it, or remove it.',
  INPUT_FAILED: 'Something you added could not be used. Try it again or remove it.',
  INPUT_INVALID: 'One of your files cannot be used for this. Change how it is used, or remove it.',
  FONT_RIGHTS: 'Confirm that you may use each font, or remove it.',
  INPUT_MISSING: 'One of your files is no longer in your library. Remove it and add it again.',
};

export function AgentCreatePanel() {
  const toast = useToast();
  const { status, statusFailed, refresh, reload, run, progress, connected, start, cancel, decide, close, unsaved, open, settleUnsaved, agent, chooseAgent, access, chooseAccess } = useAgentRun();
  const { t } = useAgentT(run?.agent ?? agent);
  const brief = useBrief();
  const [review, setReview] = useState(false);
  const memory = useMemory(Boolean(status?.enabled));
  const [useSaved, setUseSaved] = useState(true);
  const [showMemory, setShowMemory] = useState(false);
  const memoryButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const runMemory = useRunMemory(memory, setBusy, toast.showToast);
  const [startingOver, setStartingOver] = useState(false);
  const [external, setExternal] = useState<Handoff | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const choice = useRef<HTMLHeadingElement>(null);
  const hint = useId();
  // Without the local connection there is nothing useful to show here.
  if (status && !status.enabled) return null;

  const problem = statusFailed ? 'UNAVAILABLE' : agentProblem(status, agent);
  /** Both are needed: memory is on, and this request may use it. */
  const remembers = useSaved && Boolean(memory.view?.enabled && memory.view.available);
  // Until the settings have loaded, ask for memory: the server knows whether it is on. Sending "off" would skip it without a word.
  const asksMemory = memory.view ? remembers : useSaved;
  const request = brief.brief.prompt.trim();
  const unfinished = isBlocked(brief);
  const blocked = unfinished || needsFontRights(brief);
  /** Toasts take whole source sentences, so the agent's name is put in before the sentence is looked up. */
  const named = (message: string) => message.replaceAll('{agent}', AGENT_NAMES[agent].agent);
  const fail = (message: string) => { toast.showToast(t(message), 'error'); };
  const explain = (error: unknown, fallback: string) => {
    const { code, details } = error as { code?: string; details?: { problem?: BriefProblem | 'STYLE_MISSING' } };
    fail(code === 'AGENT_RUN_ACTIVE' ? named('{agent} is already working. Wait for it or cancel it first.')
      : code === 'BRIEF_NOT_READY' && details?.problem && details.problem !== 'STYLE_MISSING' ? PROBLEM_MESSAGES[details.problem]
        : code === 'TOO_MANY_DOCUMENTS' ? 'Use at most two text files.'
        : code === 'TOO_MANY_FONTS' ? 'Use at most four fonts.'
        : code === 'TEMPLATE_MEDIA_UNAVAILABLE' ? 'This template is missing some of its media, so nothing was copied. Choose another one.'
        : code === 'TEMPLATE_NOT_COPYABLE' ? 'This is a written guide, not an editable template, so nothing was copied. Choose another one.'
        : details?.problem === 'STYLE_MISSING' ? 'This style is not available. Choose another one.'
        : code === 'ANALYSIS_BUSY' ? 'Another check is still running. Try again when it finishes.'
          : code === 'VERSION_CONFLICT' || code === 'BRIEF_NOT_APPROVED' ? 'This request was changed in another window.' : fallback);
  };
  const submit = async (work: () => Promise<void>, message: string) => {
    setBusy(true);
    try { await work(); } catch (error) {
      if ((error as { code?: string }).code === 'AGENT_UNAVAILABLE') await refresh();
      explain(error, message);
    } finally { setBusy(false); }
  };
  const answer = (work: Promise<unknown>) => work.then(() => {}, error => { fail('Your answer was not received. Try again.'); throw error; });
  const unsavedFailed = (error: unknown) => fail((error as { code?: string }).code === 'VERSION_CONFLICT' ? 'The film in your project was changed since then, so nothing was replaced. You can discard this version.'
    : (error as { code?: string }).code === 'AGENT_RUN_ACTIVE' ? named('{agent} is already working. Wait for it or cancel it first.') : 'Your answer was not received. Try again.');
  const show = (next: boolean) => { setReview(next); requestAnimationFrame(() => heading.current?.focus()); };
  const startOver = () => submit(async () => {
    // A request without a film would otherwise stay behind as an empty project, so ask what to do with it.
    if (await brief.canDiscard()) { setStartingOver(true); requestAnimationFrame(() => choice.current?.focus()); return; }
    if (!brief.isApproved) await brief.save();
    brief.reset(); show(false);
  }, 'That did not work. Try again.');
  const keep = () => submit(async () => { await brief.save(); setStartingOver(false); brief.reset(); show(false); }, 'Could not save your request. It is still here; try again.');
  const trash = () => submit(async () => {
    try { await brief.discard(); } catch (error) {
      // The app always keeps one project.
      if ((error as { details?: { code?: string } }).details?.code !== 'LAST_ACTIVE_PROJECT') throw error;
      await brief.save(); brief.reset();
      toast.showToast(t('This is your only project, so it was kept.'), 'info');
    }
    setStartingOver(false); show(false);
  }, 'That did not work. Try again.');
  const offer = (projectId: string, change: string | null) => change !== null &&
    <RememberChange key={`${projectId}:${change}`} memory={memory} projectId={projectId} change={change} run={runMemory} busy={busy} />;
  const handOff = async (input: { projectId: string; briefRevision: number | null; change?: string }) => {
    const { currentVersionId } = await motionApi<{ currentVersionId?: string | null }>(`/projects/${input.projectId}`);
    const view = await motionApi<HandoffView>('/agent-runs/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, memory: asksMemory }) });
    setExternal({ ...view, projectId: input.projectId, change: input.change ?? null, versionId: currentVersionId ?? null });
  };
  const inputFailed = (error: unknown) => explain(error, 'That did not work. Try again.');

  let body;
  if (external) {
    body = <ClaudeCodeView project={external} onClose={() => setExternal(null)}
      onCopied={ok => { if (ok) toast.showToast(t('Copied'), 'info'); else fail('Could not copy. Select the text and copy it.'); }}>{offer(external.projectId, external.change)}</ClaudeCodeView>;
  } else if (run && progress) {
    const leave = () => { if (progress.state === 'succeeded' || progress.state === 'unsaved' || run.change !== null) { if (brief.projectId === run.projectId) brief.reset(); setReview(false); } else if (!request) brief.update(value => ({ ...value, prompt: run.prompt })); close(); };
    body = <RunView progress={progress} run={run} connected={connected} onClose={leave}
      onCancel={() => answer(cancel())} onDecide={(id, decision) => answer(decide(id, decision))} onUnsaved={decision => settleUnsaved(decision).catch(error => { unsavedFailed(error); throw error; })}
      finished={ended => <FinishedFilm key={ended.id} run={ended} busy={busy}
        onChange={change => submit(async () => {
          await start({ projectId: run.projectId, briefRevision: await approvedRevision(run.projectId), memory: asksMemory, change });
        }, named('Could not start {agent}. Try again.'))}
        onHandoff={change => submit(async () => handOff({ projectId: run.projectId, briefRevision: await approvedRevision(run.projectId), change }), 'Could not prepare the request. Try again.')}
        onFail={error => fail((error as { code?: string }).code === 'VERSION_CONFLICT' ? 'The film was changed since then, so nothing was replaced. Open it and use its history.' : 'That did not work. Try again.')}
        onClose={leave}>{ended.state === 'succeeded' && offer(run.projectId, run.change)}</FinishedFilm>} />;
  } else {
    body = <form className="om-agent-form" onSubmit={event => {
      event.preventDefault();
      if (!review) void submit(async () => { await brief.save(); show(true); }, 'Could not save your request. It is still here; try again.');
      else void submit(async () => {
        const { projectId, approved } = await brief.approve();
        await start({ projectId, briefRevision: approved.revision, memory: asksMemory });
      }, named('Could not start {agent}. Try again.'));
    }}>
      {brief.other && <section className="om-card om-card-stack om-agent-approval" role="alert">
        <h4 className="om-subtitle">{t('This request was changed in another window.')}</h4>
        <div className="om-agent-actions">
          <Button type="button" variant="ghost" className="om-button h-auto" data-primary onClick={() => brief.resolve('mine')}>{t('Keep what is here')}</Button>
          <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => brief.resolve('other')}>{t('Use the other version')}</Button>
        </div>
      </section>}
      {!review && <UnsavedFilms runs={unsaved} disabled={busy} onOpen={open} />}
      {!review && <div className="om-field"><textarea rows={4} maxLength={BRIEF_LIMITS.prompt} value={brief.brief.prompt} aria-label={t('Describe your film')} aria-describedby={hint}
        placeholder={t('For example: a 6-second title film for a coffee shop, warm colors, the words drift in slowly')} onChange={event => { const prompt = event.target.value; brief.update(value => ({ ...value, prompt })); }} /></div>}
      {review && <ReviewBrief brief={brief} onFail={inputFailed} />}
      {!review && <StartFrom brief={brief} />}
      <Sources brief={brief} websiteCapture={Boolean(status?.websiteCapture)} videoPages={Boolean(status?.videoPages)} onFail={inputFailed} />
      <AgentPicker agent={agent} onChange={chooseAgent} disabled={busy} />
      <AccessToggle access={access} onChange={chooseAccess} disabled={busy} />
      <div className="om-agent-status" id={hint}>
        <p className={problem ? undefined : 'om-muted'} role="status">{problem ? t(PROBLEMS[problem]) : status
          ? t('{agent} is ready. It uses your own {plan} plan and asks before saving.') : t('Checking {agent}…')}</p>
        {problem && <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => void refresh()}>{t('Check again')}</Button>}
      </div>
      {review && <div className="om-settings-row">
        <div><span>{t('Use my saved preferences')}</span>
          <p className="om-muted">{t(!memory.view ? 'Loading…' : !memory.view.available ? 'Memory is not set up on this computer.' : memory.view.enabled ? 'Sends this request to Geniffy to look up what you liked before.' : 'Memory is off. Turn it on first to see what is sent.')}</p></div>
        <Toggle label={t('Use my saved preferences')} checked={remembers} disabled={!memory.view?.available} onChange={on => { if (on && !memory.view?.enabled) setShowMemory(true); setUseSaved(on); }} />
      </div>}
      {review && <p className="om-muted" role="status">{t(unfinished ? 'Wait for everything you added, or remove what failed, before you approve.'
        : blocked ? 'Confirm that you may use each font, or remove it.'
        : brief.isApproved ? 'Approved. If you change anything, you approve it again.' : 'Your agent gets exactly what you approve here.')}</p>}
      <div className="om-agent-actions">
        {review
          ? <>
              <Button type="submit" variant="ghost" className="om-button h-auto" data-primary disabled={busy || blocked || !request || !status || Boolean(problem) || Boolean(brief.other)}>{t(brief.isApproved ? 'Create film' : 'Approve and create film')}</Button>
              {agent !== 'claude' && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || blocked || !request || Boolean(brief.other)} onClick={() => void submit(async () => {
                const { projectId, approved } = await brief.approve();
                await handOff({ projectId, briefRevision: approved.revision });
              }, 'Could not approve the request. Try again.')}>{t(brief.isApproved ? 'Use Claude Code instead' : 'Approve for Claude Code')}</Button>}
              <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => show(false)}>{t('Back')}</Button>
            </>
          : <Button type="submit" variant="ghost" className="om-button h-auto" data-primary disabled={busy || !request || Boolean(brief.other)}>{t('Review')}</Button>}
        {brief.projectId && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || startingOver || brief.uploads.some(item => item.status === 'uploading')} onClick={() => void startOver()}>{t('Start over')}</Button>}
      </div>
      {startingOver && <section className="om-card om-card-stack om-agent-approval" aria-labelledby={`${hint}-over`}>
        <h4 className="om-subtitle" id={`${hint}-over`} ref={choice} tabIndex={-1}>{t('What should happen to this request?')}</h4>
        <p className="om-muted">{t('You can restore it from the trash, or continue it later from Unfinished requests.')}</p>
        <div className="om-agent-actions">
          <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => void trash()}>{t('Move to trash')}</Button>
          <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => void keep()}>{t('Keep it for later')}</Button>
          <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => setStartingOver(false)}>{t('Cancel')}</Button>
        </div>
      </section>}
      {!review && <UnfinishedRequests brief={brief} disabled={busy || brief.uploads.length > 0 || Boolean(brief.other)}
        onOpen={projectId => void submit(async () => { await brief.open(projectId); show(true); }, 'Could not open this request. Try again.')} />}
    </form>;
  }
  return <AgentContext.Provider value={run?.agent ?? agent}><section className="om-card om-card-stack om-agent-create" aria-labelledby={`${hint}-title`}>
    <div className="om-settings-row">
      <h2 className="om-title" id={`${hint}-title`} ref={heading} tabIndex={-1}>{t(review && !run && !external ? 'Check your request' : 'Make a film with {agent}')}</h2>
      <Button ref={memoryButton} type="button" variant="ghost" className="om-button h-auto" aria-haspopup="dialog" onClick={() => { setShowMemory(true); void memory.refresh().catch(() => {}); }}>{t('What is remembered')}</Button>
    </div>
    {body}
    {showMemory ? <MemoryPanel memory={memory} run={runMemory} busy={busy} onClose={() => setShowMemory(false)} returnFocus={memoryButton.current}
      onForgotten={() => void reload().catch(() => {})}><StudioToastViewport {...toast} /></MemoryPanel> : <StudioToastViewport {...toast} />}
  </section></AgentContext.Provider>;
}

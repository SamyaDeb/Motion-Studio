import { Button } from 'open-design-ui/button';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  isActiveAgentRun, type AgentActivity, type AgentBridgeStatus,
  type AgentRunError, type AgentRunRollback, type AgentRunState, type AgentRunView, type FilmCheck, type FilmFrame, type FilmRepair, type FrameSubject,
} from '../../../shared/agent-runs';
import { BRIEF_LIMITS, type BriefProblem, type BriefView } from '../../../shared/creative-brief';
import type { FilmRoute } from '../../../shared/film-route';
import type { HandoffView } from '../../../shared/memory';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { copyTextToClipboard } from '../utils/clipboard';
import { useAgentRun, type AgentRunProgress } from './agentRuns';
import { isBlocked, needsFontRights, ReviewBrief, Sources, StartFrom } from './BriefComposer';
import { FinishedFilm, OpenFilm } from './FinishedFilm';
import { GivenFromMemory, MemoryPanel, RememberChange } from './MemoryPanel';
import { Toggle } from './settingsPrimitives';
import { useBrief, type BriefController } from './useBrief';
import { useMemory } from './useMemory';
import { motionApi } from './useWorkspace';
import './agentCreatePanel.css';

const PROBLEMS: Record<NonNullable<AgentBridgeStatus['problem']>, string> = {
  NOT_INSTALLED: 'Codex was not found on this computer. Install it, then check again.',
  SIGN_IN_REQUIRED: 'Codex is not signed in. Sign in with your ChatGPT account in Codex, then check again.',
  UNAVAILABLE: 'Codex did not respond. Check again in a moment.',
};
const STATES: Record<AgentRunState, string> = {
  queued: 'Waiting to start', running: 'Codex is working', awaiting_approval: 'Codex needs your answer',
  validating: 'Checking the film', succeeded: 'Your film is ready', failed: 'The film was not finished',
  cancelled: 'Cancelled', interrupted: 'Stopped before it finished',
};
const ACTIVITIES: Record<AgentActivity, string> = {
  starting: 'Starting Codex', thinking: 'Planning', reading_guide: 'Reading the film guide',
  reading_project: 'Looking at the project', saving: 'Preparing to save', checking_frames: 'Rendering frames to check the film', working: 'Working',
};
const ERRORS: Record<AgentRunError, string> = {
  NOT_INSTALLED: PROBLEMS.NOT_INSTALLED,
  SIGN_IN_REQUIRED: PROBLEMS.SIGN_IN_REQUIRED,
  USAGE_LIMIT: 'Your Codex plan has reached its usage limit. Try again when it resets.',
  UNSAFE_SETTINGS: 'Codex did not confirm the safety settings, so nothing was run.',
  AGENT_STOPPED: 'Codex stopped unexpectedly. Try again.',
  TIMED_OUT: 'Codex took too long and was stopped. Try a shorter request.',
  SAVE_DENIED: 'The change was not allowed, so nothing was saved.',
  NO_CHANGES: 'Codex finished without changing the film. Try describing it in more detail.',
  PROJECT_CHANGED: 'The film was changed while Codex was working, so Codex could not save. That change was kept. Try again.',
  INVALID_RESULT: 'Codex saved a film that cannot be played. Try again.',
  SERVER_ERROR: 'Motion Studio stopped or had a problem during this run. Try again.',
};
const ROLLBACKS: Record<AgentRunRollback, string | null> = {
  not_needed: null,
  restored: 'Your project is back to how it was before this run.',
  kept_newer_changes: 'The project was changed during this run, so those newer changes were kept.',
  failed: 'The unfinished changes could not be undone. Open the project and restore an earlier version from its history.',
};
const ROUTES: Record<FilmRoute, string> = {
  original: 'Planned as an original film from your request.', reference: 'Guided by what you chose to follow in your reference video.',
  template: 'Built from the template you chose.', change: 'Changes your finished film and keeps the rest.',
};
const SUBJECTS: Record<FrameSubject, string> = { opening: 'Film opening', logo: 'Logo', text: 'Film text', ending: 'Film ending', between: 'Between scenes' };
const REPAIRS: Record<FilmRepair, string> = {
  not_needed: 'Codex looked at these frames and found no clear fault.', saved: 'Codex looked at these frames and repaired the film.',
  denied: 'The repair was not allowed, so the first film was kept.', failed: 'The check or its repair did not finish, so the first film was kept.',
  worse: 'The repair would have stopped the film from playing, so the first film was kept.',
};

function Frames({ runId, frames, label }: { runId: string; frames: FilmFrame[]; label: string }) {
  const { t } = useI18n();
  return <ul className="om-brief-frames om-agent-frames" aria-label={label}>{frames.map(frame => { const url = `/motion-api/agent-runs/${encodeURIComponent(runId)}/frames/${encodeURIComponent(frame.key)}`; return <li key={frame.key}>
    <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={t('{subject} at {time} s', { subject: t(SUBJECTS[frame.shows]), time: frame.timeSec })} loading="lazy" /></a>
    <span className="om-muted">{t(SUBJECTS[frame.shows])} · {frame.timeSec} s{frame.flat && ` · ${t('one flat color')}`}</span></li>; })}</ul>;
}

function FontWarning({ fonts }: { fonts: string[] }) {
  const { t } = useI18n();
  return <p role="note">{t('This film uses a font it does not contain: {fonts}. On another computer its text can look different. Ask for a change to another font, or add the font file to the project.', { fonts: fonts.join(', ') })}</p>;
}

function CheckedFrames({ runId, check, active }: { runId: string; check: FilmCheck; active: boolean }) {
  const { t } = useI18n();
  if (check.status === 'not_run') return <p className="om-muted">{t(check.reason === 'usage_limit'
    ? 'Codex reached its usage limit right after this film was saved, so the visual check did not run. Watch the film before you use it.'
    : 'The visual check did not run, because no frames could be rendered. Watch the film before you use it.')}</p>;
  return <section className="om-memory-given" aria-label={t('Checked frames')}>
    <p>{t(check.repair ? REPAIRS[check.repair] : active ? 'Codex is looking at these frames.' : 'There was no time left for Codex to look at these frames.')}</p>
    {check.after.length > 0 && <h4 className="om-subtitle">{t('Before the repair')}</h4>}
    <Frames runId={runId} frames={check.frames} label={t(check.after.length > 0 ? 'Before the repair' : 'Checked frames')} />
    {check.after.length > 0 && <><h4 className="om-subtitle">{t('After the repair')}</h4><Frames runId={runId} frames={check.after} label={t('After the repair')} /></>}
    <p className="om-muted">{check.status === 'partial' && `${t('Some frames could not be rendered.')} `}{t('A few frames cannot show every fault. Watch the film before you use it.')}</p>
  </section>;
}

function RunView({ progress, run, connected, starting, onCancel, onDecide, onChange, onHandoff, onFail, onClose, children }: {
  progress: AgentRunProgress; run: AgentRunView; connected: boolean; starting: boolean;
  onCancel: () => Promise<void>; onDecide: (id: string, decision: 'allow' | 'deny') => Promise<void>;
  onChange: (change: string) => Promise<void>; onHandoff: (change: string) => Promise<void>; children?: ReactNode; onFail: (error: unknown) => void; onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const { approval, state, activity } = progress;
  const active = isActiveAgentRun(state);
  useEffect(() => setBusy(false), [approval?.id, state]);
  const act = (work: () => Promise<void>) => { setBusy(true); void work().catch(() => setBusy(false)); };
  const error = !active && progress.error ? ERRORS[progress.error] : null;
  const rollback = progress.rollback && ROLLBACKS[progress.rollback];
  return <>
    <div className="om-agent-state" role="status" aria-live="polite">
      <h3 className="om-subtitle">{t(progress.cancelling ? 'Cancelling…' : run.change && state === 'succeeded' ? 'Your changed film is ready' : run.change && state === 'failed' ? 'The film was not changed' : STATES[state])}</h3>
      {active && !connected && <p className="om-muted">{t('Connection lost. Reconnecting…')}</p>}
      {error && <p>{t(error)}</p>}
      {rollback && <p className="om-muted">{t(rollback)}</p>}
    </div>
    {run.route && <p className="om-muted">{t(ROUTES[run.route])}</p>}
    {approval
      ? <section className="om-card om-card-stack om-agent-approval" aria-label={t(approval.repair ? 'Allow Codex to save a repair?' : 'Allow Codex to save this change?')}>
          <h4 className="om-subtitle">{t(approval.repair ? 'Allow Codex to save a repair?' : 'Allow Codex to save this change?')}</h4>
          {approval.repair && <p>{t('Codex looked at frames of the saved film and wants to fix something. If you do not allow it, the film stays as it is.')}</p>}
          {approval.summary && <p>{t(approval.repair ? 'Codex says it fixes:' : 'Codex describes it as:')} <q>{approval.summary}</q></p>}
          {approval.files.length > 0 && <ul className="om-agent-files">{approval.files.map((file, index) => <li key={index}>{file}</li>)}
            {approval.fileCount > approval.files.length && <li>{t('and {count} more', { count: approval.fileCount - approval.files.length })}</li>}</ul>}
          <p className="om-muted">{t('If you do not answer by {time}, it will not be saved.', {
            time: new Intl.DateTimeFormat(locale, { timeStyle: 'medium' }).format(new Date(approval.expiresAt)),
          })}</p>
          <div className="om-agent-actions">
            <Button type="button" variant="ghost" className="om-button h-auto" data-primary disabled={busy} onClick={() => act(() => onDecide(approval.id, 'allow'))}>{t('Allow once')}</Button>
            <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => act(() => onDecide(approval.id, 'deny'))}>{t('Do not allow')}</Button>
          </div>
        </section>
      : progress.steps.length > 0 && <ol className="om-agent-steps" aria-label={t('Codex is working')}>
          {progress.steps.map(step => <li key={step} aria-current={active && step === activity ? 'step' : undefined}>
            {t(ACTIVITIES[step])}{step === activity && progress.stepFailed && <span className="om-muted"> · {t('did not work')}</span>}
          </li>)}
        </ol>}
    {progress.message && <blockquote className="om-agent-message">{progress.message}</blockquote>}
    {run.check && state !== 'cancelled' && state !== 'interrupted' && <CheckedFrames runId={run.id} check={run.check} active={active} />}
    {state === 'succeeded' && run.check?.missingFonts?.length ? <FontWarning fonts={run.check.missingFonts} /> : null}
    <GivenFromMemory status={progress.memory} recalled={run.recalled} loaded={run.memory === progress.memory} />
    {!active && (state === 'succeeded' || run.change !== null)
      ? <FinishedFilm key={run.id} run={{ ...run, state }} busy={starting} onChange={onChange} onHandoff={onHandoff} onFail={onFail} onClose={onClose}>{children}</FinishedFilm>
      : <div className="om-agent-actions">
          {active
            ? <Button type="button" variant="ghost" className="om-button h-auto" disabled={progress.cancelling} onClick={() => act(onCancel)}>{t('Cancel')}</Button>
            : <Button type="button" variant="ghost" className="om-button h-auto" onClick={onClose}>{t('Back to your request')}</Button>}
        </div>}
  </>;
}

type Handoff = HandoffView & { projectId: string; versionId: string | null; change: string | null };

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

function ClaudeCodeView({ project, onClose, onCopied, children }: { project: Handoff; onClose: () => void; onCopied: (ok: boolean) => void; children?: ReactNode }) {
  const { t } = useI18n();
  const [saved, setSaved] = useState(false);
  const brief = project.text;
  useEffect(() => {
    if (saved) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void motionApi<{ currentVersionId?: string | null }>(`/projects/${project.projectId}`)
        .then(latest => { if (latest.currentVersionId && latest.currentVersionId !== project.versionId) setSaved(true); }).catch(() => {});
    }, 4_000);
    return () => clearInterval(timer);
  }, [project, saved]);
  return <>
    <div className="om-agent-state" role="status" aria-live="polite">
      <h3 className="om-subtitle">{t(saved ? 'A new version was saved' : 'Continue in Claude Code')}</h3>
      <p className="om-muted">{t(saved
        ? 'Open the film to check it. Claude Code may still be working.'
        : 'Paste this into Claude Code, connected to OpenMotion. Progress and cancelling stay in Claude Code; this page only checks for a saved version.')}</p>
    </div>
    <p className="om-muted">{t(ROUTES[project.route])}</p>
    <div className="om-field"><textarea readOnly rows={8} value={brief} aria-label={t('Request for Claude Code')} /></div>
    <GivenFromMemory status={project.memory} recalled={project.recalled} />
    {saved && children}
    <div className="om-agent-actions">
      {saved && <OpenFilm projectId={project.projectId} />}
      <Button type="button" variant="ghost" className="om-button h-auto" data-primary={saved ? undefined : true} onClick={() => void copyTextToClipboard(brief).then(onCopied)}>{t('Copy request')}</Button>
      <Button type="button" variant="ghost" className="om-button h-auto" onClick={onClose}>{t(project.change === null ? 'Back to your request' : 'Back to your film')}</Button>
    </div>
  </>;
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
  const { t } = useI18n();
  const toast = useToast();
  const { status, statusFailed, refresh, reload, run, progress, connected, start, cancel, decide, close } = useAgentRun();
  const brief = useBrief();
  const [review, setReview] = useState(false);
  const memory = useMemory(Boolean(status?.enabled));
  const [useSaved, setUseSaved] = useState(true);
  const [showMemory, setShowMemory] = useState(false);
  const memoryButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [startingOver, setStartingOver] = useState(false);
  const [external, setExternal] = useState<Handoff | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const choice = useRef<HTMLHeadingElement>(null);
  const hint = useId();
  // Without the local connection there is nothing useful to show here.
  if (status && !status.enabled) return null;

  const problem = statusFailed ? 'UNAVAILABLE' : status?.problem;
  /** Both are needed: memory is on, and this request may use it. */
  const remembers = useSaved && Boolean(memory.view?.enabled && memory.view.available);
  // Until the settings have loaded, ask for memory: the server knows whether it is on. Sending "off" would skip it without a word.
  const asksMemory = memory.view ? remembers : useSaved;
  const request = brief.brief.prompt.trim();
  const unfinished = isBlocked(brief);
  const blocked = unfinished || needsFontRights(brief);
  const fail = (message: string) => { toast.showToast(t(message), 'error'); };
  const explain = (error: unknown, fallback: string) => {
    const { code, details } = error as { code?: string; details?: { problem?: BriefProblem | 'STYLE_MISSING' } };
    fail(code === 'AGENT_RUN_ACTIVE' ? 'Codex is already working. Wait for it or cancel it first.'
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
  const runMemory = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await work(); if (done) toast.showToast(t(done), 'info'); return true; } catch (error) {
      const { code, details } = error as { code?: string; details?: { problem?: string } };
      fail(details?.problem === 'DUPLICATE' ? 'This sentence is already saved.' : code === 'QUOTA_EXCEEDED' ? 'There is no room for another sentence. Forget one first.' : 'That did not work. Try again.');
      await memory.refresh().catch(() => {});
      return false;
    } finally { setBusy(false); }
  };
  const offer = (projectId: string, change: string | null) => change !== null &&
    <RememberChange key={`${projectId}:${change}`} memory={memory} projectId={projectId} change={change} run={runMemory} busy={busy} />;
  /** The film follows the brief that was approved last, whatever has been typed since. Null for a film made without one. */
  const approvedRevision = async (projectId: string) =>
    (await motionApi<BriefView>(`/projects/${encodeURIComponent(projectId)}/brief`)).approved?.revision ?? null;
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
    body = <RunView progress={progress} run={run} connected={connected} starting={busy}
      onChange={change => submit(async () => {
        await start({ projectId: run.projectId, briefRevision: await approvedRevision(run.projectId), memory: asksMemory, change });
      }, 'Could not start Codex. Try again.')}
      onHandoff={change => submit(async () => handOff({ projectId: run.projectId, briefRevision: await approvedRevision(run.projectId), change }), 'Could not prepare the request. Try again.')}
      onFail={error => fail((error as { code?: string }).code === 'VERSION_CONFLICT' ? 'The film was changed since then, so nothing was replaced. Open it and use its history.' : 'That did not work. Try again.')}
      onClose={() => { if (progress.state === 'succeeded' || run.change !== null) { if (brief.projectId === run.projectId) brief.reset(); setReview(false); } else if (!request) brief.update(value => ({ ...value, prompt: run.prompt })); close(); }}
      onCancel={() => answer(cancel())} onDecide={(id, decision) => answer(decide(id, decision))}>{progress.state === 'succeeded' && offer(run.projectId, run.change)}</RunView>;
  } else {
    body = <form className="om-agent-form" onSubmit={event => {
      event.preventDefault();
      if (!review) void submit(async () => { await brief.save(); show(true); }, 'Could not save your request. It is still here; try again.');
      else void submit(async () => {
        const { projectId, approved } = await brief.approve();
        await start({ projectId, briefRevision: approved.revision, memory: asksMemory });
      }, 'Could not start Codex. Try again.');
    }}>
      {brief.other && <section className="om-card om-card-stack om-agent-approval" role="alert">
        <h4 className="om-subtitle">{t('This request was changed in another window.')}</h4>
        <div className="om-agent-actions">
          <Button type="button" variant="ghost" className="om-button h-auto" data-primary onClick={() => brief.resolve('mine')}>{t('Keep what is here')}</Button>
          <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => brief.resolve('other')}>{t('Use the other version')}</Button>
        </div>
      </section>}
      {!review && <div className="om-field"><textarea rows={4} maxLength={BRIEF_LIMITS.prompt} value={brief.brief.prompt} aria-label={t('Describe your film')} aria-describedby={hint}
        placeholder={t('For example: a 6-second title film for a coffee shop, warm colors, the words drift in slowly')} onChange={event => { const prompt = event.target.value; brief.update(value => ({ ...value, prompt })); }} /></div>}
      {review && <ReviewBrief brief={brief} onFail={inputFailed} />}
      {!review && <StartFrom brief={brief} />}
      <Sources brief={brief} websiteCapture={Boolean(status?.websiteCapture)} onFail={inputFailed} />
      <div className="om-agent-status" id={hint}>
        <p className={problem ? undefined : 'om-muted'} role="status">{problem ? t(PROBLEMS[problem]) : status
          ? t('Codex is ready. It uses your own ChatGPT plan and asks before saving.') : t('Checking Codex…')}</p>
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
              <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || blocked || !request || Boolean(brief.other)} onClick={() => void submit(async () => {
                const { projectId, approved } = await brief.approve();
                await handOff({ projectId, briefRevision: approved.revision });
              }, 'Could not approve the request. Try again.')}>{t(brief.isApproved ? 'Use Claude Code instead' : 'Approve for Claude Code')}</Button>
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
  return <section className="om-card om-card-stack om-agent-create" aria-labelledby={`${hint}-title`}>
    <div className="om-settings-row">
      <h2 className="om-title" id={`${hint}-title`} ref={heading} tabIndex={-1}>{t(review && !run && !external ? 'Check your request' : 'Make a film with Codex')}</h2>
      <Button ref={memoryButton} type="button" variant="ghost" className="om-button h-auto" aria-haspopup="dialog" onClick={() => { setShowMemory(true); void memory.refresh().catch(() => {}); }}>{t('What is remembered')}</Button>
    </div>
    {body}
    {showMemory ? <MemoryPanel memory={memory} run={runMemory} busy={busy} onClose={() => setShowMemory(false)} returnFocus={memoryButton.current}
      onForgotten={() => void reload().catch(() => {})}><StudioToastViewport {...toast} /></MemoryPanel> : <StudioToastViewport {...toast} />}
  </section>;
}

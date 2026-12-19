import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  isActiveAgentRun, type AgentActivity, type AgentRunAction, type AgentBridgeStatus,
  type AgentRunError, type AgentRunRollback, type AgentRunState, type AgentRunView, type FilmCheck, type FilmFrame, type FilmRepair, type FrameSubject,
} from '../../../shared/agent-runs';
import type { FilmRoute } from '../../../shared/film-route';
import type { HandoffView } from '../../../shared/memory';
import { useI18n } from '../i18n/I18n';
import { AgentContext, useAgentT } from './agentNames';
import { copyTextToClipboard } from '../utils/clipboard';
import type { AgentDecision, AgentRunProgress } from './agentRuns';
import { OpenFilm } from './FinishedFilm';
import { useQuestionNotification } from './agentQuestion';
import { GivenFromMemory } from './MemoryPanel';
import { Toggle } from './settingsPrimitives';
import { motionApi } from './useWorkspace';

export const PROBLEMS: Record<NonNullable<AgentBridgeStatus['problem']>, string> = {
  NOT_INSTALLED: '{agent} was not found on this computer. Install it, then check again.',
  SIGN_IN_REQUIRED: '{agent} is not signed in. Sign in with your {plan} account in {agent}, then check again.',
  UNAVAILABLE: '{agent} did not respond. Check again in a moment.',
};
const STATES: Record<AgentRunState, string> = {
  queued: 'Waiting to start', running: '{agent} is working', awaiting_approval: '{agent} needs your answer', unsaved: 'Your film is ready but not saved',
  validating: 'Checking the film', succeeded: 'Your film is ready', failed: 'The film was not finished',
  cancelled: 'Cancelled', interrupted: 'Stopped before it finished',
};
const ACTIVITIES: Record<AgentActivity, string> = {
  starting: 'Starting {agent}', thinking: 'Planning', reading_guide: 'Reading the film guide',
  reading_project: 'Looking at the project', saving: 'Preparing to save', checking_frames: 'Rendering frames to check the film', working: 'Working',
};
const ERRORS: Record<AgentRunError, string> = {
  NOT_INSTALLED: PROBLEMS.NOT_INSTALLED,
  SIGN_IN_REQUIRED: PROBLEMS.SIGN_IN_REQUIRED,
  USAGE_LIMIT: 'Your {agent} plan has reached its usage limit. Try again when it resets.',
  UNSAFE_SETTINGS: '{agent} did not confirm the safety settings, so nothing was run.',
  AGENT_STOPPED: '{agent} stopped unexpectedly. Try again.',
  TIMED_OUT: '{agent} took too long and was stopped. Try a shorter request.',
  SAVE_DENIED: 'You chose not to save it, so nothing was saved.',
  SAVE_TIMED_OUT: 'The time to answer ran out, so nothing was saved.',
  CONNECTION_LOST: 'The connection to {agent} was lost before you answered, so nothing was saved.',
  NO_CHANGES: '{agent} finished without changing the film. Try describing it in more detail.',
  PROJECT_CHANGED: 'The film was changed while {agent} was working, so {agent} could not save. That change was kept. Try again.',
  INVALID_RESULT: '{agent} saved a film that cannot be played. Try again.',
  SERVER_ERROR: 'Motion Studio stopped or had a problem during this run. Try again.',
};
/** Why a finished film is not in the project. */
const UNSAVED: Partial<Record<AgentRunError, string>> = {
  SAVE_TIMED_OUT: 'The time to answer ran out.',
  CONNECTION_LOST: 'The connection to {agent} was lost before you answered.',
  AGENT_STOPPED: '{agent} stopped unexpectedly after it had finished this film.',
  TIMED_OUT: '{agent} took too long and was stopped after it had finished this film.',
  USAGE_LIMIT: 'Your {agent} plan reached its usage limit after this film was finished.',
  SERVER_ERROR: 'Motion Studio stopped or had a problem before this film was saved.',
  PROJECT_CHANGED: 'The film in your project was changed since then, so this version was not saved over it.',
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
/** The question and what allowing it does, for each change other than a save. */
const ACTION_QUESTIONS: Record<AgentRunAction, readonly [string, string]> = {
  restore: ['Allow {agent} to restore an earlier version?', 'It is added as a new version. Every version stays in the history.'],
  import: ['Allow {agent} to add these files to your project?', 'They are added to the project\'s files. Nothing is placed in the film yet.'],
  export: ['Allow {agent} to export an MP4?', 'The export runs in the background and does not change your film.'],
  cancel_export: ['Allow {agent} to stop this export?', 'A finished export is kept.'],
};
const REPAIRS: Record<FilmRepair, string> = {
  not_needed: '{agent} looked at these frames and found no clear fault.', saved: '{agent} looked at these frames and repaired the film.',
  denied: 'The repair was not allowed, so the first film was kept.', unanswered: 'Nobody answered about the repair, so the first film was kept.', failed: 'The check or its repair did not finish, so the first film was kept.',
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
  const { t } = useAgentT();
  if (check.status === 'not_run') return <p className="om-muted">{t(check.reason === 'usage_limit'
    ? '{agent} reached its usage limit right after this film was saved, so the visual check did not run. Watch the film before you use it.'
    : 'The visual check did not run, because no frames could be rendered. Watch the film before you use it.')}</p>;
  return <section className="om-memory-given" aria-label={t('Checked frames')}>
    <p>{t(check.repair ? REPAIRS[check.repair] : check.savedLater ? 'You saved this film after {agent} had ended, so {agent} did not look at these frames.' : active ? '{agent} is looking at these frames.' : 'There was no time left for {agent} to look at these frames.')}</p>
    {check.after.length > 0 && <h4 className="om-subtitle">{t('Before the repair')}</h4>}
    <Frames runId={runId} frames={check.frames} label={t(check.after.length > 0 ? 'Before the repair' : 'Checked frames')} />
    {check.after.length > 0 && <><h4 className="om-subtitle">{t('After the repair')}</h4><Frames runId={runId} frames={check.after} label={t('After the repair')} /></>}
    <p className="om-muted">{check.status === 'partial' && `${t('Some frames could not be rendered.')} `}{t('A few frames cannot show every fault. Watch the film before you use it.')}</p>
  </section>;
}

/** Its own component, so that the clock redraws only itself. Not announced every second. */
function TimeLeft({ until }: { until: string }) {
  const { t, locale } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  const left = Math.max(0, Math.floor((Date.parse(until) - now) / 1_000));
  return <p>{t('Time left to answer: {time}', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}
    <span className="om-muted"> · {t('until {time}', { time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(new Date(until)) })}</span></p>;
}

function NotifyMe() {
  const { t } = useAgentT();
  const { state, toggle } = useQuestionNotification();
  if (state === 'unsupported') return null;
  return <div className="om-settings-row">
    <div><span>{t('Notify me when {agent} has a question')}</span>
      <p className="om-muted">{t(state === 'blocked' ? 'Your browser blocks notifications from this page. Allow them in the settings of this site.' : 'Your browser shows a notification when this page is not in front.')}</p></div>
    <Toggle label={t('Notify me when {agent} has a question')} checked={state === 'on'} disabled={state === 'blocked'} onChange={() => void toggle()} />
  </div>;
}

function UnsavedFilm({ run, error, busy, onAnswer, onLater, inEditor }: {
  run: AgentRunView; error: AgentRunError | null; busy: boolean; onAnswer: (decision: 'save' | 'discard') => void; onLater: () => void; inEditor: boolean;
}) {
  const { t } = useAgentT();
  const film = run.unsaved;
  const repair = film?.kind === 'repair';
  return <section className="om-card om-card-stack om-agent-approval" aria-label={t(repair ? 'A repair of your film is ready but not saved' : 'Your film is ready but not saved')}>
    <p>{t(error && UNSAVED[error] || UNSAVED.SERVER_ERROR!)} {t(repair ? 'The film from before the repair is in your project. The repair is kept until you decide.' : 'The film is kept until you decide.')}</p>
    {film?.summary && <p>{t(repair ? '{agent} says it fixes:' : '{agent} describes it as:')} <q>{film.summary}</q></p>}
    <div className="om-agent-actions">
      <Button type="button" variant="ghost" className="om-button h-auto" data-primary disabled={busy} onClick={() => onAnswer('save')}>{t(repair ? 'Save this repair' : 'Save this film')}</Button>
      <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => onAnswer('discard')}>{t('Discard')}</Button>
      <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={onLater}>{t('Decide later')}</Button>
      {repair && !inEditor && <OpenFilm projectId={run.projectId} />}
    </div>
  </section>;
}

/** Films that were put aside, so that nothing finished is ever out of sight. */
export function UnsavedFilms({ runs, disabled, onOpen }: { runs: AgentRunView[]; disabled: boolean; onOpen: (run: AgentRunView) => void }) {
  const { t } = useI18n();
  if (runs.length === 0) return null;
  return <section className="om-card om-card-stack om-agent-approval" aria-label={t('Finished films that are not saved')}>
    <h3 className="om-subtitle">{t('Finished films that are not saved')}</h3>
    <ul className="om-brief-list">{runs.map(run => <li key={run.id} className="om-brief-row">
      <div className="om-brief-row-copy"><span className="om-brief-name">{run.change ?? run.prompt}</span></div>
      <Button type="button" variant="ghost" className="om-button h-auto" disabled={disabled} aria-label={t('Decide about {name}', { name: run.change ?? run.prompt })} onClick={() => onOpen(run)}>{t('Decide')}</Button>
    </li>)}</ul>
  </section>;
}

export function RunView({ progress, run, connected, onCancel, onDecide, onUnsaved, onClose, finished, framesLast = false }: {
  progress: AgentRunProgress; run: AgentRunView; connected: boolean;
  onCancel: () => Promise<void>; onDecide: (id: string, decision: AgentDecision) => Promise<void>; onUnsaved: (decision: 'save' | 'discard') => Promise<void>; onClose: () => void;
  /** What the person can do with the film once the run has ended. Each place offers its own. */
  finished: (run: AgentRunView) => ReactNode;
  /** In a narrow place many frames would push the decision out of sight. */
  framesLast?: boolean;
}) {
  const { t } = useAgentT(run.agent);
  const [busy, setBusy] = useState(false);
  const { approval, state, activity } = progress;
  const active = isActiveAgentRun(state);
  useEffect(() => setBusy(false), [approval?.id, state]);
  const title = useRef<HTMLHeadingElement>(null);
  const sent = useRef(false);
  // The pressed button goes away with the answer. Without this the keyboard focus would be lost.
  const act = (work: () => Promise<void>) => {
    if (sent.current) return; // A double click comes before the button is drawn as disabled.
    sent.current = true;
    setBusy(true);
    void work().then(() => title.current?.focus(), () => setBusy(false)).finally(() => { sent.current = false; });
  };
  const unsaved = state === 'unsaved';
  const error = !active && !unsaved && progress.error ? ERRORS[progress.error] : null;
  const rollback = progress.rollback && ROLLBACKS[progress.rollback];
  const frames = run.check && state !== 'cancelled' && state !== 'interrupted' && <CheckedFrames runId={run.id} check={run.check} active={active} />;
  const last = framesLast && !active;
  return <AgentContext.Provider value={run.agent}>
    <div className="om-agent-state" role="status" aria-live="polite">
      <h3 className="om-subtitle" ref={title} tabIndex={-1}>{t(progress.cancelling ? 'Cancelling…' : run.change && state === 'succeeded' ? 'Your changed film is ready' : state === 'failed' && progress.error === 'SAVE_DENIED' ? 'The film was not saved' : run.change && state === 'failed' ? 'The film was not changed'
        : unsaved && run.unsaved?.kind === 'repair' ? 'A repair of your film is ready but not saved' : progress.late && active ? 'Saving and checking your film' : STATES[state])}</h3>
      {active && !connected && <p className="om-muted">{t('Connection lost. Reconnecting…')}</p>}
      {error && <p>{t(error)}</p>}
      {rollback && <p className="om-muted">{t(rollback)}</p>}
    </div>
    {run.route && <p className="om-muted">{t(ROUTES[run.route])}</p>}
    {run.access === 'full' && <p className="om-muted">{t('Full access: {agent} can run commands and use every OpenMotion tool. It asks you first.')}</p>}
    {approval?.kind === 'command'
      ? <section className="om-card om-card-stack om-agent-approval" aria-label={t('Allow {agent} to use {tool}?', { tool: approval.tool ?? '' })}>
          <h4 className="om-subtitle">{t('Allow {agent} to use {tool}?', { tool: approval.tool ?? '' })}</h4>
          {approval.files.map((detail, index) => <pre key={index} className="om-agent-command"><code>{detail}</code></pre>)}
          <p className="om-muted">{t('Full access: this runs on your computer, in the folder for this film. Allow only what you understand.')}</p>
          <TimeLeft until={approval.expiresAt} />
          <div className="om-agent-actions">
            <Button type="button" variant="ghost" className="om-button h-auto" data-primary disabled={busy} onClick={() => act(() => onDecide(approval.id, 'allow'))}>{t('Allow once')}</Button>
            {approval.remember && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => act(() => onDecide(approval.id, 'allow_for_run'))}>{t('Allow {what} for this run', { what: approval.remember })}</Button>}
            <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => act(() => onDecide(approval.id, 'deny'))}>{t('Do not allow')}</Button>
          </div>
        </section>
    : approval?.kind === 'action' && approval.action
      ? <section className="om-card om-card-stack om-agent-approval" aria-label={t(ACTION_QUESTIONS[approval.action][0])}>
          <h4 className="om-subtitle">{t(ACTION_QUESTIONS[approval.action][0])}</h4>
          <p>{t(ACTION_QUESTIONS[approval.action][1])}</p>
          {approval.files.length > 0 && <ul className="om-agent-files">{approval.files.map((file, index) => <li key={index}>{file}</li>)}</ul>}
          <TimeLeft until={approval.expiresAt} />
          <p className="om-muted">{t('You can close this page: the question stays open. If the time runs out, nothing is done.')}</p>
          <div className="om-agent-actions">
            <Button type="button" variant="ghost" className="om-button h-auto" data-primary disabled={busy} onClick={() => act(() => onDecide(approval.id, 'allow'))}>{t('Allow once')}</Button>
            <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => act(() => onDecide(approval.id, 'deny'))}>{t('Do not allow')}</Button>
          </div>
        </section>
    : approval
      ? <section className="om-card om-card-stack om-agent-approval" aria-label={t(approval.repair ? 'Allow {agent} to save a repair?' : 'Allow {agent} to save this change?')}>
          <h4 className="om-subtitle">{t(approval.repair ? 'Allow {agent} to save a repair?' : 'Allow {agent} to save this change?')}</h4>
          {approval.repair && <p>{t('{agent} looked at frames of the saved film and wants to fix something. If you do not allow it, the film stays as it is.')}</p>}
          {approval.summary && <p>{t(approval.repair ? '{agent} says it fixes:' : '{agent} describes it as:')} <q>{approval.summary}</q></p>}
          {approval.files.length > 0 && <ul className="om-agent-files">{approval.files.map((file, index) => <li key={index}>{file}</li>)}
            {approval.fileCount > approval.files.length && <li>{t('and {count} more', { count: approval.fileCount - approval.files.length })}</li>}</ul>}
          <TimeLeft until={approval.expiresAt} />
          <p className="om-muted">{t('You can close this page: the question stays open. If the time runs out, the film is kept and you can still save it.')}</p>
          <div className="om-agent-actions">
            <Button type="button" variant="ghost" className="om-button h-auto" data-primary disabled={busy} onClick={() => act(() => onDecide(approval.id, 'allow'))}>{t('Allow once')}</Button>
            <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => act(() => onDecide(approval.id, 'deny'))}>{t('Do not allow')}</Button>
          </div>
        </section>
      : unsaved ? <UnsavedFilm run={run} error={progress.error} busy={busy} inEditor={framesLast} onLater={onClose} onAnswer={decision => act(() => onUnsaved(decision))} />
      : progress.steps.length > 0 && <ol className="om-agent-steps" aria-label={t('{agent} is working')}>
          {progress.steps.map(step => <li key={step} aria-current={active && step === activity ? 'step' : undefined}>
            {t(ACTIVITIES[step])}{step === activity && progress.stepFailed && <span className="om-muted"> · {t('did not work')}</span>}
          </li>)}
        </ol>}
    {active && !progress.late && <NotifyMe />}
    {progress.message && <blockquote className="om-agent-message">{progress.message}</blockquote>}
    {!last && frames}
    {state === 'succeeded' && run.check?.missingFonts?.length ? <FontWarning fonts={run.check.missingFonts} /> : null}
    <GivenFromMemory status={progress.memory} recalled={run.recalled} loaded={run.memory === progress.memory} />
    {unsaved || (active && progress.late) ? null : !active && (state === 'succeeded' || run.change !== null)
      ? finished({ ...run, state })
      : <div className="om-agent-actions">
          {active
            ? <Button type="button" variant="ghost" className="om-button h-auto" disabled={progress.cancelling} onClick={() => act(onCancel)}>{t('Cancel')}</Button>
            : <Button type="button" variant="ghost" className="om-button h-auto" onClick={onClose}>{t('Back to your request')}</Button>}
        </div>}
    {last && frames}
  </AgentContext.Provider>;
}

export type Handoff = HandoffView & { projectId: string; versionId: string | null; change: string | null };

export function ClaudeCodeView({ project, inEditor = false, onClose, onCopied, children }: { project: Handoff; inEditor?: boolean; onClose: () => void; onCopied: (ok: boolean) => void; children?: ReactNode }) {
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
        ? inEditor ? 'Check it in the preview. Claude Code may still be working.' : 'Open the film to check it. Claude Code may still be working.'
        : 'Paste this into Claude Code, connected to OpenMotion. Progress and cancelling stay in Claude Code; this page only checks for a saved version.')}</p>
    </div>
    <p className="om-muted">{t(ROUTES[project.route])}</p>
    <div className="om-field"><textarea readOnly rows={8} value={brief} aria-label={t('Request for Claude Code')} /></div>
    <GivenFromMemory status={project.memory} recalled={project.recalled} />
    {saved && children}
    <div className="om-agent-actions">
      {saved && !inEditor && <OpenFilm projectId={project.projectId} />}
      <Button type="button" variant="ghost" className="om-button h-auto" data-primary={saved ? undefined : true} onClick={() => void copyTextToClipboard(brief).then(onCopied)}>{t('Copy request')}</Button>
      <Button type="button" variant="ghost" className="om-button h-auto" onClick={onClose}>{t(project.change === null ? 'Back to your request' : 'Back to your film')}</Button>
      {!saved && <a className="om-text-link" href="/mcp-setup" target="_blank" rel="noopener">{t('Connection help')}</a>}
    </div>
  </>;
}

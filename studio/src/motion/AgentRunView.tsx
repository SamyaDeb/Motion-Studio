import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  isActiveAgentRun, type AgentActivity, type AgentBridgeStatus,
  type AgentRunError, type AgentRunRollback, type AgentRunState, type AgentRunView, type FilmCheck, type FilmFrame, type FilmRepair, type FrameSubject,
} from '../../../shared/agent-runs';
import type { FilmRoute } from '../../../shared/film-route';
import type { HandoffView } from '../../../shared/memory';
import { useI18n } from '../i18n/I18n';
import { copyTextToClipboard } from '../utils/clipboard';
import type { AgentRunProgress } from './agentRuns';
import { OpenFilm } from './FinishedFilm';
import { GivenFromMemory } from './MemoryPanel';
import { motionApi } from './useWorkspace';

export const PROBLEMS: Record<NonNullable<AgentBridgeStatus['problem']>, string> = {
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

export function RunView({ progress, run, connected, onCancel, onDecide, onClose, finished, framesLast = false }: {
  progress: AgentRunProgress; run: AgentRunView; connected: boolean;
  onCancel: () => Promise<void>; onDecide: (id: string, decision: 'allow' | 'deny') => Promise<void>; onClose: () => void;
  /** What the person can do with the film once the run has ended. Each place offers its own. */
  finished: (run: AgentRunView) => ReactNode;
  /** In a narrow place many frames would push the decision out of sight. */
  framesLast?: boolean;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const { approval, state, activity } = progress;
  const active = isActiveAgentRun(state);
  useEffect(() => setBusy(false), [approval?.id, state]);
  const title = useRef<HTMLHeadingElement>(null);
  // The pressed button goes away with the answer. Without this the keyboard focus would be lost.
  const act = (work: () => Promise<void>) => { setBusy(true); void work().then(() => title.current?.focus(), () => setBusy(false)); };
  const error = !active && progress.error ? ERRORS[progress.error] : null;
  const rollback = progress.rollback && ROLLBACKS[progress.rollback];
  const frames = run.check && state !== 'cancelled' && state !== 'interrupted' && <CheckedFrames runId={run.id} check={run.check} active={active} />;
  const last = framesLast && !active;
  return <>
    <div className="om-agent-state" role="status" aria-live="polite">
      <h3 className="om-subtitle" ref={title} tabIndex={-1}>{t(progress.cancelling ? 'Cancelling…' : run.change && state === 'succeeded' ? 'Your changed film is ready' : run.change && state === 'failed' ? 'The film was not changed' : STATES[state])}</h3>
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
    {!last && frames}
    {state === 'succeeded' && run.check?.missingFonts?.length ? <FontWarning fonts={run.check.missingFonts} /> : null}
    <GivenFromMemory status={progress.memory} recalled={run.recalled} loaded={run.memory === progress.memory} />
    {!active && (state === 'succeeded' || run.change !== null)
      ? finished({ ...run, state })
      : <div className="om-agent-actions">
          {active
            ? <Button type="button" variant="ghost" className="om-button h-auto" disabled={progress.cancelling} onClick={() => act(onCancel)}>{t('Cancel')}</Button>
            : <Button type="button" variant="ghost" className="om-button h-auto" onClick={onClose}>{t('Back to your request')}</Button>}
        </div>}
    {last && frames}
  </>;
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
    </div>
  </>;
}

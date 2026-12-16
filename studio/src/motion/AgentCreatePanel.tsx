import { Button } from 'open-design-ui/button';
import { useEffect, useId, useState } from 'react';
import {
  isActiveAgentRun, type AgentActivity, type AgentBridgeStatus, type AgentMemoryStatus,
  type AgentRunError, type AgentRunRollback, type AgentRunState,
} from '../../../shared/agent-runs';
import { BRIEF_LIMITS, claudeCodeBrief, emptyBrief, type ApprovedBrief, type BriefView } from '../../../shared/creative-brief';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { copyTextToClipboard } from '../utils/clipboard';
import { useAgentRun, type AgentRunProgress } from './agentRuns';
import { Toggle } from './settingsPrimitives';
import { motionApi } from './useWorkspace';
import { projectHref } from './workspaceRouting';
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
  reading_project: 'Looking at the project', saving: 'Preparing to save', working: 'Working',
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
  INVALID_RESULT: 'Codex saved a film that cannot be played. Try again.',
  SERVER_ERROR: 'Motion Studio stopped or had a problem during this run. Try again.',
};
const ROLLBACKS: Record<AgentRunRollback, string | null> = {
  not_needed: null,
  restored: 'Your project is back to how it was before this run.',
  kept_newer_changes: 'The project was changed during this run, so those newer changes were kept.',
  failed: 'The unfinished changes could not be undone. Open the project and restore an earlier version from its history.',
};
const MEMORY: Record<AgentMemoryStatus, string | null> = {
  pending: null, off: null,
  no_key: 'Memory is not set up, so it was not used.',
  empty: 'There were no saved preferences to use.',
  unavailable: 'Memory did not respond, so it was not used.',
  used: 'Your saved preferences were used.',
};

function OpenFilm({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  return <a className="om-button" data-primary href={projectHref(projectId)}>{t('Open film')}<RemixIcon name="arrow-right-line" size={16} /></a>;
}

function RunView({ progress, projectId, connected, onCancel, onDecide, onClose }: {
  progress: AgentRunProgress; projectId: string; connected: boolean;
  onCancel: () => Promise<void>; onDecide: (id: string, decision: 'allow' | 'deny') => Promise<void>; onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const { approval, state, activity } = progress;
  const active = isActiveAgentRun(state);
  useEffect(() => setBusy(false), [approval?.id, state]);
  const act = (work: () => Promise<void>) => { setBusy(true); void work().catch(() => setBusy(false)); };
  const error = !active && progress.error ? ERRORS[progress.error] : null;
  const rollback = progress.rollback && ROLLBACKS[progress.rollback];
  const memory = MEMORY[progress.memory];
  return <>
    <div className="om-agent-state" role="status" aria-live="polite">
      <h3 className="om-subtitle">{t(progress.cancelling ? 'Cancelling…' : STATES[state])}</h3>
      {active && !connected && <p className="om-muted">{t('Connection lost. Reconnecting…')}</p>}
      {error && <p>{t(error)}</p>}
      {rollback && <p className="om-muted">{t(rollback)}</p>}
    </div>
    {approval
      ? <section className="om-card om-card-stack om-agent-approval" aria-label={t('Allow Codex to save this change?')}>
          <h4 className="om-subtitle">{t('Allow Codex to save this change?')}</h4>
          {approval.summary && <p>{t('Codex describes it as:')} <q>{approval.summary}</q></p>}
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
    {memory && <p className="om-muted">{t(memory)}</p>}
    <div className="om-agent-actions">
      {active
        ? <Button type="button" variant="ghost" className="om-button h-auto" disabled={progress.cancelling} onClick={() => act(onCancel)}>{t('Cancel')}</Button>
        : <>
            {state === 'succeeded' && <OpenFilm projectId={projectId} />}
            <Button type="button" variant="ghost" className="om-button h-auto" onClick={onClose}>{t(state === 'succeeded' ? 'Make another film' : 'Back to your request')}</Button>
          </>}
    </div>
  </>;
}

type SavedProject = { projectId: string; versionId: string; approved: ApprovedBrief };

async function approvedProject(prompt: string): Promise<SavedProject> {
  const send = <T,>(path: string, body: unknown, method = 'POST') =>
    motionApi<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const project = await send<{ projectId: string; versionId: string }>('/projects', {
    title: prompt.replace(/\s+/g, ' ').slice(0, 60), projectType: 'natural_language', requestId: crypto.randomUUID() });
  const saved = await send<BriefView>(`/projects/${project.projectId}/brief`, { baseRevision: 0, brief: emptyBrief(prompt) }, 'PUT');
  const view = await send<BriefView>(`/projects/${project.projectId}/brief/approve`, { revision: saved.revision });
  return { ...project, approved: view.approved! };
}

function ClaudeCodeView({ project, onClose, onCopied }: { project: SavedProject; onClose: () => void; onCopied: (ok: boolean) => void }) {
  const { t } = useI18n();
  const [saved, setSaved] = useState(false);
  const brief = claudeCodeBrief(project.projectId, project.approved);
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
    <div className="om-field"><textarea readOnly rows={8} value={brief} aria-label={t('Request for Claude Code')} /></div>
    <div className="om-agent-actions">
      {saved && <OpenFilm projectId={project.projectId} />}
      <Button type="button" variant="ghost" className="om-button h-auto" data-primary={saved ? undefined : true} onClick={() => void copyTextToClipboard(brief).then(onCopied)}>{t('Copy request')}</Button>
      <Button type="button" variant="ghost" className="om-button h-auto" onClick={onClose}>{t('Back to your request')}</Button>
    </div>
  </>;
}

export function AgentCreatePanel() {
  const { t } = useI18n();
  const toast = useToast();
  const { status, statusFailed, refresh, run, progress, connected, start, cancel, decide, close } = useAgentRun();
  const [prompt, setPrompt] = useState('');
  const [memory, setMemory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [external, setExternal] = useState<SavedProject | null>(null);
  const hint = useId();
  // Without the local connection there is nothing useful to show here.
  if (status && !status.enabled) return null;

  const problem = statusFailed ? 'UNAVAILABLE' : status?.problem;
  const request = prompt.trim();
  const fail = (message: string) => { toast.showToast(t(message), 'error'); };
  const submit = async (work: () => Promise<void>, message: string) => {
    setBusy(true);
    try { await work(); } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'AGENT_UNAVAILABLE') await refresh();
      fail(code === 'AGENT_RUN_ACTIVE' ? 'Codex is already working. Wait for it or cancel it first.' : message);
    } finally { setBusy(false); }
  };
  const answer = (work: Promise<unknown>) => work.then(() => {}, error => { fail('Your answer was not received. Try again.'); throw error; });

  let body;
  if (run && progress) {
    body = <RunView progress={progress} projectId={run.projectId} connected={connected} onClose={() => { if (progress.state === 'succeeded') setPrompt(''); else if (!prompt) setPrompt(run.prompt); close(); }}
      onCancel={() => answer(cancel())} onDecide={(id, decision) => answer(decide(id, decision))} />;
  } else if (external) {
    body = <ClaudeCodeView project={external} onClose={() => setExternal(null)}
      onCopied={ok => { if (ok) toast.showToast(t('Copied'), 'info'); else fail('Could not copy. Select the text and copy it.'); }} />;
  } else {
    body = <form className="om-agent-form" onSubmit={event => { event.preventDefault(); void submit(async () => {
      const project = await approvedProject(request);
      await start({ projectId: project.projectId, briefRevision: project.approved.revision, memory });
    }, 'Could not start Codex. Try again.'); }}>
      <div className="om-field"><textarea rows={4} maxLength={BRIEF_LIMITS.prompt} value={prompt} aria-label={t('Describe your film')} aria-describedby={hint}
        placeholder={t('For example: a 6-second title film for a coffee shop, warm colors, the words drift in slowly')} onChange={event => setPrompt(event.target.value)} /></div>
      <div className="om-agent-status" id={hint}>
        <p className={problem ? undefined : 'om-muted'} role="status">{problem ? t(PROBLEMS[problem]) : status
          ? t('Codex is ready. It uses your own ChatGPT plan and asks before saving.') : t('Checking Codex…')}</p>
        {problem && <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => void refresh()}>{t('Check again')}</Button>}
      </div>
      <div className="om-settings-row">
        <div><span>{t('Use my saved preferences')}</span>
          <p className="om-muted">{t(status && !status.memoryAvailable ? 'Memory is not set up on this computer.' : 'Sends this request to Geniffy to look up what you liked before.')}</p></div>
        <Toggle label={t('Use my saved preferences')} checked={memory} disabled={!status?.memoryAvailable} onChange={setMemory} />
      </div>
      <div className="om-agent-actions">
        <Button type="submit" variant="ghost" className="om-button h-auto" data-primary disabled={busy || !request || !status || Boolean(problem)}>{t('Create film')}</Button>
        <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || !request} onClick={() => void submit(async () => {
          setExternal(await approvedProject(request));
        }, 'Could not create the project. Try again.')}>{t('Use Claude Code instead')}</Button>
      </div>
    </form>;
  }
  return <section className="om-card om-card-stack om-agent-create" aria-labelledby={`${hint}-title`}>
    <h2 className="om-title" id={`${hint}-title`}>{t('Make a film with Codex')}</h2>
    {body}
    <StudioToastViewport {...toast} />
  </section>;
}

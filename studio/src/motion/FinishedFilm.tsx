import { Button } from 'open-design-ui/button';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { MAX_CHANGE_LENGTH, type AgentRunView } from '../../../shared/agent-runs';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { motionApi } from './useWorkspace';
import { projectHref } from './workspaceRouting';

export function OpenFilm({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  return <a className="om-button" data-primary href={projectHref(projectId)}>{t('Open film')}<RemixIcon name="arrow-right-line" size={16} /></a>;
}

type Head = { currentVersionId?: string | null; revision?: string };

/** What the person can do with a film that exists: open it, change it, or go back to the version before the last change. */
export function FinishedFilm({ run, busy, onChange, onHandoff, onFail, onClose, children }: {
  run: AgentRunView; busy: boolean; onChange: (change: string) => Promise<void>; onHandoff: (change: string) => Promise<void>; onFail: (error: unknown) => void; onClose: () => void; children?: ReactNode;
}) {
  const { t } = useI18n();
  const [head, setHead] = useState<Head | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [going, setGoing] = useState(false);
  const [wentBack, setWentBack] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const changed = run.state === 'succeeded' && run.change !== null;
  const load = useCallback(() => motionApi<Head>(`/projects/${encodeURIComponent(run.projectId)}`).then(setHead), [run.projectId]);
  useEffect(() => { if (changed) void load().catch(() => {}); }, [changed, load]);

  // Only while the film is still the one this change made. Anything newer belongs to somebody's later work.
  const canGoBack = changed && !wentBack && Boolean(run.resultVersionId) && head?.currentVersionId === run.resultVersionId;
  const goBack = async () => {
    setGoing(true);
    try {
      await motionApi(`/projects/${encodeURIComponent(run.projectId)}/versions/${encodeURIComponent(run.baseVersionId)}/restore`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: head!.revision, expectedVersionId: run.resultVersionId, requestId: `agent-back-${run.id}` }),
      });
      setWentBack(true);
    } catch (error) { onFail(error); void load().catch(() => {}); } finally { setGoing(false); }
  };
  const open = () => { setText(text ?? (run.state === 'succeeded' ? '' : run.change ?? '')); requestAnimationFrame(() => field.current?.focus()); };

  return <>
    {run.change && <p className="om-muted om-agent-change">{t('Your change:')} <q>{run.change}</q></p>}
    {canGoBack && <p className="om-muted">{t('The new version is saved. Keep it, or go back to the version before this change.')}</p>}
    {wentBack && <p role="status">{t('The film is back to the version before this change.')}</p>}
    {children}
    {text !== null && <form className="om-agent-form" onSubmit={event => { event.preventDefault(); if (text.trim()) void onChange(text.trim()); }}>
      <div className="om-field"><textarea ref={field} rows={3} maxLength={MAX_CHANGE_LENGTH} value={text} aria-label={t('What should change?')}
        placeholder={t('For example: make the title larger and hold the logo longer')} onChange={event => setText(event.target.value)} /></div>
      <div className="om-agent-actions">
        <Button type="submit" variant="ghost" className="om-button h-auto" data-primary disabled={busy || going || !text.trim()}>{t('Change film')}</Button>
        <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || going || !text.trim()} onClick={() => void onHandoff(text.trim())}>{t('Use Claude Code instead')}</Button>
        <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => setText(null)}>{t('Cancel')}</Button>
      </div>
    </form>}
    <div className="om-agent-actions">
      <OpenFilm projectId={run.projectId} />
      {text === null && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || going} onClick={open}>{t('Change this film')}</Button>}
      {canGoBack && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || going} onClick={() => void goBack()}>{t('Go back to the version before')}</Button>}
      <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={onClose}>{t('Make another film')}</Button>
    </div>
  </>;
}

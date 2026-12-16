import { Button } from 'open-design-ui/button';
import { useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { AgentMemoryStatus, RecalledPreference } from '../../../shared/agent-runs';
import { MAX_MEMORY_SENTENCE, type PreferenceProblem, type PreferenceStatus, type PreferenceView } from '../../../shared/memory';
import { useI18n } from '../i18n/I18n';
import { SettingsDialog, Toggle } from './settingsPrimitives';
import type { MemoryController } from './useMemory';

const STATUS: Record<PreferenceStatus, string> = { saving: 'Saving…', learning: 'Learning…', learned: 'Learned', failed: 'Not saved' };
const PROBLEMS: Record<PreferenceProblem, string> = {
  UNREACHABLE: 'Geniffy could not be reached. Try again.',
  LIMIT_REACHED: 'Geniffy has reached its limit for now. Try again later.',
  NOT_LEARNED: 'Geniffy did not learn this sentence. Try again or say it another way.',
};
const GIVEN: Record<AgentMemoryStatus, string | null> = {
  pending: null, off: null,
  no_key: 'Memory is not set up, so it was not used.',
  empty: 'There were no saved preferences to use.',
  unavailable: 'Memory did not respond, so it was not used.',
  not_ready: 'Your saved preferences were still being learned, so they were not used.',
  partial: 'Some saved preferences were used. Others were still being learned.',
  saved_copy: 'Geniffy did not answer, so all the sentences saved on this computer were used.',
  used: 'Your saved preferences were used.',
};
type Run = (work: () => Promise<unknown>, done?: string) => Promise<boolean>;

/** The exact words an agent was given from memory. */
export function GivenFromMemory({ status, recalled, loaded = true }: { status: AgentMemoryStatus; recalled: RecalledPreference[]; loaded?: boolean }) {
  const { t } = useI18n();
  const text = GIVEN[status];
  if (!text) return null;
  const used = status === 'used' || status === 'partial' || status === 'saved_copy';
  return <div className="om-memory-given">
    <p className="om-muted">{t(text)}</p>
    {recalled.length > 0 && <><p className="om-muted">{t('Exactly this was given to the agent:')}</p>
      <ul>{recalled.map((item, index) => <li key={index}><q>{item.text}</q></li>)}</ul></>}
    {used && loaded && recalled.length === 0 && <p className="om-muted">{t('You have forgotten them since, so their text was removed from here.')}</p>}
  </div>;
}

function Agreement({ busy, confirm, onAgree, onCancel }: { busy: boolean; confirm: string; onAgree: () => void; onCancel?: () => void }) {
  const { t } = useI18n();
  return <section className="om-card om-card-stack om-agent-approval" aria-label={t('Before you turn on memory')}>
    <h4 className="om-subtitle">{t('Before you turn on memory')}</h4>
    <p>{t('Memory uses Geniffy, a hosted service outside this computer.')}</p>
    <ul className="om-agent-files">
      <li>{t('Sent and kept there: each sentence you confirm, until you forget it.')}</li>
      <li>{t('Sent for a look-up: the words of your request, each time an agent uses memory.')}</li>
      <li>{t('Never sent: your files, website text, source code, what agents write, your name or your email.')}</li>
    </ul>
    <div className="om-agent-actions">
      <Button type="button" variant="ghost" className="om-button h-auto" data-primary disabled={busy} onClick={onAgree}>{confirm}</Button>
      {onCancel && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={onCancel}>{t('Not now')}</Button>}
    </div>
  </section>;
}

/** After a correction: save one sentence the person confirms, for every film or for this one, or nothing. */
export function RememberChange({ memory, projectId, change, run, busy }: { memory: MemoryController; projectId: string; change: string; run: Run; busy: boolean }) {
  const { t } = useI18n();
  const suggestion = change.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_SENTENCE);
  const [text, setText] = useState(suggestion);
  const [open, setOpen] = useState(true);
  const [asking, setAsking] = useState(false);
  const title = useId();
  const { view } = memory;
  if (!view) return null;
  const saved = [...view.preferences.filter(item => item.film?.projectId === projectId).map(item => ({ id: item.id, text: item.text, note: STATUS[item.status] })),
    ...view.decisions.filter(item => item.film.projectId === projectId).map(item => ({ id: item.id, text: item.text, note: 'Only this film' }))];
  const save = async (work: () => Promise<unknown>, done: string) => { if (await run(work, done)) { setText(''); setOpen(false); setAsking(false); } };
  const everywhere = () => save(async () => {
    if (!view.enabled) await memory.turnOn();
    await memory.remember(projectId, text);
  }, 'Saved. Geniffy needs a few seconds to learn it.');
  return <section className="om-memory-offer" aria-labelledby={title}>
    <h4 className="om-subtitle" id={title}>{t(open ? 'Remember this for future films?' : 'Remembered from this film')}</h4>
    {saved.length > 0 && <ul className="om-brief-list">{saved.map(item => <li key={item.id} className="om-brief-row">
      <span className="om-memory-text">{item.text}</span><span className="om-muted" role="status">{t(item.note)}</span></li>)}</ul>}
    {open ? <>
      <p className="om-muted">{t('Only the sentence you confirm is saved. Change it first if you like.')}</p>
      <div className="om-field"><textarea rows={2} maxLength={MAX_MEMORY_SENTENCE} value={text} aria-label={t('Sentence to remember')} onChange={event => setText(event.target.value)} /></div>
      {asking
        ? <Agreement busy={busy} confirm={t('Agree and remember')} onAgree={() => void everywhere()} onCancel={() => setAsking(false)} />
        : <div className="om-agent-actions">
            {view.available && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || !text.trim()} onClick={() => view.enabled ? void everywhere() : setAsking(true)}>{t('For all future films')}</Button>}
            <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || !text.trim()} onClick={() => void save(() => memory.decide(projectId, text), 'Saved for this film only.')}>{t('Only for this film')}</Button>
            <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => setOpen(false)}>{t('Do not remember')}</Button>
          </div>}
    </> : <div className="om-agent-actions">
      <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => { setText(suggestion); setOpen(true); }}>{t('Remember something from this change')}</Button>
    </div>}
  </section>;
}

function Row({ text, film, note, problem, children }: { text: string; film: string; note?: string; problem?: string; children: ReactNode }) {
  return <li className="om-memory-row">
    <div className="om-brief-row-copy"><span className="om-memory-text">{text}</span>
      <span className="om-muted">{film}{note && <> · <span role="status">{note}</span></>}</span>
      {problem && <span className="om-field-error">{problem}</span>}</div>
    <div className="om-brief-row-actions">{children}</div>
  </li>;
}

function Preference({ item, memory, run, busy, on, onForgotten }: { item: PreferenceView; memory: MemoryController; run: Run; busy: boolean; on: boolean; onForgotten: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState<string | null>(null);
  const correct = useRef<HTMLButtonElement>(null);
  // In the same step, or the dialog notices that the focused field is gone and takes the focus itself.
  const close = () => { flushSync(() => setText(null)); correct.current?.focus(); };
  if (text !== null) return <li><form className="om-agent-form" onSubmit={event => { event.preventDefault(); void run(() => memory.correct(item.id, text)).then(ok => { if (ok) close(); }); }}>
    <div className="om-field"><textarea autoFocus rows={2} maxLength={MAX_MEMORY_SENTENCE} value={text} aria-label={t('Correct {name}', { name: item.text })} onChange={event => setText(event.target.value)}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }} /></div>
    <div className="om-agent-actions">
      <Button type="submit" variant="ghost" className="om-button h-auto" data-primary disabled={busy || !text.trim()}>{t('Save')}</Button>
      <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={close}>{t('Cancel')}</Button>
    </div>
  </form></li>;
  return <Row text={item.text} film={item.film ? t('From {name}', { name: item.film.title }) : t('From a deleted film')} note={t(STATUS[item.status])} problem={item.problem ? t(PROBLEMS[item.problem]) : undefined}>
    {item.status === 'failed' && <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || !on} onClick={() => void run(() => memory.retry(item.id))}>{t('Try again')}</Button>}
    <Button ref={correct} type="button" variant="ghost" className="om-button h-auto" aria-label={t('Correct {name}', { name: item.text })} disabled={busy || !on} onClick={() => setText(item.text)}>{t('Correct')}</Button>
    <Button type="button" variant="ghost" className="om-button h-auto" aria-label={t('Forget {name}', { name: item.text })} disabled={busy} onClick={() => void run(() => memory.forget(item.id), 'Forgotten. Later films will not use it.').then(ok => { if (ok) onForgotten(); })}>{t('Forget')}</Button>
  </Row>;
}

/** Everything that is remembered, and every way to change or stop it. */
export function MemoryPanel({ memory, run, busy, onClose, onForgotten, returnFocus, children }: {
  memory: MemoryController; run: Run; busy: boolean; onClose: () => void; onForgotten: () => void; returnFocus?: HTMLElement | null; children?: ReactNode;
}) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const everything = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone, so keep the keyboard inside the list.
  const forgotten = () => { onForgotten(); requestAnimationFrame(() => body.current?.focus()); };
  const { view } = memory;
  return <SettingsDialog title={t('What is remembered')} onClose={onClose} returnFocus={returnFocus}>
    <div className="om-memory-panel" ref={body} tabIndex={-1}>
      {!view ? <p className="om-muted" role="status">{t('Loading…')}</p> : <>
        {!view.available ? <p className="om-muted">{t('Memory is not set up on this computer.')}</p>
          : view.agreedAt === null ? <Agreement busy={busy} confirm={t('Turn on memory')} onAgree={() => void run(memory.turnOn)} />
            : <div className="om-settings-row"><div><span>{t('Use memory')}</span>
                <p className="om-muted">{t(view.enabled ? 'Geniffy keeps these sentences and looks up the ones that fit each new film.' : 'Nothing is sent or used. Your sentences stay at Geniffy until you forget them.')}</p></div>
                <Toggle label={t('Use memory')} checked={view.enabled} disabled={busy} onChange={on => void run(on ? memory.turnOn : memory.turnOff)} /></div>}
        <section aria-label={t('For all future films')}>
          <h3 className="om-subtitle">{t('For all future films')}</h3>
          {view.preferences.length === 0 ? <p className="om-muted">{t('Nothing yet. After you change a film, you can choose to remember the change.')}</p>
            : <ul className="om-brief-list">{view.preferences.map(item => <Preference key={item.id} item={item} memory={memory} run={run} busy={busy} on={view.enabled && view.available} onForgotten={forgotten} />)}</ul>}
          {view.removing > 0 && <p className="om-muted" role="status">{t('Still being deleted at Geniffy: {count}. It is no longer used.', { count: view.removing })}</p>}
        </section>
        {view.decisions.length > 0 && <section aria-label={t('Only for one film')}>
          <h3 className="om-subtitle">{t('Only for one film')}</h3>
          <p className="om-muted">{t('These stay on this computer and never reach another film.')}</p>
          <ul className="om-brief-list">{view.decisions.map(item => <Row key={item.id} text={item.text} film={t('From {name}', { name: item.film.title })}>
            <Button type="button" variant="ghost" className="om-button h-auto" aria-label={t('Forget {name}', { name: item.text })} disabled={busy} onClick={() => void run(() => memory.undecide(item.id)).then(ok => { if (ok) forgotten(); })}>{t('Forget')}</Button>
          </Row>)}</ul>
        </section>}
        {confirming
          ? <section className="om-card om-card-stack om-agent-approval" aria-label={t('Forget everything?')}>
              <h3 className="om-subtitle" ref={heading} tabIndex={-1}>{t('Forget everything?')}</h3>
              <p>{t('Every sentence for all future films is deleted here and at Geniffy. Your films stay as they are. This cannot be undone.')}</p>
              <div className="om-agent-actions">
                <Button type="button" variant="ghost" className="om-button h-auto" data-danger disabled={busy} onClick={() => void run(memory.forgetAll, 'Everything was forgotten.').then(ok => { if (ok) { setConfirming(false); forgotten(); } })}>{t('Forget everything')}</Button>
                <Button type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => { flushSync(() => setConfirming(false)); everything.current?.focus(); }}>{t('Cancel')}</Button>
              </div>
            </section>
          : view.preferences.length > 0 && <div className="om-agent-actions">
              <Button ref={everything} type="button" variant="ghost" className="om-button h-auto" disabled={busy} onClick={() => { flushSync(() => setConfirming(true)); heading.current?.focus(); }}>{t('Forget everything…')}</Button></div>}
      </>}
    </div>
    {children}
  </SettingsDialog>;
}

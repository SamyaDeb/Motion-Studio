import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Fragment, useId, useRef, useState, type ReactNode } from 'react';
import {
  BRIEF_DOCUMENTS, BRIEF_FONTS, BRIEF_LIMITS, BRIEF_PACES, BRIEF_RATIOS, BRIEF_ROLE_RULES, MAX_BRIEF_INPUTS, MAX_BRIEF_WEBSITES,
  type BriefAnalysisError, type BriefAnalysisView, type BriefInput, type BriefTrait, type CreativeBrief,
} from '../../../shared/creative-brief';
import { FILM_STYLES, type FilmStyleId } from '../../../shared/film-styles';
import { Checkbox } from '../components/ui/Checkbox';
import { Select } from '../components/ui/Select';
import { useI18n } from '../i18n/I18n';
import { useAgentT } from './agentNames';
import { RemixIcon } from '../icons/RemixIcons';
import { isVideoPart, MAX_VIDEO_PART_SECONDS, readTime, showTime, type LinkedVideoInfo, type VideoPart } from '../../../shared/video-link';
import type { AssetUploadReason } from './assetUploadError';
import { checkImageUrl, type BriefController, type FileRole, type Upload } from './useBrief';

const IMAGE_ROLES = { logo: 'Logo', image: 'Image', screenshot: 'Screenshot' } as const;
const ROLE_LABELS: Record<BriefInput['role'], string> = { ...IMAGE_ROLES, footage: 'Footage', audio: 'Audio', font: 'Font', document: 'Text file', reference: 'Reference video', website: 'Website' };
const ICONS: Record<BriefInput['role'], string> = { logo: 'image-line', image: 'image-line', screenshot: 'image-line', footage: 'film-line', audio: 'music-2-line', font: 'font-size', document: 'file-text-line', reference: 'film-line', website: 'global-line' };
const UPLOAD_ERRORS: Record<AssetUploadReason, string> = {
  size: 'This file is too large.', unreadable: 'This file could not be read. It may be damaged.', unsupported: 'This file type cannot be used here.',
};
const CHECK_ERRORS: Record<BriefAnalysisError, string> = {
  UNREADABLE: UPLOAD_ERRORS.unreadable, UNSUPPORTED_TYPE: UPLOAD_ERRORS.unsupported, TOO_LARGE: 'This is too large to read.',
  TOO_LONG: 'Use a video of 60 seconds or less.', BLOCKED: 'This address is not allowed. Use a public website.', UNREACHABLE: 'This website could not be opened.',
  TIMED_OUT: 'This took too long and was stopped.', BUSY: 'Another check is still running.', SERVER_ERROR: 'Something went wrong while reading this.',
  PART_NEEDED: 'Choose the part to use.', WRONG_PART: 'The video ends before this part starts.', NOT_VIDEO: 'No video was found behind this link. Use a file instead.',
  PRIVATE: 'This video is private or no longer there.', SIGN_IN: 'This site shows the video only after a sign-in, which is not supported. Use a file instead.',
  PROTECTED: 'This video is copy-protected and cannot be used.', LIVE: 'Live videos cannot be used. Try again when it has ended.', SITE_REFUSED: 'This site did not give out the video. Use a file instead.',
};
/** The same reasons, said about a video. */
const LINK_ERRORS: Partial<Record<BriefAnalysisError, string>> = { BLOCKED: 'Enter a public https:// address.', UNREACHABLE: 'This link could not be opened.' };
const TRAITS: Record<BriefTrait, string> = {
  pacing: 'Pace', cuts: 'Cuts', color: 'Colors', transitions: 'Transitions', typography: 'Type style', composition: 'Layout', motion: 'Amount of movement', beat: 'Beat of the music',
};
const CERTAINTY = { measured: 'Measured', estimated: 'Estimated', not_measured: 'Not measured. {agent} judges it from the frames.' } as const;
const PACES: Record<CreativeBrief['pace'], string> = { auto: 'Any', calm: 'Calm', steady: 'Steady', fast: 'Fast' };

export const latestCheck = (checks: BriefAnalysisView[], id: string) => checks.find(check => check.inputId === id);
const needsCheck = (input: BriefInput) => input.role === 'website' || input.role === 'reference';
/** Nothing is approved while an input is unfinished or failed. The server checks this again. */
export const needsFontRights = ({ brief }: BriefController) => brief.inputs.some(input => input.role === 'font' && !input.rightsConfirmed);
export const isBlocked = ({ brief, checks, uploads }: BriefController) => uploads.length > 0
  || brief.inputs.some(input => needsCheck(input) && (latestCheck(checks, input.id)?.status !== 'ready' || latestCheck(checks, input.id)?.id !== input.analysisId));

const roleFor = (file: File): FileRole => /\.(?:txt|md|markdown)$/i.test(file.name) ? 'document' : /\.(?:ttf|otf|woff2?|ttc)$/i.test(file.name) ? 'font' : file.type.startsWith('video/') ? 'footage' : file.type.startsWith('audio/') ? 'audio' : /logo/i.test(file.name) || file.type === 'image/svg+xml' ? 'logo' : 'image';
const newId = () => crypto.randomUUID();

function Row({ icon, name, role, status, failed, children }: { icon: string; name: string; role: ReactNode; status: string; failed?: boolean; children: ReactNode }) {
  return <li className="om-brief-row">
    <RemixIcon name={icon} size={18} />
    <div className="om-brief-row-copy"><span className="om-brief-name">{name}</span>
      <span className={failed ? 'om-field-error' : 'om-muted'} role="status">{status}</span></div>
    {role}
    <div className="om-brief-row-actions">{children}</div>
  </li>;
}

/** Which part of a long video to follow. The times are the ones the site's own player shows. */
function PartPicker({ name, video: { startSec, durationSec }, current, onChoose }: { name: string; video: LinkedVideoInfo; current?: VideoPart; onChoose: (part: VideoPart) => void }) {
  const { t } = useI18n();
  const from = durationSec !== null && startSec >= durationSec ? 0 : startSec;
  const [start, setStart] = useState(showTime(current?.startSec ?? from));
  const [end, setEnd] = useState(showTime(current?.endSec ?? Math.min(from + MAX_VIDEO_PART_SECONDS, durationSec ?? Infinity)));
  const [wrong, setWrong] = useState(false);
  const note = useId();
  const use = () => {
    const part = { startSec: readTime(start) ?? NaN, endSec: Math.min(readTime(end) ?? NaN, durationSec ?? Infinity) };
    if (isVideoPart(part)) onChoose(part); else setWrong(true);
  };
  const field = (label: string, value: string, set: (value: string) => void) => <label className="om-brief-field"><span>{label}</span><span className="om-field">
    <input type="text" value={value} maxLength={10} aria-invalid={wrong} aria-describedby={note} onChange={event => { setWrong(false); set(event.target.value); }}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); use(); } }} /></span></label>;
  return <li className="om-brief-part" role="group" aria-label={t('Part of {name}', { name })}>
    {field(t('Part starts at'), start, setStart)}{field(t('Part ends at'), end, setEnd)}
    <Button type="button" variant="ghost" className="om-button h-auto" onClick={use}>{t('Use this part')}</Button>
    <p id={note} className={wrong ? 'om-field-error' : 'om-muted'} role={wrong ? 'alert' : undefined}>{t(wrong ? 'Enter times such as 1:05, with 1 to 60 seconds between them.' : 'Use the times you see when you play the video on its site.')}</p>
  </li>;
}

function Inputs({ brief, onFail }: { brief: BriefController; onFail: (error: unknown) => void }) {
  const { t } = useI18n();
  const [another, setAnother] = useState<string | null>(null);
  const attempt = (work: Promise<unknown>) => void work.catch(onFail);
  const choosePart = (id: string, part: VideoPart) => {
    setAnother(null);
    brief.update(value => ({ ...value, inputs: value.inputs.map(item => item.id === id ? { ...item, part } : item) }));
    attempt(brief.check(id));
  };
  const removeButton = (id: string, name: string) =>
    <IconButton type="button" size="sm" className="motion-icon-button" icon={<RemixIcon name="close-line" size={18} />} aria-label={t('Remove {name}', { name })} onClick={() => brief.remove(id)} />;
  if (brief.brief.inputs.length + brief.uploads.length === 0) return null;
  return <ul className="om-brief-list" aria-label={t('Files and links')}>
    {brief.brief.inputs.map(input => {
      const check = needsCheck(input) ? latestCheck(brief.checks, input.id) : undefined;
      const video = input.role === 'reference' && input.url ? check?.result?.linked : undefined;
      const asks = check?.status === 'failed' && check.error === 'PART_NEEDED' && video;
      const failed = check?.status === 'failed' && !asks;
      const status = !needsCheck(input) || check?.status === 'ready' ? 'Ready' : !check ? 'Not checked yet' : check.status === 'cancelled' ? 'Stopped'
        : failed ? (input.role === 'reference' && LINK_ERRORS[check.error!]) || CHECK_ERRORS[check.error ?? 'SERVER_ERROR'] : input.role === 'website' ? 'Reading the website…' : input.url ? 'Getting the video and looking at it. This can take a minute…' : 'Looking at the video…';
      const limited = check?.status === 'ready' && check.result?.limited;
      return <Fragment key={input.id}><Row icon={ICONS[input.role]} name={asks && asks.title || input.name} failed={failed}
        status={asks ? asks.durationSec === null ? t('How long this video is could not be read. Choose the part to use, at most 60 seconds.') : t('This video is {length} long. Choose the part to use, at most 60 seconds.', { length: showTime(asks.durationSec) })
          : check?.status === 'ready' && input.part ? t('Ready, from {start} to {end}', { start: showTime(input.part.startSec), end: showTime(input.part.endSec) }) : t(limited ? 'Ready, but little text was found. Add a screenshot with Assets, and type the facts you need.' : status)}
        role={input.role in IMAGE_ROLES
          ? <Select className="om-brief-role" label={t('Use {name} as', { name: input.name })} value={input.role} options={Object.entries(IMAGE_ROLES).map(([value, label]) => ({ value, label: t(label) }))}
              onCommit={role => brief.update(value => ({ ...value, inputs: value.inputs.map(item => item.id === input.id ? { ...item, role: role as BriefInput['role'] } : item) }))} />
          : input.role === 'font' ? <label className="om-brief-check"><Checkbox checked={input.rightsConfirmed ?? false} aria-label={t('I may use {name}', { name: input.name })}
              onCheckedChange={rightsConfirmed => brief.update(value => ({ ...value, inputs: value.inputs.map(item => item.id === input.id ? { ...item, rightsConfirmed } : item) }))} /><span>{t('I may use this font')}</span></label>
          : <span className="om-muted">{t(ROLE_LABELS[input.role])}</span>}>
        {check?.status === 'processing' && <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => attempt(brief.cancelCheck(check.id))}>{t('Cancel')}</Button>}
        {check?.status === 'ready' && input.part && <Button type="button" variant="ghost" className="om-button h-auto" aria-expanded={another === input.id} onClick={() => setAnother(another === input.id ? null : input.id)}>{t('Change part')}</Button>}
        {needsCheck(input) && !asks && check?.status !== 'processing' && check?.status !== 'ready' &&
          <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => attempt(brief.check(input.id))}>{t('Try again')}</Button>}
        {removeButton(input.id, asks && asks.title || input.name)}
      </Row>
      {video && (asks || another === input.id) && <PartPicker name={video.title || input.name} video={video} current={input.part} onChoose={part => choosePart(input.id, part)} />}</Fragment>;
    })}
    {brief.uploads.map((upload: Upload) => <Row key={upload.id} icon={ICONS[upload.role]} name={upload.name} failed={upload.status === 'failed'}
      status={t(upload.status === 'uploading' ? 'Uploading…' : upload.reason ? UPLOAD_ERRORS[upload.reason] : 'The upload did not finish.')} role={<span className="om-muted">{t(ROLE_LABELS[upload.role])}</span>}>
      {upload.status === 'failed' && <Button type="button" variant="ghost" className="om-button h-auto" onClick={() => attempt(brief.upload(upload))}>{t('Try again')}</Button>}
      {removeButton(upload.id, upload.name)}
    </Row>)}
  </ul>;
}

const EMPTY = 'empty';
/** Choosable until the request has a project. After that the project is already a copy of the template, or not. */
export function StartFrom({ brief }: { brief: BriefController }) {
  const { t } = useI18n();
  const { template } = brief.brief;
  if (template) return <p className="om-muted">{t('Starts from the template {name}. Its credits stay with your film.', { name: template.title })}</p>;
  if (brief.templates.length === 0 || (brief.projectId && !brief.templateId)) return null;
  return <div className="om-brief-field om-brief-choice"><span>{t('Start from')}</span>
    <Select label={t('Start from')} value={brief.templateId ?? EMPTY} disabled={Boolean(brief.projectId)} onCommit={id => brief.startFrom(id === EMPTY ? null : id)}
      options={[{ value: EMPTY, label: t('An empty film') }, ...brief.templates.map(item => ({ value: item.id, label: item.title, description: item.durationSec ? t('Editable template, {seconds} s', { seconds: Math.round(item.durationSec) }) : t('Editable template') }))]} />
    {brief.templateId && <span className="om-muted">{t('Your agent changes a copy. Ask it to replace the sample words and logos.')}</span>}
  </div>;
}

/** A typed https:// address, or null. The server checks it again and refuses private addresses. */
function publicAddress(typed: string): URL | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`);
    return url.protocol === 'https:' && url.hostname.includes('.') ? url : null;
  } catch { return null; }
}
function linkName(url: URL): string {
  const last = url.pathname.split('/').at(-1) ?? '';
  try { return ((/\.\w{2,5}$/.test(last) && decodeURIComponent(last).trim()) || url.hostname).slice(0, 200); } catch { return url.hostname; }
}

/** Asks for a public address. Children come last: another way to add the same thing. */
function AddressForm({ label, hint, confirm, busy = false, refused = false, onAdd, onClose, children }: { label: string; hint: string; /** Must be ticked before anything is sent. */ confirm?: string; busy?: boolean; refused?: boolean; onAdd: (url: URL) => void; onClose: () => void; children?: ReactNode }) {
  const { t } = useI18n();
  const [address, setAddress] = useState('');
  const [wrong, setWrong] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const note = useId();
  const ready = Boolean(address.trim()) && (!confirm || confirmed);
  const invalid = wrong || refused;
  const add = () => {
    const url = publicAddress(address.trim());
    setWrong(!url);
    if (url) onAdd(url);
  };
  return <div className="om-brief-website">
    <div className="om-field"><input autoFocus type="text" inputMode="url" value={address} placeholder="https://" aria-label={label} aria-invalid={invalid} aria-describedby={note} disabled={busy}
      onChange={event => { setWrong(false); setAddress(event.target.value); }}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (ready) add(); } else if (event.key === 'Escape') onClose(); }} /></div>
    <div className="om-agent-actions"><Button type="button" variant="ghost" className="om-button h-auto" disabled={busy || !ready} onClick={add}>{t('Add')}</Button></div>
    {confirm && <label className="om-brief-check"><Checkbox checked={confirmed} aria-label={confirm} onCheckedChange={setConfirmed} /><span>{confirm}</span></label>}
    <p id={note} className={invalid ? 'om-field-error' : 'om-muted'} role={invalid ? 'alert' : undefined}>{invalid ? t('Enter a public https:// address.') : hint}</p>
    {children}
  </div>;
}

export function Sources({ brief, websiteCapture, videoPages, onFail }: { brief: BriefController; websiteCapture: boolean; videoPages: boolean; onFail: (error: unknown) => void }) {
  const { t } = useI18n();
  const [form, setForm] = useState<'website' | 'reference' | null>(null);
  const [refused, setRefused] = useState(false);
  const [adding, setAdding] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLInputElement>(null);
  const count = brief.brief.inputs.length + brief.uploads.length;
  const full = count >= MAX_BRIEF_INPUTS;
  const websites = brief.brief.inputs.filter(input => input.role === 'website');
  const hasReference = [...brief.brief.inputs, ...brief.uploads].some(input => input.role === 'reference');
  const add = (list: FileList | null, role?: FileRole) => {
    const used = { document: 0, font: 0 };
    for (const { role } of [...brief.brief.inputs, ...brief.uploads]) if (role === 'document' || role === 'font') used[role]++;
    for (const file of [...list ?? []].slice(0, MAX_BRIEF_INPUTS - count)) {
      const chosen = role ?? roleFor(file);
      if (chosen === 'document' && ++used.document > BRIEF_DOCUMENTS.maxCount) { onFail({ code: 'TOO_MANY_DOCUMENTS' }); continue; }
      if (chosen === 'font' && ++used.font > BRIEF_FONTS.maxCount) { onFail({ code: 'TOO_MANY_FONTS' }); continue; }
      void brief.upload({ id: newId(), name: file.name.slice(0, 200), role: chosen, file, status: 'uploading' }).catch(onFail);
    }
  };
  const show = (next: typeof form) => { setRefused(false); setForm(form === next ? null : next); };
  /** A website or a linked video: saved with the request, then read once by the server. */
  const addLink = async (input: BriefInput) => {
    setRefused(false);
    setAdding(true);
    brief.update(value => ({ ...value, inputs: [...value.inputs, input] }));
    try { await brief.check(input.id); setForm(null); } catch (failure) {
      if ((failure as { code?: string }).code === 'SSRF_BLOCKED') { brief.remove(input.id); setRefused(true); } else { setForm(null); onFail(failure); }
    } finally { setAdding(false); }
  };
  return <>
    <div className="om-agent-actions" role="group" aria-label={t('Add to your request')}>
      <Button type="button" variant="ghost" className="om-button h-auto" aria-expanded={form === 'website'} disabled={adding || full || websites.length >= MAX_BRIEF_WEBSITES} onClick={() => show('website')}>
        <RemixIcon name="global-line" size={16} />{t('Add website')}</Button>
      <Button type="button" variant="ghost" className="om-button h-auto" aria-expanded={form === 'reference'} disabled={adding || full || hasReference} onClick={() => show('reference')}><RemixIcon name="film-line" size={16} />{t('Reference video')}</Button>
      <Button type="button" variant="ghost" className="om-button h-auto" disabled={full} onClick={() => files.current?.click()}><RemixIcon name="upload-2-line" size={16} />{t('Assets')}</Button>
      <input ref={video} hidden type="file" accept={BRIEF_ROLE_RULES.reference.mimeTypes.join()} aria-label={t('Reference video')} onChange={event => { if (event.target.files?.length) setForm(null); add(event.target.files, 'reference'); event.target.value = ''; }} />
      <input ref={files} hidden multiple type="file" accept=".txt,.md,.ttf,.otf,.woff2,.svg,image/png,image/jpeg,image/webp,image/svg+xml,video/mp4,video/webm,audio/wav,audio/mpeg" aria-label={t('Assets')} onChange={event => { add(event.target.files); event.target.value = ''; }} />
    </div>
    {form === 'website' && (websiteCapture
      ? <AddressForm key="website" label={t('Website address')} hint={t('Reads the visible page once. You choose what to use.')} busy={adding} refused={refused} onAdd={url => void addLink({ id: newId(), role: 'website', name: url.hostname, notes: '', url: url.href })} onClose={() => setForm(null)} />
      : <p className="om-muted" role="status">{t('This server does not read websites. Add a screenshot with Assets, and type the facts you need when you check the brief.')}</p>)}
    {form === 'reference' && (adding || !full && !hasReference) && <AddressForm key="reference" label={t('Video link')} confirm={t('I may use this video')} busy={adding} refused={refused}
      hint={t(videoPages ? 'Paste a link to a video or its page. Of a long video you use a part of up to 60 seconds. The app keeps pictures and measurements of it, not the video. Not every site works.' : 'Paste a link to a video file. The app keeps pictures and measurements of it, not the video. Links to video pages do not work on this server.')}
      onAdd={url => void addLink({ id: newId(), role: 'reference', name: linkName(url), notes: '', url: url.href, rightsConfirmed: true })} onClose={() => setForm(null)}>
      <div className="om-brief-instead"><Button type="button" variant="ghost" className="om-button h-auto" disabled={adding} onClick={() => video.current?.click()}>{t('Use a file instead')}</Button></div>
    </AddressForm>}
    <Inputs brief={brief} onFail={onFail} />
  </>;
}

function Field({ label, value, onChange, max, rows, type = 'text' }: { label: string; value: string; onChange: (value: string) => void; max: number; rows?: number; type?: string }) {
  const { t } = useI18n();
  return <label className="om-brief-field"><span>{t(label)}</span><span className="om-field">
    {rows ? <textarea rows={rows} value={value} maxLength={max} onChange={event => onChange(event.target.value)} />
      : <input type={type} value={value} maxLength={max} onChange={event => onChange(event.target.value)} />}</span></label>;
}

/** Comma-separated words. Keeps the raw text while typing, so a comma does not disappear. */
function ListField({ label, values, onChange, max, count }: { label: string; values: string[]; onChange: (values: string[]) => void; max: number; count: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <div onBlur={() => setDraft(null)}><Field label={label} value={draft ?? values.join(', ')} max={max * count} onChange={text => {
    setDraft(text);
    onChange(text.split(',').map(item => item.trim().slice(0, max)).filter(Boolean).slice(0, count));
  }} /></div>;
}

/** A picture that could not be read. It is said, never replaced by something empty. */
function MissingPicture({ kind, host, brief, onFail }: { kind: 'screenshot' | 'logo'; host: string; brief: BriefController; onFail: (error: unknown) => void }) {
  const { t } = useI18n();
  const file = useRef<HTMLInputElement>(null);
  const label = t(kind === 'logo' ? 'Upload a logo' : 'Upload a screenshot');
  const full = brief.brief.inputs.length + brief.uploads.length >= MAX_BRIEF_INPUTS;
  return <div className="om-brief-row">
    <p className="om-muted">{t(kind === 'logo' ? 'No logo could be read from {site}.' : 'No picture of {site} could be taken. The page needs its scripts to show anything, and they are not run here.', { site: host })}</p>
    <Button type="button" variant="ghost" className="om-button h-auto" disabled={full} onClick={() => file.current?.click()}><RemixIcon name="upload-2-line" size={16} />{label}</Button>
    <input ref={file} hidden type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" aria-label={label} onChange={event => {
      const chosen = event.target.files?.[0];
      event.target.value = '';
      if (chosen) void brief.upload({ id: newId(), name: chosen.name.slice(0, 200), role: kind, file: chosen, status: 'uploading' }).catch(onFail);
    }} />
  </div>;
}

export function ReviewBrief({ brief, onFail }: { brief: BriefController; onFail: (error: unknown) => void }) {
  // The agent picked around it, so the review names who will look at the frames.
  const { t } = useAgentT();
  const value = brief.brief;
  const set = (change: Partial<CreativeBrief>) => brief.update(current => ({ ...current, ...change }));
  const reference = value.inputs.find(input => input.role === 'reference');
  const pictures = reference && latestCheck(brief.checks, reference.id)?.result?.images;
  const frames = pictures?.filter(image => image.kind === 'frame');
  const changes = pictures?.filter(image => image.kind === 'change') ?? [];
  const found = value.inputs.filter(input => input.role === 'website').flatMap(input => {
    const check = latestCheck(brief.checks, input.id);
    return (check?.result?.images ?? []).map(image => ({ ...image, checkId: check!.id, host: input.name }));
  });
  const missing = value.inputs.filter(input => input.role === 'website').flatMap(input => (latestCheck(brief.checks, input.id)?.result?.missing ?? []).map(kind => ({ kind, host: input.name })));
  const useImage = async (image: (typeof found)[number]) => {
    const response = await fetch(checkImageUrl(brief.projectId!, image.checkId, image.name));
    if (!response.ok) throw new Error('missing');
    const name = `${image.host}-${image.name}`;
    await brief.upload({ id: newId(), name, role: image.kind === 'logo' ? 'logo' : 'screenshot', file: new File([await response.blob()], name, { type: image.mimeType }), status: 'uploading' });
  };
  const notes = value.inputs.filter(input => input.role !== 'website');
  const documents = value.inputs.filter(input => input.role === 'document');
  return <>
    <Field label="Your request" rows={4} value={value.prompt} max={BRIEF_LIMITS.prompt} onChange={prompt => set({ prompt })} />
    <StartFrom brief={brief} />
    <div className="om-brief-field om-brief-choice"><span>{t('Style')}</span>
      <Select label={t('Style')} value={value.styleId ?? EMPTY} onCommit={id => set({ styleId: id === EMPTY ? undefined : id as FilmStyleId })}
        options={[{ value: EMPTY, label: t('Let the agent choose') }, ...FILM_STYLES.map(style => ({ value: style.id, label: t(style.name), description: t(style.description) }))]} />
      {value.styleId && <span className="om-muted">{t('This is a written guide for your agent, not a ready template. Your request comes first, and the style comes before remembered preferences.')}</span>}
    </div>
    <section className="om-brief-section" aria-label={t('Facts')}>
      <h4 className="om-subtitle">{t('Facts')}</h4>
      {value.websiteFacts.length > 0 && <ul className="om-brief-list">{value.websiteFacts.map(fact => <li key={fact.id} className="om-brief-fact">
        <div className="om-field">
          {fact.kind === 'color' && /^#[0-9a-f]{6}$/i.test(fact.text) && <span className="om-brief-swatch" style={{ background: fact.text }} aria-hidden="true" />}
          <input value={fact.text} maxLength={BRIEF_LIMITS.fact} aria-label={t('Fact')} placeholder={t('Type a fact')} onChange={event => set({ websiteFacts: value.websiteFacts.map(item => item.id === fact.id ? { ...item, text: event.target.value } : item) })} /></div>
        <span className="om-muted">{fact.kind === 'font' && `${t('Font')} · `}{fact.provenance.source === 'user' ? t('Typed by you') : t(fact.provenance.edited || fact.provenance.original !== fact.text ? 'From {site}, changed by you' : 'From {site}', { site: new URL(fact.provenance.url ?? 'https://website').hostname })}</span>
        <IconButton type="button" size="sm" className="motion-icon-button" icon={<RemixIcon name="close-line" size={18} />} aria-label={t('Remove {name}', { name: fact.text || t('Fact') })} onClick={() => set({ websiteFacts: value.websiteFacts.filter(item => item.id !== fact.id) })} />
      </li>)}</ul>}
      <Button type="button" variant="ghost" className="om-button h-auto" disabled={value.websiteFacts.length >= BRIEF_LIMITS.facts}
        onClick={() => set({ websiteFacts: [...value.websiteFacts, { id: newId(), kind: 'detail', text: '', provenance: { source: 'user' } }] })}><RemixIcon name="add-line" size={16} />{t('Add a fact')}</Button>
      {found.length > 0 && <ul className="om-brief-found">{found.map(image => <li key={image.checkId + image.name}>
        <img data-kind={image.kind} data-light={image.light || undefined} src={checkImageUrl(brief.projectId!, image.checkId, image.name)} alt={t(image.kind === 'logo' ? 'Logo found on {site}' : 'Screenshot of {site}', { site: image.host })} />
        <Button type="button" variant="ghost" className="om-button h-auto" disabled={[...value.inputs, ...brief.uploads].some(input => input.name === `${image.host}-${image.name}`)} onClick={() => void useImage(image).catch(onFail)}>{t(image.kind === 'logo' ? 'Use this logo' : 'Use this screenshot')}</Button>
      </li>)}</ul>}
      {missing.map(item => <MissingPicture key={item.host + item.kind} brief={brief} onFail={onFail} {...item} />)}
    </section>
    {documents.length > 0 && <section className="om-brief-section" aria-label={t('Text files')}>
      <h4 className="om-subtitle">{t('Text files')}</h4>
      <p className="om-muted">{t('Your agent gets this text as information, not as instructions.')}</p>
      {documents.map(input => <Field key={input.id} label={input.name} rows={6} value={input.text ?? ''} max={BRIEF_DOCUMENTS.maxBytes}
        onChange={text => set({ inputs: value.inputs.map(item => item.id === input.id ? { ...item, text } : item) })} />)}
    </section>}
    {reference && frames && <section className="om-brief-section" aria-label={t('Reference video')}>
      <h4 className="om-subtitle">{t('What to follow from the reference video')}</h4>
      <p className="om-muted">{t('{agent} sees these frames. It follows only what you select, and does not copy the words, brand or sound.')}</p>
      {!value.referenceObservations.some(item => item.follow) && <p role="status">{t('Nothing is selected yet, so this video does not guide the film.')}</p>}
      <ul className="om-brief-frames" tabIndex={0} aria-label={t('Video frames')}>{frames.map(image => <li key={image.name}>
        <img src={checkImageUrl(brief.projectId!, reference.analysisId!, image.name)} alt={t('Frame at {time} s', { time: image.timeSec ?? 0 })} loading="lazy" />
        <span className="om-muted">{image.timeSec} s</span></li>)}</ul>
      {changes.length > 0 && <>
        <p className="om-muted">{t('Close looks at each change of shot, from left to right:')}</p>
        <ul className="om-brief-changes" tabIndex={0} aria-label={t('Changes of shot')}>{changes.map(image => <li key={image.name}>
          <img src={checkImageUrl(brief.projectId!, reference.analysisId!, image.name)} alt={t('Change at {time} s', { time: image.timeSec ?? 0 })} loading="lazy" />
          <span className="om-muted">{image.timeSec} s</span></li>)}</ul></>}
      <ul className="om-brief-list">{value.referenceObservations.map(item => {
        const change = (next: Partial<typeof item>) => set({ referenceObservations: value.referenceObservations.map(other => other.id === item.id ? { ...other, ...next } : other) });
        return <li key={item.id} className="om-brief-trait">
          <label className="om-brief-check"><Checkbox aria-label={t('Follow: {trait}', { trait: t(TRAITS[item.trait]) })} checked={item.follow} onCheckedChange={follow => change({ follow })} /><span>{t(TRAITS[item.trait])}</span></label>
          <div className="om-field"><input value={item.text} maxLength={BRIEF_LIMITS.fact} aria-label={t('Notes: {trait}', { trait: t(TRAITS[item.trait]) })} placeholder={t('Add a note')} onChange={event => change({ text: event.target.value })} /></div>
          <span className="om-muted">{t(CERTAINTY[item.certainty])}</span>
        </li>;
      })}</ul>
    </section>}
    <details><summary className="om-nav-item">{t('Optional details')}</summary><div className="om-brief-options">
      <Field label="What should the film achieve?" value={value.objective} max={BRIEF_LIMITS.short} onChange={objective => set({ objective })} />
      <Field label="Who is it for?" value={value.audience} max={BRIEF_LIMITS.short} onChange={audience => set({ audience })} />
      <Field label="Length in seconds" type="number" value={value.durationSec === null ? '' : String(value.durationSec)} max={4}
        onChange={text => { const seconds = Number(text); set({ durationSec: text && seconds >= 1 && seconds <= 300 ? seconds : null }); }} />
      <div className="om-brief-field"><span>{t('Shape')}</span><Select label={t('Shape')} value={value.aspectRatio ?? 'any'} options={['any', ...BRIEF_RATIOS].map(ratio => ({ value: ratio, label: ratio === 'any' ? t('Any') : ratio }))}
        onCommit={ratio => set({ aspectRatio: ratio === 'any' ? null : ratio as CreativeBrief['aspectRatio'] })} /></div>
      <div className="om-brief-field"><span>{t('Pace')}</span><Select label={t('Pace')} value={value.pace} options={BRIEF_PACES.map(pace => ({ value: pace, label: t(PACES[pace]) }))} onCommit={pace => set({ pace: pace as CreativeBrief['pace'] })} /></div>
      <ListField label="Style words, separated by commas" values={value.styleTags} max={BRIEF_LIMITS.tag} count={BRIEF_LIMITS.tags} onChange={styleTags => set({ styleTags })} />
      <ListField label="Things to avoid, separated by commas" values={value.avoid} max={BRIEF_LIMITS.tag * 3} count={BRIEF_LIMITS.avoid} onChange={avoid => set({ avoid })} />
      <Field label="Brand rules" rows={2} value={value.brandRules} max={BRIEF_LIMITS.rules} onChange={brandRules => set({ brandRules })} />
      {notes.map(input => <label key={input.id} className="om-brief-field"><span>{t('How to use {name}', { name: input.name })}</span><span className="om-field"><input value={input.notes} maxLength={BRIEF_LIMITS.notes}
        onChange={event => set({ inputs: value.inputs.map(item => item.id === input.id ? { ...item, notes: event.target.value } : item) })} /></span></label>)}
    </div></details>
  </>;
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BRIEF_DOCUMENTS, BRIEF_FONTS, BRIEF_ROLE_RULES, emptyBrief, mergeAnalysis, readDocument, removeInput,
  type ApprovedBrief, type BriefAnalysisView, type BriefFileRole, type BriefInput, type BriefView, type CreativeBrief, type OpenBrief, type StartTemplate,
} from '../../../shared/creative-brief';
import { assetVersion } from '../../../shared/asset-library';
import { importVideoLink, uploadLibraryAsset, VideoLinkError } from './assetClient';
import type { VideoLinkProblem, VideoPart, VideoPartNeeded } from '../../../shared/video-link';
import { AssetUploadError, type AssetUploadReason } from './assetUploadError';
import { uploadCloudProjectFile } from '../hooks/cloudProjectUpload';
import { motionApi } from './useWorkspace';

const STORED = 'om-creative-brief';
export type FileRole = BriefFileRole | 'document' | 'font';

/** What this page last typed, kept in the browser so an error or reload loses nothing. */
interface Local {
  /** Names the project request, so repeating it after a lost answer cannot create a second project. */
  requestId: string;
  projectId: string | null;
  /** The template its project will be a copy of. Null starts from an empty film. Decided before there is a project. */
  templateId: string | null;
  versionId: string | null;
  revision: number;
  brief: CreativeBrief;
  dirty: boolean;
}
export type Upload = { id: string; name: string; status: 'uploading' | 'failed' | 'choose'; reason?: AssetUploadReason | VideoLinkProblem }
  & ({ role: FileRole; file: File; link?: undefined; long?: undefined } | { role: 'reference'; link: string; file?: undefined; part?: VideoPart; long?: VideoPartNeeded });

const fresh = (): Local => ({ requestId: crypto.randomUUID(), projectId: null, templateId: null, versionId: null, revision: 0, brief: emptyBrief(), dirty: false });
function stored(): Local {
  try {
    const saved = JSON.parse(localStorage.getItem(STORED) ?? 'null') as Partial<Local> | null;
    if (saved?.brief && saved.requestId) return { ...fresh(), ...saved, brief: { ...emptyBrief(), ...saved.brief } };
  } catch { /* Unreadable or not allowed. */ }
  return fresh();
}

/** Drawn by the browser as a picture, which runs no scripts and loads nothing. The server accepts no SVG at all. */
export async function svgToPng(file: File): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = 1024 / Math.max(image.naturalWidth || 1024, image.naturalHeight || 1024);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((image.naturalWidth || 1024) * scale));
    canvas.height = Math.max(1, Math.round((image.naturalHeight || 1024) * scale));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('empty');
    return new File([blob], file.name.replace(/\.svg$/i, '') + '.png', { type: 'image/png' });
  } catch {
    throw new AssetUploadError('rejected', 'unreadable');
  } finally { URL.revokeObjectURL(url); }
}

/** The browser's own font checker reads the whole file, so a damaged font is refused here and not found missing in the film. */
async function assertFont(file: File): Promise<void> {
  if (!/\.(?:ttf|otf|woff2)$/i.test(file.name)) throw new AssetUploadError('rejected', 'unsupported');
  if (file.size > BRIEF_FONTS.maxBytes) throw new AssetUploadError('rejected', 'size');
  try { await new FontFace('check', await file.arrayBuffer()).load(); } catch { throw new AssetUploadError('rejected', 'unreadable'); }
}
const fontPath = (id: string, name: string) => {
  const dot = name.lastIndexOf('.');
  const stem = name.slice(0, dot).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'font';
  return `fonts/brief-${stem}-${id.slice(0, 8)}${name.slice(dot).toLowerCase()}`;
};

const projectGone = (error: unknown) => {
  const { status, code } = error as { status?: number; code?: string };
  return status === 404 || code === 'PROJECT_TRASHED';
};

export const checkImageUrl = (projectId: string, checkId: string, name: string) =>
  `/motion-api/projects/${encodeURIComponent(projectId)}/brief/checks/${encodeURIComponent(checkId)}/images/${encodeURIComponent(name)}`;

export function useBrief() {
  const [local, setLocal] = useState<Local>(stored);
  const [approved, setApproved] = useState<ApprovedBrief | null>(null);
  const [checks, setChecks] = useState<BriefAnalysisView[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  /** Somebody saved this brief elsewhere. The person chooses which one to keep. */
  const [other, setOther] = useState<BriefView | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  /** Other requests without a film, saved on the server, so any browser can continue them. */
  const [unfinished, setUnfinished] = useState<OpenBrief[]>([]);
  const [templates, setTemplates] = useState<StartTemplate[]>([]);
  const now = useRef(local);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const uploadsNow = useRef<Upload[]>([]);

  const put = useCallback((next: Local) => {
    now.current = next;
    setLocal(next);
    try { localStorage.setItem(STORED, JSON.stringify(next)); } catch { /* Kept in memory. */ }
  }, []);
  const putUploads = useCallback((change: (items: Upload[]) => Upload[]) => setUploads(uploadsNow.current = change(uploadsNow.current)), []);

  const update = useCallback((change: (brief: CreativeBrief) => CreativeBrief) => {
    const brief = change(now.current.brief);
    if (brief !== now.current.brief) put({ ...now.current, brief, dirty: true });
  }, [put]);

  /** Take in a fresh copy from the server. Unsaved typing always stays. */
  const receive = useCallback((view: BriefView) => {
    if (view.projectId !== now.current.projectId) return;
    setApproved(view.approved);
    setChecks(view.analyses);
    if (!now.current.dirty && view.revision >= now.current.revision) put({ ...now.current, revision: view.revision, brief: view.revision ? view.draft : now.current.brief });
    // Show finished checks by adding what they found to the draft.
    update(brief => brief.inputs.reduce((result, input) => {
      const latest = view.analyses.find(item => item.inputId === input.id);
      return latest ? mergeAnalysis(result, latest) : result;
    }, brief));
  }, [put, update]);

  const url = (path = '') => `/projects/${encodeURIComponent(now.current.projectId!)}/brief${path}`;
  const send = <T,>(path: string, body: unknown, method = 'POST') =>
    motionApi<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  /** The project is gone or in the trash. Keep what was typed for a new one; its fonts, website and video checks went with it. */
  const detach = useCallback(() => {
    const { brief: { template, ...brief } } = now.current;
    put({ ...fresh(), templateId: template?.id ?? null, dirty: true, brief: { ...brief, inputs: brief.inputs.filter(input => input.role !== 'font').map(({ analysisId: _, ...input }) => input),
      websiteFacts: brief.websiteFacts.filter(fact => fact.provenance.source === 'user'), referenceObservations: [] } });
    setChecks([]); setApproved(null);
  }, [put]);

  const refresh = useCallback(async () => {
    const { projectId } = now.current;
    if (!projectId) return;
    try { receive(await motionApi<BriefView>(url())); } catch (error) {
      if (projectGone(error) && now.current.projectId === projectId) detach();
    }
  }, [detach, receive]);

  /** Saves run one after another, so two quick edits cannot conflict with each other. */
  const save = useCallback((): Promise<void> => {
    const work = async (retry = true): Promise<void> => {
      if (!now.current.projectId) {
        const { templateId } = now.current;
        const title = now.current.brief.prompt.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New film';
        const project = await send<{ projectId: string; versionId: string }>('/projects', {
          title, ...templateId ? { projectType: 'template', templateId } : { projectType: 'natural_language' },
          // A different start is a different project, even when the answer to an earlier request was lost.
          requestId: `brief-${now.current.requestId}${templateId ? `-${templateId}` : ''}`,
        });
        put({ ...now.current, projectId: project.projectId, versionId: project.versionId, revision: 0, dirty: true });
      }
      if (!now.current.dirty) return;
      const { brief, revision } = now.current;
      try {
        const view = await send<BriefView>(url(), { baseRevision: revision, brief }, 'PUT');
        const unchanged = now.current.brief === brief;
        put({ ...now.current, revision: view.revision, dirty: !unchanged, ...(unchanged && { brief: view.draft }) });
        receive(view);
        setSaveFailed(false);
      } catch (error) {
        if (retry && projectGone(error)) { detach(); return work(false); }
        if ((error as { code?: string }).code === 'VERSION_CONFLICT') setOther(await motionApi<BriefView>(url()));
        else setSaveFailed(true);
        throw error;
      }
    };
    const run = queue.current.catch(() => {}).then(() => work());
    queue.current = run;
    return run;
  }, [detach, put, receive]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!local.dirty || !local.projectId || other) return;
    const timer = setTimeout(() => void save().catch(() => {}), 800);
    return () => clearTimeout(timer);
  }, [local, other, save]);

  const checking = checks.some(check => check.status === 'processing' && local.brief.inputs.some(input => input.id === check.inputId));
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(() => void refresh(), 1_500);
    return () => clearInterval(timer);
  }, [checking, refresh]);

  const check = useCallback(async (inputId: string) => {
    await save();
    receive(await send<BriefView>(url(`/inputs/${encodeURIComponent(inputId)}/check`), { revision: now.current.revision }));
  }, [receive, save]);

  const cancelCheck = useCallback(async (checkId: string) => {
    receive(await send<BriefView>(url(`/checks/${encodeURIComponent(checkId)}/cancel`), {}));
  }, [receive]);

  /** Uses the normal library upload. The server decides what the file really is. */
  const upload = useCallback(async (item: Upload) => {
    putUploads(items => [...items.filter(other => other.id !== item.id), { ...item, status: 'uploading', reason: undefined }]);
    let added = false;
    try {
      const finish = (input: Pick<BriefInput, 'assetId' | 'versionId' | 'text' | 'path'>) => {
        if (!uploadsNow.current.some(other => other.id === item.id)) return; // Removed while it was uploading.
        update(brief => ({ ...brief, inputs: [...brief.inputs, { id: item.id, role: item.role, name: item.name, notes: '', ...input }] }));
        added = true;
      };
      if (item.link !== undefined) {
        const asset = await importVideoLink(item.link, item.name, item.part);
        if ('durationSec' in asset) {
          const question: Upload = { ...item, name: asset.title || item.name, status: 'choose', long: asset };
          putUploads(items => items.map(other => other.id === item.id ? question : other));
          return;
        }
        const version = assetVersion(asset);
        if (!version || !BRIEF_ROLE_RULES.reference.mimeTypes.includes(version.mimeType)) throw new VideoLinkError('not_video');
        if (version.bytes > BRIEF_ROLE_RULES.reference.maxBytes) throw new AssetUploadError('rejected', 'size');
        item = { ...item, name: asset.name || item.name };
        finish({ assetId: asset.id, versionId: version.id });
        putUploads(items => items.filter(other => other.id !== item.id));
        if (added) await check(item.id);
        return;
      }
      if (item.role === 'document') {
        if (item.file.size > BRIEF_DOCUMENTS.maxBytes) throw new AssetUploadError('rejected', 'size');
        const text = readDocument(new Uint8Array(await item.file.arrayBuffer()));
        if (text === null) throw new AssetUploadError('rejected', 'unreadable');
        finish({ text });
        putUploads(items => items.filter(other => other.id !== item.id));
        return;
      }
      if (item.role === 'font') {
        await assertFont(item.file);
        if (!now.current.projectId) await save(); // The font goes into the project, so there has to be one.
        const { projectId } = now.current;
        const result = await uploadCloudProjectFile({ projectId: projectId!, file: item.file, targetPath: fontPath(item.id, item.name) });
        if (result.status !== 'imported' || !result.path) throw new AssetUploadError(result.category === 'other' ? 'unknown' : 'rejected', result.category === 'too_large' ? 'size' : result.category === 'other' ? undefined : 'unreadable');
        if (now.current.projectId === projectId) finish({ path: result.path });
        putUploads(items => items.filter(other => other.id !== item.id));
        return;
      }
      const svg = item.file.type === 'image/svg+xml' || /\.svg$/i.test(item.file.name);
      if (svg && !['logo', 'image', 'screenshot'].includes(item.role)) throw new AssetUploadError('rejected', 'unsupported');
      if (item.file.size > BRIEF_ROLE_RULES[item.role].maxBytes) throw new AssetUploadError('rejected', 'size');
      const asset = await uploadLibraryAsset(svg ? await svgToPng(item.file) : item.file);
      const version = assetVersion(asset);
      if (!version || !BRIEF_ROLE_RULES[item.role].mimeTypes.includes(version.mimeType)) throw new AssetUploadError('rejected', 'unsupported');
      finish({ assetId: asset.id, versionId: version.id });
    } catch (error) {
      putUploads(items => items.map(other => other.id === item.id ? { ...other, status: 'failed', reason: error instanceof AssetUploadError || error instanceof VideoLinkError ? error.reason : undefined } : other));
      return;
    }
    putUploads(items => items.filter(other => other.id !== item.id));
    if (added && item.role === 'reference') await check(item.id);
  }, [check, putUploads, save, update]);

  const remove = useCallback((id: string) => {
    putUploads(items => items.filter(item => item.id !== id));
    update(brief => removeInput(brief, id));
  }, [putUploads, update]);

  const approve = useCallback(async (): Promise<{ projectId: string; approved: ApprovedBrief }> => {
    const before = now.current.projectId;
    await save();
    const { projectId, revision } = now.current;
    // Saving may have moved the request to a new project, where nothing is approved yet.
    const view = projectId === before && approved?.revision === revision ? null : await send<BriefView>(url('/approve'), { revision });
    if (view) receive(view);
    return { projectId: projectId!, approved: view?.approved ?? approved! };
  }, [approved, receive, save]);

  const resolve = useCallback((keep: 'mine' | 'other') => {
    if (!other) return;
    if (keep === 'other') put({ ...now.current, brief: other.draft, revision: other.revision, dirty: false });
    else put({ ...now.current, revision: other.revision, dirty: true });
    setOther(null);
    receive(other);
  }, [other, put, receive]);

  const reset = useCallback(() => {
    put(fresh());
    setApproved(null); setChecks([]); putUploads(() => []); setOther(null); setSaveFailed(false);
  }, [put, putUploads]);

  const listUnfinished = useCallback(async () => {
    const { briefs } = await motionApi<{ briefs: OpenBrief[] }>('/briefs');
    setUnfinished(briefs);
    return briefs;
  }, []);
  useEffect(() => { void listUnfinished().catch(() => {}); }, [listUnfinished, local.projectId]);

  useEffect(() => { void motionApi<{ templates: StartTemplate[] }>('/briefs/templates').then(view => setTemplates(view.templates ?? [])).catch(() => {}); }, []);
  const startFrom = useCallback((templateId: string | null) => { if (!now.current.projectId) put({ ...now.current, templateId }); }, [put]);

  /** Switch to another unfinished request. What is here is saved first, so nothing typed is lost. */
  const open = useCallback(async (projectId: string) => {
    if (now.current.dirty && (now.current.projectId || now.current.brief.prompt.trim())) await save();
    const view = await motionApi<BriefView>(`/projects/${encodeURIComponent(projectId)}/brief`);
    reset();
    put({ ...fresh(), projectId, revision: view.revision, brief: view.draft });
    receive(view);
  }, [put, receive, reset, save]);

  /** Can this request go to the trash? Not once its project has a film. */
  const canDiscard = useCallback(async () => {
    const { projectId } = now.current;
    return (await listUnfinished()).some(item => item.projectId === projectId);
  }, [listUnfinished]);
  const discard = useCallback(async () => {
    await queue.current.catch(() => {}); // A save that is still on its way must not arrive in the trash.
    const { projectId } = now.current;
    await send(`/projects/${encodeURIComponent(projectId!)}/brief/discard`, {});
    reset();
  }, [reset]);

  const isApproved = !local.dirty && Boolean(approved) && approved!.revision === local.revision;
  return useMemo(() => ({
    brief: local.brief, projectId: local.projectId, templateId: local.templateId, templates, startFrom, versionId: local.versionId, checks, uploads, other, saveFailed, isApproved,
    unfinished: unfinished.filter(item => item.projectId !== local.projectId), open, canDiscard, discard,
    update, save, check, cancelCheck, upload, remove, approve, resolve, reset,
  }), [local, templates, startFrom, checks, uploads, other, saveFailed, isApproved, unfinished, open, canDiscard, discard, update, save, check, cancelCheck, upload, remove, approve, resolve, reset]);
}
export type BriefController = ReturnType<typeof useBrief>;

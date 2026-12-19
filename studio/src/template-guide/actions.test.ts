// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const trackMotion = vi.hoisted(() => vi.fn(async () => 'queued'));
vi.mock('../motion/tracking', () => ({ trackMotion }));
import { classifyGuideOpenError, guideDraftKey, handleGuideAction, validGuideRpc } from './actions';
import { validProperties } from '../../../tracking/core.ts';
import { studioEvents } from '../../../tracking/events.ts';
import * as templateTracking from '../motion/templateLibraryTracking';
const lovable = 'motion-be2a4af0-0183-4979-ab05-2a68413c0890';
const stripe = 'motion-80dceb1d-5219-4e1f-9394-6baacf5d0166';
const draft = { title: 'My product', accent: '#7050da' };
beforeEach(() => { localStorage.clear(); trackMotion.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const api = () => vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
  const { name } = JSON.parse(init.body as string);
  if (_url !== '/motion-api/phase1/call') return new Response(JSON.stringify({ error: 'Wrong service route' }), { status: 503 });
  return new Response(JSON.stringify(name === 'openmotion_get_template' ? { title: 'Lovable', hasHtmlProject: false } : name === 'openmotion_create_project'
    ? { projectId: '11111111-1111-4111-8111-111111111111', previewUrl: location.origin + '/?project=11111111-1111-4111-8111-111111111111' } : {}));
}));

it('keeps draft storage separate for every exact template and rejects corrupt values', async () => {
  await handleGuideAction(lovable, 'save', draft, 'en');
  expect(await handleGuideAction(lovable, 'load', undefined, 'en')).toEqual(draft);
  expect(await handleGuideAction(stripe, 'load', undefined, 'en')).toBeNull();
  localStorage.setItem(guideDraftKey(stripe), JSON.stringify({ ...draft, path: '/private' }));
  expect(await handleGuideAction(stripe, 'load', undefined, 'en')).toBeNull();
});
it('copies the selected template and current values without creating or sending a project', async () => {
  api(); const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  expect(await handleGuideAction(lovable, 'copy', draft, 'en')).toEqual({ copied: true });
  const text = write.mock.calls[0][0]; expect(text).toContain(lovable); expect(text).toContain('My product'); expect(text).not.toContain(stripe);
  expect(fetch).toHaveBeenCalledTimes(1);
  write.mockRejectedValue(new Error('Clipboard denied'));
  expect(await handleGuideAction(lovable, 'copy', draft, 'en')).toEqual({ copied: false, text });
});
it('reuses one creation request for the same draft and opens the returned project', async () => {
  api();
  await handleGuideAction(lovable, 'open', draft, 'en'); await handleGuideAction(lovable, 'open', draft, 'en');
  const calls = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(init!.body as string));
  const creates = calls.filter(call => call.name === 'openmotion_create_project');
  expect(creates[0].arguments.requestId).toBe(creates[1].arguments.requestId);
  expect(creates[0].arguments).toEqual(expect.objectContaining({ templateId: lovable, guideDraft: draft }));
  expect(calls.filter(call => call.name === 'openmotion_open_preview').map(call => call.arguments.projectId)).toEqual(['11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111']);
});
it('replays the complete creation payload after language changes and module reloads', async () => {
  api(); const id = 'motion-language-retry';
  await handleGuideAction(id, 'open', draft, 'en');
  vi.resetModules();
  const reloaded = await import('./actions');
  await reloaded.handleGuideAction(id, 'open', draft, 'fr');
  const creates = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(init!.body as string)).filter(call => call.name === 'openmotion_create_project');
  expect(creates[1].arguments).toEqual(creates[0].arguments);
  expect(creates[1].arguments.namingLanguage).toBe('en');
});
it('allows a fresh attempt only after a confirmed unapplied failure, preserving uncertain retries', async () => {
  for (const applied of [false, 'unknown']) {
    const id = 'motion-failure-' + applied;
    const creates: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const call = JSON.parse(init.body as string);
      if (call.name === 'openmotion_get_template') return new Response(JSON.stringify({ title: 'Guide' }));
      if (call.name === 'openmotion_create_project') {
        creates.push(call.arguments);
        if (creates.length === 1) return new Response(JSON.stringify({ error: 'Temporary source failure', applied }), { status: 400 });
        return new Response(JSON.stringify({ projectId: '11111111-1111-4111-8111-111111111111', previewUrl: location.origin + '/?project=11111111-1111-4111-8111-111111111111' }));
      }
      return new Response('{}');
    }));
    await expect(handleGuideAction(id, 'open', draft, 'en')).rejects.toThrow('Temporary source failure');
    vi.resetModules(); const reloaded = await import('./actions');
    await reloaded.handleGuideAction(id, 'open', draft, 'fr');
    if (applied === false) expect(creates[1].requestId).not.toBe(creates[0].requestId);
    else expect(creates[1]).toEqual(creates[0]);
  }
});
it('accepts only bounded requests tied to a concrete template', () => {
  const rpc = { type: 'openmotion:guide-action', templateId: lovable, viewId: crypto.randomUUID(), requestId: 'copy-1', action: 'copy', locale: 'en', value: draft };
  expect(validGuideRpc(rpc)).toBe(true); expect(validGuideRpc({ ...rpc, action: 'fetch_private_file' })).toBe(false);
  expect(validGuideRpc({ ...rpc, templateId: '../private' })).toBe(false);
});

it('downloads only the current template document through the unsandboxed host', async () => {
  const bytes = '# Exact document\n';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes)));
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:guide-document');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.useFakeTimers();
  try {
    expect(await handleGuideAction(lovable, 'download', undefined, 'en')).toBe(true);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`/api/template-source/${lovable}/motion.md`);
    expect(click).toHaveBeenCalledOnce();
    expect(click.mock.instances[0].download).toBe('motion.md');
    await vi.runAllTimersAsync();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:guide-document');
  } finally { vi.useRealTimers(); }
});
it('opens only the catalog-owned original source and constructs a pinned library route', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sourceUrl: 'https://x.com/Lovable/status/2056389414381879461' }))));
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  await handleGuideAction(lovable, 'source', undefined, 'en');
  expect(open).toHaveBeenCalledExactlyOnceWith('https://x.com/Lovable/status/2056389414381879461', '_blank', 'noopener,noreferrer');
  expect(await handleGuideAction(lovable, 'library', undefined, 'en')).toEqual({ url: `${location.origin}/?templates=1&template=${lovable}` });
});

it('still returns the created project URL when openmotion_open_preview fails, and tags create failures for guide telemetry', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { name } = JSON.parse(init.body as string);
    if (name === 'openmotion_get_template') return new Response(JSON.stringify({ title: 'Lovable', hasHtmlProject: true }));
    if (name === 'openmotion_create_project') {
      return new Response(JSON.stringify({ projectId: '11111111-1111-4111-8111-111111111111', previewUrl: location.origin + '/?project=11111111-1111-4111-8111-111111111111' }));
    }
    return new Response(JSON.stringify({ error: 'Preview port busy' }), { status: 500 });
  }));
  const opened = await handleGuideAction(lovable, 'open', draft, 'en');
  expect(opened).toEqual({
    url: `${location.origin}/?project=11111111-1111-4111-8111-111111111111`,
    projectId: '11111111-1111-4111-8111-111111111111',
  });

  // Exercise the real create failure path in handleGuideAction and verify the tagged code is registry-valid.
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { name } = JSON.parse(init.body as string);
    if (name === 'openmotion_get_template') return new Response(JSON.stringify({ title: 'Stripe', hasHtmlProject: true }));
    return new Response(JSON.stringify({ error: 'Storage unavailable', applied: false }), { status: 500 });
  }));
  let createError: unknown;
  try {
    await handleGuideAction(stripe, 'open', draft, 'en');
  } catch (error) {
    createError = error;
  }
  const errorCode = classifyGuideOpenError(createError);
  expect(errorCode).toBe('create_failed');
  expect(classifyGuideOpenError(new Error('GUIDE_NOT_EDITABLE'))).toBe('not_editable');
  expect(classifyGuideOpenError(new Error('INVALID_PREVIEW_URL'))).toBe('invalid_preview');
  expect(validProperties(studioEvents, 'template_guide_interaction', {
    page_name: 'studio',
    template_id: stripe,
    view_id: crypto.randomUUID(),
    action: 'open_editor',
    outcome: 'failure',
    error_code: errorCode,
  })).toBe(true);
});

it('emits registry-valid template_project_result payloads from reportProjectResult with list and series context', async () => {
  const detailView: templateTracking.DetailView = {
    id: crypto.randomUUID(),
    placement: 'catalog',
    context: {
      libraryViewId: crypto.randomUUID(),
      discoveryId: crypto.randomUUID(),
      resultSetId: crypto.randomUUID(),
      searchId: crypto.randomUUID(),
      sort: 'recommended',
      filterCount: 1,
    },
    series: {
      series_id: 'series-0123456789abcdef',
      series_list_id: crypto.randomUUID(),
      series_view_id: crypto.randomUUID(),
      series_placement: 'top100',
      series_surface: 'template_detail',
      series_position: 2,
      series_rank: 3,
      series_work_count: 5,
      ranking_policy: 'catalog-v1',
      sort: 'recommended',
      applied_filter_count: 1,
    },
  };
  templateTracking.reportProjectResult(
    { id: lovable, hasHtmlProject: true } as Parameters<typeof templateTracking.reportProjectResult>[0],
    crypto.randomUUID(),
    crypto.randomUUID(),
    'create',
    'success',
    detailView,
    '11111111-1111-4111-8111-111111111111',
  );
  await vi.waitFor(() => expect(trackMotion).toHaveBeenCalledOnce());
  const [eventName, payload] = trackMotion.mock.calls[0] as unknown as [string, Record<string, unknown>];
  expect(eventName).toBe('template_project_result');
  expect(payload).toMatchObject({
    template_id: lovable,
    detail_view_id: detailView.id,
    library_view_id: detailView.context!.libraryViewId,
    series_id: 'series-0123456789abcdef',
    sort: 'recommended',
    applied_filter_count: 1,
  });
  expect(validProperties(studioEvents, 'template_project_result', payload)).toBe(true);
});

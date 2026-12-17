// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentBridgeStatus, AgentRunEvent, AgentRunEventBody, AgentRunView } from '../../../shared/agent-runs';
import { I18nProvider } from '../i18n/I18n';
import { AgentCreatePanel } from './AgentCreatePanel';
import type { MemoryView } from '../../../shared/memory';
import { emptyBrief, type BriefAnalysisView, type BriefView, type CreativeBrief } from '../../../shared/creative-brief';
import { uploadCloudProjectFile } from '../hooks/cloudProjectUpload';
import { applyRunEvent, startProgress } from './agentRuns';

vi.mock('../hooks/cloudProjectUpload', () => ({ uploadCloudProjectFile: vi.fn(async ({ targetPath }: { targetPath: string }) => ({ status: 'imported', path: targetPath })) }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run: AgentRunView = { id: 'run-1', projectId: 'project-1', briefRevision: 1, prompt: 'A calm film', change: null, route: 'original', guides: [], recalled: [], baseVersionId: 'v1', check: null, state: 'queued', memory: 'pending',
  error: null, rollback: null, resultVersionId: null, unsaved: null, createdAt: '2026-12-16T00:00:00Z', finishedAt: null };
const ready: AgentBridgeStatus = { enabled: true, problem: null, version: '1.0.0', memoryAvailable: false, websiteCapture: true, videoPages: true };

class FakeEventSource {
  static last: FakeEventSource;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private listener: ((event: { data: string }) => void) | null = null;
  readonly url: string;
  constructor(url: string) { this.url = url; FakeEventSource.last = this; }
  addEventListener(_type: string, listener: (event: { data: string }) => void) { this.listener = listener; }
  close() { this.closed = true; }
  emit(event: AgentRunEvent) { this.listener!({ data: JSON.stringify(event) }); }
}

let root: Root, host: HTMLDivElement, seq: number;
let status: AgentBridgeStatus, recent: AgentRunView[], version: string, latest: AgentRunView;
/** A small stand-in for the memory API. */
let memory: MemoryView;
let requests: { url: string; method: string; body: Record<string, unknown> | null }[];
let unfinished: { projectId: string; title: string; updatedAt: string }[];
let failNext: { status: number; code: string; details?: unknown; on?: string } | null;
let memoryDown = false;
/** What the server found at the link. */
let videoFile = { mimeType: 'video/mp4', bytes: 1_000 };
/** A small stand-in for the brief API: same revision rules, no checks of its own. */
let server: { revision: number; draft: CreativeBrief; approved: BriefView['approved']; analyses: BriefAnalysisView[] };
const view = (): BriefView => ({ projectId: 'project-2', ...server });

const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label);
const settle = async () => { for (let turn = 0; turn < 60; turn++) await Promise.resolve(); };
const click = (label: string) => act(async () => { button(label)!.click(); await settle(); });
const emit = (...bodies: AgentRunEventBody[]) => act(async () => {
  for (const body of bodies) FakeEventSource.last.emit({ ...body, seq: ++seq, at: '2026-12-16T00:00:00Z' });
});
const mount = () => act(async () => { root.render(<I18nProvider initialLocale="en"><AgentCreatePanel /></I18nProvider>); });
const type = (value: string, field: HTMLInputElement | HTMLTextAreaElement = host.querySelector('textarea')!) => act(async () => {
  Object.getOwnPropertyDescriptor(field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

const choose = async (label: string, option: string) => {
  const trigger = host.querySelector<HTMLElement>(`[role="combobox"][aria-label="${label}"]`)!;
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); trigger.click(); await settle(); });
  const item = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent?.includes(option))!;
  await act(async () => { item.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); item.click(); await settle(); });
};
const labelled = <T extends Element>(label: string) => host.querySelector<T>(`[aria-label="${label}"]`)!;
const create = async () => { await click('Review'); await click('Approve and create film'); };
const starts = () => requests.filter(item => item.method === 'POST' && item.url.endsWith('/agent-runs'));
const website = (status: BriefAnalysisView['status'], inputId: string, extra: Partial<BriefAnalysisView> = {}): BriefAnalysisView => ({ id: 'check-1', inputId, kind: 'website', status, error: null, result: null, createdAt: '', ...extra,
  ...(status === 'ready' && { result: { contentHash: 'a', capturedAt: '2026-12-16T00:00:00Z', url: 'https://example.com/', observations: [], images: [], facts: [{ id: 'f1', kind: 'name', text: '<b>Example</b>' }, { id: 'f2', kind: 'detail', text: 'Wrong' }] } }) });

beforeEach(() => {
  localStorage.clear();
  server = { revision: 0, draft: emptyBrief(), approved: null, analyses: [] };
  seq = 0; status = ready; recent = []; requests = []; failNext = null; memoryDown = false; unfinished = []; version = 'v1'; latest = run; videoFile = { mimeType: 'video/mp4', bytes: 1_000 };
  memory = { available: true, enabled: false, agreedAt: null, preferences: [], decisions: [], removing: 0 };
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    requests.push({ url: input, method, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    const reply = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
    if (method !== 'GET' && failNext && input.includes(failNext.on ?? '')) { const { status: code, code: name, details } = failNext; failNext = null; return reply({ code: name, error: name, details }, code); }
    if (input.includes('/projects/project-2/brief')) {
      const sent = requests.at(-1)!.body as { baseRevision?: number; revision?: number; brief?: CreativeBrief } | null;
      if (method === 'PUT') {
        if (sent!.baseRevision !== server.revision) return reply({ code: 'VERSION_CONFLICT', error: 'x' }, 409);
        server = { ...server, revision: server.revision + 1, draft: sent!.brief! };
      } else if (input.endsWith('/approve')) {
        if (sent!.revision !== server.revision) return reply({ code: 'VERSION_CONFLICT', error: 'x' }, 409);
        server = { ...server, approved: { revision: server.revision, approvedAt: '2026-12-16T00:00:00Z', brief: server.draft } };
      } else if (input.endsWith('/check')) server = { ...server, analyses: [website('processing', server.draft.inputs[0].id)] };
      else if (input.endsWith('/cancel')) server = { ...server, analyses: server.analyses.map(item => ({ ...item, status: 'cancelled' as const })) };
      return reply(view());
    }
    if (input.includes('/motion-api/memory')) {
      if (memoryDown) return reply({ code: 'UNAVAILABLE', error: 'x' }, 503);
      const { body } = requests.at(-1)! as { body: { enabled?: boolean; projectId?: string; text?: string } | null };
      const [, kind, id] = input.slice('/motion-api/memory'.length).split('/');
      const film = { projectId: body?.projectId ?? 'project-2', title: 'Tidepool' };
      if (kind === 'settings') memory = { ...memory, enabled: body!.enabled!, agreedAt: memory.agreedAt ?? 'now' };
      else if (method === 'POST' && kind === 'preferences') memory = { ...memory, preferences: [...memory.preferences, { id: `p${memory.preferences.length + 1}`, text: body!.text!, status: 'learning', problem: null, film }] };
      else if (method === 'PUT') memory = { ...memory, preferences: memory.preferences.map(item => item.id === id ? { ...item, text: body!.text!, status: 'learning' } : item) };
      else if (method === 'DELETE' && kind === 'preferences') memory = { ...memory, preferences: memory.preferences.filter(item => id && item.id !== id), removing: 1 };
      else if (method === 'POST') memory = { ...memory, decisions: [...memory.decisions, { id: 'd1', text: body!.text!, film }] };
      else if (method === 'DELETE') memory = { ...memory, decisions: [] };
      return reply(memory);
    }
    if (input.endsWith('/assets/import-url')) return reply({ jobId: 'job-1', state: 'queued' }, 202);
    if (input.endsWith('/assets/asset-1')) return reply({ asset: { id: 'asset-1', name: 'x', modality: 'video', currentVersionId: 'version-1', versions: [{ id: 'version-1', ...videoFile }] } });
    if (input.endsWith('/agent-runs/handoff')) return reply({ text: `HANDOFF ${JSON.stringify(requests.at(-1)!.body)}`, route: 'original', memory: 'used', recalled: [{ preferenceId: 'p1', text: 'The user wants calm.' }] });
    if (input.endsWith('/briefs/templates')) return reply({ templates: [{ id: 'nyt-graph', title: 'NYT Graph', durationSec: 15, posterUrl: null }] });
    if (input.endsWith('/motion-api/briefs')) return reply({ briefs: unfinished });
    if (input.includes('/projects/project-9/brief')) return reply({ projectId: 'project-9', revision: 7, draft: emptyBrief('From another browser'), approved: null, analyses: [] });
    if (input.endsWith('/agent-runs/status')) return reply(status);
    if (input.endsWith('/agent-runs')) return method === 'POST' ? reply({ ...run, id: `run-${starts().length}`, change: requests.at(-1)!.body!.change ?? null }, 202) : reply({ runs: recent });
    if (input.endsWith('/unsaved')) { latest = { ...latest, state: requests.at(-1)!.body!.decision === 'save' ? 'validating' : 'failed', unsaved: null, error: null }; return reply(latest); }
    if (input.includes('/agent-runs/run-') && method === 'GET') return reply(latest);
    if (input.includes('/versions/v1/restore')) return reply({ ok: true });
    if (input.endsWith('/projects')) return reply({ projectId: 'project-2', versionId: 'v1' });
    if (input.includes('/projects/project-2')) return reply({ currentVersionId: version, revision: 'r' });
    return reply({ ok: true });
  }));
  host = document.createElement('div');
  host.dataset.motionStudio = '';
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('A film that is finished but not saved', () => {
  const left: AgentRunView = { ...run, state: 'unsaved', error: 'SAVE_TIMED_OUT', rollback: 'not_needed', unsaved: { kind: 'film', summary: 'Add the title', files: ['index.html'], fileCount: 1 } };
  const ask = (expiresAt = new Date(Date.now() + 1_800_000).toISOString()): AgentRunEventBody[] => [{ type: 'state', state: 'running' }, { type: 'state', state: 'awaiting_approval' },
    { type: 'approval_requested', approval: { id: 'ask-1', kind: 'save', summary: 'Add the title', files: ['index.html'], fileCount: 1, expiresAt } }];
  const runOut: AgentRunEventBody[] = [...ask(), { type: 'approval_resolved', approvalId: 'ask-1', outcome: 'timed_out' }, { type: 'state', state: 'running' }, { type: 'state', state: 'unsaved', error: 'SAVE_TIMED_OUT', rollback: 'not_needed' }];
  const heading = () => host.querySelector('.om-agent-state h3')!.textContent;

  it('shows the time that is left, and the question again after a reload', async () => {
    recent = [{ ...run, state: 'awaiting_approval' }];
    await mount();
    await emit(...ask());
    expect(host.textContent).toMatch(/Time left to answer: (30:00|29:5\d)/);
    expect(host.textContent).toContain('You can close this page: the question stays open.');
    await act(async () => root.unmount());
    root = createRoot(host); seq = 0;
    await mount();
    await emit(...ask());
    expect(button('Allow once')).toBeTruthy();
    expect(requests.some(item => item.url.includes('/approvals/'))).toBe(false);
  });

  it('comes back after a reload, is saved once, and ends as a normal film', async () => {
    recent = [left]; latest = left;
    await mount();
    await emit(...runOut);
    expect(heading()).toBe('Your film is ready but not saved');
    expect(host.textContent).toContain('The time to answer ran out.');
    expect(host.textContent).toContain('Add the title');
    expect(button('Cancel')).toBeUndefined();
    await act(async () => { button('Save this film')!.click(); button('Save this film')!.click(); await settle(); });
    expect(requests.filter(item => item.url.endsWith('/unsaved')).map(item => item.body)).toEqual([{ decision: 'save' }]);
    seq = 0;
    latest = { ...left, state: 'succeeded', resultVersionId: 'v2', unsaved: null, error: null };
    await emit(...runOut, { type: 'state', state: 'validating' });
    expect(heading()).toBe('Saving and checking your film');
    expect(button('Cancel')).toBeUndefined();
    await emit({ type: 'state', state: 'succeeded' });
    expect(heading()).toBe('Your film is ready');
    expect(host.textContent).not.toContain('The time to answer ran out');
  });

  it('is discarded only on request, and says that this was the person\'s choice', async () => {
    recent = [left]; latest = left;
    await mount();
    await emit(...runOut);
    await click('Discard');
    seq = 0;
    await emit(...runOut, { type: 'state', state: 'failed', error: 'SAVE_DENIED' });
    expect(heading()).toBe('The film was not saved');
    expect(host.textContent).toContain('You chose not to save it, so nothing was saved.');
  });

  it('can wait: another film can be made first, and it stays in sight', async () => {
    recent = [left]; latest = left;
    await mount();
    await emit(...runOut);
    await click('Decide later');
    expect(host.textContent).toContain('Finished films that are not saved');
    expect(button('Review')).toBeTruthy();
    await click('Decide');
    seq = 0;
    await emit(...runOut);
    expect(heading()).toBe('Your film is ready but not saved');
  });

  it('says why it cannot replace a film that was changed meanwhile', async () => {
    recent = [left]; latest = left;
    await mount();
    await emit(...runOut);
    failNext = { status: 409, code: 'VERSION_CONFLICT', on: '/unsaved' };
    await click('Save this film');
    expect(document.body.textContent).toContain('so nothing was replaced. You can discard this version.');
    expect((button('Discard') as HTMLButtonElement).disabled).toBe(false);
  });

  it('uses other words for a no, for time that ran out and for a lost connection', async () => {
    const seen = new Set<string>();
    for (const error of ['SAVE_DENIED', 'SAVE_TIMED_OUT', 'CONNECTION_LOST'] as const) {
      recent = [{ ...run, state: 'running' }]; seq = 0;
      await mount();
      await emit({ type: 'state', state: 'running' }, { type: 'state', state: 'failed', error });
      seen.add(host.querySelector('.om-agent-state p')!.textContent!);
      await act(async () => root.unmount());
      root = createRoot(host);
    }
    expect(seen.size).toBe(3);
  });
});

describe('AgentCreatePanel', () => {
  it('stays hidden when the local connection is off', async () => {
    status = { ...ready, enabled: false };
    await mount();
    expect(host.textContent).toBe('');
  });

  it('explains what to fix and checks again', async () => {
    status = { ...ready, problem: 'SIGN_IN_REQUIRED' };
    await mount();
    await type('A film');
    expect(host.textContent).toContain('Codex is not signed in');
    await click('Review');
    expect(button('Approve and create film')!.disabled).toBe(true);
    status = ready;
    await click('Check again');
    expect(button('Approve and create film')!.disabled).toBe(false);
  });

  it('starts only from the approved revision and shows steps only when they are reported', async () => {
    await mount();
    expect(button('Review')!.disabled).toBe(true);
    await type('A calm film');
    await click('Review');
    expect(server.approved).toBeNull();
    expect(starts()).toHaveLength(0);
    await click('Approve and create film');
    expect(server.approved!.brief.prompt).toBe('A calm film');
    const [{ body }] = starts();
    expect(Object.keys(body!).sort()).toEqual(['briefRevision', 'memory', 'projectId', 'requestId']);
    expect(body).toMatchObject({ projectId: 'project-2', briefRevision: 1, memory: false });
    expect(host.textContent).toContain('Waiting to start');
    expect(host.querySelector('.om-agent-steps')).toBeNull();
    expect(host.textContent).toContain('Planned as an original film from your request.');
    expect(host.textContent).not.toMatch(/\d+\s*%/);
    await emit({ type: 'state', state: 'running' }, { type: 'activity', activity: 'reading_project' });
    expect(host.querySelector('[aria-current="step"]')!.textContent).toContain('Looking at the project');
    expect(host.querySelectorAll('.om-agent-steps li')).toHaveLength(1);
  });

  it('copies a chosen template before anything else, and says so when it cannot', async () => {
    await mount();
    await type('A chart film');
    await choose('Start from', 'NYT Graph');
    expect(host.textContent).toContain('Your agent changes a copy.');
    failNext = { status: 409, code: 'TEMPLATE_MEDIA_UNAVAILABLE', on: '/projects' };
    await click('Review');
    expect(document.body.textContent).toContain('missing some of its media, so nothing was copied');
    failNext = { status: 409, code: 'TEMPLATE_NOT_COPYABLE', on: '/projects' };
    await click('Review');
    expect(document.body.textContent).toContain('a written guide, not an editable template');
    expect(host.querySelector('textarea')!.value).toBe('A chart film');
    await click('Review');
    const made = requests.filter(item => item.url.endsWith('/projects'));
    expect(made.at(-1)!.body).toMatchObject({ projectType: 'template', templateId: 'nyt-graph' });
    expect(new Set(made.map(item => item.body!.requestId)).size).toBe(1);
    server = { ...server, draft: { ...server.draft, template: { id: 'nyt-graph', title: 'NYT Graph' } } };
  });

  it('lets the agent choose the style unless the person does, and calls it a guide', async () => {
    await mount();
    await type('A film');
    await click('Review');
    expect(server.draft.styleId).toBeUndefined();
    await choose('Style', 'Quiet poster');
    expect(host.textContent).toContain('a written guide for your agent, not a ready template');
    await click('Approve and create film');
    expect(server.approved!.brief.styleId).toBe('openmotion-editorial-poster');
  });

  it('repeats the same request ID after an uncertain failure', async () => {
    await mount();
    await type('A film');
    await click('Review');
    failNext = { status: 502, code: 'STORAGE_ERROR', on: '/agent-runs' };
    await click('Approve and create film');
    expect(document.body.textContent).toContain('Could not start Codex');
    await click('Create film');
    const ids = starts().map(item => item.body!.requestId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(requests.filter(item => item.url.endsWith('/projects'))).toHaveLength(1);
  });

  it('asks before saving, sends one answer and opens the finished film', async () => {
    await mount();
    await type('A film');
    await create();
    await emit({ type: 'state', state: 'running' }, { type: 'state', state: 'awaiting_approval' }, { type: 'approval_requested',
      approval: { id: 'ask-1', kind: 'save', summary: '<img src=x onerror=alert(1)>', files: ['index.html'], fileCount: 3, expiresAt: '2026-12-16T00:02:00Z' } });
    expect(host.textContent).toContain('Allow Codex to save this change?');
    expect(host.textContent).toContain('index.html');
    expect(host.textContent).toContain('and 2 more');
    expect(host.querySelector('img')).toBeNull();
    await click('Allow once');
    expect(button('Allow once')!.disabled).toBe(true);
    expect(requests.at(-1)).toMatchObject({ url: '/motion-api/agent-runs/run-1/approvals/ask-1', body: { decision: 'allow' } });
    await emit({ type: 'approval_resolved', approvalId: 'ask-1', outcome: 'allowed' }, { type: 'state', state: 'running' },
      { type: 'message', text: 'I made it.' }, { type: 'state', state: 'validating' });
    expect(host.querySelector('a[data-primary]')).toBeNull();
    await emit({ type: 'state', state: 'succeeded' });
    expect(host.querySelector('a[data-primary]')!.getAttribute('href')).toContain('/editor/project-1');
    expect(FakeEventSource.last.closed).toBe(true);
  });

  it('cancels, and explains what happened to the project', async () => {
    await mount();
    await type('A film');
    await create();
    await emit({ type: 'state', state: 'running' });
    await click('Cancel');
    expect(requests.at(-1)!.url).toBe('/motion-api/agent-runs/run-1/cancel');
    expect(host.textContent).not.toContain('Cancelled');
    await emit({ type: 'cancel_requested' }, { type: 'state', state: 'cancelled', rollback: 'restored' });
    expect(host.textContent).toContain('Cancelled');
    expect(host.textContent).toContain('back to how it was before');
    expect(host.querySelector('a[data-primary]')).toBeNull();
    await click('Back to your request');
    expect(host.querySelector('textarea')!.value).toBe('A film');
    await click('Create film');
    expect(starts().map(item => item.body!.projectId)).toEqual(['project-2', 'project-2']);
    expect(requests.filter(item => item.url.endsWith('/projects'))).toHaveLength(1);
  });

  it('changes a finished film, also after a reload, and can go back', async () => {
    const film: AgentRunView = { ...run, projectId: 'project-2', state: 'succeeded', resultVersionId: 'v2' };
    server = { ...server, revision: 4, draft: emptyBrief('Edited later, not approved'), approved: { revision: 3, approvedAt: '', brief: emptyBrief('A film') } };
    recent = [film]; latest = film;
    await mount();
    expect(host.textContent).not.toContain('Your film is ready'); // Nobody had this run open.
    await act(async () => root.unmount());
    root = createRoot(host);
    localStorage.setItem('om-agent-run', 'run-1');
    await mount();
    expect(host.textContent).toContain('Your film is ready');
    expect(button('Go back to the version before')).toBeUndefined();
    await click('Change this film');
    expect(button('Change film')!.disabled).toBe(true);
    await type('  No bouncy text  ', labelled('What should change?'));
    failNext = { status: 502, code: 'STORAGE_ERROR', on: '/agent-runs' };
    await click('Change film');
    expect(labelled<HTMLTextAreaElement>('What should change?').value).toContain('No bouncy text');
    await click('Change film');
    expect(starts().map(item => item.body)).toEqual([1, 2].map(() => ({ requestId: starts()[0].body!.requestId, projectId: 'project-2', briefRevision: 3, memory: false, change: 'No bouncy text' })));

    version = 'v3';
    latest = { ...film, id: 'run-2', change: 'No bouncy text', baseVersionId: 'v1', resultVersionId: 'v3' };
    await emit({ type: 'state', state: 'running' }, { type: 'state', state: 'succeeded' });
    await act(settle);
    expect(host.textContent).toContain('Your changed film is ready');
    failNext = { status: 409, code: 'VERSION_CONFLICT', on: '/restore' };
    await click('Go back to the version before');
    expect(document.body.textContent).toContain('so nothing was replaced');
    await click('Go back to the version before');
    expect(requests.filter(item => item.url.endsWith('/projects/project-2/versions/v1/restore')).at(-1)!.body).toEqual({ expectedRevision: 'r', expectedVersionId: 'v3', requestId: 'agent-back-run-2' });
    expect(host.textContent).toContain('The film is back to the version before this change.');
    await click('Make another film');
    expect(localStorage.getItem('om-agent-run')).toBeNull();
  });

  const finishedChange = async () => {
    const changed: AgentRunView = { ...run, projectId: 'project-2', change: 'No bouncy text.\nHold the logo for 2 seconds.', state: 'succeeded', resultVersionId: 'v1' };
    localStorage.setItem('om-agent-run', 'run-1');
    recent = [latest = changed];
    await mount();
    await act(settle);
  };
  const writes = () => requests.filter(item => item.method !== 'GET' && item.url.includes('/memory'));
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')!;
  const inDialog = (label: string) => act(async () => {
    [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label)!.click(); await settle();
  });

  it('remembers only what the person confirms, after showing what is sent', async () => {
    await finishedChange();
    const field = () => labelled<HTMLTextAreaElement>('Sentence to remember');
    expect(field().value).toBe('No bouncy text. Hold the logo for 2 seconds.');
    await type('No bouncy text.', field());
    await click('For all future films');
    expect(host.textContent).toContain('Memory uses Geniffy, a hosted service');
    expect(writes()).toHaveLength(0);
    await click('Not now');
    expect(writes()).toHaveLength(0);
    await click('For all future films');
    await click('Agree and remember');
    expect(writes().map(item => [item.method, item.url.slice('/motion-api/memory'.length), item.body])).toEqual([
      ['PUT', '/settings', { enabled: true, agreed: true }], ['POST', '/preferences', { projectId: 'project-2', text: 'No bouncy text.' }]]);
    expect(host.textContent).toContain('Learning…');
    await click('Remember something from this change');
    await type('Keep it red', field());
    failNext = { status: 500, code: 'INTERNAL', on: '/decisions' };
    await click('Only for this film');
    expect(field().value).toBe('Keep it red');
    await click('Only for this film');
    expect(writes().at(-1)).toMatchObject({ method: 'POST', body: { projectId: 'project-2', text: 'Keep it red' } });
    expect(host.textContent).toContain('Only this film');
    await click('Remember something from this change');
    await click('Do not remember');
    expect(writes()).toHaveLength(4);
    // Memory is on now, so the next change may use it.
    await click('Change this film');
    await type('Bigger title', labelled('What should change?'));
    server = { ...server, approved: { revision: 1, approvedAt: '', brief: emptyBrief('x') } };
    await click('Use Claude Code instead');
    expect(host.querySelector('textarea')!.value).toContain('"change":"Bigger title","memory":true');
    await click('Back to your film');
    expect(host.textContent).toContain('Your changed film is ready');
  });

  it('lists everything remembered and lets the person correct, forget, turn off and forget all', async () => {
    const film = { projectId: 'project-2', title: 'Tidepool' };
    memory = { available: true, enabled: true, agreedAt: 'now', removing: 0, decisions: [{ id: 'd1', text: 'Keep it red', film }],
      preferences: [{ id: 'p1', text: 'No bouncy text.', status: 'learned', problem: null, film }, { id: 'p2', text: 'Calm', status: 'failed', problem: 'NOT_LEARNED', film: null }] };
    await mount();
    await click('What is remembered');
    expect(dialog().textContent).toContain('From Tidepool · Learned');
    expect(dialog().textContent).toContain('From a deleted film · Not saved');
    expect(dialog().textContent).toContain('did not learn this sentence');
    await inDialog('Correct No bouncy text.');
    await type('No bouncing at all.', dialog().querySelector('textarea')!);
    failNext = { status: 409, code: 'INVALID_ARGUMENT', details: { problem: 'DUPLICATE' }, on: '/memory' };
    await inDialog('Save');
    expect(document.body.textContent).toContain('This sentence is already saved.');
    await inDialog('Save');
    expect(writes().at(-1)).toMatchObject({ method: 'PUT', url: '/motion-api/memory/preferences/p1', body: { text: 'No bouncing at all.' } });
    await inDialog('Forget Calm');
    expect(dialog().textContent).not.toContain('Calm');
    expect(dialog().textContent).toContain('Still being deleted at Geniffy: 1');
    await inDialog('Use memory');
    expect(memory.enabled).toBe(false);
    expect([...dialog().querySelectorAll('button')].find(item => item.textContent === 'Correct')!.disabled).toBe(true);
    const before = writes().length;
    await inDialog('Forget everything…');
    expect(writes()).toHaveLength(before);
    await inDialog('Forget everything');
    expect(memory.preferences).toEqual([]);
    expect(dialog().textContent).toContain('Keep it red');
    await inDialog('Forget Keep it red');
    expect(dialog().textContent).not.toContain('Only for one film');
  });

  it('uses memory for a film only while it is on, and shows the exact text the run was given', async () => {
    await mount();
    await type('A film');
    await click('Review');
    expect(labelled('Use my saved preferences').getAttribute('aria-checked')).toBe('false');
    await act(async () => { labelled<HTMLButtonElement>('Use my saved preferences').click(); await settle(); });
    expect(dialog().textContent).toContain('Before you turn on memory');
    await inDialog('Turn on memory');
    await inDialog('Close');
    expect(labelled('Use my saved preferences').getAttribute('aria-checked')).toBe('true');
    await click('Approve and create film');
    expect(starts()[0].body!.memory).toBe(true);
    latest = { ...run, state: 'running', memory: 'used', recalled: [{ preferenceId: 'p1', text: '<img src=x> no bouncy text' }] };
    await emit({ type: 'state', state: 'running' }, { type: 'memory', status: 'used' });
    await act(settle);
    expect(host.querySelector('.om-memory-given li')!.textContent).toBe('<img src=x> no bouncy text');
    expect(host.querySelector('img')).toBeNull();
    latest = { ...latest, recalled: [] };
    await emit({ type: 'state', state: 'failed', error: 'TIMED_OUT' });
    await act(settle);
    expect(host.textContent).toContain('You have forgotten them since');
  });

  it('keeps a failed change ready to try again and never offers to undo newer work', async () => {
    const failed: AgentRunView = { ...run, projectId: 'project-2', change: 'Make it blue', state: 'failed', error: 'USAGE_LIMIT', rollback: 'restored' };
    localStorage.setItem('om-agent-run', 'run-1');
    recent = [failed]; latest = failed;
    await mount();
    expect(host.textContent).toContain('The film was not changed');
    expect(host.textContent).toContain('back to how it was before');
    await click('Change this film');
    expect(labelled<HTMLTextAreaElement>('What should change?').value).toBe('Make it blue');
    await act(async () => root.unmount());
    root = createRoot(host);
    recent = [latest = { ...failed, state: 'succeeded', error: null, rollback: null, resultVersionId: 'v2' }];
    version = 'v9';
    await mount();
    expect(host.textContent).toContain('Your changed film is ready');
    expect(button('Go back to the version before')).toBeUndefined();
  });

  it('returns to an active run after a reload and reports a lost connection', async () => {
    recent = [{ ...run, state: 'running' }];
    await mount();
    expect(FakeEventSource.last.url).toBe('/motion-api/agent-runs/run-1/events');
    await act(async () => { FakeEventSource.last.onerror!(); });
    expect(host.textContent).toContain('Connection lost');
    await emit({ type: 'memory', status: 'unavailable' });
    expect(host.textContent).not.toContain('Connection lost');
    expect(host.textContent).toContain('Memory did not respond');
    await emit({ type: 'memory', status: 'saved_copy' });
    expect(host.textContent).toContain('Geniffy did not answer, so all the sentences saved on this computer were used.');
  });

  it('gives Claude Code a request without offering progress or cancelling, then finds the saved version', async () => {
    vi.useFakeTimers();
    await mount();
    await type('A film');
    await click('Review');
    await click('Approve for Claude Code');
    expect(host.querySelector('textarea')!.value).toBe('HANDOFF {"projectId":"project-2","briefRevision":1,"memory":false}');
    expect(host.textContent).toContain('The user wants calm.');
    expect(starts()).toHaveLength(0);
    expect(host.querySelector('a[href="/mcp-setup"]')!.textContent).toBe('Connection help');
    expect(button('Cancel')).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
    expect(host.textContent).not.toContain('A new version was saved');
    version = 'v2';
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
    expect(host.textContent).toContain('A new version was saved');
    expect(host.querySelector('a[data-primary]')!.getAttribute('href')).toContain('/editor/project-2');
  });

  it('keeps what was typed after a failed save and a reload', async () => {
    await mount();
    await type('Typed once');
    failNext = { status: 500, code: 'INTERNAL' };
    await click('Review');
    expect(document.body.textContent).toContain('could not be saved');
    expect(host.querySelector('textarea')!.value).toBe('Typed once');
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount();
    expect(host.querySelector('textarea')!.value).toBe('Typed once');
    await click('Review');
    expect(server.draft.prompt).toBe('Typed once');
    const ids = requests.filter(item => item.url.endsWith('/projects')).map(item => item.body!.requestId);
    expect(new Set(ids).size).toBe(1);
  });

  it('reads a website, lets the person correct and remove facts, and sends those', async () => {
    vi.useFakeTimers();
    await mount();
    await type('A film');
    await click('Add website');
    await type('http://plain.example', labelled('Website address'));
    await click('Add');
    expect(host.textContent).toContain('Enter a public https:// address.');
    expect(labelled<HTMLInputElement>('Website address').value).toBe('http://plain.example');
    await type('example.com', labelled('Website address'));
    await click('Add');
    expect(host.textContent).toContain('Reading the website…');
    await click('Review');
    expect(button('Approve and create film')!.disabled).toBe(true);
    const found = website('ready', server.draft.inputs[0].id);
    server.analyses = [{ ...found, result: { ...found.result!, images: [{ name: 'website.png', kind: 'screenshot', width: 1440, height: 900, mimeType: 'image/png' }], missing: ['logo'] } }];
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(host.querySelector<HTMLImageElement>('.om-brief-found img')!.alt).toBe('Screenshot of example.com');
    expect(host.textContent).toContain('No logo could be read from example.com.');
    expect(host.querySelector<HTMLInputElement>('input[type="file"][aria-label="Upload a logo"]')!.accept).toContain('image/svg+xml');
    expect(host.querySelector('b')).toBeNull();
    const facts = () => [...host.querySelectorAll<HTMLInputElement>('[aria-label="Fact"]')];
    expect(facts().map(field => field.value)).toEqual(['<b>Example</b>', 'Wrong']);
    await type('Better', facts()[0]);
    expect(host.textContent).toContain('From example.com, changed by you');
    await act(async () => labelled<HTMLButtonElement>('Remove Wrong').click());
    expect(starts()).toHaveLength(0);
    await click('Approve and create film');
    expect(server.approved!.brief.websiteFacts.map(fact => fact.text)).toEqual(['Better']);
    expect(starts()[0].body!.briefRevision).toBe(server.revision);
  });

  it('does not approve a failed input until it is tried again or removed', async () => {
    vi.useFakeTimers();
    await mount();
    await type('A film');
    await click('Add website');
    await type('example.com', labelled('Website address'));
    await click('Add');
    server.analyses = [website('failed', server.draft.inputs[0].id, { error: 'UNREACHABLE' })];
    await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
    expect(host.textContent).toContain('This website could not be opened.');
    await click('Review');
    expect(button('Approve and create film')!.disabled).toBe(true);
    await click('Try again');
    expect(host.textContent).toContain('Reading the website…');
    await click('Cancel');
    expect(host.textContent).toContain('Stopped');
    await act(async () => labelled<HTMLButtonElement>('Remove example.com').click());
    expect(button('Approve and create film')!.disabled).toBe(false);
  });

  describe('a reference video from a link', () => {
    const progress = (body: object) => act(async () => { FakeEventSource.last.emit(body as AgentRunEvent); await settle(); });
    const paste = async (link: string) => {
      await mount();
      await type('A film');
      await click('Reference video');
      await type(link, labelled('Video link'));
      await click('Add');
      expect(imports()).toEqual([]); // Nothing is sent before the person says that they may use it.
      await act(async () => host.querySelector<HTMLInputElement>('.om-brief-website input[type="checkbox"]')!.click());
      await click('Add');
    };
    const imports = () => requests.filter(item => item.url.endsWith('/assets/import-url'));

    it('becomes a normal reference video and is looked at', async () => {
      await paste('cdn.example.com/films/My%20clip.mp4?x=1');
      expect(imports().map(item => item.body)).toMatchObject([{ url: 'https://cdn.example.com/films/My%20clip.mp4?x=1', name: 'My clip.mp4', expectedModality: 'video', video: { mayUse: true } }]);
      expect(host.textContent).toContain('Getting the video…');
      expect(labelled('Video link')).toBeNull();
      expect(button('Reference video')!.disabled).toBe(true);
      await progress({ state: 'running', result: null });
      expect(FakeEventSource.last.closed).toBe(false);
      await progress({ state: 'completed', result: { assetId: 'asset-1' } });
      expect(FakeEventSource.last.closed).toBe(true);
      expect(server.draft.inputs).toMatchObject([{ role: 'reference', name: 'x', assetId: 'asset-1', versionId: 'version-1' }]);
      expect(requests.some(item => item.url.endsWith('/check'))).toBe(true);
    });

    it.each([
      [{ code: 'SSRF_BLOCKED', error: 'private' }, 'Enter a public https:// address.'],
      [{ code: 'sign_in', error: 'x' }, 'This site shows the video only after a sign-in'],
      [{ code: 'private', error: 'x' }, 'This video is private or no longer there.'],
      [{ code: 'INVALID_ARGUMENT', error: 'File is not readable image, video, or audio media' }, 'No video was found behind this link.'],
      [{ code: 'INVALID_ARGUMENT', error: 'Uploaded media modality "image" does not match expected "video"' }, 'No video was found behind this link.'],
      [{ code: 'INVALID_ARGUMENT', error: 'Remote asset exceeds maximum size of 500000000 bytes' }, 'This file is too large.'],
      [{ code: 'INVALID_ARGUMENT', error: 'Public URL download failed with HTTP 404' }, 'This link could not be opened.'],
    ])('says why %o did not work, and can be tried again', async (end, message) => {
      await paste('https://example.com/watch');
      await progress({ state: 'failed', result: null, ...end });
      expect(host.textContent).toContain(message);
      expect(server.draft.inputs).toEqual([]);
      await click('Try again');
      expect(imports()).toHaveLength(2);
      expect(host.textContent).toContain('Getting the video…');
    });

    it('asks which part of a long video to use, and gets only that part', async () => {
      await paste('https://video.example.com/watch?v=1&t=30');
      expect(imports()[0].body).toMatchObject({ name: 'video.example.com' });
      await progress({ state: 'completed', result: { partNeeded: { title: 'A long film', durationSec: 635, startSec: 30 } } });
      expect(host.textContent).toContain('A long film');
      expect(host.textContent).toContain('This video is 10:35 long.');
      const [start, end] = [...host.querySelectorAll<HTMLInputElement>('.om-brief-part input')];
      expect([start.value, end.value]).toEqual(['0:30', '1:30']);
      await type('3:00', end);
      await click('Use this part');
      expect(host.textContent).toContain('Enter times such as 1:05');
      expect(imports()).toHaveLength(1);
      await type('2:15', start);
      await click('Use this part');
      expect(imports()[1].body).toMatchObject({ url: 'https://video.example.com/watch?v=1&t=30', video: { mayUse: true, part: { startSec: 135, endSec: 180 } } });
      await progress({ state: 'completed', result: { assetId: 'asset-1' } });
      expect(server.draft.inputs).toMatchObject([{ role: 'reference', assetId: 'asset-1' }]);
    });

    it('refuses a kind of video, or a size, that cannot be used here', async () => {
      videoFile = { mimeType: 'video/quicktime', bytes: 1_000 };
      await paste('https://example.com/clip.mov');
      await progress({ state: 'completed', result: { assetId: 'asset-1' } });
      expect(host.textContent).toContain('No video was found behind this link.');
      videoFile = { mimeType: 'video/mp4', bytes: 200_000_001 };
      await click('Try again');
      await progress({ state: 'completed', result: { assetId: 'asset-1' } });
      expect(host.textContent).toContain('This file is too large.');
    });

    it('adds nothing when it was removed meanwhile', async () => {
      await paste('https://example.com/clip.mp4');
      await act(async () => labelled<HTMLButtonElement>('Remove clip.mp4').click());
      await progress({ state: 'completed', result: { assetId: 'asset-1' } });
      expect(host.textContent).not.toContain('clip.mp4');
    });

    it('asks for a public address before anything is sent, and still offers a file', async () => {
      await paste('http://example.com/clip.mp4');
      expect(host.textContent).toContain('Enter a public https:// address.');
      expect(imports()).toEqual([]);
      expect(button('Choose a file')).toBeTruthy();
    });
  });

  it('continues a request from another browser without losing what is here', async () => {
    unfinished = [{ projectId: 'project-9', title: 'From another browser', updatedAt: '2026-12-16T00:00:00Z' }];
    await mount();
    expect(host.textContent).toContain('Unfinished requests (1)');
    await type('Typed here');
    failNext = { status: 500, code: 'INTERNAL' };
    await act(async () => { labelled<HTMLButtonElement>('Continue From another browser').click(); await settle(); });
    expect(host.querySelector('textarea')!.value).toBe('Typed here');
    await act(async () => { labelled<HTMLButtonElement>('Continue From another browser').click(); await settle(); });
    expect(server.draft.prompt).toBe('Typed here');
    expect(host.querySelector('textarea')!.value).toBe('From another browser');
    expect(JSON.parse(localStorage.getItem('om-creative-brief')!)).toMatchObject({ projectId: 'project-9', revision: 7, dirty: false });
    await click('Back');
    expect(host.textContent).not.toContain('Unfinished requests');
  });

  it('asks what to do with an unfinished request, but never offers to trash one with a film', async () => {
    const posts = (end: string) => requests.filter(item => item.method === 'POST' && item.url.endsWith(end));
    await mount();
    await type('First');
    await click('Review');
    unfinished = [{ projectId: 'project-2', title: 'First', updatedAt: '2026-12-16T00:00:00Z' }];
    await click('Start over');
    expect(host.textContent).toContain('What should happen to this request?');
    await click('Cancel');
    expect(host.querySelector('textarea')!.value).toBe('First');
    await click('Start over');
    await click('Move to trash');
    expect(posts('/projects/project-2/brief/discard')).toHaveLength(1);
    expect(host.querySelector('textarea')!.value).toBe('');

    server = { revision: 0, draft: emptyBrief(), approved: null, analyses: [] };
    await type('Second');
    await click('Review');
    unfinished = []; // This one has a film now.
    await click('Start over');
    expect(host.textContent).not.toContain('Move to trash');
    expect(posts('/discard')).toHaveLength(1);
    expect(host.querySelector('textarea')!.value).toBe('');
  });

  it('keeps the only project, and everything typed, when the trash refuses it', async () => {
    await mount();
    await type('Only one');
    await click('Review');
    unfinished = [{ projectId: 'project-2', title: 'Only one', updatedAt: '2026-12-16T00:00:00Z' }];
    await click('Start over');
    failNext = { status: 500, code: 'INTERNAL', on: '/discard' };
    await click('Move to trash');
    expect(host.querySelector('textarea')!.value).toBe('Only one');
    failNext = { status: 400, code: 'INVALID_ARGUMENT', details: { code: 'LAST_ACTIVE_PROJECT' }, on: '/discard' };
    await click('Move to trash');
    expect(document.body.textContent).toContain('This is your only project, so it was kept.');
    expect(host.textContent).toContain('Unfinished requests (1)');
  });

  it('saves what was typed as a new project when this one was trashed elsewhere', async () => {
    await mount();
    await type('Typed');
    await click('Review');
    server = { revision: 0, draft: emptyBrief(), approved: null, analyses: [] };
    await type('Typed more');
    failNext = { status: 400, code: 'PROJECT_TRASHED', on: '/brief' };
    await click('Approve and create film');
    expect(requests.filter(item => item.url.endsWith('/projects'))).toHaveLength(2);
    expect(server.approved!.brief.prompt).toBe('Typed more');
  });

  it('takes two text files, shows their words for review and refuses anything else', async () => {
    await mount();
    await type('A film');
    const pick = (...files: File[]) => act(async () => {
      const field = host.querySelector<HTMLInputElement>('input[type=file][aria-label="Assets"]')!;
      Object.defineProperty(field, 'files', { configurable: true, value: files });
      field.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    await pick(new File([new Uint8Array([0, 1, 2])], 'program.txt'));
    expect(host.textContent).toContain('This file could not be read.');
    await act(async () => labelled<HTMLButtonElement>('Remove program.txt').click());
    await pick(new File(['Open from 7'], 'menu.txt'), new File(['# Tea'], 'tea.md'), new File(['x'], 'third.txt'));
    expect(document.body.textContent).toContain('Use at most two text files.');
    await click('Review');
    expect([...host.querySelectorAll<HTMLTextAreaElement>('section[aria-label="Text files"] textarea')].map(field => field.value)).toEqual(['Open from 7', '# Tea']);
    await click('Approve and create film');
    expect(server.approved!.brief.inputs.map(input => [input.role, input.name, input.text])).toEqual([['document', 'menu.txt', 'Open from 7'], ['document', 'tea.md', '# Tea']]);
  });

  it('checks a font, puts it in the project and asks for the right to use it', async () => {
    vi.stubGlobal('FontFace', class { constructor(_name: string, private data: ArrayBuffer) {} async load() { if (this.data.byteLength < 5) throw new Error('bad font'); } });
    await mount();
    await type('A film');
    const pick = (...files: File[]) => act(async () => {
      const field = host.querySelector<HTMLInputElement>('input[type=file][aria-label="Assets"]')!;
      Object.defineProperty(field, 'files', { configurable: true, value: files });
      field.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    await pick(new File(['bad'], 'Fake.ttf'));
    expect(host.textContent).toContain('This file could not be read.');
    expect(uploadCloudProjectFile).not.toHaveBeenCalled();
    await act(async () => labelled<HTMLButtonElement>('Remove Fake.ttf').click());
    await pick(new File(['a real font'], 'My Font!.TTF'));
    expect(vi.mocked(uploadCloudProjectFile).mock.calls[0][0]).toMatchObject({ projectId: 'project-2', targetPath: expect.stringMatching(/^fonts\/brief-My-Font-[0-9a-f]{8}\.ttf$/) });
    await click('Review');
    expect(host.textContent).toContain('Confirm that you may use each font');
    expect(button('Approve and create film')!.disabled).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('.om-brief-check input[type=checkbox]')!.click());
    expect(button('Approve and create film')!.disabled).toBe(false);
    await click('Approve and create film');
    expect(server.approved!.brief.inputs[0]).toMatchObject({ role: 'font', rightsConfirmed: true });
  });

  it('says so when a website showed little text', async () => {
    vi.useFakeTimers();
    await mount();
    await type('A film');
    await click('Add website');
    await type('example.com', labelled('Website address'));
    await click('Add');
    const ready = website('ready', server.draft.inputs[0].id);
    server.analyses = [{ ...ready, result: { ...ready.result!, limited: true } }];
    await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
    expect(host.textContent).toContain('little text was found');
  });

  it('says so when this server does not read websites', async () => {
    status = { ...ready, websiteCapture: false };
    await mount();
    await click('Add website');
    expect(host.textContent).toContain('This server does not read websites');
    expect(labelled('Website address')).toBeNull();
  });

  it('asks which version to keep when another window changed the request', async () => {
    await mount();
    await type('Mine');
    await click('Review');
    server = { ...server, revision: 5, draft: emptyBrief('Theirs') };
    await type('Mine, edited');
    await click('Approve and create film');
    expect(host.textContent).toContain('This request was changed in another window.');
    expect(starts()).toHaveLength(0);
    expect(host.querySelector('textarea')!.value).toBe('Mine, edited');
    await click('Keep what is here');
    await click('Approve and create film');
    expect(server.approved!.brief.prompt).toBe('Mine, edited');
    expect(starts()).toHaveLength(1);
  });

  it('asks for memory, and lets the server decide, while the settings have not loaded', async () => {
    memoryDown = true;
    await mount();
    await type('A film');
    await click('Review');
    await click('Approve and create film');
    expect(starts()[0].body).toMatchObject({ memory: true });
  });

  it('marks a repair, shows the checked frames and says what they do not prove', async () => {
    const frame = (key: string, flat = false) => ({ timeSec: 2, shows: 'logo' as const, key, flat });
    await mount();
    await type('A film');
    latest = { ...run, check: { status: 'partial', frames: [frame('a'), frame('b', true)], repair: null, after: [] } };
    await create();
    await emit({ type: 'state', state: 'running' }, { type: 'activity', activity: 'checking_frames' }, { type: 'check', status: 'partial' });
    expect(host.textContent).toContain('Codex is looking at these frames.');
    expect([...host.querySelectorAll('.om-brief-frames img')].map(item => item.getAttribute('src'))).toEqual(['/motion-api/agent-runs/run-1/frames/a', '/motion-api/agent-runs/run-1/frames/b']);
    expect(host.querySelector('.om-brief-frames img')!.getAttribute('alt')).toBe('Logo at 2 s');
    expect(host.textContent).toContain('one flat color');
    expect(host.textContent).toContain('Some frames could not be rendered.');
    await emit({ type: 'state', state: 'awaiting_approval' }, { type: 'approval_requested', approval: { id: 'ask-2', kind: 'save', repair: true, summary: 'the logo was covered at 2 s', files: ['index.html'], fileCount: 1, expiresAt: '2026-12-16T00:02:00Z' } });
    expect(host.querySelector('.om-agent-approval h4')!.textContent).toBe('Allow Codex to save a repair?');
    expect(host.textContent).toContain('If you do not allow it, the film stays as it is.');
    latest = { ...latest, state: 'succeeded', resultVersionId: 'v3', check: { ...latest.check!, repair: 'saved', after: [frame('c')] } };
    await emit({ type: 'approval_resolved', approvalId: 'ask-2', outcome: 'allowed' }, { type: 'state', state: 'running' }, { type: 'state', state: 'validating' }, { type: 'check', status: 'partial' }, { type: 'state', state: 'succeeded' });
    expect(host.textContent).toContain('Codex looked at these frames and repaired the film.');
    expect(host.querySelectorAll('.om-brief-frames')).toHaveLength(2);
    expect(host.textContent).toContain('A few frames cannot show every fault.');
  });

  it('says when the usage limit kept Codex from looking at a film that was saved', async () => {
    await mount();
    await type('A film');
    latest = { ...run, state: 'succeeded', resultVersionId: 'v2', check: { status: 'not_run', reason: 'usage_limit', frames: [], repair: null, after: [] } };
    await create();
    await emit({ type: 'state', state: 'running' }, { type: 'state', state: 'validating' }, { type: 'state', state: 'succeeded' });
    expect(host.textContent).toContain('Your film is ready');
    expect(host.textContent).toContain('Codex reached its usage limit right after this film was saved');
    expect(host.textContent).not.toContain('no frames could be rendered');
  });

  it('says plainly when nobody looked at the film', async () => {
    await mount();
    await type('A film');
    latest = { ...run, state: 'succeeded', resultVersionId: 'v2', check: { status: 'not_run', frames: [], repair: null, after: [] } };
    await create();
    await emit({ type: 'state', state: 'running' }, { type: 'state', state: 'validating' }, { type: 'state', state: 'succeeded' });
    expect(host.textContent).toContain('The visual check did not run');
    expect(host.textContent).toContain('Your film is ready');
    expect(host.querySelector('.om-brief-frames')).toBeNull();
  });

  it('ignores events that were already shown', () => {
    const at = '2026-12-16T00:00:00Z';
    const first = applyRunEvent(startProgress(run), { type: 'state', state: 'running', seq: 1, at });
    const second = applyRunEvent(first, { type: 'activity', activity: 'saving', seq: 2, at });
    expect(applyRunEvent(second, { type: 'state', state: 'queued', seq: 1, at })).toBe(second);
  });
});

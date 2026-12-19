// @vitest-environment happy-dom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentRunEvent, AgentRunEventBody, AgentRunView } from '../../../shared/agent-runs';
import { I18nProvider } from '../i18n/I18n';
import { usePlayerStore } from '../player/store/playerStore';
import { useEditLock } from '../utils/editLock';
import { EditorAgentPanel } from './EditorAgentPanel';
import { EditorAgentProvider } from './EditorAgentProvider';
import { notifyProjectActivity } from './workspaceRefresh';

const { shell, dom, activatePanel } = vi.hoisted(() => ({
  shell: { projectId: 'film-1', writeBlockedReason: null as string | null, waitForPendingDomEditSaves: vi.fn(async () => {}), showToast: vi.fn() },
  dom: { domEditSelection: null as unknown, domEditGroupSelections: [] as unknown[], clearDomSelection: vi.fn() },
  activatePanel: vi.fn(),
}));
vi.mock('../contexts/StudioContext', () => ({ useStudioShellContext: () => shell }));
vi.mock('../contexts/DomEditContext', () => ({ useDomEditSelectionContext: () => dom, useDomEditActionsContext: () => dom }));
vi.mock('../components/dock/Dock', () => ({ Dock: { Panel: ({ children }: { children: React.ReactNode }) => children } }));
vi.mock('../components/dock/dockLayoutStore', () => ({ useDockLayoutStore: { getState: () => ({ activatePanel }) } }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const film = (id: string, over: Partial<AgentRunView> = {}): AgentRunView => ({ id, projectId: 'film-1', briefRevision: null, prompt: 'A film', change: 'Bigger', selection: null, route: 'change', guides: [], recalled: [],
  baseVersionId: 'v1', check: null, state: 'queued', memory: 'off', error: null, rollback: null, resultVersionId: null, createdAt: '', finishedAt: null, ...over });
class Events {
  static open: Events[] = [];
  closed = false; onopen: (() => void) | null = null; onerror: (() => void) | null = null;
  private listener: ((event: { data: string }) => void) | null = null;
  readonly url: string;
  constructor(url: string) { this.url = url; Events.open.push(this); }
  addEventListener(_type: string, listener: (event: { data: string }) => void) { this.listener = listener; }
  close() { this.closed = true; }
  emit(event: AgentRunEvent) { this.listener!({ data: JSON.stringify(event) }); }
}
let root: Root, host: HTMLDivElement, seq = 0, runs: AgentRunView[], head: string, order: string[], refuse: { code: string; details?: unknown } | null;
let requests: { url: string; method: string; body: Record<string, unknown> | null }[], lock: string | null;
const settle = async () => { for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setTimeout(resolve)); };
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label);
const click = (label: string) => act(async () => { button(label)!.click(); await settle(); });
const Lock = () => { lock = useEditLock(shell.projectId); useLayoutEffect(() => { document.body.dataset.locked = lock ? '1' : ''; }); return null; };
const render = () => act(async () => { root.render(<I18nProvider initialLocale="en"><EditorAgentProvider><Lock /><EditorAgentPanel /></EditorAgentProvider></I18nProvider>); await settle(); });
const type = (value: string) => act(async () => {
  const field = host.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const emit = (id: string, ...bodies: AgentRunEventBody[]) => act(async () => {
  for (const body of bodies) Events.open.findLast(item => item.url.includes(id) && !item.closed)!.emit({ ...body, seq: ++seq, at: '' });
  await settle();
});
const select = (selection: Record<string, unknown> | null) => { dom.domEditSelection = selection; dom.domEditGroupSelections = selection ? [selection] : []; };
const title = { sourceFile: 'index.html', hfId: 'hf-1', id: 'title', label: 'Title', textContent: 'Light  for small rooms' };
const started = () => requests.filter(item => item.method === 'POST' && item.url.endsWith('/agent-runs'));

beforeEach(() => {
  localStorage.clear(); Events.open = []; seq = 0; runs = []; head = 'v1'; order = []; requests = []; refuse = null;
  Object.assign(shell, { projectId: 'film-1', writeBlockedReason: null }); shell.showToast.mockClear(); activatePanel.mockClear();
  shell.waitForPendingDomEditSaves.mockReset().mockImplementation(async () => { order.push(document.body.dataset.locked ? 'saved while locked' : 'saved'); });
  dom.clearDomSelection.mockReset(); select(null);
  document.head.innerHTML = '<meta name="openmotion-agent-bridge" content="codex">';
  vi.stubGlobal('EventSource', Events);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'; const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    requests.push({ url, method, body });
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/agent-runs/status')) return reply({ enabled: true, problem: null, version: '1', memoryAvailable: false, websiteCapture: false, videoPages: false });
    if (url.endsWith('/agent-runs') && method === 'POST') {
      order.push('started');
      if (refuse) return reply({ error: 'x', ...refuse }, 409);
      const next = film(`run-${started().length}`, { projectId: String(body!.projectId), change: String(body!.change) }); runs = [next, ...runs]; return reply(next, 202);
    }
    if (url.endsWith('/agent-runs')) return reply({ runs });
    if (/\/agent-runs\/run-\d+$/.test(url)) return reply(runs.find(item => url.endsWith(item.id)));
    if (url.endsWith('/brief')) return reply({ approved: null });
    if (url.includes('/restore')) { head = 'v3'; return reply({ ok: true }); }
    if (/\/projects\/film-\d$/.test(url)) { order.push('version'); return reply({ currentVersionId: head, revision: `r-${head}` }); }
    return reply({ available: false, enabled: false, preferences: [], decisions: [], removing: 0 });
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('shows nothing where the server has no agent', async () => {
  document.head.innerHTML = '';
  await render();
  expect(host.textContent).toBe('');
  expect(requests).toEqual([]);
});

it('saves pending edits first and starts from exactly that version, about the selected element', async () => {
  select(title); usePlayerStore.setState({ currentTime: 2.5 });
  await render();
  expect(host.textContent).toContain('About “Light for small rooms”');
  expect(host.textContent).toContain('At 2.5 s');
  await type(' Make it larger ');
  head = 'v7';
  await click('Change film');
  expect(order.slice(0, 4)).toEqual(['saved', 'saved while locked', 'version', 'started']);
  expect(started()[0].body).toMatchObject({ access: 'safe', projectId: 'film-1', briefRevision: null, change: 'Make it larger', expectedVersionId: 'v7', selection: { file: 'index.html', elementId: 'hf-1', timeSec: 2.5 } });
  expect(Object.keys(started()[0].body!.selection as object)).toEqual(['file', 'elementId', 'timeSec']);
  expect(lock).toContain('Codex is changing this film');
});

it('does not start while a conflict is open or the last edit cannot be saved', async () => {
  shell.writeBlockedReason = 'Conflict';
  await render(); await type('Change it');
  expect(button('Change film')!.disabled).toBe(true);
  expect(host.textContent).toContain('Your last edit is not saved.');
  shell.writeBlockedReason = null;
  await render();
  shell.waitForPendingDomEditSaves.mockRejectedValue(new Error('offline'));
  await click('Change film');
  expect(started()).toEqual([]);
  expect(lock).toBeNull();
});

it('explains a newer version and a missing element, and unlocks', async () => {
  select(title); await render(); await type('Change it');
  for (const [problem, words] of [[{ code: 'VERSION_CONFLICT' }, 'just saved somewhere else'], [{ code: 'INVALID_ARGUMENT', details: { problem: 'SELECTION_GONE' } }, 'no longer in the film']] as const) {
    refuse = problem; await click('Change film');
    expect(document.body.textContent).toContain(words);
    expect(lock).toBeNull();
    expect(host.querySelector('textarea')!.value).toBe('Change it');
  }
});

it('never turns a request about a deleted element into one about the whole film by itself', async () => {
  select(title); await render(); await type('Make it red');
  select(null); await render();
  expect(host.textContent).toContain('“Light for small rooms” is no longer selected');
  expect(button('Change film')!.disabled).toBe(true);
  await click('Ask about the whole film');
  expect(button('Change film')!.disabled).toBe(false);
  await click('Change film');
  expect(started()[0].body).not.toHaveProperty('selection');
});

it('asks for one element when several are selected', async () => {
  select(title); dom.domEditGroupSelections = [title, { ...title, hfId: 'hf-2' }];
  await render(); await type('Change');
  expect(host.textContent).toContain('Several elements are selected');
  expect(button('Change film')!.disabled).toBe(true);
});

it('shows only the run of the open project, and follows the other one without locking this film', async () => {
  runs = [film('run-9', { projectId: 'film-2', state: 'running' })];
  await render();
  expect(host.textContent).toContain('Codex is working on another film.');
  expect(host.textContent).toContain('About the whole film');
  expect(lock).toBeNull();
  await emit('run-9', { type: 'approval_requested', approval: { id: 'a', kind: 'save', summary: 'x', files: [], fileCount: 0, expiresAt: '2026-12-17T00:00:00Z' } });
  expect(shell.showToast).toHaveBeenCalledWith('Codex needs your answer about another film. Open the AI panel.', 'info');
  expect(button('Allow once')).toBeUndefined();
  // Moving there shows the question, and the same run is now this project's.
  shell.projectId = 'film-2'; await render();
  expect(host.textContent).not.toContain('another film');
  expect(lock).toContain('Codex is changing this film');
  expect(Events.open.some(item => item.url.includes('run-9') && !item.closed)).toBe(true);
});

it('finds its run again after a reload, opens for a question, and gives editing back at the end', async () => {
  runs = [film('run-1', { state: 'running' })];
  await render();
  expect(host.textContent).toContain('Codex is working');
  expect(lock).not.toBeNull();
  await emit('run-1', { type: 'approval_requested', approval: { id: 'a', kind: 'save', summary: 'Bigger title', files: ['index.html'], fileCount: 1, expiresAt: '2026-12-17T00:00:00Z' } });
  expect(activatePanel).toHaveBeenCalledWith('agent');
  await click('Do not allow');
  expect(requests.at(-1)).toMatchObject({ url: '/motion-api/agent-runs/run-1/approvals/a', body: { decision: 'deny' } });
  runs = [film('run-1', { state: 'failed', error: 'SAVE_DENIED', rollback: 'not_needed' })];
  await emit('run-1', { type: 'state', state: 'failed', error: 'SAVE_DENIED', rollback: 'not_needed' });
  expect(host.textContent).toContain('nothing was saved');
  expect(lock).toBeNull();
  await click('Back to your request');
  expect(host.querySelector('textarea')!.value).toBe('Bigger');
});

it('starts with full access only when it is turned on, and remembers the choice', async () => {
  await render();
  const toggle = host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Full access"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(host.textContent).toContain('uses only OpenMotion\'s tools for this film');
  await act(async () => { toggle.click(); await settle(); });
  expect(localStorage.getItem('om-agent-access')).toBe('full');
  expect(host.textContent).toContain('It asks you before each command and change.');
  await type('Add music');
  await click('Change film');
  expect(started()[0].body).toMatchObject({ access: 'full', change: 'Add music' });
  localStorage.removeItem('om-agent-access');
});

it('shows a command exactly, and can allow its program for the rest of the run', async () => {
  runs = [film('run-1', { state: 'running', access: 'full' })];
  await render();
  expect(host.textContent).toContain('Full access: Codex can run commands');
  await emit('run-1', { type: 'approval_requested', approval: { id: 'c', kind: 'command', tool: 'command', remember: 'command: ffmpeg', summary: null, files: ['ffmpeg -i a.wav b.mp3'], fileCount: 1, expiresAt: '2026-12-17T00:00:00Z' } });
  expect(host.textContent).toContain('Allow Codex to use command?');
  expect(host.querySelector('.om-agent-command')!.textContent).toBe('ffmpeg -i a.wav b.mp3');
  await click('Allow command: ffmpeg for this run');
  expect(requests.at(-1)).toMatchObject({ url: '/motion-api/agent-runs/run-1/approvals/c', body: { decision: 'allow_for_run' } });
});

it('asks about an export with its own words, and answers that question only', async () => {
  runs = [film('run-1', { state: 'running' })];
  await render();
  await emit('run-1', { type: 'approval_requested', approval: { id: 'x', kind: 'action', action: 'export', summary: null, files: ['index.html', 'v6'], fileCount: 2, expiresAt: '2026-12-17T00:00:00Z' } });
  expect(host.textContent).toContain('Allow Codex to export an MP4?');
  expect(host.textContent).toContain('does not change your film');
  expect(host.textContent).not.toContain('save this change');
  expect(host.textContent).toContain('v6');
  await click('Allow once');
  expect(requests.at(-1)).toMatchObject({ url: '/motion-api/agent-runs/run-1/approvals/x', body: { decision: 'allow' } });
});

it('goes back through the version history, and only while nobody saved later', async () => {
  runs = [film('run-1', { state: 'succeeded', resultVersionId: 'v2' })]; head = 'v2';
  localStorage.setItem('om-agent-run:film-1', 'run-1');
  await render();
  expect(button('Keep this change')).toBeDefined();
  head = 'v9';
  await act(async () => { notifyProjectActivity('film-1', 'history-changed'); await settle(); });
  expect(button('Go back to the version before')).toBeUndefined();
  expect(host.textContent).toContain('The film was edited after this change.');
  head = 'v2';
  await act(async () => { notifyProjectActivity('film-1', 'history-changed'); await settle(); });
  await click('Go back to the version before');
  expect(requests.find(item => item.url.includes('/versions/v1/restore'))!.body).toMatchObject({ expectedVersionId: 'v2', expectedRevision: 'r-v2' });
  expect(host.textContent).toContain('back to the version before this change');
});

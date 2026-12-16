// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentBridgeStatus, AgentRunEvent, AgentRunEventBody, AgentRunView } from '../../../shared/agent-runs';
import { I18nProvider } from '../i18n/I18n';
import { AgentCreatePanel } from './AgentCreatePanel';
import { applyRunEvent, claudeCodeBrief, startProgress } from './agentRuns';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run: AgentRunView = { id: 'run-1', projectId: 'project-1', prompt: 'A calm film', state: 'queued', memory: 'pending',
  error: null, rollback: null, resultVersionId: null, createdAt: '2026-12-16T00:00:00Z', finishedAt: null };
const ready: AgentBridgeStatus = { enabled: true, problem: null, version: '1.0.0', memoryAvailable: false };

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
let status: AgentBridgeStatus, recent: AgentRunView[], version: string;
let requests: { url: string; method: string; body: Record<string, unknown> | null }[];
let failNext: { status: number; code: string } | null;

const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label);
const click = (label: string) => act(async () => { button(label)!.click(); });
const emit = (...bodies: AgentRunEventBody[]) => act(async () => {
  for (const body of bodies) FakeEventSource.last.emit({ ...body, seq: ++seq, at: '2026-12-16T00:00:00Z' });
});
const mount = () => act(async () => { root.render(<I18nProvider initialLocale="en"><AgentCreatePanel /></I18nProvider>); });
const type = (value: string) => act(async () => {
  const field = host.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  seq = 0; status = ready; recent = []; requests = []; failNext = null; version = 'v1';
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    requests.push({ url: input, method, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null });
    const reply = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
    if (method === 'POST' && failNext) { const { status: code, code: name } = failNext; failNext = null; return reply({ code: name, error: name }, code); }
    if (input.endsWith('/agent-runs/status')) return reply(status);
    if (input.endsWith('/agent-runs')) return method === 'POST' ? reply(run, 202) : reply({ runs: recent });
    if (input.endsWith('/projects')) return reply({ projectId: 'project-2', versionId: 'v1' });
    if (input.includes('/projects/project-2')) return reply({ currentVersionId: version });
    return reply({ ok: true });
  }));
  host = document.createElement('div');
  host.dataset.motionStudio = '';
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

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
    expect(button('Create film')!.disabled).toBe(true);
    status = ready;
    await click('Check again');
    expect(button('Create film')!.disabled).toBe(false);
  });

  it('sends only the request and shows steps only when they are reported', async () => {
    await mount();
    expect(button('Create film')!.disabled).toBe(true);
    await type('  A calm film ');
    await click('Create film');
    const { body } = requests.find(item => item.method === 'POST')!;
    expect(Object.keys(body!).sort()).toEqual(['memory', 'prompt', 'requestId']);
    expect(body).toMatchObject({ prompt: 'A calm film', memory: false });
    expect(host.textContent).toContain('Waiting to start');
    expect(host.querySelector('.om-agent-steps')).toBeNull();
    expect(host.textContent).not.toMatch(/\d+\s*%/);
    await emit({ type: 'state', state: 'running' }, { type: 'activity', activity: 'reading_project' });
    expect(host.querySelector('[aria-current="step"]')!.textContent).toContain('Looking at the project');
    expect(host.querySelectorAll('.om-agent-steps li')).toHaveLength(1);
  });

  it('repeats the same request ID after an uncertain failure', async () => {
    await mount();
    await type('A film');
    failNext = { status: 502, code: 'STORAGE_ERROR' };
    await click('Create film');
    expect(document.body.textContent).toContain('Could not start Codex');
    await click('Create film');
    const ids = requests.filter(item => item.method === 'POST').map(item => item.body!.requestId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('asks before saving, sends one answer and opens the finished film', async () => {
    await mount();
    await type('A film');
    await click('Create film');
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
    await click('Create film');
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
  });

  it('gives Claude Code a request without offering progress or cancelling, then finds the saved version', async () => {
    vi.useFakeTimers();
    await mount();
    await type('A film');
    await click('Use Claude Code instead');
    const brief = host.querySelector('textarea')!.value;
    expect(brief).toBe(claudeCodeBrief('A film', 'project-2'));
    expect(requests.some(item => item.method === 'POST' && item.url.includes('agent-runs'))).toBe(false);
    expect(button('Cancel')).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
    expect(host.textContent).not.toContain('A new version was saved');
    version = 'v2';
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
    expect(host.textContent).toContain('A new version was saved');
    expect(host.querySelector('a[data-primary]')!.getAttribute('href')).toContain('/editor/project-2');
  });

  it('ignores events that were already shown', () => {
    const at = '2026-12-16T00:00:00Z';
    const first = applyRunEvent(startProgress(run), { type: 'state', state: 'running', seq: 1, at });
    const second = applyRunEvent(first, { type: 'activity', activity: 'saving', seq: 2, at });
    expect(applyRunEvent(second, { type: 'state', state: 'queued', seq: 1, at })).toBe(second);
  });
});

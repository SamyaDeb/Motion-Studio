// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, useRouteDocumentTitle } from '../i18n/I18n';
import { AgentQuestionWatch, agentRunChanged, useQuestionNotification } from './agentQuestion';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root, runs: { id: string; state: string }[], shown: { title: string; body?: string }[], permission: NotificationPermission, visible: boolean;
const settle = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
const look = () => act(async () => { agentRunChanged(); await settle(); });

function Page() { useRouteDocumentTitle('A film'); return null; }
function Switch() { const { state, toggle } = useQuestionNotification(); return <button onClick={() => void toggle()}>{state}</button>; }

beforeEach(async () => {
  localStorage.clear();
  runs = []; shown = []; permission = 'default'; visible = false;
  document.head.insertAdjacentHTML('beforeend', '<meta name="openmotion-agent-bridge" content="codex">');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ runs }))));
  vi.spyOn(document, 'hasFocus').mockImplementation(() => visible);
  vi.stubGlobal('Notification', class {
    static get permission() { return permission; }
    static async requestPermission() { permission = 'granted'; return permission; }
    constructor(title: string, options?: NotificationOptions) { shown.push({ title, body: options?.body }); }
  });
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root.render(<I18nProvider initialLocale="en"><AgentQuestionWatch /><Page /><Switch /></I18nProvider>); await settle(); });
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; document.head.querySelectorAll('meta').forEach(item => item.remove()); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('puts an open question in the tab title of every page, and takes it out again', async () => {
  expect(document.title).toBe('A film');
  runs = [{ id: 'one', state: 'awaiting_approval' }];
  await look();
  expect(document.title).toBe('● Codex needs your answer');
  runs = [{ id: 'one', state: 'succeeded' }];
  await look();
  expect(document.title).toBe('A film');
});

it('notifies only after the person turned it on, once per question, and not while they look at the page', async () => {
  runs = [{ id: 'one', state: 'awaiting_approval' }];
  await look();
  expect(shown).toEqual([]);
  await act(async () => { document.querySelector('button')!.click(); await settle(); });
  expect(document.querySelector('button')!.textContent).toBe('on');
  runs = []; await look();
  runs = [{ id: 'two', state: 'awaiting_approval' }];
  await look(); await look();
  expect(shown).toEqual([{ title: 'Codex needs your answer', body: 'Your film is finished. Codex asks whether it may save it.' }]);
  runs = []; await look();
  visible = true;
  runs = [{ id: 'three', state: 'awaiting_approval' }];
  await look();
  expect(shown).toHaveLength(1);
  await act(async () => { document.querySelector('button')!.click(); await settle(); });
  expect(document.querySelector('button')!.textContent).toBe('off');
});

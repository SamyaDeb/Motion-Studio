// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { gatewayRequest } from './gatewayClient';
import { LocalAgentPage } from './LocalAgentPage';

vi.mock('./gatewayClient', async original => ({ ...await original<typeof import('./gatewayClient')>(), gatewayRequest: vi.fn() }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root, host: HTMLDivElement;
const request = vi.mocked(gatewayRequest);
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label)!;
const press = (label: string, times = 1) => act(async () => { for (let i = 0; i < times; i++) button(label).click(); await new Promise(done => setTimeout(done)); });

beforeEach(async () => {
  request.mockReset();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(<I18nProvider><LocalAgentPage /></I18nProvider>); });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('asks for a token first, then puts it into the command', async () => {
  request.mockResolvedValue({ token: 'om_test_token' });
  expect(button('Copy').disabled).toBe(true);
  expect(host.querySelector('pre')!.textContent).toContain('YOUR_TOKEN');
  await press('Create token', 2);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('tokens', 'POST', { name: 'Claude Code', expiresInDays: 90 });
  expect(host.querySelector('pre')!.textContent).toContain('/mcp --header "Authorization: Bearer om_test_token"');
  expect(button('Copy').disabled).toBe(false);
});

it('does not reuse a token for another agent', async () => {
  request.mockResolvedValue({ token: 'om_test_token' });
  await press('Create token');
  await press('Codex');
  expect(host.textContent).not.toContain('om_test_token');
  expect(host.querySelector('pre')!.textContent).toContain('--bearer-token-env-var MOTION_STUDIO_TOKEN');
});

it('says so when no token could be made, and lets the person try again', async () => {
  request.mockRejectedValue(new Error('down'));
  await press('Create token');
  expect(document.body.textContent).toContain('Could not create token');
  expect(button('Create token').disabled).toBe(false);
});

// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { validProperties } from '../../../tracking/core.ts';
import { studioEvents } from '../../../tracking/events.ts';

const sent: { event: string; properties: Record<string, unknown> }[] = [];
vi.mock('./tracking', async importOriginal => ({
  ...await importOriginal<typeof import('./tracking')>(),
  trackMotion: vi.fn(async (event: string, properties: Record<string, unknown>) => { sent.push({ event, properties }); return 'queued'; }),
}));
const { CloudEmptyModelsNotice } = await import('./ProviderSetupNotice');
const { I18nProvider } = await import('../i18n/I18n');
const { consumeExternalCheckoutPending } = await import('./entitlementModalBus');
await (await import('./reporting')).loadReportingTransport();

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  sent.length = 0;
});

it('reports the od_entry_id of the opened Upgrade to Plus address on the view_plans click', async () => {
  const container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root!.render(<I18nProvider initialLocale="en"><CloudEmptyModelsNotice consoleUrl="https://open-design.ai/cloud" onOpenSubscription={() => {}} /></I18nProvider>));
  const link = [...container.querySelectorAll<HTMLAnchorElement>('a')].find(a => a.textContent?.includes('Upgrade to Plus'))!;
  link.addEventListener('click', event => event.preventDefault());
  await act(async () => { link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
  await act(async () => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 })); });
  const entryId = new URL(link.href).searchParams.get('od_entry_id');
  expect(entryId).toBeTruthy();
  const click = sent.filter(row => row.event === 'ui_click').at(-1)!;
  expect(click.properties).toMatchObject({ area: 'provider_detail', element: 'view_plans', entry_id: entryId });
  expect(validProperties(studioEvents, click.event, click.properties)).toBe(true);
  expect(consumeExternalCheckoutPending()).toMatchObject({ hookId: 'studio_free_gate', entryId });
});

it('shows Sync models instead of Upgrade to Plus when the workspace plan already includes media entitlement', async () => {
  const onSyncModels = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root!.render(
    <I18nProvider initialLocale="zh-CN">
      <CloudEmptyModelsNotice
        consoleUrl="https://open-design.ai/cloud"
        mediaIncluded
        onSyncModels={onSyncModels}
        onOpenSubscription={() => {}}
      />
    </I18nProvider>,
  ));
  expect(container.textContent).not.toContain('升级到 Plus');
  expect(container.textContent).toContain('同步模型');
  const syncButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('同步模型'))!;
  await act(async () => syncButton.click());
  expect(onSyncModels).toHaveBeenCalledOnce();
});

it('reloads useMediaCatalog with ?refresh=true on motion:account-changed when switching from Free to Plus', async () => {
  const { useMediaCatalog } = await import('./useMediaCatalog');
  let plus = false;
  const requestedUrls: string[] = [];
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requestedUrls.push(url);
    if (url.includes('/models/catalog')) {
      return Response.json({
        provider: 'opendesign',
        mode: 'opendesign',
        models: plus
          ? [{ id: 'opendesign:gpt-image-2', provider: 'opendesign', modelId: 'gpt-image-2', label: 'GPT Image 2.0', modality: 'image', mode: 'text-to-image', source: 'live' }]
          : [],
      });
    }
    if (url.includes('/models/status')) {
      return Response.json({
        providers: [{
          id: 'opendesign',
          label: 'OpenDesign',
          enabled: true,
          configured: true,
          available: plus,
          plan: plus ? 'plus' : 'free',
          mediaEntitlement: plus ? 'included' : 'not-included',
        }],
        agents: [],
        routes: {},
        capabilities: [],
      });
    }
    return Response.json({});
  });

  function Harness() {
    const { catalog } = useMediaCatalog(true);
    return <div data-count={catalog ? catalog.models.length : -1} data-plan={catalog?.status.providers[0]?.plan ?? ''} />;
  }

  try {
    const container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    await act(async () => root!.render(<Harness />));
    expect(container.firstElementChild?.getAttribute('data-count')).toBe('0');
    expect(container.firstElementChild?.getAttribute('data-plan')).toBe('free');

    plus = true;
    requestedUrls.length = 0;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('motion:account-changed', { detail: { accountSynced: true } }));
    });
    expect(container.firstElementChild?.getAttribute('data-count')).toBe('1');
    expect(container.firstElementChild?.getAttribute('data-plan')).toBe('plus');
    expect(requestedUrls).toContain('/motion-api/models/catalog?refresh=true');
    expect(requestedUrls).toContain('/motion-api/models/status?refresh=true');
  } finally {
    fetchSpy.mockRestore();
  }
});

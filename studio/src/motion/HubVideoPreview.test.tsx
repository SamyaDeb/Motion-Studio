// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { HubVideoPreview } from './HubVideoPreview';
import { gemini4Videos } from './gemini4Videos';
import { HubVideoWall } from './HubVideoWall';
import { I18nProvider } from '../i18n/I18n';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('loads without a referrer, reveals only a presented frame, and releases offscreen media', async () => {
  const fetcher = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['video'], { type: 'video/mp4' }) });
  vi.stubGlobal('fetch', fetcher);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function () {
    expect(this.muted).toBe(true);
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HubVideoPreview video={gemini4Videos[0]} />));
    const player = container.querySelector('video')!;
    expect(fetcher).toHaveBeenCalledWith(gemini4Videos[0].video, expect.objectContaining({ referrerPolicy: 'no-referrer' }));
    expect(player.getAttribute('src')).toBe('blob:preview');
    expect(play).toHaveBeenCalled();
    expect(player.style.opacity).toBe('0');
    let frameReady: (() => void) | undefined;
    player.requestVideoFrameCallback = vi.fn(callback => { frameReady = () => callback(0, {} as VideoFrameCallbackMetadata); return 1; });
    player.cancelVideoFrameCallback = vi.fn();
    await act(async () => player.dispatchEvent(new Event('playing')));
    expect(player.style.opacity).toBe('0');
    await act(async () => frameReady!());
    expect(player.style.opacity).toBe('1');
    await act(async () => player.dispatchEvent(new Event('error')));
    expect(player.style.opacity).toBe('0');
    await act(async () => player.dispatchEvent(new Event('playing')));
    await act(async () => player.dispatchEvent(new Event('error')));
    expect(player.cancelVideoFrameCallback).toHaveBeenCalledWith(1);
    await act(async () => frameReady!());
    expect(player.style.opacity).toBe('0');
    await act(async () => player.dispatchEvent(new Event('playing')));
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  expect(revoke).toHaveBeenCalledWith('blob:preview');
});

it('does not create an object URL if the body finishes after the card unmounts', async () => {
  let finishBody!: (blob: Blob) => void;
  const blob = vi.fn(() => new Promise<Blob>(resolve => { finishBody = resolve; }));
  const fetcher = vi.fn().mockResolvedValue({ ok: true, blob });
  vi.stubGlobal('fetch', fetcher);
  const create = vi.spyOn(URL, 'createObjectURL');
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<HubVideoPreview video={gemini4Videos[0]} />));
  expect(blob).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  container.remove();
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => finishBody(new Blob(['video'], { type: 'video/mp4' })));
  expect(create).not.toHaveBeenCalled();
  expect(play).not.toHaveBeenCalled();
});

it('limits X preview requests to visible cards and keeps the web and detail playback paths', async () => {
  const settings = window.happyDOM.settings;
  const iframeLoading = settings.enableIframePageLoading;
  settings.enableIframePageLoading = false;
  type Observe = (entries: IntersectionObserverEntry[]) => void;
  let notify!: Observe;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: Observe) { notify = callback; }
    observe() {}
    disconnect() {}
  });
  const preference = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => preference);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const fetcher = vi.fn().mockResolvedValue({ ok: false, status: 403 });
  vi.stubGlobal('fetch', fetcher);
  const x = gemini4Videos.find(video => video.platform === 'x')!;
  const web = gemini4Videos.find(video => video.platform === 'web')!;
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<I18nProvider initialLocale="en"><HubVideoWall hubId="gemini-4" title="Gemini 4" videos={[x, web]} /></I18nProvider>));
    const xCard = container.querySelector(`[data-video-id="${x.id}"]`)!;
    const webCard = container.querySelector(`[data-video-id="${web.id}"]`)!;
    const intersection = (target: Element, isIntersecting: boolean) => ({ target, isIntersecting } as IntersectionObserverEntry);
    expect(container.querySelector('video')).toBeNull();
    await act(async () => notify([intersection(xCard, true), intersection(webCard, true)]));
    const xPlayer = xCard.querySelector('video')!;
    expect(xPlayer.style.opacity).toBe('0');
    expect(xCard.querySelector('.om-gallery-poster img')?.getAttribute('src')).toBe(x.poster);
    expect(webCard.querySelector('video')?.getAttribute('src')).toBe(web.video);
    expect(xCard.querySelector('iframe')).toBeNull();
    expect(fetcher.mock.calls.filter(([url]) => url === x.video)).toHaveLength(1);
    const signal = fetcher.mock.calls.find(([url]) => url === x.video)![1].signal;
    await act(async () => notify([intersection(xCard, false)]));
    expect(xCard.querySelector('video')).toBeNull();
    expect(signal.aborted).toBe(true);
    await act(async () => notify([intersection(xCard, true)]));
    expect(xCard.querySelector('video')).not.toBeNull();
    await act(async () => { preference.matches = true; preference.dispatchEvent(new Event('change')); });
    expect(container.querySelector('video')).toBeNull();
    await act(async () => { preference.matches = false; preference.dispatchEvent(new Event('change')); });
    expect(xCard.querySelector('video')).not.toBeNull();
    await act(async () => { hidden.mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange')); });
    expect(container.querySelector('video')).toBeNull();
    await act(async () => { hidden.mockReturnValue(false); document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => notify([intersection(xCard, true)]));
    expect(xCard.querySelector('video')).not.toBeNull();
    await act(async () => xCard.querySelector('button')!.click());
    const detail = container.querySelector('dialog[data-hub-video-detail] iframe')!;
    expect(detail.getAttribute('srcdoc')).toContain(x.source);
    expect(detail.getAttribute('srcdoc')).toContain('name="referrer" content="no-referrer"');
    expect(detail.getAttribute('srcdoc')).toContain(' controls');
  } finally {
    await act(async () => root.unmount()); container.remove();
    settings.enableIframePageLoading = iframeLoading;
  }
});

it('keeps the poster on failed requests without attempting playback', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }));
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HubVideoPreview video={gemini4Videos[0]} />));
    expect(container.querySelector('video')!.style.opacity).toBe('0');
    expect(play).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount()); container.remove();
  }
});

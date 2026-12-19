// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCloudIntegrationInfo } from '../../../../shared/integration';
import { CLOUD_ALLOWED_STUDIO_EVENTS } from '../../../../shared/tracking-runtime-config';
import { validProperties } from '../../../../tracking/core.ts';
import { studioEvents } from '../../../../tracking/events.ts';
import { gameStyles } from '../../../../shared/game-contract';
import { I18nProvider } from '../../i18n/I18n';
import { setCloudFeatureOverridesForTest } from '../../utils/cloudFeatures';
import { setCachedCloudDisklessMode } from '../../utils/cloudRuntime';
import {
  buildLocalCursorMcpInstallDeeplink,
  gameMcpClients,
} from '../mcpClients';
import * as reporting from '../reporting';
import { SuperAgentPromptPage } from '../SuperAgentPromptPage';
import {
  buildClientLaunchAction,
  buildCommunityInspirationPrompt,
  buildGameConnectPrompt,
  buildNewGamePrompt,
  buildOfficialTemplateRemixPrompt,
  MAX_PROTOCOL_PROMPT_CHARS,
} from './gameClientPrompts';
import { GameAgentLaunchModal, type GameAgentLaunchTarget } from './GameAgentLaunchModal';
import {
  buildStaticPlayableUrl,
  communityGames,
  isListedGameTemplate,
  isTopEarningGame,
  setRuntimeGamePlayOrigin,
  TOP_EARNING_TAG,
  type GameCardWithMeta,
} from './gameCatalog';
import { GameLeaderboards } from './GameLeaderboards';
import { GameStudio } from './GameStudio';
import {
  reportGameActionResult,
  reportGameDetailRemixClick,
  reportGameDetailView,
  reportGameMarketCardClick,
  reportGameSearchResult,
  reportOpenGameMcpGuideClick,
} from './gameTracking';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;

const cloudInfo = buildCloudIntegrationInfo({
  publicOrigin: 'https://preview.example.test',
  version: '1.0.0',
  authMode: 'oidc',
  oauth2Enabled: true,
  patEnabled: true,
  tools: ['opendesign_catalog'],
});

const sampleOfficialTemplate: GameCardWithMeta = {
  id: 'stack-tower',
  title: 'Stack Tower',
  description: 'One-tap precision stacking arcade game.',
  genre: 'arcade',
  style: 'minimal',
  setting: 'abstract',
  orientation: 'portrait',
  source: 'template',
  status: 'published',
  cover: null,
  playUrl: '/api/games/stack-tower/play/',
  remixOf: null,
  plays: 1200,
  likes: 35,
  dislikes: 2,
  reaction: 0,
  favorite: false,
  multiplayer: false,
  maxPlayers: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  tags: [TOP_EARNING_TAG, 'arcade'],
  topEarning: true,
};

const sampleCommunityGame: GameCardWithMeta = {
  id: 'community-neon-drift',
  title: 'Neon Drift Runner',
  description: 'High-speed synthwave lane switcher.',
  genre: 'racing',
  style: 'cyberpunk',
  setting: 'neon',
  orientation: 'landscape',
  source: 'template',
  status: 'published',
  cover: null,
  playUrl: 'https://community.example.test/neon-drift',
  remixOf: null,
  plays: 880,
  likes: 20,
  dislikes: 0,
  reaction: 0,
  favorite: false,
  multiplayer: false,
  maxPlayers: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  external: {
    author: 'IndieCreator',
    model: 'Claude',
    url: 'https://community.example.test/neon-drift',
    postUrl: 'https://x.com/indiecreator/status/123456',
    embeddable: true,
  },
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setCachedCloudDisklessMode(true);
  setCloudFeatureOverridesForTest({ gameStudio: true, cloudHostedGames: false });
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  document.body.innerHTML = '';
  document.head.querySelector('meta[name="openmotion-game-play-origin"]')?.remove();
  setRuntimeGamePlayOrigin(null);
  setCloudFeatureOverridesForTest(null);
  setCachedCloudDisklessMode(null);
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

describe('OpenGame Stage 1 — Cursor HTTP fix & client prompt builders', () => {
  it('never creates a direct cloud Cursor install URI when host conflicts cannot be inspected', () => {
    expect(buildLocalCursorMcpInstallDeeplink(cloudInfo)).toBeNull();
    expect(buildLocalCursorMcpInstallDeeplink(null)).toBeNull();
  });

  it('degrades prompts longer than 3,200 chars to empty-session client URIs', () => {
    const shortAction = buildClientLaunchAction('codex', 'short prompt');
    expect(shortAction?.degradedToEmptySession).toBe(false);
    expect(shortAction?.uri).toContain('prompt=');

    const longPrompt = 'a'.repeat(MAX_PROTOCOL_PROMPT_CHARS + 50);
    const degradedCodex = buildClientLaunchAction('codex', longPrompt);
    expect(degradedCodex).toEqual({ uri: 'codex://new', degradedToEmptySession: true });

    const degradedCursor = buildClientLaunchAction('cursor', longPrompt);
    expect(degradedCursor?.degradedToEmptySession).toBe(true);
    expect(degradedCursor?.uri).not.toContain('text=');
  });

  it.each(['en', 'zh-CN'] as const)('launches the official remix with default or 1,800-character instructions in %s', locale => {
    const input = {
      mcpUrl: 'https://preview.example.test/mcp',
      installGuideUrl: 'https://preview.example.test/install.md',
      templateId: 'stack-tower',
      title: 'Stack Tower',
      orientation: 'portrait',
      locale,
    } as const;
    const levels = Array.from({ length: 20 }, (_, i) => {
      const level = String(i + 1).padStart(2, '0');
      return `Level ${level}: Add neon combo trails & give ${level} bonus points on stacking three perfect blocks.`;
    });
    const notes = ['Stack Tower changes:', ...levels].join('\n');
    expect(notes).toHaveLength(1800);

    for (const customNotes of [undefined, notes]) {
      const prompt = buildOfficialTemplateRemixPrompt({ ...input, customNotes });
      expect(prompt).toContain('opendesign_catalog(kind="templates", action="get", studio="game", id="stack-tower")');
      expect(prompt).toContain('opendesign://workflow/game/start');
      expect(prompt.split('https://preview.example.test/motion-api/games/stack-tower')).toHaveLength(2);
      expect(prompt).toContain(locale === 'en' ? 'Step 3, item 2' : '第 3 步第 2 项');
      expect(prompt).toMatch(/bundleUrl[^\n]*SHA-256[^\n]*bundleSha256[^\n]*HTTP/);
      const ask = locale === 'en' ? 'ask what I want to change' : '问我想如何改编';
      if (customNotes) {
        expect(prompt).toContain(locale === 'en' ? 'in place without reconfirmation' : '就地完成并验证以下改编，无需再次确认');
        expect(prompt).toContain(customNotes);
        expect(prompt).not.toContain(ask);
      } else {
        expect(prompt).toContain(ask);
      }
      expect(prompt.length).toBeLessThanOrEqual(MAX_PROTOCOL_PROMPT_CHARS);
      const action = buildClientLaunchAction('codex', prompt);
      expect(action?.degradedToEmptySession).toBe(false);
      expect(new URL(action!.uri).searchParams.get('prompt')).toBe(prompt);
    }
  });

  it('builds community Remix prompt with original remake rule, author credit, and strict no-source-copying', () => {
    const text = buildCommunityInspirationPrompt({
      mcpUrl: 'https://preview.example.test/mcp',
      installGuideUrl: 'https://preview.example.test/install.md',
      title: 'Neon Drift Runner',
      author: 'IndieCreator',
      postUrl: 'https://x.com/indiecreator/status/123456',
      customNotes: 'Make it 9:16 portrait',
      locale: 'zh-CN',
    });
    expect(text).toContain('IndieCreator');
    expect(text).toContain('严禁抓取、反编译、复制或复用原外部网页的任何源码');
    expect(text).toContain('Make it 9:16 portrait');
    expect(text).toContain('opendesign://workflow/game/start');
  });

  it('builds New Game and Connect prompts using dynamic origin without hardcoded production domain', () => {
    const connect = buildGameConnectPrompt({
      mcpUrl: 'https://staging.example.test/mcp',
      installGuideUrl: 'https://staging.example.test/install.md',
      clientId: 'workbuddy',
      locale: 'zh-CN',
    });
    expect(connect).toContain('~/.workbuddy-ai/mcp.json');
    expect(connect).toContain('信任');
    expect(connect).toContain('https://staging.example.test/mcp-setup');
    expect(connect).not.toContain('apps.open-design.ai');
    expect(connect).toContain('获得用户明确同意');
    expect(connect).toContain('确认备份可恢复');

    const newGame = buildNewGamePrompt({
      mcpUrl: 'https://staging.example.test/mcp',
      installGuideUrl: 'https://staging.example.test/install.md',
      brief: 'Cyberpunk twin-stick shooter',
      genre: 'shooter',
      style: 'cyberpunk',
      setting: 'neon',
      orientation: 'portrait',
      playableAd: true,
      locale: 'en',
    });
    expect(newGame).toContain('Playable Ad');
    expect(newGame).toContain('explicit user consent');
    expect(newGame).toContain('verifying a restorable backup');
    expect(newGame).toContain('opendesign://workflow/game/start');
  });
});

describe('OpenGame Stage 1 — Unified Multi-Client Modal', () => {
  async function mountModal(target: GameAgentLaunchTarget, onOpenAccountTokens = vi.fn()) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/connect/integration') return Response.json(cloudInfo);
      return Response.json({});
    }));
    const onClose = vi.fn();
    const onNotify = vi.fn();
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <div data-motion-studio="">
            <GameAgentLaunchModal
              target={target}
              onClose={onClose}
              onOpenAccountTokens={onOpenAccountTokens}
              onNotify={onNotify}
            />
          </div>
        </I18nProvider>,
      );
    });
    await flush();
    return { onClose, onNotify, onOpenAccountTokens };
  }

  it('hides ChatGPT, defaults to Codex, and exposes all 8 Stage 1 clients with platform-specific controls', async () => {
    const { onOpenAccountTokens } = await mountModal({ kind: 'official-remix', game: sampleOfficialTemplate, isTopEarning: true });
    expect(gameMcpClients.map(c => c.id)).not.toContain('chatgpt');

    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[data-client-id]')];
    expect(tabs.map(el => el.dataset.clientId)).toEqual([
      'codex', 'claude', 'cursor', 'deepseek', 'workbuddy', 'doubao', 'desktop', 'mcp',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');

    // Codex default has Copy & Open + Copy Prompt Only
    expect(document.querySelector('[data-testid="game-modal-primary-cta"]')?.textContent).toContain('Copy & Open in Codex');
    expect(document.querySelector('[data-testid="game-modal-copy-only-cta"]')?.textContent).toContain('Copy Prompt Only');

    // Cursor keeps the safe Agent prompt and manual JSON, not an unguarded install action.
    await act(async () => document.querySelector<HTMLButtonElement>('[data-client-id="cursor"]')!.click());
    expect(document.querySelector('[data-testid="cursor-one-click-install-btn"]')).toBeNull();
    expect(document.querySelector('[data-testid="cursor-http-install-banner"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-modal-primary-cta"]')?.textContent).toContain('Copy & Open in Cursor');
    expect(document.querySelector('.om-game-launch-setup-body')?.textContent).toContain('explicit consent');
    expect(document.querySelector('.om-game-launch-code')?.textContent).toContain('https://preview.example.test/mcp');

    // DeepSeek Harness shows collapsible PAT config & PAT settings shortcut
    await act(async () => document.querySelector<HTMLButtonElement>('[data-client-id="deepseek"]')!.click());
    const dshPatBtn = document.querySelector<HTMLButtonElement>('[data-testid="dsh-pat-settings-link"]')!;
    expect(dshPatBtn).not.toBeNull();
    await act(async () => dshPatBtn.click());
    expect(onOpenAccountTokens).toHaveBeenCalledOnce();

    // WorkBuddy shows ~/.workbuddy-ai/mcp.json + Trust confirmation + PAT fallback
    await act(async () => document.querySelector<HTMLButtonElement>('[data-client-id="workbuddy"]')!.click());
    expect(document.body.textContent).toContain('~/.workbuddy-ai/mcp.json');
    expect(document.body.textContent).toContain('Trust');
    expect(document.querySelector('[data-testid="workbuddy-pat-fallback"]')).not.toBeNull();

    // Doubao Work shows Streamable HTTP checklist
    await act(async () => document.querySelector<HTMLButtonElement>('[data-client-id="doubao"]')!.click());
    expect(document.querySelector('[data-testid="doubao-http-guide"]')).not.toBeNull();
    expect(document.body.textContent).toContain('Streamable HTTP');

    // Claude Desktop shows local disk write limitation warning & switch buttons without internal Stage 1 jargon
    await act(async () => document.querySelector<HTMLButtonElement>('[data-client-id="desktop"]')!.click());
    const desktopWarning = document.querySelector('[data-testid="claude-desktop-disk-warning"]');
    expect(desktopWarning).not.toBeNull();
    expect(desktopWarning?.textContent).not.toContain('Stage 1');

    // Other clients retain manual configuration, not an unguarded VS Code install link.
    await act(async () => document.querySelector<HTMLButtonElement>('[data-client-id="mcp"]')!.click());
    expect(document.querySelector('[data-testid="vscode-one-click-install-link"]')).toBeNull();
    expect(document.querySelector('a[href^="vscode:mcp/install"]')).toBeNull();
    expect(document.querySelector('.om-game-launch-setup-body')?.textContent).toContain('explicit consent');
  });

  it('falls back to a read-only select-all textarea when Clipboard API is blocked', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Permission denied'));
    await mountModal({ kind: 'connect', entrySource: 'studio_header' });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-modal-copy-only-cta"]')!.click();
    });
    const fallbackBox = document.querySelector('[data-testid="game-modal-clipboard-fallback"]');
    const textarea = fallbackBox?.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea).not.toBeNull();
    expect(textarea?.readOnly).toBe(true);
    expect(textarea?.value).toContain('https://preview.example.test/mcp');
  });

  it('supports >4,000-char custom remix notes, preserves full clipboard text on degraded launch, and resets notes on target change (OG-13 / OG-26)', async () => {
    const copySpy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const { onNotify, onClose, onOpenAccountTokens } = await mountModal({
      kind: 'official-remix',
      game: sampleOfficialTemplate,
      isTopEarning: true,
    });

    const notes = document.querySelector<HTMLTextAreaElement>('#om-game-remix-notes')!;
    expect(notes.maxLength).toBeGreaterThanOrEqual(4500);
    const longNotes = `START_MARKER ${'x'.repeat(4100)} END_MARKER`;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(notes, longNotes);
      notes.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Codex Copy & Open preserves full >4,000-char prompt in clipboard and triggers empty-session degradation notice
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-modal-primary-cta"]')!.click();
    });
    const copied = copySpy.mock.calls.at(-1)?.[0] ?? '';
    expect(copied.length).toBeGreaterThan(4000);
    expect(copied).toContain('START_MARKER');
    expect(copied).toContain('END_MARKER');
    expect(onNotify).toHaveBeenLastCalledWith(expect.stringContaining(String(MAX_PROTOCOL_PROMPT_CHARS)), 'info');
    expect(document.querySelector('[data-testid="game-modal-inline-status"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-agent-launch-modal"]')?.hasAttribute('data-feedback-modal')).toBe(true);

    // Cursor Copy & Open also preserves full >4,000-char prompt in clipboard and triggers degraded notice
    await act(async () => document.querySelector<HTMLButtonElement>('[data-client-id="cursor"]')!.click());
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-modal-primary-cta"]')!.click();
    });
    const cursorCopied = copySpy.mock.calls.at(-1)?.[0] ?? '';
    expect(cursorCopied).toContain('START_MARKER');
    expect(cursorCopied).toContain('END_MARKER');
    expect(onNotify).toHaveBeenLastCalledWith(expect.stringContaining(String(MAX_PROTOCOL_PROMPT_CHARS)), 'info');

    // Switching target resets customNotes cleanly (OG-26 zero cross-contamination)
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <div data-motion-studio="">
            <GameAgentLaunchModal
              target={{ kind: 'community-remix', game: sampleCommunityGame }}
              onClose={onClose}
              onOpenAccountTokens={onOpenAccountTokens}
              onNotify={onNotify}
            />
          </div>
        </I18nProvider>,
      );
    });
    await flush();
    expect(document.querySelector<HTMLTextAreaElement>('#om-game-remix-notes')?.value).toBe('');
  });
});

describe('OpenGame Stage 1 — Game Studio 288+ Market, Guest Zero-Error & Independent Play Domain', () => {
  it('excludes the 3 withdrawn official templates and the 3 paused Vercel 503 community games', () => {
    expect(isListedGameTemplate('school-tycoon-3d')).toBe(false);
    expect(isListedGameTemplate('arrow-pop-clear')).toBe(false);
    expect(isListedGameTemplate('shaman-block-pop')).toBe(false);
    expect(isListedGameTemplate('stack-tower')).toBe(true);

    const communityIds = new Set(communityGames.map(item => item.id));
    expect(communityIds.has('what-the-water-keeps')).toBe(false);
    expect(communityIds.has('evensong')).toBe(false);
    expect(communityIds.has('gilt-and-gutter')).toBe(false);
  });

  it('builds cookieless independent playable URLs and identifies TOP赚钱 tags', () => {
    expect(buildStaticPlayableUrl('stack-tower', 'https://play.example.test/')).toBe(
      'https://play.example.test/games/stack-tower/index.html',
    );
    expect(isTopEarningGame(sampleOfficialTemplate)).toBe(true);
    expect(isTopEarningGame(sampleCommunityGame)).toBe(false);
  });

  it('keeps a play-only template available without offering its broken remix download', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (input.toString().split('?')[0] === '/motion-api/games') {
        return Response.json({
          games: [{ ...sampleOfficialTemplate, bundleUrl: null }],
          playOrigin: 'https://play.example.test',
        });
      }
      return Response.json({}, { status: 404 });
    }));

    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <GameStudio onExplore={vi.fn()} onOpenMcp={vi.fn()} onOpenAccountTokens={vi.fn()} onOpenSuperAgent={vi.fn()} />
        </I18nProvider>,
      );
    });
    await flush();

    const card = document.querySelector<HTMLButtonElement>('button[aria-label="Play Stack Tower"]')!;
    await act(async () => card.click());
    expect(document.querySelector('.om-game-stage iframe')?.getAttribute('src'))
      .toBe('https://play.example.test/games/stack-tower/index.html');
    expect(document.querySelector('[data-testid="game-detail-remix-btn"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-detail-share-btn"]')).not.toBeNull();
  });

  it('runs guest zero-error flow, routes New Game & Remix to modal, hides reactions, and points iframe to static play domain', async () => {
    const meta = document.createElement('meta');
    meta.name = 'openmotion-game-play-origin';
    meta.content = 'https://play.example.test';
    document.head.append(meta);

    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.split('?')[0] === '/motion-api/games') {
        return Response.json({
          games: [sampleOfficialTemplate],
          playOrigin: 'https://play.example.test',
        });
      }
      if (url === '/connect/integration') return Response.json(cloudInfo);
      return Response.json({}, { status: 404 });
    }));

    const sent: Array<{ name: string; properties?: Record<string, unknown> }> = [];
    vi.spyOn(reporting, 'send').mockImplementation((event, properties) => {
      sent.push({ name: event, properties: properties as Record<string, unknown> });
    });

    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <div data-motion-studio="">
            <GameStudio
              onExplore={vi.fn()}
              onOpenMcp={vi.fn()}
              onOpenAccountTokens={vi.fn()}
              onOpenSuperAgent={vi.fn()}
            />
          </div>
        </I18nProvider>,
      );
    });
    await flush();

    // Zero login/401/501 banners and zero POST requests on load
    expect(document.querySelector('[data-deferred-p2]')).toBeNull();
    expect(calls.every(call => call.method === 'GET')).toBe(true);

    // Standalone "Connect Cloud MCP" button in header triggers opengame_mcp_guide_click & opens modal
    const connectBtn = document.querySelector<HTMLButtonElement>('[data-testid="game-studio-connect-mcp"]')!;
    expect(connectBtn).not.toBeNull();
    await act(async () => connectBtn.click());
    expect(document.querySelector('[data-testid="game-agent-launch-modal"]')).not.toBeNull();
    expect(sent.some(item => item.name === 'opengame_mcp_guide_click' && item.properties?.entry_source === 'studio_header')).toBe(true);

    // Close modal
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    });

    // New Game submit opens modal directly without POST /motion-api/games
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Describe your game"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'Secret custom game idea never sent to telemetry');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Start building"]')!;
    await act(async () => submitBtn.click());
    expect(document.querySelector('[data-testid="game-agent-launch-modal"]')).not.toBeNull();
    expect(calls.some(call => call.method === 'POST')).toBe(false);

    // Copy prompt fires opengame_remix_prompt_copy WITHOUT raw prompt/notes
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-modal-copy-only-cta"]')!.click();
    });
    const remixEvent = sent.find(item => item.name === 'opengame_remix_prompt_copy');
    expect(remixEvent).toBeDefined();
    expect(remixEvent?.properties?.product_surface).toBe('opengame');
    expect(remixEvent?.properties?.studio_id).toBe('game');
    expect(JSON.stringify(remixEvent?.properties)).not.toContain('Secret custom game idea');

    // Close modal & open official template detail
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    });
    const card = document.querySelector<HTMLButtonElement>('button[aria-label="Play Stack Tower"]')!;
    await act(async () => card.click());
    await flush();

    // Detail iframe points to independent static play origin; mobile direct open link matches
    const iframe = document.querySelector<HTMLIFrameElement>('.om-game-stage iframe');
    expect(iframe?.getAttribute('src')).toBe('https://play.example.test/games/stack-tower/index.html');
    const mobilePlayLink = document.querySelector<HTMLAnchorElement>('[data-testid="game-detail-open-playable-link"]');
    expect(mobilePlayLink?.getAttribute('href')).toBe('https://play.example.test/games/stack-tower/index.html');

    // Stage 1 hides Like/Dislike/Favorite/Trailer buttons and exposes single merged Remix button
    expect(document.querySelector('[aria-label="Like"]')).toBeNull();
    expect(document.querySelector('[aria-label="Add to favorites"]')).toBeNull();
    expect(document.querySelectorAll('[data-testid="game-detail-remix-btn"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="game-detail-share-btn"]')).toHaveLength(1);

    // OPEND-6072 + OPEND-6074: Opening Remix suspends/hides underlying cross-origin play iframe, Copy Prompt Only floats Toast, and closing restores iframe
    expect(document.title).toContain('Stack Tower');
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-detail-remix-btn"]')!.click();
    });
    await flush();
    expect(iframe?.hidden).toBe(true);
    expect(iframe?.getAttribute('data-suspended')).toBe('true');
    expect(document.querySelector('[data-testid="game-stage-suspended"]')).not.toBeNull();

    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-modal-copy-only-cta"]')!.click();
    });
    expect(document.querySelector('[data-testid="game-modal-inline-status"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-agent-launch-modal"] .motion-feedback-layer [role="status"]')?.textContent).toContain('copied to clipboard');

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-agent-launch-modal"] button[aria-label="Close"]')!.click();
    });
    await flush();
    expect(iframe?.hidden).toBe(false);
    expect(iframe?.getAttribute('data-suspended')).toBeNull();
    expect(iframe?.getAttribute('src')).toBe('https://play.example.test/games/stack-tower/index.html');
    expect(document.querySelector('[data-testid="game-stage-suspended"]')).toBeNull();

    // Close detail view, verify localized Top Earning filter label, 0-result Reset filters button, and registered dock icon
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="Back to the game market"]')!.click();
    });
    expect(document.querySelector('[data-testid="game-filter-top-earning"]')?.textContent).toContain('Top Earning');
    const searchInput = document.querySelector<HTMLInputElement>('input[aria-label="Search games"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(searchInput, 'zzznonexistentgame999');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const resetBtn = document.querySelector<HTMLButtonElement>('[data-testid="game-reset-filters-btn"]');
    expect(resetBtn).not.toBeNull();
    await act(async () => resetBtn!.click());
    expect(searchInput.value).toBe('');
    expect(document.querySelector('.om-game-dock-toggle svg')?.getAttribute('data-remix-icon')).toBe('arrow-down-s-line');
  });
});

describe('OpenGame Stage 1 — Visual SuperAgent Cloud Preview & Local MCP Prompt Page', () => {
  it('renders single-screen coming-soon showcase with Configure Cloud MCP, local Agent shortcuts, and featured Papertrails Remix (without Go to Game Studio)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(cloudInfo)));
    const onOpenMcpPage = vi.fn();
    const onOpenAccountTokens = vi.fn();
    const sent: Array<{ name: string; properties?: Record<string, unknown> }> = [];
    vi.spyOn(reporting, 'send').mockImplementation((event, properties) => {
      sent.push({ name: event, properties: properties as Record<string, unknown> });
    });

    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <div data-motion-studio="">
            <SuperAgentPromptPage
              onOpenMcpPage={onOpenMcpPage}
              onOpenAccountTokens={onOpenAccountTokens}
            />
          </div>
        </I18nProvider>,
      );
    });

    expect(document.querySelector('[data-testid="superagent-local-mcp-prompt"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="superagent-local-mcp-prompt"]')?.textContent).not.toContain('Stage 2');
    expect(document.querySelector('[data-testid="superagent-go-studio-btn"]')).toBeNull();
    expect(document.title).toContain('Super Agent');
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="superagent-configure-mcp-btn"]')!.click();
    });
    expect(document.querySelector('[data-testid="game-agent-launch-modal"]')).not.toBeNull();
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-modal-copy-only-cta"]')!.click();
    });
    expect(document.querySelector('[data-testid="game-modal-inline-status"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-agent-launch-modal"] .motion-feedback-layer [role="status"]')?.textContent).toContain('copied to clipboard');
    expect(sent.some(item => item.name === 'opengame_mcp_guide_click' && item.properties?.entry_source === 'super_agent_prompt')).toBe(true);

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="superagent-open-guide-btn"]')!.click();
    });
    expect(onOpenMcpPage).toHaveBeenCalledOnce();

    // Close modal, then click a specific local Agent chip to open pre-selected on that client.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-agent-launch-modal"] [aria-label="Close"]')?.click();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="superagent-client-chip-cursor"]')!.click();
    });
    expect(document.querySelector('[data-testid="game-agent-launch-modal"] [role="tab"][aria-selected="true"]')?.textContent).toContain('Cursor');

    // Close modal, then click the featured template Remix CTA to launch community-remix for Papertrails.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-agent-launch-modal"] [aria-label="Close"]')?.click();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="superagent-featured-remix-btn"]')!.click();
    });
    expect(document.querySelector('[data-testid="game-agent-launch-modal"]')?.textContent).toContain('Papertrails');
  });
});

describe('OpenGame Stage 1 — Analytics Schema & Domain Hygiene', () => {
  it('allows all 3 Wednesday OpenGame events and the 2 Leaderboards events in Cloud runtime and validates closed schemas with zero PII', () => {
    expect(CLOUD_ALLOWED_STUDIO_EVENTS.has('opengame_mcp_guide_click')).toBe(true);
    expect(CLOUD_ALLOWED_STUDIO_EVENTS.has('opengame_mcp_connect_copy')).toBe(true);
    expect(CLOUD_ALLOWED_STUDIO_EVENTS.has('opengame_remix_prompt_copy')).toBe(true);
    expect(CLOUD_ALLOWED_STUDIO_EVENTS.has('opengame_leaderboard_view')).toBe(true);
    expect(CLOUD_ALLOWED_STUDIO_EVENTS.has('opengame_leaderboard_click')).toBe(true);

    expect(validProperties(studioEvents, 'opengame_leaderboard_view', {
      product_surface: 'opengame',
      studio_id: 'game',
      element: 'leaderboard',
      leaderboard_id: 'market_trends',
      leaderboard_data: 'live',
    })).toBe(true);
    expect(validProperties(studioEvents, 'opengame_leaderboard_click', {
      product_surface: 'opengame',
      studio_id: 'game',
      element: 'open_game',
      leaderboard_id: 'social',
      leaderboard_data: 'live',
      position: 2,
      game_id: 'community-saltline',
      game_source: 'community',
      game_genre: 'shooter',
      game_orientation: 'landscape',
    })).toBe(true);
    // Leaderboard clicks never carry titles or prompts.
    expect(validProperties(studioEvents, 'opengame_leaderboard_click', {
      product_surface: 'opengame',
      studio_id: 'game',
      element: 'try_prompt',
      filter_value: 'stone-gacha',
      prompt: 'MUST BE REJECTED',
    })).toBe(false);
    expect(validProperties(studioEvents, 'opengame_leaderboard_click', {
      product_surface: 'opengame',
      studio_id: 'game',
      element: 'open_game',
      game_id: 'Saltline: a shooter',
    })).toBe(false);

    expect(validProperties(studioEvents, 'opengame_mcp_guide_click', {
      product_surface: 'opengame',
      studio_id: 'game',
      entry_source: 'studio_header',
      mcp_client: 'codex',
    })).toBe(true);

    expect(validProperties(studioEvents, 'opengame_remix_prompt_copy', {
      product_surface: 'opengame',
      studio_id: 'game',
      game_source: 'template',
      template_id: 'stack-tower',
      mcp_client: 'codex',
      action: 'copy_and_open',
      has_custom_notes: true,
      outcome: 'success',
    })).toBe(true);

    // Rejects arbitrary raw prompt or plaintext token fields (strict closed schema)
    expect(validProperties(studioEvents, 'opengame_remix_prompt_copy', {
      product_surface: 'opengame',
      studio_id: 'game',
      game_source: 'template',
      template_id: 'stack-tower',
      mcp_client: 'codex',
      action: 'copy_and_open',
      has_custom_notes: true,
      outcome: 'success',
      raw_prompt: 'MUST BE REJECTED',
    })).toBe(false);

    expect(validProperties(studioEvents, 'opengame_mcp_connect_copy', {
      product_surface: 'opengame',
      studio_id: 'game',
      mcp_client: 'codex',
      action: 'copy',
      entry_source: 'mcp_page',
      outcome: 'success',
      token: 'om_pat_secret',
    })).toBe(false);

    const events: string[] = [];
    vi.spyOn(reporting, 'send').mockImplementation(name => { events.push(name); });
    reportOpenGameMcpGuideClick('mcp_page', 'cursor');
    expect(events).toEqual(['opengame_mcp_guide_click']);
  });

  it('contains zero hardcoded production domains in Stage 1 frontend runtime files', () => {
    const filesToCheck = [
      'studio/src/motion/game/GameStudio.tsx',
      'studio/src/motion/game/GameAgentLaunchModal.tsx',
      'studio/src/motion/game/gameClientPrompts.ts',
      'studio/src/motion/game/gameCatalog.ts',
      'studio/src/motion/game/gameTracking.ts',
      'studio/src/motion/SuperAgentPromptPage.tsx',
      'studio/src/motion/mcpClients.ts',
      'studio/src/motion/McpConnectionPage.tsx',
    ];
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
    for (const rel of filesToCheck) {
      const source = readFileSync(resolve(repoRoot, rel), 'utf8');
      expect(source, `${rel} must not hardcode apps.open-design.ai`).not.toContain('apps.open-design.ai');
      expect(source, `${rel} must not hardcode app.open-design.ai`).not.toContain('app.open-design.ai');
    }
  });

  it('aborts pending cached /connect/integration fetches cleanly without unhandled promise rejections (OPEND-6072)', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    vi.resetModules();
    vi.stubEnv('VITEST', '');
    vi.stubEnv('NODE_ENV', 'production');
    let rejectedSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_input: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      rejectedSignal = init?.signal ?? undefined;
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    })));
    try {
      const { useIntegrationInfo } = await import('../useIntegrationInfo');
      function Probe() {
        useIntegrationInfo();
        return null;
      }
      const probeHost = document.createElement('div');
      document.body.append(probeHost);
      const probeRoot = createRoot(probeHost);
      await act(async () => probeRoot.render(<Probe />));
      await act(async () => probeRoot.unmount());
      await new Promise(resolveDelay => setTimeout(resolveDelay, 20));
      probeHost.remove();
      expect(rejectedSignal?.aborted).toBe(true);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('renders uncrushed sort control and high-contrast light-mode genre pills with valid computed styles (OPEND-6068 / OPEND-6069)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.includes('/motion-api/games')) return Response.json({ items: [sampleOfficialTemplate] });
      return Response.json(cloudInfo);
    }));
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
    const style = document.createElement('style');
    style.textContent = [
      readFileSync(resolve(repoRoot, 'packages/design-system/tokens.css'), 'utf8'),
      readFileSync(resolve(repoRoot, 'studio/src/motion/game/gameStudio.css'), 'utf8'),
      readFileSync(resolve(repoRoot, 'studio/src/motion/game/gameComposer.css'), 'utf8'),
    ].join('\n');
    document.head.append(style);
    try {
      await act(async () => {
        root!.render(
          <I18nProvider initialLocale="en">
            <div data-motion-ui="" data-motion-studio="" data-theme="paper">
              <GameStudio
                onExplore={vi.fn()}
                onOpenMcp={vi.fn()}
                onOpenAccountTokens={vi.fn()}
                onOpenSuperAgent={vi.fn()}
              />
            </div>
          </I18nProvider>,
        );
      });
      await act(async () => { await new Promise(resolveDelay => setTimeout(resolveDelay, 0)); });

      const sortLabel = document.querySelector<HTMLLabelElement>('.om-game-filters label.om-field.om-game-sort');
      const sortSelect = sortLabel?.querySelector<HTMLSelectElement>('select');
      expect(sortLabel).not.toBeNull();
      expect(sortSelect).not.toBeNull();
      expect(sortSelect?.options.length).toBeGreaterThanOrEqual(3);

      const labelStyle = getComputedStyle(sortLabel!);
      const selectStyle = getComputedStyle(sortSelect!);
      expect(labelStyle.flexShrink).toBe('0');
      expect(labelStyle.minWidth).toBe('max-content');
      expect(selectStyle.width).toBe('max-content');
      expect(Number.parseFloat(selectStyle.minWidth)).toBeCloseTo(Number.parseFloat(selectStyle.fontSize) * 6.5, 1);
      expect(Number.parseFloat(selectStyle.minWidth)).toBeGreaterThanOrEqual(72);
      expect(selectStyle.whiteSpace).toBe('nowrap');

      const paperRoot = document.querySelector<HTMLElement>('[data-theme="paper"]')!;
      const paperVars = getComputedStyle(paperRoot);
      // The composer pickers are OpenGame's popover art grids; check the Art style grid on the paper theme.
      const stylePill = () => document.querySelector<HTMLButtonElement>('.om-game-hero .om-sa-composer-top-pill[data-menu="game-style"]')!;
      const artOptions = () => [...document.querySelectorAll<HTMLButtonElement>('.om-sa-mode-popover button.om-sa-game-art-option')];
      expect(stylePill().textContent).toBe('Art style');
      // The popover portals out of the studio subtree, as in the app where the theme sits on <html>.
      document.documentElement.setAttribute('data-motion-ui', '');
      document.documentElement.setAttribute('data-motion-studio', '');
      document.documentElement.setAttribute('data-theme', 'paper');
      await act(async () => stylePill().click());
      expect(artOptions()).toHaveLength(gameStyles.length);
      const unselectedBtn = artOptions().find(btn => btn.getAttribute('aria-pressed') === 'false')!;
      expect(unselectedBtn).toBeDefined();
      const restStyle = getComputedStyle(unselectedBtn);
      expect(restStyle.color).toBe(paperVars.getPropertyValue('--motion-muted').trim());
      expect(restStyle.color).not.toBe('rgb(255, 255, 255)');

      const pickedLabel = unselectedBtn.textContent!;
      await act(async () => unselectedBtn.click());
      // Picking a style closes the menu and names the pill after it; reopen it to inspect the pressed option.
      expect(stylePill().textContent).toBe(pickedLabel);
      expect(stylePill().hasAttribute('data-active')).toBe(true);
      await act(async () => stylePill().click());
      const pressedBtn = artOptions().find(btn => btn.textContent === pickedLabel)!;
      expect(pressedBtn.getAttribute('aria-pressed')).toBe('true');
      const pressedStyle = getComputedStyle(pressedBtn);
      expect(pressedStyle.backgroundColor).toBe(paperVars.getPropertyValue('--motion-accent-soft').trim());
      expect(pressedStyle.color).toBe(paperVars.getPropertyValue('--motion-accent').trim());
    } finally {
      document.documentElement.removeAttribute('data-motion-ui');
      document.documentElement.removeAttribute('data-motion-studio');
      document.documentElement.removeAttribute('data-theme');
      style.remove();
    }
  });

  it('consumes requestedGameId on mount so subsequent navigation and ?game URLs are not overwritten', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.includes('/motion-api/games')) return Response.json({ items: [sampleOfficialTemplate, sampleCommunityGame] });
      return Response.json(cloudInfo);
    }));
    history.replaceState(null, '', '/studios/game');
    const onConsume = vi.fn();

    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <GameStudio
            requestedGameId="community-omw-castle-valley"
            onConsumeRequestedGame={onConsume}
            onExplore={vi.fn()}
            onOpenMcp={vi.fn()}
            onOpenAccountTokens={vi.fn()}
            onOpenSuperAgent={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    expect(onConsume).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(location.search).get('game')).toBe('community-omw-castle-valley');

    // Simulate leaving Game Studio after requestedGameId was cleared by RouteViewport,
    // then returning via a URL targeting a different game.
    await act(async () => {
      root!.render(<div />);
    });
    history.replaceState(null, '', '/studios/game?game=community-lanternfall');

    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <GameStudio
            requestedGameId={null}
            onConsumeRequestedGame={onConsume}
            onExplore={vi.fn()}
            onOpenMcp={vi.fn()}
            onOpenAccountTokens={vi.fn()}
            onOpenSuperAgent={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    expect(onConsume).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(location.search).get('game')).toBe('community-lanternfall');

    // Leaving and returning to bare /studios/game stays on the market without reopening the old game.
    await act(async () => {
      root!.render(<div />);
    });
    history.replaceState(null, '', '/studios/game');
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <GameStudio
            requestedGameId={null}
            onConsumeRequestedGame={onConsume}
            onExplore={vi.fn()}
            onOpenMcp={vi.fn()}
            onOpenAccountTokens={vi.fn()}
            onOpenSuperAgent={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    expect(new URLSearchParams(location.search).get('game')).toBeNull();
  });

  it('shows Official template instead of fabricated sample creator handles on monetize and new leaderboards while keeping real community authors', async () => {
    const games: GameCardWithMeta[] = [
      sampleOfficialTemplate,
      sampleCommunityGame,
    ];
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <GameLeaderboards
            games={games}
            getTitle={game => game.title}
            onOpen={vi.fn()}
            onRemix={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    const monetizeAuthors = [...host.querySelectorAll('section[data-board="monetize"] .om-game-board-author')]
      .map(el => el.textContent?.trim());
    expect(monetizeAuthors.length).toBeGreaterThan(0);
    expect(monetizeAuthors.every(label => label === 'Official template')).toBe(true);

    const newRows = [...host.querySelectorAll('section[data-board="new"] .om-game-board-row')];
    const officialRow = newRows.find(row => row.textContent?.includes('Stack Tower'));
    const communityRow = newRows.find(row => row.textContent?.includes('Neon Drift Runner'));
    expect(officialRow?.querySelector('.om-game-board-author')?.textContent?.trim()).toBe('Official template');
    expect(communityRow?.querySelector('.om-game-board-author')?.textContent?.trim()).toBe('IndieCreator');
  });

  it('emits valid #supply funnel and search/action events allowed in cloud tracking', () => {
    const sent: Array<{ event: string; properties: Record<string, unknown> }> = [];
    vi.spyOn(reporting, 'send').mockImplementation(((event: string, properties: Record<string, unknown>) => {
      sent.push({ event, properties });
    }) as typeof reporting.send);

    reportGameMarketCardClick(sampleOfficialTemplate);
    reportGameDetailView(sampleOfficialTemplate);
    reportGameDetailRemixClick(sampleOfficialTemplate);
    reportGameSearchResult('  tower defense  ', 0);
    reportGameActionResult({ action: 'play', outcome: 'success', game: sampleOfficialTemplate });
    reportGameActionResult({ action: 'copy_instruction', outcome: 'success', game: sampleCommunityGame });

    expect(sent.map((entry) => entry.event)).toEqual([
      'ui_click',
      'surface_view',
      'ui_click',
      'game_search_result',
      'game_action_result',
      'game_action_result',
    ]);
    for (const entry of sent) {
      expect(validProperties(studioEvents, entry.event, entry.properties), `${entry.event} ${JSON.stringify(entry.properties)}`).toBe(true);
      expect(CLOUD_ALLOWED_STUDIO_EVENTS.has(entry.event), `${entry.event} should be allowed in cloud tracking`).toBe(true);
      expect(entry.properties.product_surface).toBe('opengame');
    }
    expect(sent[3]!.properties).toMatchObject({
      search_keyword: 'tower defense',
      query_length: 13,
      result_count: 0,
      outcome: 'success',
    });
    expect(sent[4]!.properties).toMatchObject({
      action: 'play',
      outcome: 'success',
      game_id: 'stack-tower',
      game_source: 'template',
      game_genre: 'arcade',
    });
    expect(sent[5]!.properties).toMatchObject({
      action: 'copy_instruction',
      outcome: 'success',
      game_id: 'community-neon-drift',
      game_source: 'external',
      game_genre: 'racing',
    });
  });

  it('does not record play success on cross-origin 404 error-page iframe loads or same-origin 404 responses, and gates cross-origin success on verified game-ready postMessage', async () => {
    const sent: Array<{ event: string; properties: Record<string, unknown> }> = [];
    vi.spyOn(reporting, 'send').mockImplementation(((event: string, properties: Record<string, unknown>) => {
      sent.push({ event, properties });
    }) as typeof reporting.send);

    // 1. Cross-origin static play host returning a 404 HTML error page still fires iframe load.
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.includes('/motion-api/games')) {
        return Response.json({
          games: [sampleOfficialTemplate],
          playOrigin: 'https://play.example.test',
        });
      }
      if (input.includes('https://play.example.test/')) {
        return new Response('<html><body>404 Not Found</body></html>', { status: 404, headers: { 'content-type': 'text/html' } });
      }
      return Response.json(cloudInfo);
    }));

    history.replaceState(null, '', '/?game=stack-tower');
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <GameStudio
            onExplore={vi.fn()}
            onOpenMcp={vi.fn()}
            onOpenAccountTokens={vi.fn()}
            onOpenSuperAgent={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await flush();

    const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="Stack Tower"]');
    expect(iframe).not.toBeNull();
    expect(iframe!.src).toBe('https://play.example.test/games/stack-tower/index.html');

    await act(async () => {
      iframe!.dispatchEvent(new Event('load'));
    });
    await flush();

    const playEvents = () => sent.filter((entry) => entry.event === 'game_action_result' && entry.properties.action === 'play');
    expect(playEvents().map((entry) => entry.properties.outcome)).toEqual(['unknown']);

    // Untrusted origin or wrong source must NOT promote to play success.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://evil.example.test',
        source: iframe!.contentWindow,
        data: { type: 'openmotion:game-ready' },
      }));
      window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://play.example.test',
        source: window,
        data: { type: 'openmotion:game-ready' },
      }));
    });
    expect(playEvents().map((entry) => entry.properties.outcome)).toEqual(['unknown']);

    // Verified ready signal from the exact iframe window & expected origin records play success once.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://play.example.test',
        source: iframe!.contentWindow,
        data: { type: 'openmotion:game-ready' },
      }));
      window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://play.example.test',
        source: iframe!.contentWindow,
        data: { type: 'openmotion:game-ready' },
      }));
    });
    expect(playEvents().map((entry) => entry.properties.outcome)).toEqual(['unknown', 'success']);

    // 2. Same-origin playable URL returning HTTP 404 must record play failure (never success).
    sent.length = 0;
    setRuntimeGamePlayOrigin(null);
    act(() => root!.unmount());
    root = createRoot(host);
    const sameOriginTemplate: GameCardWithMeta = {
      ...sampleOfficialTemplate,
      id: 'missing-template',
      title: 'Missing Template',
      playUrl: '/api/games/missing-template/play/',
    };
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.split('?')[0].endsWith('/motion-api/games')) {
        return Response.json({ games: [sameOriginTemplate], playOrigin: null });
      }
      if (input.includes('/motion-api/games/missing-template/play/')) {
        return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/html' } });
      }
      return Response.json(cloudInfo);
    }));
    history.replaceState(null, '', '/?game=missing-template');
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <GameStudio
            onExplore={vi.fn()}
            onOpenMcp={vi.fn()}
            onOpenAccountTokens={vi.fn()}
            onOpenSuperAgent={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await flush();

    const sameOriginFrame = document.querySelector<HTMLIFrameElement>('iframe[title="Missing Template"]');
    expect(sameOriginFrame).not.toBeNull();
    await act(async () => {
      sameOriginFrame!.dispatchEvent(new Event('load'));
    });
    await flush();

    expect(playEvents().map((entry) => entry.properties.outcome)).toEqual(['failure']);
    for (const entry of playEvents()) {
      expect(validProperties(studioEvents, entry.event, entry.properties)).toBe(true);
    }

    // 3. If verified openmotion:game-ready arrives BEFORE iframe load, onLoad must not emit a trailing 'unknown'.
    sent.length = 0;
    act(() => root!.unmount());
    root = createRoot(host);
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.includes('/motion-api/games')) {
        return Response.json({
          games: [sampleOfficialTemplate],
          playOrigin: 'https://play.example.test',
        });
      }
      return Response.json(cloudInfo);
    }));
    history.replaceState(null, '', '/?game=stack-tower');
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <GameStudio
            onExplore={vi.fn()}
            onOpenMcp={vi.fn()}
            onOpenAccountTokens={vi.fn()}
            onOpenSuperAgent={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await flush();

    const readyFirstFrame = document.querySelector<HTMLIFrameElement>('iframe[title="Stack Tower"]');
    expect(readyFirstFrame).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://play.example.test',
        source: readyFirstFrame!.contentWindow,
        data: { type: 'openmotion:game-ready' },
      }));
      readyFirstFrame!.dispatchEvent(new Event('load'));
    });
    await flush();
    expect(playEvents().map((entry) => entry.properties.outcome)).toEqual(['success']);
  });
});

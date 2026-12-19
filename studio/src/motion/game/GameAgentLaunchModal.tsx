import { Dialog } from '@base-ui/react/dialog';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameCard, GameGenre, GameSetting, GameStyle } from '../../../../shared/game-contract';
import { StudioToastViewport } from '../../components/StudioToastViewport';
import { useToast } from '../../hooks/useToast';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { copyTextToClipboard } from '../../utils/clipboard';
import { McpClientAvatar } from '../McpClientAvatar';
import { gameMcpClients, type GameMcpClientId } from '../mcpClients';
import { useIntegrationInfo } from '../useIntegrationInfo';
import {
  buildClientLaunchAction,
  buildCommunityInspirationPrompt,
  buildGameClientConfigs,
  buildGameConnectPrompt,
  buildNewGamePrompt,
  buildOfficialTemplateRemixPrompt,
  MAX_PROTOCOL_PROMPT_CHARS,
  resolveGameMcpEndpoints,
  type PromptLocale,
} from './gameClientPrompts';
import {
  reportGameActionResult,
  reportOpenGameMcpConnectCopy,
  reportOpenGameRemixPromptCopy,
  type OpenGameMcpConnectEntrySource,
} from './gameTracking';
import './gameAgentLaunchModal.css';

export type GameCardMeta = GameCard & {
  tags?: string[];
  topEarning?: boolean;
};

export type GameAgentLaunchTarget =
  | {
      kind: 'connect';
      entrySource: OpenGameMcpConnectEntrySource;
    }
  | {
      kind: 'new-game';
      brief: string;
      genre: GameGenre | null;
      style: GameStyle | null;
      setting: GameSetting | null;
      orientation: 'landscape' | 'portrait';
      playableAd: boolean;
    }
  | {
      kind: 'official-remix';
      game: GameCardMeta;
      isTopEarning?: boolean;
    }
  | {
      kind: 'community-remix';
      game: GameCardMeta;
      structuredBrief?: unknown;
    };

function triggerProtocolUri(uri: string): void {
  const link = document.createElement('a');
  link.href = uri;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Unified Multi-Client Launch Modal for OpenGame Stage 1 (5 platforms + Cursor; ChatGPT hidden).
 * Always copies to clipboard FIRST, then launches the local desktop client when supported.
 * Gracefully degrades to empty-session launch + paste hint if prompt > ~3,200 chars, and expands
 * a read-only select-all textarea if the Clipboard API is blocked.
 */
export function GameAgentLaunchModal({
  target,
  onClose,
  onOpenAccountTokens,
  onNotify,
  initialClient = 'codex',
}: {
  target: GameAgentLaunchTarget;
  onClose: () => void;
  onOpenAccountTokens?: () => void;
  onNotify?: (message: string, tone: 'info' | 'error') => void;
  initialClient?: GameMcpClientId;
}) {
  const { t, locale } = useI18n();
  const promptLocale: PromptLocale = locale === 'zh-CN' ? 'zh-CN' : 'en';
  const fallbackToast = useToast();
  const { info } = useIntegrationInfo();
  const [clientId, setClientId] = useState<GameMcpClientId>(initialClient);
  const [customNotes, setCustomNotes] = useState('');
  const [clipboardFallback, setClipboardFallback] = useState<string | null>(null);
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const clientsListRef = useRef<HTMLDivElement>(null);

  const endpoints = useMemo(() => resolveGameMcpEndpoints(info), [info]);
  const configs = useMemo(() => buildGameClientConfigs(info, promptLocale), [info, promptLocale]);

  const prompt = useMemo(() => {
    if (target.kind === 'connect') {
      return buildGameConnectPrompt({
        mcpUrl: endpoints.mcpUrl,
        installGuideUrl: endpoints.installGuideUrl,
        clientId,
        locale: promptLocale,
      });
    }
    if (target.kind === 'new-game') {
      return buildNewGamePrompt({
        mcpUrl: endpoints.mcpUrl,
        installGuideUrl: endpoints.installGuideUrl,
        brief: target.brief,
        genre: target.genre,
        style: target.style,
        setting: target.setting,
        orientation: target.orientation,
        playableAd: target.playableAd,
        locale: promptLocale,
      });
    }
    if (target.kind === 'official-remix') {
      return buildOfficialTemplateRemixPrompt({
        mcpUrl: endpoints.mcpUrl,
        installGuideUrl: endpoints.installGuideUrl,
        templateId: target.game.id,
        title: target.game.i18n?.[locale]?.title ?? target.game.title,
        genre: target.game.genre,
        style: target.game.style,
        setting: target.game.setting,
        orientation: target.game.orientation,
        customNotes,
        locale: promptLocale,
      });
    }
    return buildCommunityInspirationPrompt({
      mcpUrl: endpoints.mcpUrl,
      installGuideUrl: endpoints.installGuideUrl,
      title: target.game.i18n?.[locale]?.title ?? target.game.title,
      author: target.game.external?.author ?? 'original creator',
      postUrl: target.game.external?.postUrl,
      description: target.game.i18n?.[locale]?.description ?? target.game.description,
      genre: target.game.genre,
      style: target.game.style,
      orientation: target.game.orientation,
      customNotes,
      structuredBrief: target.structuredBrief,
      locale: promptLocale,
    });
  }, [target, endpoints, clientId, promptLocale, locale, customNotes]);

  const launchAction = useMemo(() => buildClientLaunchAction(clientId, prompt), [clientId, prompt]);

  useEffect(() => {
    setClipboardFallback(null);
  }, [clientId, target]);

  useEffect(() => {
    const activeTab = clientsListRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (activeTab && typeof activeTab.scrollIntoView === 'function') {
      activeTab.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  }, [clientId]);

  useEffect(() => {
    if (clipboardFallback && fallbackRef.current) {
      fallbackRef.current.focus();
      fallbackRef.current.select();
    }
  }, [clipboardFallback]);

  useEffect(() => {
    setCustomNotes('');
  }, [target]);

  const reportCopyOrLaunch = (
    action: 'copy' | 'copy_and_open',
    outcome: 'success' | 'fallback_manual' | 'failure',
  ) => {
    if (target.kind === 'connect') {
      reportOpenGameMcpConnectCopy({
        mcpClient: clientId,
        action,
        entrySource: target.entrySource,
        outcome,
      });
      return;
    }
    if (target.kind === 'new-game') {
      reportOpenGameRemixPromptCopy({
        gameSource: 'new_brief',
        mcpClient: clientId,
        action,
        hasCustomNotes: Boolean(target.brief.trim()),
        outcome,
        genre: target.genre,
        orientation: target.orientation,
        playableAd: target.playableAd,
      });
      reportGameActionResult({ action: 'copy_instruction', outcome });
      return;
    }
    if (target.kind === 'official-remix') {
      reportOpenGameRemixPromptCopy({
        gameSource: 'template',
        mcpClient: clientId,
        action,
        hasCustomNotes: Boolean(customNotes.trim()),
        outcome,
        templateId: target.game.id,
        isTopEarning: Boolean(target.isTopEarning),
        genre: target.game.genre,
        orientation: target.game.orientation ?? 'landscape',
        playableAd: Boolean(target.game.playableAd),
      });
      reportGameActionResult({ action: 'copy_instruction', outcome, game: target.game });
      return;
    }
    reportOpenGameRemixPromptCopy({
      gameSource: 'community',
      mcpClient: clientId,
      action,
      hasCustomNotes: Boolean(customNotes.trim()),
      outcome,
      templateId: target.game.id,
      isTopEarning: false,
      genre: target.game.genre,
      orientation: target.game.orientation ?? 'landscape',
      playableAd: false,
    });
    reportGameActionResult({ action: 'copy_instruction', outcome, game: target.game });
  };

  const notifyToast = (message: string, tone: 'info' | 'error') => {
    if (onNotify) {
      onNotify(message, tone);
      return;
    }
    fallbackToast.showToast(message, tone, 'feedback');
  };

  /** Always write to clipboard FIRST, then launch protocol URI when requested. */
  const executePromptAction = async (mode: 'copy' | 'copy_and_open') => {
    const copied = await copyTextToClipboard(prompt);
    if (!copied) {
      setClipboardFallback(prompt);
      reportCopyOrLaunch(mode, 'fallback_manual');
      notifyToast(t('Clipboard access was blocked. Select and copy the prompt below.'), 'error');
      return;
    }

    setClipboardFallback(null);
    if (mode === 'copy_and_open' && launchAction) {
      triggerProtocolUri(launchAction.uri);
      if (launchAction.degradedToEmptySession) {
        notifyToast(
          t('Prompt copied to clipboard. Because it exceeds {limit} characters, an empty session was opened — press Cmd/Ctrl+V to paste.', { limit: MAX_PROTOCOL_PROMPT_CHARS }),
          'info',
        );
      } else {
        notifyToast(t('Prompt copied and client launch triggered. If the app did not open, paste directly in your Agent.'), 'info');
      }
      reportCopyOrLaunch('copy_and_open', 'success');
      return;
    }
    notifyToast(t('Prompt copied to clipboard. Paste it into your local Agent.'), 'info');
    reportCopyOrLaunch('copy', 'success');
  };

  const handleCopyConfig = async (snippet: string, label: string) => {
    const ok = await copyTextToClipboard(snippet);
    if (ok) {
      notifyToast(t('{label} copied to clipboard.', { label }), 'info');
    } else {
      setClipboardFallback(snippet);
      notifyToast(t('Clipboard access was blocked. Select and copy the text below.'), 'error');
    }
  };

  const modalTitle =
    target.kind === 'connect'
      ? t('Connect OpenGame Cloud MCP')
      : target.kind === 'new-game'
        ? t('Build your game in a local Agent')
        : target.kind === 'official-remix'
          ? t('Remix official template in a local Agent')
          : t('Create an original remake inspired by this game');

  const modalSubtitle =
    target.kind === 'connect'
      ? t('Connect your local Agent to OpenDesign Cloud MCP for 375+ official templates, 2D/3D free assets, 21 game dev guides, and cloud multimodal generation.')
      : t('We copy the full instruction to your clipboard first, then hand it off to your local Agent. First-time users authenticate via web OAuth or Personal Access Token automatically.');

  const setupExpandedByDefault =
    clientId === 'workbuddy' || clientId === 'doubao' || clientId === 'desktop' || clientId === 'cursor';

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="om-game-launch-backdrop" />
        <Dialog.Popup
          className="om-game-launch-dialog"
          data-feedback-modal=""
          data-testid="game-agent-launch-modal"
          aria-label={modalTitle}
          onKeyDown={event => event.stopPropagation()}
        >
          <header className="om-game-launch-header">
            <div className="om-game-launch-heading">
              <h2>{modalTitle}</h2>
              <p>{modalSubtitle}</p>
            </div>
            <IconButton
              variant="ghost"
              className="motion-icon-button"
              aria-label={t('Close')}
              onClick={onClose}
              icon={<RemixIcon name="close-line" size={18} />}
            />
          </header>

          <div className="om-game-launch-body">
            {target.kind === 'official-remix' && (
              <div className="om-game-launch-context" data-testid="game-modal-official-context">
                <RemixIcon name="gamepad-line" size={16} />
                <strong>{target.game.i18n?.[locale]?.title ?? target.game.title}</strong>
                <code>{target.game.id}</code>
                <span className="om-badge">{t('Official template')}</span>
              </div>
            )}

            {target.kind === 'community-remix' && (
              <div className="om-game-launch-context" data-testid="game-modal-community-context">
                <RemixIcon name="sparkling-line" size={16} />
                <span>
                  {t('Original remake inspired by {title} (credited to {author}; no source code copied).', {
                    title: target.game.i18n?.[locale]?.title ?? target.game.title,
                    author: target.game.external?.author ?? 'original creator',
                  })}
                </span>
              </div>
            )}

            <div ref={clientsListRef} className="om-game-launch-clients" role="tablist" aria-label={t('Choose your local Agent')}>
              {gameMcpClients.map(client => (
                <Button
                  key={client.id}
                  type="button"
                  variant="plain"
                  role="tab"
                  className="om-game-launch-client-tab"
                  aria-selected={clientId === client.id}
                  data-client-id={client.id}
                  onClick={() => setClientId(client.id)}
                >
                  <span className="om-game-launch-client-ico">
                    <McpClientAvatar client={client} inDock />
                  </span>
                  <span>{t(client.name)}</span>
                </Button>
              ))}
            </div>

            {clientId === 'desktop' && (
              <div className="om-game-launch-warning" role="note" data-testid="claude-desktop-disk-warning">
                <div className="om-game-launch-warning-title">
                  <RemixIcon name="error-warning-line" size={16} />
                  <span>{t('Claude Desktop cannot write local game files by default')}</span>
                </div>
                <span>
                  {t('OpenGame builds and previews playable games in your local workspace directory. We recommend switching to Codex, Claude Code, or Cursor for full local disk write support.')}
                </span>
                <div className="om-game-launch-warning-actions">
                  <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => setClientId('codex')}>
                    {t('Switch to Codex')}
                  </Button>
                  <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => setClientId('claude')}>
                    {t('Switch to Claude Code')}
                  </Button>
                  <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => setClientId('cursor')}>
                    {t('Switch to Cursor')}
                  </Button>
                </div>
              </div>
            )}

            {(target.kind === 'official-remix' || target.kind === 'community-remix') && (
              <div className="om-game-launch-notes">
                <label htmlFor="om-game-remix-notes">{t('Custom remix instructions (optional)')}</label>
                <textarea
                  id="om-game-remix-notes"
                  maxLength={8000}
                  value={customNotes}
                  onChange={event => setCustomNotes(event.target.value)}
                  placeholder={t('e.g. Change the art style to cyberpunk neon, add a boss wave at level 3, or adapt for 9:16 portrait touch controls')}
                />
              </div>
            )}

            <div className="om-game-launch-actions">
              {clientId === 'codex' && (
                <>
                  <Button
                    type="button"
                    variant="plain"
                    className="om-game-launch-cta-primary"
                    data-testid="game-modal-primary-cta"
                    onClick={() => void executePromptAction('copy_and_open')}
                  >
                    <RemixIcon name="external-link-line" size={15} />
                    <span>{t('Copy & Open in Codex')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="plain"
                    className="om-game-launch-cta-secondary"
                    data-testid="game-modal-copy-only-cta"
                    onClick={() => void executePromptAction('copy')}
                  >
                    <RemixIcon name="file-copy-line" size={15} />
                    <span>{t('Copy Prompt Only')}</span>
                  </Button>
                </>
              )}

              {clientId === 'claude' && (
                <>
                  <Button
                    type="button"
                    variant="plain"
                    className="om-game-launch-cta-primary"
                    data-testid="game-modal-primary-cta"
                    onClick={() => void executePromptAction('copy')}
                  >
                    <RemixIcon name="file-copy-line" size={15} />
                    <span>{t('Copy Prompt (Recommended)')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="plain"
                    className="om-game-launch-cta-secondary"
                    data-testid="game-modal-launch-secondary-cta"
                    onClick={() => void executePromptAction('copy_and_open')}
                  >
                    <RemixIcon name="terminal-box-line" size={15} />
                    <span>{t('Open in Claude Code')}</span>
                  </Button>
                </>
              )}

              {clientId === 'cursor' && (
                <>
                  <Button
                    type="button"
                    variant="plain"
                    className="om-game-launch-cta-primary"
                    data-testid="game-modal-primary-cta"
                    onClick={() => void executePromptAction('copy_and_open')}
                  >
                    <RemixIcon name="external-link-line" size={15} />
                    <span>{t('Copy & Open in Cursor')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="plain"
                    className="om-game-launch-cta-secondary"
                    data-testid="game-modal-copy-only-cta"
                    onClick={() => void executePromptAction('copy')}
                  >
                    <RemixIcon name="file-copy-line" size={15} />
                    <span>{t('Copy Prompt Only')}</span>
                  </Button>
                </>
              )}

              {(clientId === 'deepseek' || clientId === 'workbuddy' || clientId === 'doubao' || clientId === 'desktop' || clientId === 'mcp') && (
                <Button
                  type="button"
                  variant="plain"
                  className="om-game-launch-cta-primary"
                  data-testid="game-modal-primary-cta"
                  onClick={() => void executePromptAction('copy')}
                >
                  <RemixIcon name="file-copy-line" size={15} />
                  <span>{t('Copy Prompt')}</span>
                </Button>
              )}
            </div>

            {clipboardFallback && (
              <div className="om-game-launch-fallback" data-testid="game-modal-clipboard-fallback">
                <label htmlFor="om-game-clipboard-fallback">
                  {t('Clipboard API is unavailable. Select all and copy manually:')}
                </label>
                <textarea
                  id="om-game-clipboard-fallback"
                  ref={fallbackRef}
                  readOnly
                  value={clipboardFallback}
                  onFocus={event => event.currentTarget.select()}
                />
              </div>
            )}

            <details className="om-game-launch-setup" key={clientId} open={setupExpandedByDefault}>
              <summary>
                <span>{t('Cloud MCP setup & configuration ({endpoint})', { endpoint: endpoints.mcpUrl })}</span>
                <RemixIcon name="arrow-down-s-line" size={16} />
              </summary>

              <div className="om-game-launch-setup-body">
                <p className="om-muted">{t('You can keep using local OpenMotion. Check for existing MCP entries before applying this setup. Back up existing settings and replace a same-name conflict only with your explicit consent. Keep plugins installed; use a separate profile if tools conflict.')}</p>
                {clientId === 'cursor' && (
                  <>
                    <pre className="om-game-launch-code">{configs.cursorJson}</pre>
                    <div className="om-game-launch-setup-actions">
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.cursorJson, t('Cursor config'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy configuration')}</span>
                      </Button>
                    </div>
                  </>
                )}

                {clientId === 'codex' && (
                  <>
                    <pre className="om-game-launch-code">{configs.codexCli}</pre>
                    <div className="om-game-launch-setup-actions">
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.codexCli, t('Codex commands'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy commands')}</span>
                      </Button>
                    </div>
                  </>
                )}

                {clientId === 'claude' && (
                  <>
                    <p className="om-muted">
                      {t('Register the Streamable HTTP MCP server in your terminal, then paste the prompt above in Claude Code.')}
                    </p>
                    <pre className="om-game-launch-code">{configs.claudeCli}</pre>
                    <div className="om-game-launch-setup-actions">
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.claudeCli, t('Claude Code commands'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy commands')}</span>
                      </Button>
                    </div>
                  </>
                )}

                {clientId === 'deepseek' && (
                  <>
                    <p className="om-muted">
                      {t('DeepSeek Harness connects via Streamable HTTP + Personal Access Token (OPENMOTION_TOKEN). Generate a token in Account Settings and merge this YAML snippet.')}
                    </p>
                    <pre className="om-game-launch-code" data-testid="dsh-pat-config">{configs.dshYaml}</pre>
                    <div className="om-game-launch-setup-actions">
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.dshYaml, t('DSH YAML config'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy YAML config')}</span>
                      </Button>
                      {onOpenAccountTokens && (
                        <Button type="button" variant="plain" className="om-game-launch-cta-secondary" data-testid="dsh-pat-settings-link" onClick={onOpenAccountTokens}>
                          <RemixIcon name="lock-line" size={14} />
                          <span>{t('Account Settings → Personal Access Token')}</span>
                        </Button>
                      )}
                    </div>
                  </>
                )}

                {clientId === 'workbuddy' && (
                  <>
                    <div className="om-game-launch-highlight" data-testid="workbuddy-pat-fallback">
                      <div className="om-game-launch-highlight-copy">
                        <strong>{t('WorkBuddy setup & PAT fallback')}</strong>
                        <span className="om-muted">
                          {t('Config file path: {path}. After adding openmotion, open MCP Server Management → openmotion → Trust to activate it. If OAuth fails in WorkBuddy, use the Personal Access Token (PAT) config below.', {
                            path: configs.workbuddyPath,
                          })}
                        </span>
                      </div>
                      {onOpenAccountTokens && (
                        <Button type="button" variant="plain" className="om-game-launch-cta-primary" data-testid="workbuddy-pat-settings-link" onClick={onOpenAccountTokens}>
                          <RemixIcon name="lock-line" size={14} />
                          <span>{t('Generate PAT')}</span>
                        </Button>
                      )}
                    </div>
                    <strong className="om-subtitle">{t('Option 1: Streamable HTTP with PAT (Recommended fallback)')}</strong>
                    <pre className="om-game-launch-code">{configs.workbuddyPatJson}</pre>
                    <strong className="om-subtitle">{t('Option 2: Streamable HTTP with OAuth 2.1')}</strong>
                    <pre className="om-game-launch-code">{configs.workbuddyOauthJson}</pre>
                    <div className="om-game-launch-setup-actions">
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.workbuddyPatJson, t('WorkBuddy PAT config'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy PAT config')}</span>
                      </Button>
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.workbuddyOauthJson, t('WorkBuddy OAuth config'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy OAuth config')}</span>
                      </Button>
                    </div>
                  </>
                )}

                {clientId === 'doubao' && (
                  <>
                    <div className="om-game-launch-highlight" data-testid="doubao-http-guide">
                      <div className="om-game-launch-highlight-copy">
                        <strong>{t('Doubao Work Streamable HTTP checklist')}</strong>
                        <span className="om-muted">
                          {t('Connect using Streamable HTTP transport with OAuth 2.1 or a Personal Access Token Bearer header.')}
                        </span>
                      </div>
                    </div>
                    <ol className="om-game-launch-checklist">
                      <li>{t('Transport type: Streamable HTTP')}</li>
                      <li>{t('Endpoint URL: {endpoint}', { endpoint: endpoints.mcpUrl })}</li>
                      <li>{t('Auth: OAuth 2.1 auto-discovery or Authorization: Bearer <PAT>')}</li>
                    </ol>
                    <pre className="om-game-launch-code">{configs.doubaoJson}</pre>
                    <div className="om-game-launch-setup-actions">
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.doubaoJson, t('Doubao Work config'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy configuration')}</span>
                      </Button>
                      {onOpenAccountTokens && (
                        <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={onOpenAccountTokens}>
                          <RemixIcon name="lock-line" size={14} />
                          <span>{t('Account Settings → Personal Access Token')}</span>
                        </Button>
                      )}
                    </div>
                  </>
                )}

                {clientId === 'desktop' && (
                  <>
                    <p className="om-muted">
                      {t('If you still want to browse game templates or search free 2D/3D assets in Claude Desktop, add a manual Custom Connector below:')}
                    </p>
                    <pre className="om-game-launch-code">{configs.claudeDesktopGuide}</pre>
                    <div className="om-game-launch-setup-actions">
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.claudeDesktopGuide, t('Connector instructions'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy connector instructions')}</span>
                      </Button>
                    </div>
                  </>
                )}

                {clientId === 'mcp' && (
                  <>
                    <p className="om-muted">
                      {t('Merge this Streamable HTTP configuration into VS Code, Windsurf, or any MCP-compatible client, and supply a Personal Access Token if your client does not support OAuth 2.1.')}
                    </p>
                    <pre className="om-game-launch-code">{configs.genericJson}</pre>
                    <div className="om-game-launch-setup-actions">
                      <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={() => void handleCopyConfig(configs.genericJson, t('MCP config'))}>
                        <RemixIcon name="file-copy-line" size={14} />
                        <span>{t('Copy configuration')}</span>
                      </Button>
                      {onOpenAccountTokens && (
                        <Button type="button" variant="plain" className="om-game-launch-cta-secondary" onClick={onOpenAccountTokens}>
                          <RemixIcon name="lock-line" size={14} />
                          <span>{t('Account Settings → Personal Access Token')}</span>
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </details>

            <details className="om-game-launch-prompt-preview">
              <summary>{t('Preview instruction text ({count} chars)', { count: prompt.length })}</summary>
              <pre className="om-game-launch-code">{prompt}</pre>
            </details>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
      {!onNotify && <StudioToastViewport {...fallbackToast} />}
    </Dialog.Root>
  );
}

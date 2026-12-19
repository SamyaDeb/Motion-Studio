import { useRef, useState, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { LOCAL_TOKEN_PLACEHOLDER, localAgentSetup, type LocalAgentClient } from '../../../shared/local-agent';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useI18n, useRouteDocumentTitle } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { copyTextToClipboard } from '../utils/clipboard';
import { brand } from '../../../packages/design-system/index.js';
import { gatewayRequest } from './gatewayClient';
import { useOptionalWorkspaceChrome } from './WorkspaceChromeContext';
import './localAgentPage.css';

const CLIENTS: readonly (readonly [LocalAgentClient, string])[] = [['claude', 'Claude Code'], ['codex', 'Codex'], ['other', 'Other MCP clients']];

/** Connects an agent on this computer to this app. There is no account here, so the person makes the token on this page. */
export function LocalAgentPage({ inSettings = false, breadcrumb }: { inSettings?: boolean; breadcrumb?: ReactNode }) {
  const { t } = useI18n();
  const toast = useToast();
  const chrome = useOptionalWorkspaceChrome();
  const [client, setClient] = useState<LocalAgentClient>('claude');
  const [token, setToken] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const busy = useRef(false);
  useRouteDocumentTitle(inSettings ? null : `${t('Connect Agent')} — ${brand.motionStudio.name}`);
  const name = CLIENTS.find(([id]) => id === client)![1];
  const setup = localAgentSetup(client, window.location.origin, token ?? LOCAL_TOKEN_PLACEHOLDER);
  const create = async () => {
    if (busy.current) return;
    busy.current = true;
    setCreating(true);
    try {
      const made = await gatewayRequest<{ token: string }>('tokens', 'POST', { name: t(name), expiresInDays: 90 });
      setToken(made.token);
    } catch { toast.showToast(t('Could not create token'), 'error', 'feedback'); } finally { busy.current = false; setCreating(false); }
  };
  const copy = async (text: string) => {
    const copied = await copyTextToClipboard(text).catch(() => false);
    toast.showToast(t(copied ? 'Copied to clipboard' : 'Could not copy. Select and copy the text manually.'), copied ? 'info' : 'error', 'feedback');
  };
  const Container = inSettings ? 'section' : 'main';
  return <Container className="om-local-agent" data-in-settings={inSettings || undefined} aria-labelledby="local-agent-title">
    {breadcrumb}
    <header>
      <h1 id="local-agent-title" className="om-title">{t('Connect your own agent')}</h1>
      <p className="om-muted">{t('Making and changing films with Codex works without this page. Connect an agent here if you want to work on your films from its own window.')}</p>
    </header>
    <div className="om-choice-tabs" role="group" aria-label={t('Agent')}>
      {CLIENTS.map(([id, label]) => <Button key={id} variant="plain" className="om-nav-item" aria-pressed={client === id} onClick={() => { setClient(id); setToken(null); }}>{t(label)}</Button>)}
    </div>
    <ol className="om-local-agent-steps">
      <li className="om-card om-card-stack">
        <h2 className="om-subtitle">{t('1. Create a token')}</h2>
        <p className="om-muted">{t('The token lets this agent read and change every project in this app. It ends after 90 days, and you can revoke it before that.')}</p>
        {token
          ? <p role="status">{t('The token is in the command below. It is shown only once.')}</p>
          : <Button variant="ghost" className="om-button h-auto" data-primary disabled={creating} onClick={() => void create()}><RemixIcon name="lock-line" size={16} />{t(creating ? 'Creating token…' : 'Create token')}</Button>}
        {chrome && <Button variant="plain" className="om-text-link" onClick={chrome.openAccountSettings}>{t('See and revoke your tokens')}</Button>}
      </li>
      <li className="om-card om-card-stack">
        <h2 className="om-subtitle">{t(client === 'other' ? '2. Add this to the settings of your MCP client' : '2. Run this in a terminal')}</h2>
        <pre className="om-inset" tabIndex={0} aria-label={t('Connection command')}><code>{setup.add}</code></pre>
        <div className="om-settings-actions">
          <Button variant="ghost" className="om-button h-auto" data-primary={Boolean(token) || undefined} disabled={!token} onClick={() => void copy(setup.add)}><RemixIcon name="file-copy-line" size={16} />{t('Copy')}</Button>
          {!token && <span className="om-muted">{t('Create the token first.')}</span>}
        </div>
        {client === 'codex' && <p className="om-muted">{t('Codex reads the token from this terminal window. In a new window, run the first line again.')}</p>}
      </li>
      <li className="om-card om-card-stack">
        <h2 className="om-subtitle">{t('3. Try it')}</h2>
        <p className="om-muted">{t('Open a new chat in the agent and send:')}</p>
        <p className="om-inset">{t('List my Motion Studio projects.')}</p>
        {setup.check && <p className="om-muted">{t('To check the connection:')} <code>{setup.check}</code></p>}
        {setup.remove && <p className="om-muted">{t('To remove it:')} <code>{setup.remove}</code></p>}
      </li>
    </ol>
    <section className="om-local-agent-notes" aria-label={t('Good to know')}>
      <h2 className="om-subtitle">{t('Good to know')}</h2>
      <ul>
        <li>{t('Motion Studio must be running, and the agent must be on this computer.')}</li>
        <li>{t('This app does not ask before such an agent saves. Every save is a version that you can go back to.')}</li>
        <li>{t('The agent cannot generate pictures, video or audio here. It uses your own files.')}</li>
      </ul>
    </section>
    <StudioToastViewport {...toast} />
  </Container>;
}

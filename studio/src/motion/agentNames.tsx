import { Button } from 'open-design-ui/button';
import { createContext, useCallback, useContext, useMemo } from 'react';
import { AGENT_NAMES, AGENT_PROVIDERS, type AgentAccess, type AgentProvider } from '../../../shared/agent-runs';
import { useI18n } from '../i18n/I18n';
import { Toggle } from './settingsPrimitives';

type Translate = ReturnType<typeof useI18n>['t'];

/** The agent the surrounding place is about: the one picked, or the one a run used. */
export const AgentContext = createContext<AgentProvider>('codex');

/** `t` with the agent's product name as {agent} and whose plan it uses as {plan}. Names are never translated. */
export function useAgentT(agent?: AgentProvider) {
  const i18n = useI18n();
  const around = useContext(AgentContext);
  // A run stored before there was a choice was made by Codex.
  const names = AGENT_NAMES[agent ?? around] ?? AGENT_NAMES.codex;
  const t = useCallback<Translate>((message, values, context) => i18n.t(message, { ...names, ...values }, context), [i18n, names]);
  return useMemo(() => ({ ...i18n, t }), [i18n, t]);
}

/** Which of the person's own agents makes the film. Each uses its own plan on this computer. */
export function AgentPicker({ agent, onChange, disabled }: { agent: AgentProvider; onChange: (agent: AgentProvider) => void; disabled?: boolean }) {
  const { t } = useI18n();
  return <div className="om-agent-actions" role="radiogroup" aria-label={t('Agent')}>
    {AGENT_PROVIDERS.map(id => <Button key={id} type="button" variant="ghost" className="om-button h-auto" role="radio" aria-checked={agent === id}
      data-primary={agent === id ? true : undefined} disabled={disabled} onClick={() => onChange(id)}>{AGENT_NAMES[id].agent}</Button>)}
  </div>;
}

/**
 * Full access for the next run: the agent's own commands, files, web and skills in a working folder for this film,
 * and every OpenMotion tool. Off by default. Each command and change is still put to the person.
 */
export function AccessToggle({ access, onChange, disabled }: { access: AgentAccess; onChange: (access: AgentAccess) => void; disabled?: boolean }) {
  const { t } = useAgentT();
  return <div className="om-settings-row">
    <div><span>{t('Full access')}</span>
      <p className="om-muted">{t(access === 'full'
        ? '{agent} can also run commands, use files in a folder for this film, the web, your skills and every OpenMotion tool. It asks you before each command and change.'
        : '{agent} uses only OpenMotion\'s tools for this film. Turn on full access to let it run commands, for example to make music or sound effects.')}</p></div>
    <Toggle label={t('Full access')} checked={access === 'full'} disabled={disabled} onChange={on => onChange(on ? 'full' : 'safe')} />
  </div>;
}

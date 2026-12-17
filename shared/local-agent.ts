/**
 * How an agent on this computer connects to Motion Studio. The address is the app's own, and the person makes the token
 * in the app. The hosted product has its own guide, which does not apply here: nothing is signed in to or installed.
 */
export const LOCAL_AGENT_NAME = 'motion-studio';
export const LOCAL_TOKEN_VARIABLE = 'MOTION_STUDIO_TOKEN';
export const LOCAL_TOKEN_PLACEHOLDER = 'YOUR_TOKEN';
export type LocalAgentClient = 'claude' | 'codex' | 'other';

export interface LocalAgentSetup { add: string; check: string | null; remove: string | null }

export function localAgentSetup(client: LocalAgentClient, origin: string, token = LOCAL_TOKEN_PLACEHOLDER): LocalAgentSetup {
  const url = `${origin.replace(/\/+$/, '')}/mcp`;
  if (client === 'claude') return {
    add: `claude mcp add --transport http --scope user ${LOCAL_AGENT_NAME} ${url} --header "Authorization: Bearer ${token}"`,
    check: `claude mcp get ${LOCAL_AGENT_NAME}`,
    remove: `claude mcp remove --scope user ${LOCAL_AGENT_NAME}`,
  };
  if (client === 'codex') return {
    add: `export ${LOCAL_TOKEN_VARIABLE}='${token}'\ncodex mcp add ${LOCAL_AGENT_NAME} --url ${url} --bearer-token-env-var ${LOCAL_TOKEN_VARIABLE}\ncodex`,
    check: `codex mcp get ${LOCAL_AGENT_NAME}`,
    remove: `codex mcp remove ${LOCAL_AGENT_NAME}`,
  };
  return {
    add: JSON.stringify({ mcpServers: { [LOCAL_AGENT_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
    check: null, remove: null,
  };
}

/** One sentence for text that is pasted into an agent. The person connects it: an agent is never asked to handle the token. */
export const LOCAL_CONNECT_RULE = 'Use the Motion Studio tools at {url}. If you do not have them, stop and ask me to connect you: the steps are at {page}. Do not install anything, and do not ask me to paste a token into this chat.';

export function localConnectRule(origin: string, translate?: (message: string) => string): string {
  const base = origin.replace(/\/+$/, '');
  return (translate?.(LOCAL_CONNECT_RULE) ?? LOCAL_CONNECT_RULE).replace('{url}', `${base}/mcp`).replace('{page}', `${base}/mcp-setup`);
}

/** Served as /install.md by the local app. */
export function localAgentGuide(origin: string): string {
  const base = origin.replace(/\/+$/, '');
  const claude = localAgentSetup('claude', base), codex = localAgentSetup('codex', base);
  return `# Connect an agent to Motion Studio on this computer

Motion Studio runs only on this computer. There is no account and no sign-in. Films made with **Make a film** and
**Change film** use Codex through the app and need none of this.

## What you need

1. Motion Studio must be running: \`npm run motion:status\`.
2. A token. Make one at ${base}/mcp-setup, or at ${base}/settings/account under **Personal access tokens**. It is shown once.

Agent: do not ask the person to paste the token into the chat, and do not read it from a file. Ask them to run the commands below in their own terminal.

## Claude Code

\`\`\`sh
${claude.add}
\`\`\`

Check it with \`${claude.check}\`. Remove it with \`${claude.remove}\`.

## Codex

\`\`\`sh
${codex.add}
\`\`\`

The token stays in this terminal window. Set the variable again in a new window. Remove it with \`${codex.remove}\`.

## Another MCP client

Streamable HTTP, with the token in the \`Authorization\` header:

\`\`\`json
${localAgentSetup('other', base).add}
\`\`\`

## Good to know

- The token gives access to every project in this app. Revoke it at ${base}/settings/account.
- Read a project before changing it, and send its current version with each change. If someone changed it meanwhile, the change is refused and nothing is lost.
- This app does not generate pictures, video or audio. Use the person's own files.
- The files and the preview are on this computer. The links work only here.
`;
}

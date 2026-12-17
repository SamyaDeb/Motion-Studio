import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { localAgentSetup } from '../../shared/local-agent.ts';
import { projectAgentPrompt } from '../../shared/project-agent-prompt.ts';
import { setupPrompt, type IntegrationInfo } from '../../shared/integration.ts';
import { createApiFixture } from './api-fixture.ts';

const ORIGIN = 'http://127.0.0.1:4173';
const LOCAL = { AUTH_MODE: 'dev', APP_PUBLIC_ORIGIN: ORIGIN, PREVIEW_PUBLIC_ORIGIN: 'http://preview.localhost:4173' };
const start = (config: Record<string, string> = {}) => {
  const { app } = createApiFixture({ config: { ...LOCAL, ...config } });
  return (path: string, init: RequestInit = {}) => app.request(`${ORIGIN}${path}`, { ...init, headers: { Host: '127.0.0.1:4173', Origin: ORIGIN, 'Content-Type': 'application/json' } });
};

describe('Agents on this computer', () => {
  it('serves steps for this app, with its own address and no cloud account', async () => {
    const get = start({ STUDIO_PROFILE: 'motion' });
    for (const path of ['/install.md', '/connect/guide']) {
      const answer = await get(path), text = await answer.text();
      assert.equal(answer.status, 200, path);
      assert.match(text, /Motion Studio on this computer/);
      assert.ok(text.includes(`${ORIGIN}/mcp --header`), path);
      assert.ok(text.includes(`${ORIGIN}/settings/account`), path);
      assert.doesNotMatch(text, /OAuth|cloud|open-design\.ai|npx/i);
    }
  });

  it('marks the connection details as local, and builds prompts from them that install nothing', async () => {
    const get = start({ STUDIO_PROFILE: 'motion' });
    for (const path of ['/motion-api/account/integration', '/motion-api/integration', '/connect/integration'])
      assert.equal((await (await get(path)).json() as IntegrationInfo).localApp, true, path);
    const info = await (await get('/motion-api/account/integration')).json() as IntegrationInfo;
    for (const text of [setupPrompt(info, 'claude'), projectAgentPrompt(info, { id: 'p1', title: 'Film' })]) {
      assert.ok(text.includes(`${ORIGIN}/mcp`), text);
      assert.ok(text.includes(`${ORIGIN}/mcp-setup`), text);
      assert.doesNotMatch(text, /install\.md|OAuth|Cloud/);
    }
  });

  it('keeps the hosted guide and details as they were', async () => {
    const get = start();
    assert.doesNotMatch(await (await get('/install.md')).text(), /Motion Studio on this computer/);
    assert.equal('localApp' in await (await get('/motion-api/integration')).json() as unknown, false);
  });

  it('never starts the stand-in model in the local app', async () => {
    const body = JSON.stringify({ modality: 'image', prompt: 'A sunset', model: 'opendesign:mock-image-1', requestId: 'r-1' });
    const refused = await start({ STUDIO_PROFILE: 'motion' })('/motion-api/models/generate', { method: 'POST', body });
    const text = await refused.text();
    assert.equal(refused.status, 409, text);
    assert.match(text, /FEATURE_DISABLED/);
    assert.match(text, /does not generate/);
  });

  it('puts the token only where the command needs it', () => {
    const claude = localAgentSetup('claude', `${ORIGIN}/`, 'secret');
    assert.equal(claude.add, `claude mcp add --transport http --scope user motion-studio ${ORIGIN}/mcp --header "Authorization: Bearer secret"`);
    assert.ok(![claude.check, claude.remove].some(line => line?.includes('secret')));
    assert.deepEqual(JSON.parse(localAgentSetup('other', ORIGIN, 'secret').add), { mcpServers: { 'motion-studio': { type: 'http', url: `${ORIGIN}/mcp`, headers: { Authorization: 'Bearer secret' } } } });
  });
});

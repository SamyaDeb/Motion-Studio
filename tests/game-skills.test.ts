import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  getWorkflow,
  phase1WorkflowNames,
  readWorkflowResource,
  workflowRegistry,
  workflowResources,
} from '../shared/workflow.ts';
import { renderCloudInstallGuide } from '../src/services/cloud-onboarding.ts';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

const EXPECTED_21_GAME_SECTIONS = [
  'start',
  'provenance',
  'brief',
  'gates',
  'controls',
  'craft',
  'lookup',
  'sourcing',
  'genres',
  'playable',
  'flow',
  'design',
  'style',
  'sprites',
  'animation',
  'procedural',
  'audio',
  'textures',
  'review',
  'wechat',
  'taptap',
] as const;

describe('21-Section Game Dev Skill & Dual-Mode Workflow', () => {
  it('registers all 21 game sections and exposes them through Cloud MCP workflow resources', async () => {
    const sections = Object.keys(workflowRegistry.game.sections);
    assert.equal(sections.length, 21, 'Game workflow must expose exactly 21 sections');
    assert.deepEqual([...sections].sort(), [...EXPECTED_21_GAME_SECTIONS].sort());
    assert.ok(phase1WorkflowNames.includes('game'), 'game must be included in phase1WorkflowNames');

    const resources = workflowResources();
    const gameUris = resources
      .map((item) => item.uri)
      .filter((uri) => uri.startsWith('opendesign://workflow/game/'));
    assert.equal(gameUris.length, 21);

    for (const section of EXPECTED_21_GAME_SECTIONS) {
      const uri = `opendesign://workflow/game/${section}`;
      assert.ok(gameUris.includes(uri), `Missing MCP workflow resource: ${uri}`);
      const direct = await getWorkflow(section, 'game');
      assert.ok(direct.content.trim().length > 50, `Empty section content: game/${section}`);
      const viaResource = await readWorkflowResource(uri, '');
      const parsed = JSON.parse(viaResource.text) as { workflow: string; section: string; contentHash: string };
      assert.equal(parsed.workflow, 'game');
      assert.equal(parsed.section, section);
      assert.equal(parsed.contentHash, direct.contentHash);
    }

    await stat(path.join(REPO_ROOT, 'skills/openmotion-game/scripts/game_model_tools.py'));
    await assert.rejects(
      stat(path.join(REPO_ROOT, 'skills/openmotion-game/references/game-meshy-api.md')),
      { code: 'ENOENT' },
    );
    await assert.rejects(
      stat(path.join(REPO_ROOT, 'skills/openmotion-game/references/game-meshy-input-rules.md')),
      { code: 'ENOENT' },
    );
  });

  it('enforces dual-mode switching, dogfooding fast path, Stage 1 asset rules, and local porting specs', async () => {
    const start = (await getWorkflow('start', 'game')).content;
    assert.match(start, /Execution Mode \(Auto-Detect From `tools\/list`/);
    assert.match(start, /opendesign_catalog/);
    assert.match(start, /models_3d/);
    assert.match(start, /kind: "templates" \| "kits"/);
    assert.match(start, /Stage 1 — Cloud MCP Supply \+ Local Workspace/);
    assert.match(start, /Stage 2 — Cloud-Hosted Shelf \/ Sandbox/);
    assert.match(start, /10s Official Template Copy Instant Play/);
    assert.match(start, /Starter archive unpack for local study & baseline preview/);
    assert.match(start, /Scope of external-IP:/);
    assert.match(start, /never.*silently discard the template/i);
    assert.match(start, /Whitebox \/ Greybox Prototype Preview First/);
    assert.match(start, /download every generated file individually one-by-one/i);
    assert.match(start, /relative local paths/i);
    assert.match(start, /Stage 1 3D & Transparent Cutout Ladder/);
    assert.match(start, /`taptap`/);
    assert.match(start, /`wechat`/);

    const gates = (await getWorkflow('gates', 'game')).content;
    assert.match(gates, /Whitebox Preview First/);
    assert.match(gates, /10s instant play/);

    const flow = (await getWorkflow('flow', 'game')).content;
    assert.match(flow, /Stage 1 Local Workspace vs Stage 2 Hosted Workspace/);
    assert.match(flow, /opendesign_catalog/);
    assert.match(flow, /models_3d/);

    const audio = (await getWorkflow('audio', 'game')).content;
    assert.match(audio, /Stage 1 \(local workspace\)/);
    assert.match(audio, /\.\/assets\/audio\//);

    const anim3d = (await getWorkflow('animation', 'game')).content;
    assert.match(anim3d, /models_3d/);
    assert.match(anim3d, /opendesign_catalog/);
    assert.match(anim3d, /Official free character kits/);

    const sprites = (await getWorkflow('sprites', 'game')).content;
    assert.match(sprites, /Stage 1 local workspaces/);
    assert.match(sprites, /Canvas alpha cutout/);

    const sourcing = (await getWorkflow('sourcing', 'game')).content;
    assert.match(sourcing, /models_3d/);
    assert.match(sourcing, /polyhaven/);
    assert.match(sourcing, /kenney/);

    const wechat = (await getWorkflow('wechat', 'game')).content;
    assert.match(wechat, /Stage 1.*Local Disk|Dual-Mode: Stage 1 Local Disk/);
    assert.match(wechat, /node wechat-minigame\/mock-wx-test\.js/);
    assert.match(wechat, /WeChat Developer Tools/);

    const taptap = (await getWorkflow('taptap', 'game')).content;
    assert.match(taptap, /Stage 1 Local Workspace Packaging/);
    assert.match(taptap, /<slug>-taptap\.zip/);
    assert.match(taptap, /INVALID_ROOT_DIRECTORY/);
    assert.match(taptap, /--dry-run/);

    const entrySkill = await readFile(path.join(REPO_ROOT, 'skills/openmotion/SKILL.md'), 'utf8');
    assert.match(entrySkill, /OpenGame/);
    assert.match(entrySkill, /openmotion-game/);
    assert.match(entrySkill, /opendesign:\/\/workflow\/game\/start/);
  });
});

describe('MCP Onboarding / Install Guide (OpenGame + OpenMotion, Zero Hardcoded Domain)', () => {
  it('elevates OpenGame, enforces auto-branching & video-onboarding skip, and documents all clients cleanly', async () => {
    const raw = await readFile(path.join(REPO_ROOT, 'docs/install.md'), 'utf8');
    assert.doesNotMatch(
      raw,
      /https?:\/\/(?!releases\.open-design\.ai\b)[a-z0-9-]+\.open-design\.ai/i,
      'docs/install.md must never hardcode a production app/apps subdomain',
    );

    const testOrigin = 'https://staging-games.example.test';
    const rendered = await renderCloudInstallGuide({
      runtimeRoot: REPO_ROOT,
      publicOrigin: testOrigin,
    });

    assert.ok(rendered.includes(`${testOrigin}/studios/game`));
    assert.ok(rendered.includes(`${testOrigin}/mcp`));
    assert.ok(!rendered.includes('{{'));

    // Auto-branching & game task video onboarding bypass
    assert.match(rendered, /Connected vs disconnected auto-branching/);
    assert.match(rendered, /auto-skip `\/api\/onboarding\/prepare` and the three video starter template onboarding cards/i);
    assert.match(rendered, /opendesign:\/\/workflow\/game\/start/);

    // Client coverage & Plane ticket fixes (OPEND-5850, OPEND-5865, OPEND-5856)
    assert.match(rendered, /Codex/);
    assert.match(rendered, /Preserve all other entries, aliases, plugins, Skills and project files/i);
    assert.match(rendered, /Claude Code \(CC\)/);
    assert.match(rendered, /DeepSeek Harness \(DSH\)/);
    assert.match(rendered, /transport: streamable-http/);
    assert.match(rendered, /Cursor/);
    assert.match(rendered, /cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install/);
    assert.match(rendered, /WorkBuddy/);
    assert.match(rendered, /~\/\.workbuddy-ai\/mcp\.json/);
    assert.match(rendered, /MCP 服务管理 → openmotion → 信任/);
    assert.match(rendered, /PAT fallback/i);
    assert.match(rendered, /豆包工作 \(Doubao Work\)/);
    assert.match(rendered, /Auth checklist/i);
    assert.match(rendered, /Claude Desktop/);
    assert.match(rendered, /Local-write limitation/i);
    assert.match(rendered, /VS Code \/ Windsurf/);
  });
});

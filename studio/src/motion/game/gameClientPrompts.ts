import { cloudMcpConflictPolicy, cloudMcpConflictPolicyZh, compactCloudMcpConflictPolicy } from '../../../../shared/cloud-mcp-connection-policy.ts';
import type { GameGenre, GameSetting, GameStyle } from '../../../../shared/game-contract';
import type { IntegrationInfo } from '../../../../shared/integration';
import { resolveDynamicMcpUrl, type GameMcpClientId } from '../mcpClients';

/** Prompts above this threshold degrade to launching an empty client session + paste hint (never blank/error). */
export const MAX_PROTOCOL_PROMPT_CHARS = 3200;

export type PromptLocale = 'zh-CN' | 'en';

export type ClientLaunchAction = {
  uri: string;
  degradedToEmptySession: boolean;
};

export type GameConnectPromptInput = {
  mcpUrl: string;
  installGuideUrl: string;
  clientId: GameMcpClientId;
  locale: PromptLocale;
};

export type NewGamePromptInput = {
  mcpUrl: string;
  installGuideUrl: string;
  brief: string;
  genre?: GameGenre | null;
  style?: GameStyle | null;
  setting?: GameSetting | null;
  orientation: 'landscape' | 'portrait';
  playableAd?: boolean;
  locale: PromptLocale;
};

export type OfficialTemplateRemixPromptInput = {
  mcpUrl: string;
  installGuideUrl: string;
  templateId: string;
  title: string;
  genre?: GameGenre | null;
  style?: GameStyle | null;
  setting?: GameSetting | null;
  orientation?: 'landscape' | 'portrait';
  customNotes?: string;
  locale: PromptLocale;
};

export type CommunityInspirationPromptInput = {
  mcpUrl: string;
  installGuideUrl: string;
  title: string;
  author: string;
  postUrl?: string;
  description?: string;
  genre?: GameGenre | null;
  style?: GameStyle | null;
  orientation?: 'landscape' | 'portrait';
  customNotes?: string;
  structuredBrief?: unknown;
  locale: PromptLocale;
};

const clientDisplayNames: Record<GameMcpClientId, { en: string; 'zh-CN': string }> = {
  codex: { en: 'Codex', 'zh-CN': 'Codex' },
  claude: { en: 'Claude Code', 'zh-CN': 'Claude Code' },
  cursor: { en: 'Cursor', 'zh-CN': 'Cursor' },
  deepseek: { en: 'DeepSeek Harness', 'zh-CN': 'DeepSeek Harness' },
  workbuddy: { en: 'WorkBuddy', 'zh-CN': 'WorkBuddy' },
  doubao: { en: 'Doubao Work', 'zh-CN': '豆包工作' },
  desktop: { en: 'Claude Desktop', 'zh-CN': 'Claude Desktop' },
  mcp: { en: 'your MCP client', 'zh-CN': '你的 MCP 客户端' },
};

export function resolveDynamicOrigin(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): string {
  const mcpUrl = resolveDynamicMcpUrl(info, fallbackOrigin);
  if (mcpUrl) {
    try {
      return new URL(mcpUrl).origin;
    } catch {
      return mcpUrl.replace(/\/mcp\/?$/, '');
    }
  }
  if (fallbackOrigin) return fallbackOrigin.replace(/\/+$/, '');
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin.replace(/\/+$/, '');
  }
  return '';
}

export function resolveDynamicInstallGuideUrl(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): string {
  const origin = resolveDynamicOrigin(info, fallbackOrigin);
  return origin ? `${origin}/install.md` : '/install.md';
}

export function resolveGameMcpEndpoints(
  info: IntegrationInfo | null | undefined,
  fallbackOrigin?: string,
): { origin: string; mcpUrl: string; installGuideUrl: string } {
  const origin = resolveDynamicOrigin(info, fallbackOrigin);
  const mcpUrl = resolveDynamicMcpUrl(info, origin) ?? (origin ? `${origin}/mcp` : '/mcp');
  const installGuideUrl = resolveDynamicInstallGuideUrl(info, origin);
  return { origin, mcpUrl, installGuideUrl };
}

function resolveTemplateCatalogUrl(mcpUrl: string, templateId: string): string {
  const encodedId = encodeURIComponent(templateId);
  try {
    return `${new URL(mcpUrl).origin}/motion-api/games/${encodedId}`;
  } catch {
    const trimmed = mcpUrl.replace(/\/mcp\/?$/, '').replace(/\/+$/, '');
    return trimmed ? `${trimmed}/motion-api/games/${encodedId}` : `/motion-api/games/${encodedId}`;
  }
}

/**
 * Shared connected/disconnected auto-branching preamble embedded in every Stage 1 game prompt.
 * - If not connected (or conflicting legacy local stdio entry): read `/install.md`, preserve local registrations, resolve conflicts with consent, and finish OAuth/PAT login.
 * - Explicitly bypass video starter template onboarding and proceed directly to the OpenGame task.
 */
function buildAutoBranchPreamble(mcpUrl: string, installGuideUrl: string, locale: PromptLocale): string {
  if (locale === 'zh-CN') {
    return [
      `[OpenGame 云端 MCP 自动分流]`,
      `1. 先检查当前会话是否已连接 OpenDesign 云端 MCP（${mcpUrl}）并可用 opendesign_catalog / opendesign://workflow/game/start。`,
      `2. 若尚未连接或存在冲突的旧本地 stdio 配置：阅读 ${installGuideUrl}，安全接入云端 Streamable HTTP 并完成网页 OAuth 授权（或 Bearer PAT）。${cloudMcpConflictPolicyZh}`,
      `3. 接通后跳过视频入门引导，工具就绪即执行下方任务。首次授权后若工具仍未加载，按 install.md 第 3 步第 2 项将完整任务交接到新会话（必要时请我新开会话）。等待期间不要另起项目。`,
    ].join('\n');
  }
  return [
    `[OpenGame Cloud MCP]`,
    `Verify opendesign_catalog comes from ${mcpUrl} (Streamable HTTP).`,
    `If disconnected or conflicted, follow ${installGuideUrl} for OAuth/PAT. ${compactCloudMcpConflictPolicy}`,
    `Skip video onboarding. If tools are missing after login, use install.md Step 3, item 2 to hand off the full task to a ready chat (ask me if needed). No substitute project.`,
  ].join('\n');
}

/** Standalone "Connect Cloud MCP" prompt (strictly separated from New Game / Remix). */
export function buildGameConnectPrompt(input: GameConnectPromptInput): string {
  const clientName = clientDisplayNames[input.clientId][input.locale];
  const setupPageUrl = (() => {
    try {
      return `${new URL(input.mcpUrl).origin}/mcp-setup`;
    } catch {
      return '/mcp-setup';
    }
  })();
  const workBuddyHintZh = input.clientId === 'workbuddy'
    ? '\n提示：WorkBuddy 配置文件位于 ~/.workbuddy-ai/mcp.json；添加后请在 WorkBuddy 中打开「MCP 服务管理 → openmotion → 信任」完成首次信任确认。若 OAuth 授权异常，可直接改用账号设置中的个人访问令牌（PAT，Authorization: Bearer <token>）。'
    : '';
  const workBuddyHintEn = input.clientId === 'workbuddy'
    ? '\nNote: WorkBuddy reads ~/.workbuddy-ai/mcp.json. After adding the server, open MCP Server Management -> openmotion -> Trust in WorkBuddy. If OAuth has issues, fall back to a Personal Access Token (Authorization: Bearer <token>) from Account Settings.'
    : '';

  if (input.locale === 'zh-CN') {
    return [
      `请帮我在 ${clientName} 中连接 OpenDesign / OpenGame 云端 MCP（${input.mcpUrl}）。`,
      `1. 阅读 ${input.installGuideUrl}，按 Streamable HTTP 方式安全配置云端端点（手动配置页参考：${setupPageUrl}）。${cloudMcpConflictPolicyZh}`,
      `2. 完成网页 OAuth 授权（或按指引配置个人访问令牌 PAT）后，调用只读工具 opendesign_catalog(kind="templates", action="list", studio="game", limit=5) 验证连通。`,
      `3. 验证通过后跳过视频新手模板引导，告诉我打开新的 ${clientName} 聊天并发送创作需求（游戏制作或二创指令）。${workBuddyHintZh}`,
    ].join('\n');
  }
  return [
    `Help me connect ${clientName} to OpenDesign / OpenGame Cloud MCP (${input.mcpUrl}).`,
    `1. Read ${input.installGuideUrl} and configure the Streamable HTTP cloud endpoint safely (manual setup page: ${setupPageUrl}). ${cloudMcpConflictPolicy}`,
    `2. Finish web OAuth authorization (or Personal Access Token Bearer auth if required), then verify connectivity with a read-only call to opendesign_catalog(kind="templates", action="list", studio="game", limit=5).`,
    `3. Skip video starter template onboarding after verification, confirm the connection is live, and tell me to open a new ${clientName} chat and send my game creation or remix request.${workBuddyHintEn}`,
  ].join('\n');
}

/** New Game prompt from Game Studio composer (never calls cloud create API in Stage 1). */
export function buildNewGamePrompt(input: NewGamePromptInput): string {
  const preamble = buildAutoBranchPreamble(input.mcpUrl, input.installGuideUrl, input.locale);
  const specLines = [
    input.genre ? (input.locale === 'zh-CN' ? `- 玩法类型：${input.genre}` : `- Genre: ${input.genre}`) : null,
    input.style ? (input.locale === 'zh-CN' ? `- 画风：${input.style}` : `- Art style: ${input.style}`) : null,
    input.setting ? (input.locale === 'zh-CN' ? `- 题材/世界观：${input.setting}` : `- Setting / theme: ${input.setting}`) : null,
    input.locale === 'zh-CN'
      ? `- 屏幕方向：${input.orientation === 'portrait' ? '竖屏 9:16（手机优先触控）' : '横屏 16:9'}`
      : `- Orientation: ${input.orientation === 'portrait' ? 'Portrait 9:16 (mobile touch-first)' : 'Landscape 16:9'}`,
    input.playableAd
      ? (input.locale === 'zh-CN'
          ? '- 形态：可玩广告（Playable Ad：首帧即可交互、手势引导、短关卡、结算 CTA 卡）'
          : '- Format: Playable Ad (interactive first frame, hand tutorial, short progressive levels, win/fail CTA end card)')
      : null,
  ].filter(Boolean);

  if (input.locale === 'zh-CN') {
    return [
      preamble,
      '',
      `[新建 OpenGame 本地可玩游戏]`,
      `需求描述：${input.brief.trim()}`,
      ...specLines,
      '',
      `执行要求：`,
      `- 先阅读 opendesign://workflow/game/start（21 节游戏开发规范），严格走「先出可玩白模预览，再增量补齐美术与音效」快路径，尽快在本地目录启动本地 HTTP 预览供我试玩。`,
      `- 需要免费 2D/3D 素材时优先调用 opendesign_catalog(kind=models_3d|models_2d) 或 opendesign_catalog(kind="kits", action="list", studio="game")；需要 AI 生成图片/音效/音乐/配音时调用云端多模态工具并立即逐条下载到本地目录，使用相对路径引用，严禁保留会过期的外链。`,
    ].join('\n');
  }
  return [
    preamble,
    '',
    `[Create a New Local Playable OpenGame]`,
    `Brief: ${input.brief.trim()}`,
    ...specLines,
    '',
    `Execution rules:`,
    `- Read opendesign://workflow/game/start (the 21-section Game Dev Skill) and follow the fast path: build a playable greybox/whitebox prototype first and launch a local web preview quickly, then layer art, juice, and audio.`,
    `- Use opendesign_catalog(kind=models_3d|models_2d) and opendesign_catalog(kind="kits", action="list", studio="game") for free 2D/3D assets and starter kits. For AI-generated images, SFX, music, or voice via cloud multimodal tools, download each generated asset immediately into the local project folder and reference it via relative paths.`,
  ].join('\n');
}

/** Official Template Remix prompt (passes exact official template ID + optional custom instructions). */
export function buildOfficialTemplateRemixPrompt(input: OfficialTemplateRemixPromptInput): string {
  const preamble = buildAutoBranchPreamble(input.mcpUrl, input.installGuideUrl, input.locale);
  const notes = input.customNotes?.trim();
  const templateApiUrl = resolveTemplateCatalogUrl(input.mcpUrl, input.templateId);
  const catalogCall = `opendesign_catalog(kind="templates", action="get", studio="game", id="${input.templateId}")`;

  if (input.locale === 'zh-CN') {
    return [
      preamble,
      `二创官方模板《${input.title}》`,
      ...(input.orientation ? [input.orientation === 'portrait' ? '竖屏 9:16' : '横屏 16:9'] : []),
      `阅读 opendesign://workflow/game/start，调用 ${catalogCall}。工具尚未加载时，可先读取公开目录 ${templateApiUrl}。`,
      `从 bundleUrl 下载官方模板包，在本地核对 SHA-256 与 bundleSha256 一致后解压，启动原模板的本地 HTTP 预览供学习与二创。失败时报告具体错误并停止，不要从零重写替代游戏。`,
      `云端 AI 素材须通过已授权的 MCP 生成，立即逐项下载到本地并以相对路径引用。`,
      notes
        ? `基线可试玩后，直接在原工程就地完成并验证以下改编，无需再次确认。完成后分享预览地址。\n${notes}`
        : `分享基线预览地址，再问我想如何改编。`,
    ].join('\n');
  }
  return [
    preamble,
    `Remix official template "${input.title}"`,
    ...(input.orientation ? [input.orientation === 'portrait' ? 'Portrait 9:16' : 'Landscape 16:9'] : []),
    `Read opendesign://workflow/game/start. Call ${catalogCall}. If tools are pending, use the public catalog at ${templateApiUrl}`,
    `Download the official ZIP from bundleUrl. Locally verify its SHA-256 against bundleSha256, extract it, and serve the original over local HTTP for study and remix. On failure, report the exact error and stop. Never substitute a scratch build.`,
    `Use authorized MCP for AI assets. Download each immediately and use relative paths.`,
    notes
      ? `Once the baseline is playable, apply and verify these edits in place without reconfirmation, then share the preview URL.\n${notes}`
      : `Share the baseline URL, then ask what I want to change.`,
  ].join('\n');
}

/** Community external link Remix prompt: explicit original remake inspired by + author attribution + strict no-source-copying rule. */
export function buildCommunityInspirationPrompt(input: CommunityInspirationPromptInput): string {
  const preamble = buildAutoBranchPreamble(input.mcpUrl, input.installGuideUrl, input.locale);
  const notes = input.customNotes?.trim();
  const attribution = input.postUrl ? `${input.author} (${input.postUrl})` : input.author;
  const compactBrief = input.structuredBrief
    ? JSON.stringify(input.structuredBrief, null, 2).slice(0, 1100)
    : null;

  if (input.locale === 'zh-CN') {
    return [
      preamble,
      '',
      `[社区灵感原创重制（严禁复制源码）]`,
      `- 参考灵感作品：「${input.title}」`,
      `- 原作者致谢与出处：${attribution}`,
      ...(input.description ? [`- 玩法参考简介：${input.description}`] : []),
      ...(notes ? [`- 我的原创改编要求：${notes}`] : []),
      '',
      `版权与原创红线：`,
      `- 这是一个「参考灵感原创重制」任务：请从零编写全部游戏代码、关卡、角色、美术与音效，严禁抓取、反编译、复制或复用原外部网页的任何源码、素材或受保护 IP，并在作品致谢中保留原作者灵感出处（${input.author}）。`,
      `- 阅读 opendesign://workflow/game/start，先快速构建本地可玩白模并启动本地预览，再通过 opendesign_catalog(kind=models_3d|models_2d) / 官方套件 / 云端多模态生成补齐原创美术与音效（生成素材均下载到本地并用相对路径引用）。`,
      ...(compactBrief ? ['', `参考设计拆解（仅作原创玩法灵感）：`, compactBrief] : []),
    ].join('\n');
  }
  return [
    preamble,
    '',
    `[Original Remake Inspired by Community Showcase — No Source Copying]`,
    `- Inspiration Reference: "${input.title}"`,
    `- Original Creator Attribution: ${attribution}`,
    ...(input.description ? [`- Inspiration Summary: ${input.description}`] : []),
    ...(notes ? [`- My Original Remix Direction: ${notes}`] : []),
    '',
    `Copyright & Originality Rules:`,
    `- Build a 100% original game inspired by the core feel of "${input.title}". Write all code, characters, names, story, art, and audio from scratch. Strictly DO NOT scrape, copy, or reuse any source code or assets from the external page, and preserve credit to ${input.author} as inspiration.`,
    `- Read opendesign://workflow/game/start, launch a playable local greybox prototype first, then add original art and audio via opendesign_catalog(kind=models_3d|models_2d), official kits, or cloud multimodal generation (downloading generated media locally with relative paths).`,
    ...(compactBrief ? ['', `Design inspiration reference (original implementation only):`, compactBrief] : []),
  ].join('\n');
}

/**
 * Build the desktop protocol launch URI for protocol-capable clients.
 * If prompt length exceeds MAX_PROTOCOL_PROMPT_CHARS (~3,200 chars), degrades gracefully to opening
 * an empty session so the user can paste from clipboard without URL-limit errors or blank screens.
 */
export function buildClientLaunchAction(
  clientId: GameMcpClientId,
  prompt: string,
): ClientLaunchAction | null {
  const tooLong = prompt.length > MAX_PROTOCOL_PROMPT_CHARS;
  if (clientId === 'codex') {
    return {
      uri: tooLong ? 'codex://new' : `codex://new?prompt=${encodeURIComponent(prompt)}`,
      degradedToEmptySession: tooLong,
    };
  }
  if (clientId === 'cursor') {
    return {
      uri: tooLong
        ? 'cursor://anysphere.cursor-deeplink/prompt'
        : `cursor://anysphere.cursor-deeplink/prompt?text=${encodeURIComponent(prompt)}`,
      degradedToEmptySession: tooLong,
    };
  }
  if (clientId === 'claude') {
    return {
      uri: tooLong ? 'claude://new' : `claude://new?prompt=${encodeURIComponent(prompt)}`,
      degradedToEmptySession: tooLong,
    };
  }
  return null;
}

export type GameClientConfigSnippet = {
  mcpUrl: string;
  installGuideUrl: string;
  codexCli: string;
  claudeCli: string;
  dshYaml: string;
  cursorJson: string;
  workbuddyPath: string;
  workbuddyOauthJson: string;
  workbuddyPatJson: string;
  doubaoJson: string;
  claudeDesktopGuide: string;
  genericJson: string;
};

/** Generate dynamic, zero-hardcoded-domain setup snippets for every supported Stage 1 client. */
export function buildGameClientConfigs(
  info: IntegrationInfo | null | undefined,
  locale: PromptLocale,
  fallbackOrigin?: string,
): GameClientConfigSnippet {
  const { mcpUrl, installGuideUrl } = resolveGameMcpEndpoints(info, fallbackOrigin);
  const quotedUrl = `'${mcpUrl.replaceAll("'", "'\"'\"'")}'`;

  const codexCli = [
    `codex mcp add openmotion --url ${quotedUrl}`,
    `codex mcp login openmotion`,
    `codex mcp get openmotion`,
  ].join('\n');

  const claudeCli = [
    `claude mcp add --transport http --scope user openmotion ${quotedUrl}`,
    `claude mcp login openmotion`,
    `claude mcp get openmotion`,
  ].join('\n');

  const dshYaml = [
    '- insert:',
    '    - id: mcp-openmotion',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: openmotion',
    '        transport: streamable-http',
    `        url: ${JSON.stringify(mcpUrl)}`,
    '        headers:',
    '          Authorization: "Bearer ${OPENMOTION_TOKEN}"',
    '        failOnStartupError: true',
    '        toolCallTimeoutMs: 180000',
  ].join('\n');

  const cursorJson = JSON.stringify(
    {
      mcpServers: {
        openmotion: {
          url: mcpUrl,
        },
      },
    },
    null,
    2,
  );

  const workbuddyOauthJson = JSON.stringify(
    {
      mcpServers: {
        openmotion: {
          type: 'http',
          url: mcpUrl,
        },
      },
    },
    null,
    2,
  );

  const workbuddyPatJson = JSON.stringify(
    {
      mcpServers: {
        openmotion: {
          type: 'http',
          url: mcpUrl,
          headers: {
            Authorization: 'Bearer ${OPENMOTION_TOKEN}',
          },
        },
      },
    },
    null,
    2,
  );

  const doubaoJson = JSON.stringify(
    {
      name: 'OpenGame / OpenDesign Cloud MCP',
      transport: 'streamable-http',
      url: mcpUrl,
      authentication: ['oauth2', 'bearer_pat'],
      headers: {
        Authorization: 'Bearer ${OPENMOTION_TOKEN}',
      },
    },
    null,
    2,
  );

  const claudeDesktopGuide = locale === 'zh-CN'
    ? [
        `在 Claude Desktop 设置 -> Connectors -> Add custom connector 中添加远程连接器`,
        `URL：${mcpUrl}`,
        `授权方式：OAuth 2.1（自动发现）`,
      ].join('\n')
    : [
        `Open Claude Desktop Settings -> Connectors -> Add custom connector`,
        `URL: ${mcpUrl}`,
        `Authentication: OAuth 2.1 (auto-discovered)`,
      ].join('\n');

  const genericJson = JSON.stringify(
    {
      mcpServers: {
        openmotion: {
          type: 'http',
          url: mcpUrl,
          headers: {
            Authorization: 'Bearer ${OPENMOTION_TOKEN}',
          },
        },
      },
    },
    null,
    2,
  );

  return {
    mcpUrl,
    installGuideUrl,
    codexCli,
    claudeCli,
    dshYaml,
    cursorJson,
    workbuddyPath: '~/.workbuddy-ai/mcp.json',
    workbuddyOauthJson,
    workbuddyPatJson,
    doubaoJson,
    claudeDesktopGuide,
    genericJson,
  };
}

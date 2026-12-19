# 10 — Security, privacy, licensing and eligibility

## Threat model
Localhost is not a trusted boundary by itself. Malicious websites, imported media, generated HTML/JS, injected prompts, malicious project archives, agent tool calls and accidental LAN exposure can reach valuable local files and subscriptions. This V1 is a personal local application, not a hardened multi-tenant SaaS. No public tunnel or binding 0.0.0.0. Never run as root or bypass agent sandbox/approval controls.

| Threat | Required control |
|---|---|
| CSRF / DNS rebinding | Bind loopback; verify Host/Origin, session nonce/cookie and CSRF for mutations, reject foreign origins; no wildcard CORS; validate WebSocket/SSE access |
| Generated code stealing data | Separate unprivileged preview origin, sandboxed iframe without same-origin privileges where feasible, restrictive CSP/network, no local API cookies/credentials, schema-checked postMessage, no top navigation |
| Renderer executes malicious code | Isolated Chromium context/process with OS sandbox, no privileged credentials, controlled file/media access, deny unexpected network, resource/time bounds; do not use --no-sandbox as solution |
| SSRF through website input | Public HTTP(S) only, redirect + subresource + DNS/IP enforcement, block local/private/metadata, isolated capture browser; disable if not enforceable |
| Video downloader (yt-dlp) reads untrusted pages | Pinned and checked program, closed off from the person's files; its only way out is a gate that allows public addresses on port 443; no accounts, cookies or browser imitation; time and size limits; part of at most 60 seconds, deleted after reading. FFmpeg gets one fixed public certificate list (`SSL_CERT_FILE`); the guard on child environments allows only that value, and renders never get it. Asked for only in the browser, after the person says that they may use the video |
| Path traversal / symlink escape | Canonical paths, containment checks, avoid symlinks and unsafe archive extraction; project IDs resolve server-side |
| Agent overreach | User-initiated actions, project-scoped workspace, explicit approvals for shell/network/out-of-scope access; no secret access, no arbitrary CLI arguments from web UI |
| Prompt injection | Mark all site/reference/document text untrusted, don't treat as system instructions; restrict tools independently of model |
| Credentials | Native provider sign-in only, no extraction/storage/logging/proxy; no remote relay |
| Hosted memory (Geniffy) | Opt-in with a clear notice; server-side key only, stripped from agent, preview and renderer processes; short approved statements only; opaque user ID; correct, forget and erase controls; recalled text treated as untrusted |
| Resource exhaustion | Upload size, media decode limits, run/renderer timeouts, concurrency cap, disk quota/warnings; cancel owned children |
| Data loss | Snapshots, atomic writes, revision checks and recovery, backups before migration |

Observed on 16 December 2026 on the local dev server: a request with a foreign `Host` header returned project data, and `/mcp` accepted a request with no token. In dev mode the tenant bypass also skips the CSRF origin check, and previews share the app origin. M3a must fix these before the browser can start an agent.

Geniffy states that it stores memory in India and uses Anthropic, with Google as fallback, so content may be processed in other countries. Recheck its security page before release.

**As built in M8 (17 December 2026), on macOS.** Every local render uses Chrome's own sandbox, never `--no-sandbox`. Chrome, the engine and FFmpeg reach only the film's own files; the internet, other local ports, the app API and private files are refused, and no secrets enter the process. The hostile film was tested in the preview and in exports, with Chrome 157 and the pinned 156. Open limit: a film in the preview can get WebRTC back through an inner frame and send small packets. Exports are not affected.

If upstream preview/renderer cannot achieve isolation, explicitly mark untrusted imports/generation unsafe and do not release until resolved; use reviewed fixture only in development. Test localhost attacks, unauthorized browser origin, malicious SVG/HTML, traversal, blocked local URL, secret redaction. Do not rely on prompt instructions as sole security controls. Show user which local assets/context are sent to provider. No telemetry by default. Never upload project media without deliberate user action.

## Licensing and provenance
Audit actual root LICENSE and each bundled dependency/template/asset. Public upstream describes Apache-2.0; retain full applicable license, copyright, NOTICE if provided, required attribution, and prominent modified-file notices as required by Apache §4. Keep third-party credits including HyperFrames as applicable; verify separate asset/font/music/reference rights. Do not assume all catalog videos are freely redistributable. Brand independently, replace marketing marks, preserve required legal and technical notices. Do not represent engine, skills or inherited editor features as original. Keep git history and a documented upstream SHA. Add THIRD_PARTY_NOTICES.md and contribution ledger based on actual files. Do not ship proprietary third-party binaries without rights; prefer user-installed native CLIs and Chromium/FFmpeg with applicable distribution obligations reviewed.

`THIRD_PARTY_NOTICES.md` is made from `package-lock.json` and the licence files in the repository (`node scripts/third-party-notices.mjs`). Open decision for a person: the GSAP standard licence excludes tools that let people build animations without code in competition with Webflow. The app's permission tick does not replace a video site's own rules or the owner's permission; the person is responsible for both. Programs from Homebrew and the downloaded Chrome, FFmpeg and yt-dlp are installed on the person's computer and are not part of the repository.

## Provider terms
Use only user's own native agent and permitted local integration. Anthropic's docs distinguish running unmodified Claude Code with end-user native authentication from prohibited collection/intermediation of subscription credentials and third-party Claude login; running Claude Code as a product generally requires commercial terms. Do not implement subscription OAuth or generic proxy; external user-driven MCP handoff if uncertain. OpenAI native Codex integration/plan-sharing may have eligibility restrictions; confirm current docs before distribution. Do not rotate accounts to evade limits. No assumption of unlimited inference or commercial entitlement. Use plain provider names accurately, no implied endorsement.

## Hackathon gate
Before hackathon-specific work, verify rules for pre-existing code, forks, AI use, timing, sponsor integrations and attribution. Record original vs reused features with commit evidence. If rules prohibit this approach, submit only eligible original contributions or choose another event. No claiming a full engine built during event. Legal/provider policies reviewed against public docs, not individualized legal advice.

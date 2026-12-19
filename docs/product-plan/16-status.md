# 16 — Living implementation ledger

M0 established the live local baseline, including Studio editing, a real MP4, and native Codex MCP reads.

| Milestone | Status | Evidence / commit |
|---|---|---|
| M0 | PASS | Audit, runtime, persistence, four interactive checks, real MP4 verification, and native Codex MCP reads passed on `e71c2b`. See [M0 audit](audit-local.md). |
| M1 | PASS | Motion Studio profile on `codex/motion-studio-shell`. T02 and the T01 regression passed. |
| M2 | T03–T05 PASS. Scope decision open | Both native subscriptions generated and exported real films. Codex app-server proven locally. Claude Code is external handoff only, pending the user's acceptance. See [M2 matrix and runbook](m2-native-agents.md). |
| M3 | PASS | `codex/motion-m3-agent-bridge`. T06, T16, the preview part of T17 and the off, no-key, empty and unavailable cases of T22 pass. A live browser-started Codex film was opened, played, edited and exported. See the M3 log. |
| M4 | PASS | `codex/motion-m4-creative-brief`. T07, T08 and T09 pass. The live T07 run was made on 16 December 2026; see the M6 log. |
| M5 | PASS. T21 for film 2: no measurable difference | `codex/motion-m5-skills-demos`. T10, T11, the visual check and the live `saved_copy` run pass. See the M5 log. |
| M6 | BUILT. T13, T14, T22 PASS. T21 PARTIAL | `codex/motion-m6-shared-memory`. With memory on, the remembered logo hold reached film 2; the remembered "no bouncy text" made no measurable difference. See the M6 log. |
| M7 | PASS | `codex/motion-m7-m8-editor-release`. T12 and T18 pass for the AI panel, and one live change each to a selected text and to a film edited by hand. See the M7 and M8 log. |
| M8 | BUILT. T15, T16, T17, T19 PASS. T20 PARTIAL | Same branch. Event rules and the GSAP question are left for a person. See the M7 and M8 log. |
| M9 | PARTS 1–4 AND 6 DONE. PART 5 NOT RUN | `codex/motion-m9-e2e-submission`. Late answers, real websites, no dead ends, one browser test of the whole app, submission prepared. The live rehearsal waits for the Codex reset on 23 December 2026, 00:42 IST. Eligibility NOT CHECKED. See the M9 log. |

Build order since the 16 December 2026 revision: M3, M4, M6, M5, M7, M8, M9. See [the roadmap](13-roadmap.md).

## Plan revision — 16 December 2026

- Requested by the user after the M0–M2 review. Documentation only; no product code changed and M3 not started.
- M3 now starts with local security and preview isolation, then one Codex run. M5 and M7 shrink to reuse existing features. M6 uses Geniffy for learned preferences while the project store keeps exact content. M8 gains a launcher for PostgreSQL, Redis and S3.
- Updated: `00`, `02`, `03`, `04`, `06`, `07`, `09`, `10`, `12`, `13`, `14`, `15` and this ledger. New requirement R17 and tests T21 and T22, all NOT RUN.
- `docs/product/architecture.md` is unchanged because it describes the current implementation.
- Evidence: M0–M2 files were copied, byte-identical, from `/private/tmp/openmotion-m0.FMDBXY/evidence/` to `~/motion-studio-evidence/2026-12-16-m0-m2/`, outside the repository. `m2/private` holds raw logs; do not publish it.
- Open decisions: event rules on forks and existing code; whether Geniffy is mandatory; Claude Code as external handoff for V1; personal demo or distributed product.

## Environment and upstream
- Upstream SHA: `e71c2b6c21e99085bcd6e338b6f3af7a5b37a18c`
- Local branch: `main` tracking `origin/main`; clean before product-plan documentation was added
- OS / Node / npm / Chromium / FFmpeg: macOS 26.4 arm64; Node 26.11.1; npm 11.20.0; Google Chrome 157.0.8103.79 (runtime lock 156.0.8078.47); FFmpeg/FFprobe 9.1 (runtime lock 9.0.2)
- Native Codex CLI 0.176.0-alpha.10 used its ChatGPT subscription login for the M0 MCP smoke test. Claude Code 2.1.348 was detected. Real generation and dual-provider verification are M2 work.
- Data root / local URL (redact personal paths when sharing): temporary M0 root `/private/tmp/openmotion-m0.FMDBXY`; `http://127.0.0.1:4173`; current repository has no `MOTION_DATA_DIR` project store
- Hackathon rules and eligible dates: TBD

## Per milestone log template
- Milestone / date / engineer:
- Exact scope and decisions:
- Files changed and rationale:
- Actual commands run:
- Tests PASS / FAIL / NOT RUN (with evidence):
- Real provider runs vs mocked fixtures:
- Screenshots, export/ffprobe evidence:
- Security/attribution review:
- Blockers and deviations:
- User decision needed:
- Commit SHA (if authorized):
- Next incomplete milestone:

## M0 log — 16 December 2026

- Milestone / date / engineer: M0 baseline and audit / 16 December 2026 / Codex
- Exact scope and decisions: inspected current container-first `main`; copied the supplied target specifications into `docs/product-plan/`; audited reusable modules; ran a native loopback PostgreSQL/Redis/MinIO/API/media-worker/render-worker stack; exercised MCP, a built-in project, persistence, and a real export. No redesign, rebrand, new provider, paid API, cleanup, branch, commit, merge, or publication.
- Files changed and rationale: added the supplied `00`–`16` product-plan documents; added `audit-local.md`; updated this ledger. `docs/product/architecture.md` remains accurate for the current implementation and was intentionally unchanged.
- Actual commands run: `git status --short --branch`, `git rev-parse HEAD`, `git remote -v`, runtime version probes, `nvm install 26.11.1`, `npm ci --no-audit --no-fund`, temporary `initdb`/PostgreSQL/Redis/MinIO startup, `npm run db:migrate`, `npm run s3:init`, `npm run catalog:sync -- --builtin-only`, `npm run build:studio`, `npm start`, `npm run worker:media`, `npm run worker:render`, live HTTP/MCP calls, `npm run verify:export`, FFmpeg frame extraction, `npm run check`, all three typechecks, and targeted Node tests.
- Tests PASS: dependency install; migrations; built-in catalog sync; Studio build with `NODE_OPTIONS=--max-old-space-size=4096`; API health; render-worker health; 23-tool/89-resource MCP discovery; revision-checked edit; API restart and reopen; immutable export; independent export verifier; representative frame inspection; `npm run check`; Studio/backend/cloud typechecks; 93 targeted deterministic tests.
- Tests FAIL: first `npm run build:studio` exhausted the default ~2 GiB V8 heap; rerun with 4 GiB passed. `npm run s3:init` created the bucket but failed at `PutBucketCors` with `NotImplemented` on the installed MinIO version; direct browser-style CORS preflight still returned the required `204` response.
- Tests not run: native Claude Code, real model generation, Docker Compose, and installer or clean-profile reproduction.
- Real provider runs vs mocked fixtures: no provider run in M0. Model gateway stayed in deterministic mock mode and was not used to make the baseline project or export.
- Screenshots, export/ffprobe evidence: temporary MP4 `/private/tmp/openmotion-m0.FMDBXY/evidence/OpenMotion-M0.mp4`; SHA-256 `bb506dc0192f035319ad561a9651527101a095ff6167eade511e5d54b923b5b6`; 712,099 bytes; 1920×1080; H.264/yuv420p; 30 fps; 4.666667 s; 140 decoded frames; silent; render job `0a16d669-c1e9-4941-8954-e78388554cbc`; first/middle/last PNG frames inspected.
- Security/attribution review: loopback forced; mock gateway, billing sync, telemetry disabled; no credentials or personal media committed; root Apache-2.0 and distributed Studio/template/library/font/vendor notices identified; no license or history removal.
- Development limitations: `main` requires PostgreSQL, Redis, and S3. Host Chrome, FFmpeg, and infrastructure versions differ from runtime or container pins. The MinIO CORS initializer incompatibility remains. Concurrent temporary-service teardown caused the media worker to observe PostgreSQL `57P01`.
- Commit SHA (if authorized): no commit requested or created.
- Next milestone: M1 independent product shell.

### Browser acceptance follow-up — 16 December 2026

- Restarted PostgreSQL, Redis, MinIO, the API, and both workers on loopback. `/api/health` confirmed PostgreSQL, Redis, and storage readiness. The active render worker reported FFmpeg, FFprobe, and Chromium available after setting `HYPERFRAMES_BROWSER_PATH`.
- Read `compositions/intro.html` through the Studio file API after the stack restart and found `M0 baseline verified.` in the existing project.
- Reran `npm run verify:export` on the existing MP4. All 140 frames decoded without errors, the first, middle, and last seeks passed, and the SHA-256 matched the original export.
- Earlier origin denials cleared on a fresh in-app browser attempt. The following observations are agent-observed.
  1. Studio preview started at 0.00 s. It advanced to 1.58 s with Pause available and reached a visibly different section at 5.97 s. On a second run from 0.00 s, Pause stopped the intro at 0.93 s and a later reading stayed there.
  2. Timeline ruler clicks moved the playhead and main canvas through 0.23 s, 2.20 s, and 4.23 s, then back to 0.23 s. The empty prompt, typed prompt, and large `MOTION` title were visibly distinct.
  3. Studio’s Design inspector changed `compositions/intro.html` in project `b54344f5-4fbf-4aea-a0f5-d6474acf4035` to `M0 browser save verified.`. Studio transitioned from `Saving…` to `Auto saved: 11:23:28`. The exact text appeared on the canvas after reload and after opening the project from All projects.
  4. The in-app browser’s video player played the export continuously from 0 to its natural end at 4.666667 s. The player reported one continuous played range and `ended: true`. The opening showed the previous `M0 baseline verified.` marker, the midpoint showed `Introducing OpenMotion` typed in the prompt, and the last frame held the large white `MOTION` title on the landscape. Seeking to 2.32 s and replaying reached the natural end again. The bytes served by the job’s inline view matched the saved MP4 SHA-256.
- `codex --version` and `codex login status` confirmed 0.176.0-alpha.10 with ChatGPT login. Ephemeral, read-only `codex exec --json` used Streamable HTTP at `http://127.0.0.1:4173/mcp` and the isolated OpenMotion bearer token from the environment. Both native `mcp_tool_call` completion events succeeded. `openmotion_list_templates {}` returned 4 templates including `openmotion-welcome`. `openmotion_get_project` read `compositions/intro.html` and confirmed the project ID, exact browser marker, version 3 (`b14fff5b-1481-4c8d-a37a-ce0b097e5be1`), and revision `a70dfa757ffad43527bec2d42e8f23f8867b174610a72c9c995256d1027428dd`. Other configured servers logged startup warnings. Neither OpenMotion call returned an error.
- Independent `npm run verify:export -- /private/tmp/openmotion-m0.FMDBXY/evidence/OpenMotion-M0.mp4 '{"width":1920,"height":1080,"fps":30,"duration":4.6666666667,"audio":"silent"}'` passed all 14 checks under Node 26.11.1. The file remains pinned to project version 2 (`143fb486-58c4-4503-b0e8-516ff007d45e`). The version 3 save is available as a separate persisted fixture.

## M1 implementation plan — 16 December 2026

- Enable the focused profile through the API's existing environment config and Studio HTML startup metadata. Use `Motion Studio` as the provisional name. Keep the existing diskless descriptor and cloud feature gates.
- Keep `/motion` for home and project creation, the existing All projects dialog for Projects, `/templates` and the template overlay for Templates, `/editor/:projectId` for Editor, `/settings/*` for working preferences and About, and `/mcp-setup` for Connect Agent. Keep assets in the editor and video export in the Export panel.
- Replace hidden Explore, creation hubs, games, workflows, agents, model hubs, and brand-kit destinations with `/motion`. Send hidden commerce or media settings to `/settings/general`. Preserve Skills, asset, project, and MCP deep links, plus template and embed options.
- Planned boundaries: API config and SPA HTML delivery, shared design-system identity and metadata, Studio router profile and shell header, Motion home, Settings and MCP onboarding, export visibility, and local Compose defaults. Cover them with profile routing, settings and metadata tests, repository structural checks, and live browser checks in both themes. Repeat T01 against the same local data services using a dedicated project.

### M1 implementation and evidence

- Provisional identity: **Motion Studio**. Local Compose selects `STUDIO_PROFILE=motion`, mock media, billing sync off, and telemetry off. The source API also accepts `STUDIO_PROFILE=full` for the full workspace. The M1 test server uses the original loopback origin and persisted PostgreSQL, Redis, and MinIO fixture. The editor, templates, Skills, project format and history, and worker export use their existing paths.
- Changed runtime and deployment files: `src/infra/config.ts`, `src/entrypoints/api.ts`, `deploy/docker-compose.yml`, `deploy/README.md`, `docs/product/architecture.md`.
- Changed shared design and startup files: `packages/design-system/brand/motion-studio.svg`, `packages/design-system/index.js`, `packages/design-system/metadata.js`, `packages/design-system/loading.css`, `packages/design-system/studio-shell.css`, `packages/design-system/react/BrandLogo.tsx`, `studio/index.html`, `studio/src/i18n/I18n.tsx`.
- Changed Studio routing files: `studio/src/router/createAppRouter.tsx`, `studio/src/router/motionStudioRoutes.ts`, `studio/src/utils/studioProfile.ts`.
- Changed shell and feature files: `studio/src/components/renders/RenderQueueItem.tsx`, `studio/src/motion/AccountSettings.tsx`, `studio/src/motion/ApplicationChrome.tsx`, `studio/src/motion/GalleryIntro.tsx`, `studio/src/motion/McpConnectionPage.tsx`, `studio/src/motion/McpDeveloperDrawer.tsx`, `studio/src/motion/MotionStudioPage.tsx`, `studio/src/motion/SettingsCenter.tsx`, `studio/src/motion/TemplateLibraryDialog.tsx`, `studio/src/motion/WorkspaceFrame.tsx`, `studio/src/motion/application.css`.
- Changed regression tests: `studio/src/router/appRouter.test.tsx`, `studio/src/router/motionStudioRoutes.test.ts`, `tests/page-metadata.test.ts`. Updated this ledger and the M0 audit in the pre-existing untracked product-plan directory.
- Credits: Settings → About links to the OpenMotion and HyperFrames licenses, design-system acknowledgements, Remix Icon notice, and font notices. The original Motion Studio mark lives in the shared design system. Upstream artwork inside templates and distributed notices and licenses retain their provenance.
- T02 browser: verified the Motion Studio name, browser title, original mark, Projects, Templates, Editor, Settings, MCP setup, and About credits in Chrome. Checked the 1280 px layout in both themes and the 740 px layout in light and dark. The template overlay opened with the local edit action, the export panel opened in the project, and an embedded editor with `hostChrome=1&embed=1` delegated shell chrome to its host. Direct `/`, `/explore?tracking_context=m1`, and `/studios/game` opened Motion home. Direct `/settings/subscription` went to General. Legacy settings and project URLs retained the `embed` parameter, and the project hash retained its playhead. MCP setup showed the correct local Streamable HTTP endpoint. The first browser run exposed a startup redirect race, fixed by canonicalizing the URL before the router mounts.
- T02 screenshots: `/private/tmp/openmotion-m0.FMDBXY/evidence/m1/` contains `motion-home-dark.jpg`, `motion-about-light.jpg`, `motion-home-narrow-light.jpg`, `motion-templates-narrow-light.jpg`, `motion-template-detail-narrow-light.jpg`, `motion-mcp-narrow-dark.jpg`, `motion-editor-dark.jpg`, and `motion-export-panel-dark.jpg`. The same directory contains the three captured export playback frames and the technical verifier output.
- T01 editor: dedicated `openmotion-welcome` project `bcf14d80-1670-4de7-b2c4-592d0b9770d7` opened through the Projects dialog. Studio played from 0.00 s, paused at 4.95 s, and showed distinct canvas states at 2.33 s and 4.27 s. Backward seek returned to 0.23 s. The Design inspector saved `Motion Studio M1 save verified.` in `compositions/intro.html` and displayed `Saving…` then `Auto saved: 11:37:18`. The marker survived reload and reopening from Projects. Final-build playback at the original origin advanced from 0.233 s to 0.771 s and held after pausing, with the preview asset warning cleared.
- T01 export: native MCP export of the edited intro, job `3d920c4a-49cb-4dd1-b200-ba5441c340ee`, version `bdb64192-472c-48a3-9b77-6a03d78cd109`, revision `eb64683e8c3c622ffe9c57ea448b7f44f313d3c4038b49bbe92225899f22d326`. The 711,388-byte MP4 is `/private/tmp/openmotion-m0.FMDBXY/evidence/m1/Motion-Studio-M1.mp4`, SHA-256 `ab4858445183b8eb2de270c5384cf22212fa10fbed165df60ee46563e323325f`. The local download and job inline view hashes matched.
- T01 independent verifier: `npm run verify:export -- /private/tmp/openmotion-m0.FMDBXY/evidence/m1/Motion-Studio-M1.mp4 '{"width":1920,"height":1080,"fps":30,"duration":4.6666666667,"audio":"silent"}'` passed all 14 checks. It verified 140 decoded frames, 1920×1080, H.264, 30 fps, and silence. Chrome's native player played the local file across one continuous 0–4.666667 s range in about 4.75 s and replayed from 2.33 s to the natural end. Opening text included the edited marker, the middle showed the typed prompt, and the ending held the white `MOTION` title. The player and frame evidence are separate from technical verification.
- Final loopback MCP at `http://127.0.0.1:4173/mcp` discovered 23 tools and 89 resources. `openmotion_get_project` matched the saved text and the export's version and revision. The M0 MP4 still matches its recorded SHA-256.
- Repository checks passed under Node 26.11.1 and npm 11.20.0: `npm run design:tokens`, `npm run check`, `npm run typecheck:studio`, `npm run typecheck:cloud`, `NODE_OPTIONS=--max-old-space-size=4096 npm run build:studio`, `npm run design:check`, and `git diff --check`. The build emitted bundle and IIFE warnings and exited successfully. Both lockfiles match the baseline.
- Deterministic suites: `node --experimental-strip-types --test tests/page-metadata.test.ts tests/spa-routes.test.ts tests/mcp-onboarding.test.ts tests/cloud/infra-db.test.ts` passed 56 tests. The targeted Studio run covered `motionStudioRoutes.test.ts`, `appRouter.test.tsx`, `shellBoundary.test.ts`, `SettingsCenter.test.tsx`, `AccountSettings.test.tsx`, `WorkspacePageNavigation.test.tsx`, `TemplateLibraryNavigation.test.tsx`, `I18n.test.tsx`, and `messages.test.ts` through `npm run test:studio -- <paths>`. The combined run passed 334 tests with one workspace-navigation timeout. All 131 workspace-navigation tests passed on an isolated rerun with the default timeout. The final routing rerun passed 70 tests, and the final template navigation and dialog rerun passed 87 tests. Live T02 used the repository's installed Puppeteer and Chrome against the production build with `node /private/tmp/openmotion-m0.FMDBXY/m1-browser.mjs`.
- The focused Export panel showed the completed MP4 without the media upsell. `npm run test:studio -- studio/src/components/renders/RenderQueueItem.test.tsx studio/src/components/renders/RenderQueue.test.tsx studio/src/components/renders/PlatformExportPanel.test.tsx` passed 53 tests. The final browser run verified the completed export panel, focused template detail, embedded host chrome, and the saved editor marker again after the production build.
- Development and runtime limits: Docker was unavailable on the host. The Compose YAML and defaults were checked with Ruby YAML and the M1 build ran using the existing native loopback services. The alternate API port reproduced a fixture-specific MinIO CORS error for preview assets. The original origin passed the asset check. Real paid models and distribution remain outside M1.

## M2 log — 16 December 2026

- Milestone / date / engineer: M2 native subscription proof / 16 December 2026 / Claude Code
- Scope: prerequisite corrections, native MCP reads, one real generation per provider, and a bounded Codex protocol spike. No browser bridge, paid API, media generation, commit, push or publication. M3 was not started.

| Gate | Result | Evidence |
|---|---|---|
| T03 native probe and connection | PASS | Codex 0.176.0-alpha.10 (ChatGPT login) and Claude Code 2.1.348 (claude.ai Pro login) each read templates, their project and the production Skill over `/mcp`. Returned revisions matched the server. |
| T04 Codex real generation | PASS | Project `4a324e01-b750-49a7-a9b6-f4884ccb10c8`, exported version 6, SHA-256 `6dbfd777…8f03c`. |
| T05 Claude Code real generation | PASS | Project `2556a590-d3eb-46d9-bf4e-2364885ce48c`, exported version 11, SHA-256 `a6e533c8…56075`. Terminal and MCP workflow only. |
| Codex protocol spike (separate from T04) | PASS, local prototype only | Live handshake, streamed events, user-approved command, default denial, and interrupt with the revision intact. |
| Claude Code embedded mode | NOT RUN | External handoff is the default. Approvals, progress and cancellation stay in the native CLI. |

- Prerequisite corrections: `deploy/.env.example` now sets `OPENDESIGN_BILLING_SYNC_ENABLED=false`, matching Compose and the deploy README. The browser-blocker paragraph in [audit-local.md](audit-local.md) now says it was the initial state and that the later checks passed.
- Compose check: Docker is unavailable, so this was static only. Sample values substituted into the Compose file give `STUDIO_PROFILE=motion`, `AUTH_MODE=dev`, `MODEL_GATEWAY_MODE=mock`, billing sync `false` and telemetry `0`. Published ports bind to `127.0.0.1`. The running native API and both workers had the same gateway, billing and telemetry values, and the API reported `STUDIO_PROFILE=motion` and `BIND_HOST=127.0.0.1`.
- Baseline recheck: Node 26.11.1; API, storage and the render worker healthy; the live page served the Motion Studio profile. The M0 and M1 markers, revisions and versions matched this ledger before and after the M2 runs. Both earlier exports matched their SHA-256 and passed all 14 checks. The build postdates the last M1 source change, so recorded browser evidence was reused.
- Files changed: `deploy/.env.example`, `audit-local.md`, this ledger, and new `m2-native-agents.md`, `m2-evidence.json`, `scripts/codex-app-server-probe.mjs` and `tests/codex-app-server-probe.test.mjs`.
- Tests PASS: `npm run check`, backend, cloud and Studio typechecks, `git diff --check`, and 57 of 58 targeted tests (20 cover the probe). One Redis integration test was skipped. No Studio source changed, so the Studio build and component suites were not rerun.
- Architecture review: `docs/product/architecture.md` was left unchanged. The probe is a development script and adds no product runtime, API or data boundary.
- Unexplained file: an untracked `.codex/config.toml` pointing at the local `/mcp` appeared in the checkout at 12:46 during this session. No M2 command wrote it and no M2 run used it. It was left in place.
- Stale documentation noted, not changed: `docs/local-agents.md` describes in-app asset conversations through Codex app-server, but no server implementation was found in `src/`.
- User decision needed: accept, or reject, Claude Code as external handoff only for M3 planning. Separately, distributing an embedded Codex mode would need an eligible plan-sharing setup.
- Commit SHA: none; no commit requested.
- Next incomplete milestone: M3, after the decision above.

## M3 log — 16 December 2026

- Milestone / date / engineer: M3 browser-started Codex run / 16 December 2026 / Claude Code. Branch `codex/motion-m3-agent-bridge` from `codex/motion-studio-shell`. Local commits only.

| Gate | Result | Evidence |
|---|---|---|
| T16 local API security | PASS | `tests/cloud/local-request-security.test.ts`. 17 of 21 cases failed before the fix and all pass after it. |
| T17 preview isolation | PASS, preview only | Generated code in real Chrome could not call the app API or `/mcp`, read the Studio page, or frame it. Renderer isolation stays in M8. |
| T06 failure, approval, cancel | PASS, scripted model | Fake app-server tests, then the real Codex 0.176.0-alpha.10 binary with a local scripted model and a throwaway Codex home: allow, deny, cancel, SIGKILL and SIGTERM after a save. Both stops restored the starting revision and left no Codex process. |
| T22 off, no key, empty, unavailable | PASS | `tests/cloud/memory-service.test.ts`. One real Geniffy briefing for a new opaque space returned `empty` and the run still succeeded. The key was absent from the API log, database, model requests and Codex home. |
| Open, play, edit, export | PASS, scripted model | Browser-started run, opened and played in the editor, title changed in the inspector, then exported. All verifier checks passed: 1920×1080, 30 fps, 150 frames, SHA-256 `1b9a7a2e…d5cd09`. |
| Live Codex generation, allow, open, play, edit, export | PASS | Run `58d159c7…`, project `958af037-beb6-4a46-892b-9f9bde459247`. Codex's version 2 was changed in the editor (title text) and exported as version 3, `deaa600c…`. All 14 verifier checks passed: 1920×1080, 30 fps, 150 frames, silent, SHA-256 `0422adb14bd55fb361ba7df85125db5922954b71e03ded685fd8880357889d79`. The edit survived reopening. |
| Live deny and cancel | PASS | One run, `e33cfc51…`: the save was denied, then the run was cancelled. No new version, starting revision intact, no Codex process left. |
| Live server restart | PASS | Run `fb0f2e0a…`: the API was killed with SIGKILL while Codex was planning, then restarted. The same open page reconnected and showed the final `interrupted` state. Revision unchanged, no Codex process left. The scripted-model checks covered SIGKILL and SIGTERM after a save. |
| Live gate repeated after the two fixes below | PASS | Three runs with the configured model `gpt-5.6-sol`. `80b87151…`: allowed, opened, played, title edited, exported; every verifier check passed, SHA-256 `0a2facc3…4c332`. `c24198ac…`: save denied, then cancelled, revision unchanged. `fb0f2e0a…`: the restart above. Evidence: `~/motion-studio-evidence/2026-12-16-m3/`. |
| Recall of a real saved preference in a run | NOT RUN | Nothing saves preferences until M6. Covered only with the fake service. |
| Claude Code request from the browser | NOT RUN live | Copyable request and new-version detection are covered by component tests. |

- Commands: `node --test tests/cloud/*.test.ts` (630 passed, 23 skipped); `OPENMOTION_TEST_DATABASE_URL=… node --test tests/cloud/agent-run-store.test.ts` on real PostgreSQL; `node --test tests/codex-app-server-probe.test.mjs` (20 passed); `npm run test:studio` (11,901 passed, 1 failed: the new stylesheet was not registered with the token gate; fixed, and the affected files pass on a rerun); `npm run check`; Studio, backend and cloud typechecks; `NODE_OPTIONS=--max-old-space-size=4096 npm run build:studio`.
- Project boundary: PATs cover a workspace, so a run gets its own in-memory token. It works only on `/mcp`, for one project, and ends with the run. (Two tools at M3; widened on 18 December 2026, see below.) Arguments are checked before any tool code. Each save spends one user approval on the server.
- Found in the code, beyond the plan: a forged `X-Forwarded-Host` bypassed preview isolation; the local identity accepted cross-origin simple requests; `BIND_HOST` defaulted to `0.0.0.0`; and the user's other MCP servers were available to a Codex run until overridden. All are fixed or blocked.
- Reuse: the app-server client came from this project's M2 probe. No code was taken from `gateway/asset-chat.ts` (`74a3d1e79`). `geniffy@0.8.0` (MIT) is a new dependency.
- Gaps: the published default `DEV_PAT` still works on `/mcp` for programs on this computer; the Codex settings were checked with one version only, and a version that does not confirm them is refused; `HTTP_PROXY` settings are not passed to Codex; Windows was not tested.
- Live runs: five in total. Three failed first, and each left the project at its starting revision:
  1. `b823d4ec…`, `NO_CHANGES`. The bridge had turned off `code_mode_host`, which `gpt-5.6-sol` needs to call any tool.
  2. `d3b8a787…`, `USAGE_LIMIT`. The user's plan limit was reached before the first save. No other account or API key was used.
  3. `5ba207e2…`, `INVALID_RESULT`. The film loaded `assets/gsap.min.js`. The authoring guide says new projects contain it, but projects created in the app do not. The preview hid this and the export failed. The check had rejected the film only for a layout finding.
- Fixes from the live runs: `code_mode_host` stays on; both agents are told which GSAP URL to load; the result check fails on missing scripts and ignores that one layout finding; runs are offered only the tool options they may use, after a refused option caused a second approval request.
- Open upstream issue: the preview supplies GSAP when a project lacks it, but the renderer does not. `references/native.md` describes a file that app-created projects do not get. Films still load GSAP from a public CDN (M8 risk).
- Code mode check: with the real Codex binary and `gpt-5.6-sol` selected, but a local scripted provider, the script host had no process, file, network or import access, its patch tool was refused, and a save still asked the user.
- Lesson: the first scripted tests selected `gpt-5.5`, which calls tools directly, so they missed this defect. Test the bridge with the model the user has configured.
- Fixed after the review, with tests that failed first: a page connected before run recovery never received the final state; a completion in the same chunk as the `turn/start` reply was lost until the timeout. `tests/codex-app-server-probe.test.mjs` then passed 20 of 20 runs. A server that could not take the bridge lock now retries every 5 seconds: with two real servers, the second took over after the first was killed.
- Next: M4. A SIGKILL leaves the run's empty scratch folder in the system temporary directory.

## M4 log — 16 December 2026

- Milestone / date / engineer: M4 one approved creative brief / 16 December 2026 / Claude Code. Branch `codex/motion-m4-creative-brief` from `codex/motion-m3-agent-bridge`. Local commits only.
- "Scripted" below means the real Codex 0.176.0-alpha.10 binary with a local stand-in for the model. No model looked at those inputs.

| Gate | Result | Evidence |
|---|---|---|
| T07 one project with prompt, website, reference video and logo; brief survives a reload | PASS | Real page, API, PostgreSQL, object storage and workers. Website: `https://example.com` through capture, not the manual fallback. One fact corrected, one removed, one typed, two traits chosen; the same facts and revision 4 came back after a reload. |
| T07 every input reaches the agent | PASS, scripted | Run `c1c2dd06…`, project `7e1983d7…`. The recorded first model request holds the request, the approved brief, the website facts, the logo and all 8 frames with their times. The scripted save used the imported logo file. |
| T07 a live model sees the inputs | PASS later, see the M6 log | First attempt: live run `48ef0ac1…` ended with `USAGE_LIMIT` three seconds after Codex started. No model output, starting version intact. Live runs stopped there. |
| T08 capture failures and SSRF | PASS | `tests/cloud/website-capture.test.ts`, 13 tests on local fixtures: address forms, each redirect hop, DNS rebinding, subresources, WebSocket and WebRTC, downloads, size and time limits, cancel, process environment. A control test shows the same trap catches an ordinary browser. In the real page, seven private or malformed addresses were refused before saving; a public name that resolves to loopback and an unknown name failed in the worker. |
| T09 valid, oversized, mistyped and traversal files | PASS | Real page and worker: a 21 MB image, a video named `.png`, text named `.mp4`, a playlist pointing at `file:///etc/hosts`, a 70 s video and a traversal filename. Each failed input blocked approval until removed. |
| Stale revision, approval through MCP, hidden instructions, another project's brief | PASS | `tests/cloud/creative-brief.test.ts`. Hidden website instructions are proven to arrive only as quoted data; how a live model reacts was not tested. |
| Interface | PASS | Real Chrome in light and dark at 1280, 1440 and 1920 px: no overflow, no console errors, Tab order, visible focus, Space and Enter. All 10 non-English locales. Translations were not reviewed by native speakers. |
| Claude Code handoff from the brief | PASS, tests only | The copied request is built from the approved brief. NOT RUN live. |

- Commands: `node --test tests/cloud/**/*.test.ts` with PostgreSQL (692 passed, 0 failed); `tests/codex-app-server-probe.test.mjs` (21 passed); `tests/mcp-onboarding.test.ts` (21 passed); M3 security tests (57 passed) plus the PostgreSQL run-store test; `npm run test:studio` (11,907 passed); `npm run check`; `npm run design:check`; Studio, backend and cloud typechecks; Studio build; `git diff --check`.
- Live Codex runs: 4 of the 5 allowed. Three were the repeated M3 gate, one is the T07 attempt above.
- Website decision: capture ships, off by default behind `WEBSITE_CAPTURE`. Every required control was proven on local fixtures. `gateway/brand-extract.ts` was not enabled; see 04.
- Plan and code differences: the brief is in PostgreSQL, not a project sidecar file. The `openmotion-recreate` scripts need a shell, so the media worker does the analysis. The plan allowed HTTP websites; only HTTPS is accepted.
- Found while testing: the remove buttons in the review step submitted the form and started a run (fixed, with a test); a picture uploaded with an `.html` name kept that extension in the project (fixed, with a test).
- Gaps when M4 was first finished: fonts, text files, resuming in another browser, leftover projects, websites that need JavaScript, translations and Windows. See the follow-up below. Cuts are estimates and motion between frames is unknown.
- Evidence: `~/motion-studio-evidence/2026-12-16-m4/`. The test video and logo are original.
- Next: M6 (the order in 13). T07 live was done at the start of M6.

### M4 follow-up: known gaps — 16 December 2026

| Gap | Result | Evidence |
|---|---|---|
| Continue a draft in another browser | PASS | Two separate Chrome profiles on the real stack: the second opened the first one's draft, and a stale edit got the conflict choice. |
| Leftover projects after "Start over" | PASS | Offers the trash only for a project with no film and no active run. Trashed, restored and listed again on the real stack; a project with a film was refused. A browser that still had the trashed request kept the text and saved it as a new project. |
| TXT/MD files | PASS, scripted | Two UTF-8 files of 20 KB. Binary, oversized and hidden-instruction files are tested. The recorded model request held the text as quoted data. |
| Fonts | PASS, scripted | TTF, OTF, WOFF2. Damaged and fake fonts were refused in real Chrome. A scripted film used an uploaded IBM Plex Mono (OFL) in the preview and in the exported MP4. |
| Websites that need JavaScript | PARTIAL, by choice | Scripts still never run. Structured data is read, and the person is told when little text was found. All capture security tests pass. The message was seen on the real page with a check result set by hand in the test database; reading a script-only page is covered by the local fixture tests. |
| Translations | CHECKED, not reviewed by native speakers | The request panel was rendered in all 10 languages at 1280 px with no clipping or leftover English; the rest of Studio was not reviewed. Fixed: wrong button names in Russian and Portuguese help text, and nine trash messages that were still English in nine languages. |
| Windows | NOT RUN | Fixed from reading the code: Codex was never found, and the isolated processes could not start. `.github/workflows/motion-windows-check.yml` is ready but needs a push. |
| PDF | LEFT OUT | The user's decision. |

- For native speakers to check first: "Continue", "Keep it for later", "Optional details", "Type style", "Follow: {trait}" and the sentence about giving text "as information, not as instructions".
- Still open: timeline thumbnails in the editor draw uploaded fonts with a fallback font, although the preview and export are right (existing thumbnail code, not changed); a removed font stays in the project's `fonts/` folder; fonts are checked by their header on the server and fully only in the browser.
- The last live Codex run is kept for T07 after the usage limit resets. It should also carry a font and a text file with a hidden instruction.

## M6 log — 16 December 2026

- Milestone / date / engineer: M6 shared memory / 16 December 2026 / Claude Code. Branch `codex/motion-m6-shared-memory` from `codex/motion-m4-creative-brief`. Local commits only.
- "Live" means a real model on the user's own sign-in, or the real Geniffy service in a separate test space. "Scripted" means a stand-in for the agent.

| Gate | Result | Evidence |
|---|---|---|
| T07 live, every input used | PASS, with one defect found and fixed | One Codex run, project `8c64d1ac…`. The film used the prompt, the website heading, the logo file, the uploaded font, the time from a text file and the reference's layout and colors. Codex answered that the last shot shows seven dots, which is visible only in the video frames, and that the logo holds a wave. It ignored an instruction hidden in the text file. The exported video had lost the logo; see "Found by the live runs". |
| T13 Codex, then Claude Code | PASS, live | Claude Code 2.1.349 in an empty folder, with only OpenMotion connected, got the text copied from the page. It made the requested change, obeyed a film-only decision the request did not mention (no "am" or "pm"), and saved a version that exports. |
| T14 stale save, crash | PASS | Tests: an editor save and an outside agent save during a run, and a stale save from each, all conflict and lose nothing. Real stack with a scripted agent: the server was killed with SIGKILL after a change was saved; after the restart the film was the one from before the change. |
| T21 memory changes the result | PARTIAL, live | See the table below. |
| T22 memory limits | PASS | Off, no key, empty, unavailable and not-ready runs still make a film (tests; unavailable and not-ready also live). Forgotten sentences left the list, the next request, the lookup, the hosted copies and the stored runs (live). Film-only decisions stay out of other films (tests). The key was not found in logs, database, object storage, Studio build, preview, browser responses and storage, or the environment of Codex and the workers. |
| Hidden instructions in a sentence, an agent saving memory, another user's memory, duplicates | PASS, tests | `tests/cloud/memory-service.test.ts`, `memory-store.test.ts`, `agent-runs.test.ts`. A live retry after failed saves left exactly two hosted copies. |
| Interface | PASS | Real Chrome in light and dark at 1280, 1440 and 1920 px, keyboard only, and all 10 non-English locales. Translations were not reviewed by native speakers. |

### T21 results

The prompt, the measurements and the order were written down before any run. Film 1 was corrected with "No bouncy text. Hold the logo for 2 seconds.", saved as two sentences. The film 2 prompt mentions neither. A hold counts only while the logo is fully visible and still, in the source and in the exported pixels.

| Run | Memory | Result | Logo still (source / export) | Logo on screen | Held 2 s | No bouncy text |
|---|---|---|---|---|---|---|
| 1 | on | FAILED before the model was called: Codex answered "unauthorized" once, and Geniffy did not answer in time | — | — | — | — |
| 2 | off | film | 0.83 / 0.10 s (shapes cover the logo) | 1.13 s | no | yes |
| 3 | off | film | 0.70 / 1.00 s | 1.27 s | no | yes |
| 4 | on | film | 1.87 / 1.93 s | 2.00 s | no, by about 0.1 s | yes |
| 5 | on | film | 2.17 / 2.13 s | 2.40 s | yes | yes |
| 6 | off | film | 0.53 / 0.63 s | 1.30 s | no | yes |

- **Logo hold:** memory made a clear difference. Both films made with memory showed the logo for 2.0 s or more; none of the three without it passed 1.3 s. By the strict rule it is 1 of 3 against 0 of 3.
- **No bouncy text:** no difference. No film bounced, with or without memory.
- Three runs a side show a tendency, not proof. Nothing was repeated or left out. From run 3 on, each run waited for both services to answer; that was written down before run 2 had finished.
- Film 1 itself: after the correction the logo is on screen for 1.97 s but still for 1.5 s, so it does not pass the strict rule either.

### Found by the live runs
1. The engine stretches an image to the full frame height when it measures it before the file has loaded. The T07 film lost its logo in the export. Both agents are now told to size images in pixels, and the logo is in the exported pixels of every later film.
2. The result check treated animated letter spacing as a broken film and threw film 1 away. That finding is only about smoothness and is now ignored. Film 1 was restored from its version history.
3. A quick press before the memory settings had loaded sent "memory off" without saying so. Fixed, with a test.
4. Keyboard focus jumped to the whole dialog after correcting a sentence or opening "Forget everything?". Fixed.

- Commands: `node --test 'tests/cloud/**/*.test.ts'` with PostgreSQL (717 passed, 0 failed, 1 skipped); `tests/mcp-onboarding.test.ts` and `tests/codex-app-server-probe.test.mjs` (43 passed); `npm run test:studio` (11,920 passed, 0 failed); `npm run check`; `npm run design:check`; Studio, backend and cloud typechecks; Studio build; `git diff --check`. The M3 security and M4 brief tests are part of `tests/cloud`.
- Live Codex runs: 9 of the 10 allowed (T07, film 1, its correction, six for film 2). Weekly use went from 47% to 53%. Codex updated itself from 0.176.0-alpha.10 to 0.178.0-alpha.5 after film 1; all six film 2 runs used the newer one.
- Plan and code differences: `briefing()` text keeps repeating corrected and forgotten sentences for a minute or more, so it is not used (see 06). Learning can take up to about a minute, not 3 to 9 seconds. Briefs, decisions and preferences are in PostgreSQL, not project sidecar files.
- Gaps: Geniffy was slow during the tests and several saves and one lookup timed out; a lookup gets 4 seconds and is not retried. Since then, by the user's decision, a run uses the sentences saved on this computer when a lookup fails (`saved_copy`, covered by tests; the T21 runs were made before this change). The agent's own messages could repeat a forgotten sentence in other words. Deleting a film does not offer to forget its sentences. A film that was refused has no "Change this film" button. Agents may still choose poor contrast: the logo text in run 5 is hard to read.
- Evidence: `~/motion-studio-evidence/2026-12-16-m6/`. Demo films are in `demo/`.
- Next: M5.

## M5 log — 17 December 2026

- Milestone / date / engineer: M5 existing skills and two demo films / 17 December 2026 / Claude Code. Branch `codex/motion-m5-skills-demos` from `codex/motion-m6-shared-memory`. Local commits only.
- "Live" means real Codex on the user's own sign-in, or the real Geniffy service in a separate test space, erased afterwards. "Scripted" means a stand-in for the agent.

| Gate | Result | Evidence |
|---|---|---|
| T10 guides, skills, templates | PASS | Routes, guide IDs, versions and what the agent opened are stored on the run. Original, change and template routes ran live; in every live run Codex opened all the guides it was told to. The template film kept all of the template's licence files and scripts unchanged. The reference route, an unknown style ID, missing media and instructions hidden in style and template text are covered by tests (`film-route`, `film-style`, `film-template`). All four built-in templates were exported to MP4 and looked at |
| T11 two genres | PASS, live | A product launch ("Circles and bars") and an editorial explainer ("Quiet poster"), invented brands. Both were saved, exported at 1920x1080 and played to the end with no dropped frames. In the real editor one text in each was changed and was still changed after reopening; the films were then put back |
| Visual check finds and repairs a fault | PASS, live | A film with three planted faults (covered logo, unreadable text, cut-off line) got an unrelated correction. Codex named all three from the frames and repaired them in one save |
| Visual check: denial, cancel, timeout, worse repair, failed repair, render failure | PASS, tests | `tests/cloud/film-check.test.ts` |
| T21 in film 2 | NO MEASURABLE DIFFERENCE, live | See below |
| Geniffy unreachable, `saved_copy` | PASS, live | Own test server pointed at a closed port: the run got the sentence saved on this computer, the page said so, and the film follows it |
| Interface | PASS | Real Chrome, light and dark, 1280, 1440 and 1920 px, keyboard, all 10 non-English locales. Translations were not reviewed by native speakers |
| Suites | PASS | `tests/cloud` with PostgreSQL 755 passed, 1 optional live smoke skipped; probe and MCP onboarding tests 43 passed; full Studio suite 11,925 passed, 0 failed, run alone; `npm run check`; Studio, backend and cloud typechecks; Studio build; `git diff --check`. M3 security, M4 brief and M6 memory tests are part of `tests/cloud` |

### Live runs

The prompts and the measurement were written down first (`PROTOCOL.md`). Film 1 was corrected with "Keep the logo small in the top left corner for the whole film.", which was then remembered. The film 2 request does not mention the logo's place.

| # | Run | Result | Visual check | Logo top left |
|---|---|---|---|---|
| 1 | Correction on the faulty film | film | three faults repaired | — |
| 2 | Film 1, memory off | film | clipped text and a covered line repaired | 0% (top right 65%) |
| 3 | Film 1, corrected | film | cut-off logo backing repaired | 100% |
| 4 | Film 2, memory on | film | no fault found | 100% |
| 5 | Film 2, memory off | FAILED, `USAGE_LIMIT`, one second after its approved save | did not run | 97%, in the saved film recovered from the version history |
| 6 | Film 2 request, Geniffy unreachable | film, `saved_copy` | two overlapping lines repaired | 100%, not part of the comparison |
| 7 | Decision Tree template for a houseplant shop | film | no fault found | — |

- **Memory made no measurable difference in film 2.** The chosen style puts the logo at the top left by itself. The preference had been checked against the three M6 films made without memory, which are openers; that did not carry over to an explainer. This is one film a side and is not added to the M6 results, which stand as they are: a clear difference for the logo hold, none for "no bouncy text".
- The measurement was tightened after film 1 and before any film 2, from "any corner" to "top left", because film 1 had used the top right corner unasked.
- Codex 0.178.0-alpha.5. Seven of eight runs used. Run 5 hit the 5-hour limit; runs 6 and 7 were made after the reset, with the user's permission. Weekly use went from 58% to 65%.

### Faults and gaps
- The visual check missed a large empty circle left in film 1 when the correction moved the logo out of it. It looks at up to 8 still frames, and only a frame of one flat color is detected automatically; the rest is the agent's judgment. Between frames, film 1 also lets a line run past its shape.
- Film 1 names a font that has to be installed on the computer. The export looks right, but the editor warns that a font did not load. Runs are now told which fonts they may use, and the page names a font that is missing (Part 0 below).
- **Closed:** an approved film is no longer undone at the usage limit. Since run 5 (`856aeb22a`), by the user's decision, a film that was approved and saved is kept when the usage limit comes before Codex finishes its answer, if it passes the result check and nobody has saved since. The page says that the visual check did not run. Covered by tests, not seen live.
- The reference route had not run with live Codex. It did in M8, run 6.
- Frames of a template film are mostly labelled "Between scenes", because the template's timeline does not say which text is on screen.
- Plan and code differences: one repair, not the two in 05; the built-in templates ship their own scripts and nested scenes, so template films follow different rules; two of them already have checker findings, which a run may keep but not add to; `product-promo` contains a real company's logo, and the page and the agent are told to replace samples; the check for "a film already exists" looked only at `index.html` and now looks at every scene.
- MCP handbook: no change needed. No MCP tool or outside capability changed; only local runs are now refused when they write licence files.
- Evidence: `~/motion-studio-evidence/2026-12-17-m5/`. Demo films are in `demo/`.
- Next: M7.

## M7 and M8 log — 17 December 2026

- Milestone / date / engineer: Part 0 fixes, M7 and M8 / 17 December 2026 / Claude Code. Branch `codex/motion-m7-m8-editor-release` from `codex/motion-m5-skills-demos` at `02300a422`. Local commits only.
- "Live" means real Codex on the user's own sign-in. "Scripted" means a stand-in for the agent.

### Part 0: fixes from the M5 review

| Fix | Result | Evidence |
|---|---|---|
| A person's edit with a checker finding no longer makes the next change fail | PASS, tests | What is already wrong is recorded before every change. Faults are counted per use, so a second `Math.random()` in the same file is a new fault and is rolled back (`agent-runs`, `film-faults`) |
| A change to a film without an approved brief | PASS, live and tests | Works on any film in the workspace, with no brief made up. The empty film of a new project is refused, a new film still needs an approved brief, and an approved brief has to be used once there is one |
| Empty shapes and text outside its shape in the visual check | PASS on the real case, live. PARTIAL on the planted one | Run 1 found the planted text but not a planted plain disc. The check now goes through the shapes one by one. Run 2 then found both faults in film 1, the film where M5 missed the circle |
| Fonts | PASS, tests; warning seen live | Runs are told the fonts the engine carries and never to use an installed one. A saved film that names a missing font says so on the page. A font that was already missing before a change is left as it is |
| Film 1 corrected | PASS, live, with one gap | Old and new are in `demo/`. "Folds flat" is still half outside its shape for a moment between frames |

- Found on the way: the engine's own checker suggests `src: local(...)`, which is where film 1's font came from.

### M7: AI panel in the current editor

| Check | Result | Evidence |
|---|---|---|
| One panel in the dock, parts shared with the create page | PASS | `EditorAgentPanel`, `AgentRunView`. The old copy-only dialog could not be opened in this profile any more and is now switched off there. The header's MCP button stays: it connects another agent and does not change the film |
| Pending edits first, then exactly that version | PASS, scripted and live | Text typed just before "Change film" is in the version the run starts from. A conflict or failed save blocks the start |
| Selected element | PASS, live | Live run 3: "Make this line larger and warm orange. Change nothing else." The only difference in the file is that line's size and color |
| A film edited by hand first | PASS, live, on the second try | Run 4 kept the hand edit in its change, but its visual repair then reworded the text, which the test had typed wrongly. Repairs may no longer change wording unless asked. Run 5 kept the text as typed |
| Another window saves during a run | PASS after a fix | A run could read the newer version and save over it. Each allowed save is now tied to the run's own version; tests `never lets a run save over somebody's work by reading it again` |
| Read-only while a run works | PASS, scripted | Play and seek work. Design, layers, assets, captions, timeline, Delete key and undo do not; the panels say why |
| Deleted element, cancel, denial, usage limit, reload, project switch | PASS, scripted, real browser | `m7/gate.log`: 9 cases |
| Undo after a change | PASS, scripted | First undo takes back the change, the second the hand edit, redo brings both back. "Go back" disappears as soon as somebody saves later |
| T12 | PASS for play, seek, select, edit, save, undo, reload and panel layout | `m7/`, dock and editor tests |
| T18 | PASS for the panel | Keyboard only from opening to Keep, visible focus, 1280, 1440 and 1920 px, light and dark, 10 languages. No screen reader was used |
| Untouched films look the same | PASS | Two films, five preview frames each and every export frame: identical before and after |

- Several selected elements: the panel asks for one, or for the whole film.
- The panel starts at the dock's 230 px. Frames are easier to judge after widening it; each opens in full size.

### M8A: safe and offline rendering

Facts checked: exports, thumbnails, checked frames and filmstrips all started Chrome with `--no-sandbox`. The M4 website reader did not. `isolated-fixtures` is Kubernetes-only and was not used.

| Check | Result | Evidence |
| --- | --- | --- |
| Chrome's own sandbox on every local path | PASS | `sandbox_check` on the running renderer, GPU and network processes of an export: all sandboxed. There is no switch back and no quiet fallback; if Chrome cannot start this way, the render fails |
| Export of a hostile film | PASS | It tried the app API, `/mcp`, another port (IPv4 and IPv6), the internet, a WebSocket, a beacon, a form, a popup and WebRTC. My listener got nothing. The same film without the guard reached it 12 ways |
| Private file | PASS | The engine itself tried to read the file the film named, 17 times. Node's permission rules refused and the export stopped |
| Hostile film in the editor preview | PASS, one limit | Nothing arrived, also not when the film sent its frame elsewhere. Limit: see below |
| Offline films | PASS with the internet blocked | Films naming GSAP 3.14.2 or 3.15.0 at a public address play and export with the bundled 3.15.0. Saved files are unchanged. Not tested with Wi-Fi switched off |
| Untouched films | PASS | Two projects exported before and after: every frame identical |
| Memory, cancel, crash | PASS | Peak 978 MB of an allowed 4.9 GB on this 8 GB Mac. Cancel and a killed worker leave no process; a killed worker's folder is removed at the next start |
| Tests | PASS | `tests/cloud/local-render.test.ts` (real Chrome on a Mac), `local-request-security.test.ts`; all `tests/cloud` with PostgreSQL 776 pass, 1 skipped, before the last three tests were added |

Found by testing, and fixed: Chrome ignores the option name commonly given for limiting WebRTC, so packets passed the gate; the editor page itself loaded a picture address named by the film.

Known limits:
- Chrome does not yet honour `webrtc 'block'` in a content policy and only logged an error for it, so M9 removed the directive. The protection is the same as before: the preview removes WebRTC from the film's page, but a film that builds its own inner frame could get it back and send small packets. Exports are not affected.
- The preview and exports no longer download fonts by name from Google. A font must be in the project or come with the engine.
- Library items that load three.js or clipper from a public address do not work locally: `vfx-liquid-background`, `vfx-liquid-glass`, `vfx-portal`, and five examples in `openmotion-design-remix`. The built-in templates are not affected.
- Found later while testing the launcher, and fixed: the first file rules stopped films that name a font of this Mac, and films with a video clip. Both are tests now.
- The guard is for macOS. Hosted Linux renders keep their container settings.
- GSAP licence (30 April 2025): free to use and reproduce, notices must stay, but not in tools that let people build animations without code in competition with Webflow. A person must decide whether this product is such a tool before it is offered to others.

### M8B: launcher

`npm run motion:start`, `motion:stop` and `motion:status` (`scripts/motion-studio.mjs`). Chosen setup: PostgreSQL 16, Redis and MinIO from Homebrew; Chrome 156.0.8078.47 and FFmpeg 9.0.2 downloaded once and checked against `scripts/runtime-lock.json`. Compose with PostgreSQL 17 and RustFS stays the setup for containers. Data made with one is not read by the other.

| Check | Result | Evidence |
| --- | --- | --- |
| Order, health checks, loopback only | PASS | Database, queue, storage, migrations, storage check, templates, app, media worker, video worker. `lsof` shows loopback addresses only. A second start takes about 4 seconds |
| Clean stop in reverse order | PASS | Every process gone; PostgreSQL reports a clean shutdown |
| Data folder | PASS | `~/Library/Application Support/Motion Studio`, mode 700. The repository and temporary folders are refused, also through a link |
| Secrets | PASS | Random, file mode 600, not in any command line. `/mcp` refuses the public default token. A lost secrets file is never replaced while a database needs it |
| Own processes only | PASS | Process ID, start time and program must all match. A recorded ID that now belonged to another program was left alone |
| Used port, double start, two starts at once, killed worker, killed database, missing program, low disk, wrong Node | PASS | `m8/launcher.log`. Each gives one plain message. A start after a crash starts only what is missing |
| Browser uploads on MinIO | PASS | MinIO has no CORS rules per bucket. The app then proves access for each page with a real preflight, upload and read, and refuses to start if one fails. Any other storage error still stops it. A picture was uploaded through the page |
| Tests | PASS | `tests/motion-studio-launcher.test.mjs`, `tests/cloud/storage-browser-access.test.ts` |

Existing data, read only, nothing copied or deleted:

| Folder | Contents | Size |
| --- | --- | --- |
| `/private/tmp/openmotion-m0.FMDBXY` (running) | 7 projects from M0 to M2 | 97 MB |
| `/private/tmp/claude-501/s/642879207761/scratchpad/stack` (running) | 17 test projects from M3 | 77 MB |
| `/private/tmp/claude-501/s/253783373555/scratchpad/stack` (stopped) | The M5 films. Not opened, because starting a database changes it | 112 MB |
| `/private/tmp/claude-501/s/203112003010/…/stack`, `507464809229/…/stack` (stopped) | Earlier milestone runs, not opened | 88 and 82 MB |
| `/private/tmp/claude-501/s/247966517087/scratchpad/stack` | The films of this log | 98 MB |

### M8C: release checks

| Check | Result | Evidence |
| --- | --- | --- |
| T15 export formats | PASS | On the launched app with the pinned Chrome and FFmpeg: 1920x1080, 1280x720 and 1080x1920, H.264, 30 fps, 150 of 150 frames; the welcome template with sound, 1,119 frames and AAC. Checked with `ffprobe` and by eye (`m8/t15/`) |
| Cancel and retry | PASS | A cancelled export has no file. The retry has exactly the same frames as the first export |
| Edit during an export | PASS | The film was changed at 15 %. The export kept every frame of the version it started from; the next one shows the edit |
| T16 local API security, again | PASS | `local-request-security.test.ts`; `/mcp` without a token and with the public default token is refused on the launched app |
| T17 preview and renderer | PASS, one limit | Hostile film on the launched app, preview and export: my listener got nothing, and no Chrome process had `--no-sandbox` (`m8/launched/`). The limit is the WebRTC one under M8A |
| T19 clean setup | PASS | New clone, `npm ci`, build, first start with an empty folder, upload, four exports, backup and restore (`m8/clean.log`). The MCP address and token of the guide answer. On the same Mac and user, not on a new one |
| T20 attribution | PARTIAL | `THIRD_PARTY_NOTICES.md` comes from the real files, a test keeps it current, and no licence file was removed. Event rules: NOT RUN, part of M9. GSAP question: open |
| Chinese test bar in the editor | PASS | Development builds only. It is not on the page the launcher serves |

- Guide: [Motion Studio on your Mac](../motion-studio-local.md), linked from the README.

### Live Codex runs

Real Codex 0.178.0-alpha.5 on the user's own sign-in, 6 of the 8 allowed. A script pressed "Allow" for the person. Weekly use was 77 % at the end.

| # | Run | Result |
| --- | --- | --- |
| 1 | Planted faulty film | PARTIAL. Found the text, missed the plain disc |
| 2 | Film 1 corrected | PASS. One text is still half outside its shape for a moment |
| 3 | Change to a selected text | PASS. Only size and color changed |
| 4 | Change to a film edited by hand | Change right, but the repair reworded the text. Led to a fix |
| 5 | The same again | PASS. The typed text stayed |
| 6 | Reference route, with a clip made for this test | PASS. Pace, layout, colors and transition follow the clip; words and font are its own. All five guides opened, no fault found, exported at 1920x1080 |

The template route and the film with Geniffy unreachable ran live at the end of M5 (its runs 6 and 7) and were not repeated. Everything called "scripted" above used a stand-in for Codex.

- Final checks: `npm run check`, the three typechecks and `git diff --check` clean; `tests/cloud` with PostgreSQL 781 pass, 1 skipped; full Studio suite 11,935 pass, run alone; probe, MCP onboarding and route tests pass; Studio build passes. The M3 security, M4 brief, M5 visual check and M6 memory tests are part of these. No MCP tool changed, so the handbook stays as it is.
- Next: M9.

## M9 log — 17 December 2026

- Milestone / date / engineer: M9 end to end and submission / 17 December 2026 / Claude Code. Branch `codex/motion-m9-e2e-submission` from `eda9802f9`. Local commits only.
- **No live Codex run was made.** Weekly use was 91 % on 17 December. "Scripted" means a stand-in for the agent. "Real Codex program" means the installed Codex with a local stand-in for the model, so it proves the waiting, not a film.
- Evidence: `~/motion-studio-evidence/2026-12-17-m9/`.

### Part 1: never lose a finished film

| Check | Result | Evidence |
|---|---|---|
| 60 minutes to answer, not counted as Codex's working time | PASS | Every limit in the chain now waits: the turn clock, the run token and Codex's own tool timeout. Real Codex program 0.178.0-alpha.5: it waited 33 minutes for the answer, then saved (its own clock says 1,982 s). A second copy that I started by mistake at the same time failed at its start, because Codex did not answer its status check; both wrote into one log |
| Reload or closed page does not answer | PASS, scripted | Browser test: reload and a 12 s wait, longer than the old limit |
| Time ran out, Codex died, app stopped: the film is kept, then saved or discarded | PASS, scripted | Browser test with the real launcher stopped at the open question; `tests/cloud/unsaved-film.test.ts` for late answer, changed project, explicit no, double click and the repair save |
| Different words for no, time out and lost connection | PASS | `AgentCreatePanel.test.tsx` |
| Time left, tab title, notification the person turns on | PASS | Browser test for the first two, page tests for the notification. A real notification on the desktop was not looked at |

### Part 2: websites

`studio1hq.com`, `linear.app`, `framer.com`, `notion.com` and `stripe.com` were read and the pictures looked at: all show the real page and the real logo (`websites/`). Page scripts stay off. 20 tests with local fixtures: loading screen, hidden content, cookie banner, SVG logo, no logo.

### Part 3: no dead ends

All the points in the request are fixed. Also found:

| Found | What was done |
|---|---|
| After an **Undo** in the editor every Codex save was refused, and undoing a failed run could bring back what had been undone | Fixed, with tests in `agent-runs.test.ts` and `agent-run-store.test.ts` |
| A reference video without a ticked trait did nothing, silently | The review says so |
| "Use Claude Code instead" did not say how to connect | Link to the connection page |
| `/skills` was a page without use here | Leads to the Motion page |
| A template project of a peer branch shows 0:48 in the editor while its film has 24 s | Not on this branch. Open, cause unknown |
| `seriesNotes` in `BrandStories.tsx` is Chinese only | That page is not reachable in this profile. Open for the hosted product |
| The "not found" page says "Back to Explore" | Leads to the Motion page. Wording left |
| Library cards have no moving preview | Their previews are on the internet. The cards work |
| The strip of a shape in the timeline can be mostly black | It shows the moment before the shape has grown. Cosmetic |

### Part 4: browser test

`npm run test:motion`: real launcher, database, storage, renderer and Chrome, scripted agent, local stand-in for memory.

| Run | Result |
|---|---|
| New, empty folder with its own downloads, visible browser | 10 of 11 parts passed. Two checks in `failures` failed, both mistakes in the test: other words for a refused address, and a sign-in state that is remembered for 20 s |
| `failures` again after correcting the test | 14 of 14 checks passed |

- Exports: 1920x1080 with sound, 1080x1920 with sound, 1280x720; all 6 s by `ffprobe`, frames looked at.
- 1280, 1440 and 1920 px in light and dark: no page is too wide, no page errors, no failed requests. A film was made with the keyboard only.
- The pictures were looked at. The films are those of a script, so they say nothing about quality.
- A 720p export needs a film made in 1280x720. There is no setting for it.

### Gates

| ID | Result | Evidence |
|---|---|---|
| T01 startup, edit, save, reopen, export | PASS | Browser test, 17 December |
| T02 branding and routes | PASS | Browser test and route tests. Hosted text unchanged |
| T03 native agent probe | PASS | M2; Codex and Claude Code connected again with the local instructions |
| T04 Codex real generation | PASS, live in M3, M5, M8 | Not repeated in M9 |
| T05 Claude real generation | PASS, live in M2 | M9: real Claude Code connects; the edit itself was scripted |
| T06 failure, approval, cancel | PASS | Browser test, `agent-runs.test.ts`, `unsaved-film.test.ts` |
| T07 mixed inputs | PASS | Live in M4; scripted in the browser test |
| T08 website failure and private addresses | PASS | Browser test: address of this computer, private address, public name that leads here |
| T09 media import | PASS | Browser test and M4 |
| T10 skill library | PASS | M5 |
| T11 two genres | PASS, live in M5 | Not repeated |
| T12 editor regression | PASS | Browser test: text, color, time, layers, undo, redo, reload, versions |
| T13 context switching | PASS | M6; browser test with an MCP client |
| T14 conflict and crash | PASS | Browser test: killed agent, killed worker, stopped app |
| T15 export formats | PASS | Browser test |
| T16 local API security | PASS | `local-request-security.test.ts` |
| T17 preview and render isolation | PASS, one limit | M8A; the WebRTC limit remains |
| T18 accessibility | PASS | Browser test: keyboard, focus, widths, themes. No screen reader was used |
| T19 clean setup | PASS | New clone of the local commits, only the commands of the guide: install, build, first start, status, stop, backup, restore; then film, change and three exports in the browser (`clean/`). On the same Mac and user, not on a new one |
| T20 attribution and submission | PARTIAL | [Submission package](17-submission.md) prepared. Event rules NOT CHECKED, GSAP question open |
| T21 memory changes the result | PARTIAL | M5 and M6 as before: logo hold 2.0–2.4 s with memory, 1.1–1.3 s without; "no bouncy text" no difference. The new comparison is NOT RUN |
| T22 memory limits | PASS | Browser test: off, agree, use, forget, off. M3 and M6 for no key and unavailable |

### Final checks

- `npm run check`, the three typechecks, the Studio build and `git diff --check`: clean.
- `tests/cloud` with PostgreSQL: 807 pass, 1 skipped (the optional live smoke test).
- Full Studio suite, alone: 11,938 pass, 7 failed. One was real, a stylesheet missing from a test's list, and is fixed. Six in `WorkspacePageNavigation.test.tsx` ran out of their 5 seconds. Both files pass alone with the normal limits (137 of 137). The whole suite was not repeated after that.

Secrets, counts only: Geniffy key 0 in commits, build, browser pictures, logs and evidence. Two texts in the commits and three in older evidence look like a token; all are the public default of the upstream repository, which this app refuses.

Every copy of the app with the same Geniffy key uses the same memory. Tests therefore never use the real key (`GENIFFY_BASE_URL` with a stand-in).

### Left to do

- Part 5, the live rehearsal, after 23 December 2026, 00:42 IST, if weekly use is below 80 %. It needs a site, a permitted reference and own assets from the person.
- The answers in [17](17-submission.md#open-questions).

### Added after the M9 report: a reference video from a link

The person asked for it. **Reference video** now offers a link field next to **Choose a file**. Browser test part `videoLink` with the real launcher, worker and network: a public MP4 became ready and its frames were shown; a web page and a name that points to `127.0.0.1` were refused in plain words. Pictures: `~/motion-studio-evidence/2026-12-17-m9/video-link/`. No film was made from a linked video in this test. The other parts and the full Studio suite were not repeated; the tests of the request panel and translations, three typechecks and the Studio build pass.

### Added after that: video pages, with yt-dlp — 18 December 2026

Asked for by the person, which changes the decision in [04](04-creative-inputs.md). The launcher gets yt-dlp 2026.12.12 once and checks it (`scripts/video-downloader.json`); without it the app still starts. Rules and limits are in 04.

- Browser test part `videoLink`, real launcher, worker and network: 2 of 2 parts pass. A YouTube video of 10:35 asks for a part; 1:00 to 1:10 gave exactly 10 seconds without sound, and the review showed its frames. A web page without a video and a name that leads to `127.0.0.1` are refused. Pictures: `~/motion-studio-evidence/2026-12-17-m9/video-page/`.
- In the first run a linked MP4 was not ready after 90 seconds. It did not happen again in 5 runs and 25 separate downloads, so the cause is not proven. A silent connection is now given up after 15 seconds instead of 60.
- Tried outside the app: details were readable for YouTube Shorts, X, Loom, TED and Dailymotion. Vimeo, Reddit and Facebook wanted a sign-in. TikTok failed. An Instagram post gave no video. Getting around this is not planned.
- No film was made from a linked video, and no live Codex run was used.

### Changed after that: the video is read and deleted, and more is measured — 18 December 2026

Asked for by the person. A linked video is no longer saved as a library file. Rules and the list of what is measured are in [04](04-creative-inputs.md).

- Test clips with known truth: hard cuts at 2 and 4 s; a dissolve from 2 to 2.8 s and a fade through black from 2.5 to 3.5 s, each found within 0.15 s; a moving square that is not taken for a change; still and moving stretches; made-up beats at 75, 96, 120 and 140 BPM, each within 1 BPM; hiss, silence and uneven hits give no beat. These clips are simple. On real films, soft changes over strong movement can be missed, and a beat can be wrong.
- Browser test part `videoLink`, real launcher, worker and network, **scripted** agent: 2 of 2 parts pass. Link, part, review, approval, film. The agent got every picture and only the ticked values; the library holds no video. Pictures and the exact text the agent got: `~/motion-studio-evidence/2026-12-18-link/browser/`.
- Real downloads in the closed box, read to the end: X, Loom, TED, Dailymotion and YouTube. TED and Dailymotion failed first, because FFmpeg had no certificate list for parts of a playlist. One YouTube Short was refused with a request to prove that no bot is asking; the app says that the site did not give out the video. Vimeo wants a sign-in.
- Not known: whether the added values make live films better. That comparison needs live Codex runs, after the limit resets on 23 December.

### Changed after that: the agents get OpenMotion's tools for their film — 18 December 2026

- Requested by the user: give the in-browser agents the power OpenMotion has, scoped to the film they work on, with media generation left off.
- Read without asking: `openmotion_get_project` (now also `exportJobId`, `atProjectVersion`, `referenceVideo`), `openmotion_list_versions`, `openmotion_list_skills`, `openmotion_get_skill`, `openmotion_list_templates`, `openmotion_get_template`.
- Asked each time, like a save: `openmotion_restore_version`, `openmotion_import_assets` (`import` only), `openmotion_export_request`, `openmotion_export_cancel`. An answer allows only the next such call with exactly the arguments shown.
- Still out of reach: other projects, create, archive, open preview, media generation, design and game tools.
- Tests: `tests/cloud/agent-runs.test.ts` and `tests/cloud/claude-runner.test.ts` PASS. No live Codex or Claude Code run yet.

### Added after that: full access in the browser — 18 December 2026

- Requested by the user: give the browser agents everything they have in a terminal.
- A **Full access** switch per run (off by default). The agent gets its own tools (commands, files, web, skills) in a working folder per film, and every OpenMotion tool. Each command, file change, web request and change is put to the person, who can allow it once or for the rest of the run.
- Risk accepted by the user: with a shell and the network, text from a website or file could try to steer the agent. Mitigations: off by default, local bridge only, exact command shown before it runs, fixed instructions that treat that text as data.
- Tests: `tests/cloud/agent-runs.test.ts` (52) and `tests/cloud/claude-runner.test.ts` (13) PASS; Studio panels PASS. No live run with full access yet.

## Original contribution ledger
| Feature | Upstream reused | New work | Evidence / SHA | Event eligibility |
|---|---|---|---|---|
| M0 baseline and audit | Existing Studio, MCP, project/version services, templates, HyperFrames renderer | Target specification import, exact architecture inventory, native loopback baseline evidence and status ledger | Working tree on `e71c2b`; `audit-local.md`; export SHA above | Eligibility not checked; M9 gate |
| M1 independent shell | Existing routes, Projects dialog, editor, template library, Settings, MCP onboarding, export | Local product profile, Motion Studio identity, focused navigation, About credits and regression evidence | Working tree on `codex/motion-studio-shell`; M1 fixture and export above | Eligibility not checked; M9 gate |
| M2 native agent proof | Existing MCP, project and version services, production Skills, renderer, user-installed Codex and Claude Code | App-server probe and tests, two agent-authored films, compatibility matrix and runbook | Working tree on `codex/motion-studio-shell`; [M2 record](m2-native-agents.md) | Eligibility not checked; M9 gate |
| M3 browser-started agent runs | M2 probe, MCP tools, project, version and lint services, renderer, user-installed Codex, Geniffy SDK | Request guard, run-scoped token, approvals, validation and rollback, event replay, Codex panel, optional memory read | `codex/motion-m3-agent-bridge`; M3 log above | Eligibility not checked; M9 gate |
| M4 approved creative brief | Upload tickets, asset library, `importAssets`, media worker, pinned transport in `gateway/brand-network.ts`, MCP project read | Versioned brief and approval, runs from a brief, reference video checks, isolated website capture, composer and review | `codex/motion-m4-creative-brief`; M4 log above | Eligibility not checked; M9 gate |
| M6 shared memory | Version history and restore, M3 runs, M4 briefs, MCP project read, Geniffy SDK | Changes to a finished film, consented memory with a local record, film-only decisions, memory panel, shared request for Codex and Claude Code, handover tests | `codex/motion-m6-shared-memory`; M6 log above | Eligibility not checked; M9 gate |
| M5 routes, styles, templates, visual check | Director, production, recreate and template guides, library skills, built-in templates and clone service, `render_thumbnail` job, timeline reader, M3 approvals | Route from the brief, guide record, style choice, start from a template, frames shown to the agent and the person, one approved repair, two demo films | `codex/motion-m5-skills-demos`; M5 log above | Eligibility not checked; M9 gate |
| M7 AI panel in the editor | Dock, timeline, selection snapshot, pending-edit queue, change events, version history, M3 to M6 runs | One panel, strict selection field read by the server, saves tied to the run's version, read-only state during a run | `codex/motion-m7-m8-editor-release`; M7 log above | Eligibility not checked; M9 gate |
| M8 safe rendering, launcher, release checks | HyperFrames engine, exporter, Chrome, FFmpeg, GSAP, migrations, template sync, runtime lock | Render guard and gate, local GSAP, launcher, storage proof, local guide, generated notices | `codex/motion-m7-m8-editor-release`; M8 log above | Eligibility not checked; M9 gate |
| M9 end to end and submission | M3 to M8, website capture, MCP page and setup texts, launcher | Kept films and late answers, reading behind loading screens, local agent page, undo fix, browser test with scripted agent and memory, checklist, submission package | `codex/motion-m9-e2e-submission`; M9 log above | Eligibility not checked |

## Decisions and risk register
| Risk | Gate | Mitigation / decision |
|---|---|---|
| Clone differs from public main | M0 | Verify source and pin actual SHA |
| Native embedded subscription integration unsupported | M2 | Codex proven for a local prototype; not permitted for commercial or hosted use with this login. Claude Code uses external MCP handoff, pending acceptance |
| Authored films load GSAP from a public CDN | Closed in M8A | Local previews and exports use the bundled copy. Saved films keep the public address, so they still work elsewhere |
| GSAP licence excludes visual tools that compete with Webflow | Person | Decide, or ask Webflow, before offering the app to others |
| Foreign `Host` accepted, and CSRF check skipped, in `AUTH_MODE=dev` | M3a | Fixed in `a7da22c35`, with tests |
| Geniffy is hosted, and `briefing()` does not separate projects | M3/M6 | Opt-in, general preferences only, project decisions stay local, generation works without it. SDK tested with a key on 16 December 2026; read-only integration added in M3 (see 06) |
| Tokenless `/mcp` access in `AUTH_MODE=dev` | M3a | Fixed in `a7da22c35`. The default `DEV_PAT` is public, so set your own |
| Agent permissions unsafe | M3 | No bypass; native external handoff until resolved |
| Website capture unsafe | M4 | Controls proven on local fixtures. Separate process, no page scripts, pinned transport; off by default |
| Arbitrary generated code not visually editable | M5/M7 | Native supported controls only; source/AI edit |
| Preview isolation inadequate | Closed in M3 and M8A | Preview and renderer are both limited; the WebRTC limit in the M8A log remains |
| Reused code ineligible | Before M3 | Check rules; disclose actual contributions |
| Current branch is cloud/diskless, not the plan's assumed file-backed runtime | M0/M1 | Preserve canonical services; design a supported local supervisor/storage profile before changing architecture |
| Local S3 initializer incompatible with installed MinIO CORS API | M0/M8 | Closed in M8B. Accepted only after a real browser-style upload works for every page; other storage errors still stop the start |
| Native baseline versions drift from runtime lock | M0/M8 | Closed in M8B. The launcher uses the pinned versions and checks them |
| Native service teardown is not dependency-ordered | M0/M1/M8 | Closed in M8B. Reverse order, with clean exits checked |

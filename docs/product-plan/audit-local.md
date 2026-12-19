# M0 local baseline and architecture audit

Audit date: 16 December 2026

Checkout: `e71c2b6c21e99085bcd6e338b6f3af7a5b37a18c` on `main`

Scope: M0 only. No product redesign, rebranding, provider integration, destructive cleanup, merge, or publication.

## M0 implementation plan

1. Pin the checkout and supported runtime from the repository, then install the locked dependencies without changing either lockfile.
2. Map the actual Studio, project, edit, MCP, catalog, storage, rendering, and licensing boundaries before proposing changes.
3. Start the current container-first services on loopback with temporary data outside the checkout and no paid model calls.
4. Exercise a built-in project through public application contracts: read, revision-checked edit, API restart, reopen, MCP discovery, and immutable export.
5. Verify the downloaded MP4 independently, inspect representative frames, run affected repository checks, and record all failures and unresolved acceptance items.

## Pinned baseline

| Item | Actual result |
|---|---|
| Git | `main`, clean before M0 documentation changes, HEAD `e71c2b6c21e99085bcd6e338b6f3af7a5b37a18c`, origin `https://github.com/nexu-io/openmotion` |
| Host | macOS 26.4, Apple Silicon (`arm64`), timezone Asia/Kolkata |
| Node / npm | Repository pin Node `26.11.1`; installed and used with npm `11.20.0` |
| Browser | Google Chrome `157.0.8103.79`; runtime lock pins Chromium `156.0.8078.47` |
| Media tools | FFmpeg / FFprobe `9.1`; runtime lock pins `9.0.2` |
| Local infrastructure | PostgreSQL `16.16`, Redis `8.6.3`, MinIO `RELEASE.2025-10-15T17-29-55Z` |
| Native Agents | Codex CLI `0.176.0-alpha.10` with native ChatGPT login and verified read-only MCP. Claude Code `2.1.348` detected. |
| Runtime URL | `http://127.0.0.1:4173` with explicit `BIND_HOST=127.0.0.1` |
| Temporary data root | `/private/tmp/openmotion-m0.FMDBXY` (outside checkout; ephemeral M0 evidence only) |
| Model access | `MODEL_GATEWAY_MODE=mock`; billing sync and telemetry disabled; no paid API invoked |

The repository no longer implements the file-backed `MOTION_DATA_DIR` runtime described by older local documentation and assumed by parts of the proposed plan. The current `main` branch is diskless and requires PostgreSQL, Redis/BullMQ, and S3-compatible storage. This actual boundary takes precedence for M0. A future local-first product can wrap or adapt it, but M0 did not introduce a second project store.

## Current architecture and reusable modules

| Area | Exact implementation | M0 decision | Evidence and risk |
|---|---|---|---|
| Studio shell and routes | `studio/src/router/`, `studio/src/motion/WorkspaceFrame.tsx`, `shared/spa-routes.ts`, `studio/src/motion/workspacePageRouting.ts` | **KEEP / REFACTOR UI composition later** | Semantic lazy routes already isolate pages. Preserve the shell boundary and reuse routes; M1 may hide destinations but must not reintroduce query-only routing or static feature imports. |
| Motion editor | `studio/src/components/editor/`, `studio/src/hooks/`, `studio/src/utils/`, `studio/src/motion/` | **KEEP** | Existing preview, timeline, inspector, captions, assets, history, and export consumers are substantial and already use project revisions. Recompose them; do not replace them. |
| Shared edit semantics | `packages/edit-core/`, `src/services/project-edit.ts`, `src/services/ordered-text-edits.ts`, `src/studio/routes/file-mutations.ts` | **KEEP** | Studio and MCP already converge on revision-checked project transactions and durable history. The M0 edit used this path successfully. |
| API runtime | `src/entrypoints/api.ts`, `src/routes/`, `src/studio/` | **KEEP / REFACTOR local launcher later** | The Hono API serves Studio, projects, previews, auth, exports, and MCP. It currently expects cloud-style dependencies and defaults `BIND_HOST` to `0.0.0.0`; a local product must force loopback and own process lifecycle. |
| Project state | `src/services/workspace-service.ts`, `project-creation.ts`, `project-files-service.ts`, `version-history-service.ts`, `src/db/schema/` | **KEEP** | PostgreSQL metadata plus S3 CAS is the current source of truth. Do not add a parallel timeline database or file schema. A local packaging decision belongs after M0. |
| Studio project API | `src/studio/routes/projects.ts`, `files.ts`, `file-mutations.ts`, `history.ts`, `preview.ts`, `render.ts` | **KEEP** | Diskless preview and editing use ETags, `If-Match`, stable file versions, ordered saves, and history. Live M0 read/edit/reopen succeeded. |
| MCP | `src/mcp/server.ts`, `http-transport.ts`, `tool-dispatcher.ts`, `resources.ts`, `shared/phase1-tools.ts` | **KEEP / ADAPT onboarding later** | Live discovery returned 23 domain tools and 89 resources. M0 used `openmotion_get_project`, `openmotion_edit_project`, and `openmotion_export_request`. |
| Skills and creative catalog | `skills/`, `library/`, `template-library/`, `src/services/catalog-service.ts`, `scripts/sync-catalog-cas.ts` | **KEEP** | Four built-ins synced with 88 files and 68 unique blobs. Preserve creative guides, templates, provenance, and optional-media behavior. |
| Composition engine | `hyperframes.ts`, pinned `hyperframes@0.9.7`, `@hyperframes/*@0.9.7`, `src/studio/engine/` | **KEEP** | Native HTML/CSS/JS/GSAP composition, lint, timeline, preview bundling, and project inspection are working. |
| Rendering | `src/workers/render-export.ts`, `render-operations.ts`, `render-env.ts`, `scripts/verify-export.ts` | **KEEP / HARDEN host execution later** | Real M0 export passed all technical checks. The worker hydrates an immutable version, strips secrets, runs HyperFrames/Chrome/FFmpeg, verifies, uploads, and cleans temporary files. Native host execution lacks the container boundary described by production docs. |
| Assets and media | `src/services/asset-library-service.ts`, `src/workers/media-ingest.ts`, `src/routes/assets.ts` | **KEEP** | CAS and import paths are reusable. Live external generation must remain disabled for this product unless separately authorized; mock fixtures are test evidence only. |
| Model gateway | `src/services/model-gateway.ts`, `opendesign-adapter.ts`, `mock-model-adapter.ts` | **HIDE live gateway / KEEP mock for deterministic tests** | The target forbids new paid media APIs. Existing paid/platform paths are not a M0 deletion target because other code and tests depend on them. |
| Cloud account and subscription UI | auth/account routes, Studio account/subscription/model pages | **HIDE in focused local product; retain implementation pending dependency proof** | OIDC, PAT, entitlement, billing, and workspace features are cloud-oriented. Hiding is safer than deletion until local auth and shared dependencies are designed. |
| Games, Design Studio, workflows, unrelated hubs | route registry, `shared/cloud-features.ts`, feature modules under Studio, `templates/`, design libraries | **HIDE from focused motion navigation; audit direct dependencies** | Large catalogs share design assets, routes, and license material. M0 found no basis for deletion. |
| Desktop shell | `desktop/` and shared desktop contracts | **HIDE / AUDIT for possible launcher reuse** | The target is browser-first. Desktop code may still provide useful process supervision, signed configuration, update, and native handoff patterns. |
| Deployment | `deploy/docker-compose.yml`, `deploy/Dockerfile`, `deploy/k8s/` | **KEEP as upstream deployment; do not make it the V1 UX** | Compose is the supported full-stack baseline. M0 proved the same roles can run natively, but no supported native supervisor exists yet. |
| Design systems | `packages/design-system/`, `packages/open-design-ui/`, `docs/design-system.md` | **KEEP** | Mandatory source of interface styling and controls for later milestones. M0 made no UI changes. |
| Removal candidates | none | **REMOVE NOTHING in M0** | No directory has yet met the dependency, build, runtime, documentation, and license proof required for safe removal. |

## Live baseline evidence

### Runtime and storage

- `npm ci --no-audit --no-fund`: installed 443 locked packages without lockfile changes.
- `npm run db:migrate`: passed against the temporary PostgreSQL cluster.
- `npm run s3:init`: **failed after bucket creation** because this MinIO release returns `NotImplemented` for `PutBucketCors`. A real browser preflight to the bucket still returned `204` with the correct origin, method, and header allowances. This is a compatibility issue, not a clean pass.
- `npm run catalog:sync -- --builtin-only`: passed; four built-in templates, 88 files, 68 uploaded blobs, 20 deduplicated references, zero unavailable files.
- `npm run build:studio`: first attempt failed at the default ~2 GiB V8 heap; rerun with `NODE_OPTIONS=--max-old-space-size=4096` passed.
- API, media worker, and render worker started on loopback. `GET /api/health` reported PostgreSQL, Redis, and storage ready. `GET /api/environment/ffmpeg` reported an active worker with Chrome, FFmpeg, and FFprobe available.
- Temporary teardown stopped all six processes. Concurrent stop signals let PostgreSQL exit while the media worker was closing, so that worker logged PostgreSQL `57P01` after its graceful-shutdown hook began. A supported local supervisor must stop workers before backing services.

### MCP, project edit, and restart

- Live Streamable HTTP MCP initialization succeeded at `/mcp` with the synthetic dev PAT.
- Discovery returned 23 tools and 89 resources, including the production, template, recreation, media, design, engine, and font resources.
- The API bootstrapped built-in template `openmotion-welcome` as project `b54344f5-4fbf-4aea-a0f5-d6474acf4035` with 27 files.
- A revision-checked `editElements` command changed `hf-dw4y` in `compositions/intro.html` from `Great work starts here.` to `M0 baseline verified.`.
- Revision advanced from `64e96b…6568` / version 1 to `80c66b…ddd6` / version 2 (`143fb486-58c4-4503-b0e8-516ff007d45e`).
- After a graceful API stop and restart, MCP returned the same project, revision, version, stable element ID, and edited text. Persistence passed without reading from the checkout.

### Real MP4 export

- Export job: `0a16d669-c1e9-4941-8954-e78388554cbc`, immutable project version 2, composition `compositions/intro.html`.
- Output: `OpenMotion.mp4`, 712,099 bytes, SHA-256 `bb506dc0192f035319ad561a9651527101a095ff6167eade511e5d54b923b5b6`.
- Render time: 63,742 ms.
- Independent `npm run verify:export` result: **passed** MP4 container, H.264/yuv420p, 1920×1080, 30 fps, silent audio policy, 4.666667 seconds, 140 decoded frames, first/middle/last seeks, and unchanged-file check.
- Temporary evidence: `/private/tmp/openmotion-m0.FMDBXY/evidence/OpenMotion-M0.mp4` plus first/middle/last PNG frames. Manual frame inspection showed the edited text in the opening, a later typed-prompt frame, and the final animated `MOTION` title. No blank or repeated-frame failure was observed in those samples.

### Repository checks

- `npm run check`: passed design, plugin, marketplace, Skill, i18n, routing, layout, and TypeScript syntax checks.
- `npm run typecheck:studio`, `npm run typecheck:backend`, `npm run typecheck:cloud`: passed.
- Targeted deterministic suites: 93 tests passed, zero failed across MCP registry/onboarding, diskless Studio, export verification, and render environment/lifecycle coverage.
- `npm run build:studio`: passed with the 4 GiB V8 heap setting noted above.

## Initial security and operational concerns

1. `BIND_HOST` defaults to `0.0.0.0` in `src/infra/config.ts`; the local-first launcher must force loopback and reject accidental LAN exposure.
2. Local Compose intentionally leaves `PREVIEW_PUBLIC_ORIGIN` unset. Generated project code then shares the application origin instead of the production cookie-less preview isolation boundary. Treat untrusted generated/imported code as unsafe until an equivalent local boundary is proved.
3. `AUTH_MODE=dev` and the deterministic `DEV_PAT` are convenient for the baseline but are not a distributable local authentication design.
4. Native host execution used Chrome 157 and FFmpeg 9.1 instead of the runtime-lock Chrome 156 / FFmpeg 9.0.2. The export passed, but reproducible local release work must resolve or explicitly support this drift.
5. The current MinIO build does not implement the S3 CORS API used by `scripts/init-s3.ts`; startup orchestration needs a compatible S3 service or an explicitly tested compatibility path.
6. The native render worker inherited macOS process isolation rather than the container/Kubernetes restrictions documented for production. Secret stripping passed, but browser/network/filesystem isolation remains a release blocker for untrusted code.
7. Process lifecycle ordering is not packaged for native local use. The M0 concurrent teardown stopped every service but caused the media worker to observe PostgreSQL termination during its own shutdown. A launcher must sequence API/workers before Redis, PostgreSQL, and object storage and verify clean exit.
8. Initial state, since resolved: during the first M0 pass, browser UI control for `127.0.0.1` was declined by the local origin approval gate, so live editor playback, scrubbing, browser save feedback, and full-video playback were not exercised at that point. The origin denial cleared on a later attempt the same day, and all four checks were then observed and passed. The acceptance gate below and the browser acceptance follow-up in [16-status.md](16-status.md) hold the final evidence.
9. The repository contains live OpenDesign gateway, account, billing, telemetry, and cloud deployment paths. M0 ran with mock generation, billing sync off, telemetry off, and no paid calls; later milestones must hide or disable them without breaking shared project reads.
10. The root is Apache-2.0, but redistribution also spans `studio/LICENSE`, `template-library/LICENSE` and `NOTICE.md`, design/library notices, font notices, vendored GSAP/Three/D3 licenses, provider registry notices, and template-specific notices. There is no root `NOTICE` or `THIRD_PARTY_NOTICES.md`; consolidation is future work, not permission to drop distributed notices.

## Architecture document decision

`docs/product/architecture.md` remains accurate for the current container-first Phase 1 implementation and was not changed. The target architecture in `docs/product-plan/02-architecture.md` is explicitly prospective and currently conflicts with the repository's required PostgreSQL/Redis/S3 boundary. Future implementation must either adapt the existing services behind a supported local supervisor/storage profile or obtain explicit approval for a larger architecture change; M0 does neither.

## M0 acceptance gate

| Gate | Result |
|---|---|
| Actual repository and reusable-module audit | **PASS** |
| Pinned supported Node and locked dependency install | **PASS** |
| Local source runtime with real infrastructure | **PASS** |
| Built-in project create/open through application contracts | **PASS** |
| Revision-checked edit, save, restart, and reopen | **PASS** |
| MCP connect, tool discovery, and resource discovery | **PASS** |
| Real immutable MP4 export and technical verification | **PASS** |
| Representative rendered-frame visual inspection | **PASS** |
| Studio playback and paused timecode | **PASS**. Agent observed playback from 0.00 s and a distinct canvas frame. Pausing on a second run held 0.93 s. |
| Timeline ruler scrubbing | **PASS**. Agent observed distinct canvas states at 0.23, 2.20, and 4.23 s and backward seek to 0.23 s. |
| Visible save feedback and reopen | **PASS**. Agent observed `Saving…` then `Auto saved: 11:23:28`. The exact marker survived reload and reopening from All projects. |
| Actual MP4 playback and replay | **PASS**. In-app browser player covered [0, 4.666667] s and reached the natural end on the `MOTION` title. A seek to 2.32 s replayed to the end. The inline artifact SHA-256 matched the verified local MP4. |
| Native read-only MCP smoke test | **PASS**. Ephemeral Codex CLI with ChatGPT login called `openmotion_list_templates` and `openmotion_get_project` over `http://127.0.0.1:4173/mcp`. Both calls completed without error. Native results returned 4 templates including `openmotion-welcome` and confirmed `M0 browser save verified.` in project version 3 (`b14fff5b-1481-4c8d-a37a-ce0b097e5be1`), revision `a70dfa757ffad43527bec2d42e8f23f8867b174610a72c9c995256d1027428dd`. |

M0 **passed** on `e71c2b6c21e99085bcd6e338b6f3af7a5b37a18c`. The independent export verifier passed all 14 checks on the immutable version 2 artifact. The saved version 3 project and the original MP4 are retained for M1 regression testing. See the [living ledger](16-status.md) for the complete observations and runtime limitations.

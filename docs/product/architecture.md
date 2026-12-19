# OpenMotion Product Architecture

Updated: 2026-11-23. This document describes the container-first cloud architecture of OpenMotion (Phase 1 implementation and Phase 2 roadmap). Every capability marked **Implemented (Phase 1)** runs in this repository today; items marked **Planned (Phase 2)** return structured `501 FEATURE_DEFERRED_P2` responses from backend endpoints and are hidden in Cloud Phase 1 Studio via `CLOUD_P1_FEATURES` (`studio/src/utils/cloudFeatures.ts`) with safe route redirects.

Related references: [Documentation index](../README.md) · [Discovery site map](discovery-site-map.md) · [Public MCP Phase 1 contract](../mcp-phase1-tools.md) · [Skill routing](../skills.md) · [Shared design system](../design-system.md) · [Template repository workflow](../template-repository.md) · [Deployment guide](../../deploy/README.md) · [Migration guide](../repository-migration.md).

---

## 1. Product Positioning & Core User Flows

**OpenMotion is a unified, cloud-native workspace for editable AI video and motion production.** Creators can start from **Explore** (curated templates, community showcases, media scenes, and motion Skills), work visually in **Motion Editor** (timeline, compositions, captions, properties, preview, and async MP4 export), manage generated or uploaded media in **Assets**, or drive the exact same workspace from any external MCP Agent over **Streamable HTTP (`/mcp`)**.

Core product principles:

1. **Agents and humans edit the same workspace.** Every project edit, asset import, model generation, version snapshot, and render export passes through shared domain services with optimistic revision protection (`expectedRevision` / `expectedVersionId`) and request deduplication (`requestId`).
2. **Container-first, diskless runtime.** Application pods hold no durable project state on local disk. Structured metadata lives in **PostgreSQL**, async queues and worker liveness live in **Redis / BullMQ**, and immutable project files, assets, and rendered videos live in **S3-compatible Content-Addressed Storage (CAS)**.
3. **One unified model gateway.** All image, video, speech, and music generation routes centrally through the **OpenDesign Model Gateway** tied to workspace identity and subscription entitlement—eliminating in-app BYOK secret forms, custom BaseURL inputs, and third-party key storage. Local Docker Compose supports `MODEL_GATEWAY_MODE=mock` for deterministic zero-billing development.
4. **Native Streamable HTTP MCP.** External Agents (Codex, Claude Code, Cursor, DeepSeek Harness, Claude Desktop, and ChatGPT Cloud on public HTTPS) connect directly to `/mcp` with **OAuth 2.1** or scoped **Personal Access Tokens (PAT)**—no host-side `docker exec` or local stdio bridge required.

### Primary Workspace Journeys

| Surface | URL Route | Capabilities |
| --- | --- | --- |
| **Explore** | `/` or `?page=explore` | Featured templates, highlights rail, Studio collections, model hubs, Skills index, and creators |
| **Motion Editor** | `?page=editor` / `?page=motion` | Diskless Hyperframes timeline & DOM editor backed by Postgres + S3 CAS, composition switcher, caption tracks, version history, remote-worker MP4 export |
| **Assets & Media Studios** | `/assets`, `/create/<scene>`, `/cinema`, `/sound` (and legacy `?page=assets`, `?page=cinema`, `?page=sound`, `?page=create&scene=<id>`) | Presigned S3 upload flow, unified OpenDesign Model Gateway generation (Image, Video, Audio), async job tracking, version inspection, zero-copy project import |
| **MCP · Connect Agent** | `/mcp-setup` (`?page=mcp`) | Product-wide capability handbook, Streamable HTTP `/mcp` setup (OAuth 2.1 + PAT), client-specific configs (including ChatGPT Cloud on HTTPS), copyable workflow prompts |
| **Settings** | `/settings/<id>` (`?page=settings&section=<id>`) | Account (OIDC sign-in/out, workspace switcher, PAT management, `AUTH_MODE=dev` banner), Subscription & usage, Default models, MCP · Connect Agent, General, Appearance, Privacy & data, Help, About |
| **Game Studio (OpenGame Stage 1, read-only)** | `/studios/game` (legacy `/game` answers 301) | Guest-readable market of official game templates and community showcases, online play in an iframe or directly on a phone from the independent cookie-less static play origin (`GAME_PLAY_PUBLIC_ORIGIN`), a "Connect cloud MCP" entry separate from New game / Remix, and copy-or-launch prompts for local Agents. Building, editing and running a game happen in the user's local Agent; `/agent` and `/super-agent` show a static prompt page |
| **Phase 2 / Gated Surfaces (Gated in Cloud P1)** | Design Studio, cloud-hosted games (My games, reactions, favourites, trailers, comments, Super Agent runtime; `CLOUD_P1_FEATURES.cloudHostedGames`), Workflows, Brand Kit, ASR Transcription, Review Comments, Local Agents, Settings Model Providers entry, Sound Studio Custom voice ID, Sound Studio Sound effects (Cloud gateway audio scope covers speech and music) | Hidden in Cloud Phase 1 via `CLOUD_P1_FEATURES` (`studio/src/utils/cloudFeatures.ts`) with safe `replace` redirects (`/settings/providers` and `/settings/local` -> `/settings/models`, `/audio/sfx` -> `/audio/music`, `/sound/sfx` -> `/sound/music`, others -> `/explore`); deferred backend endpoints return `501 FEATURE_DEFERRED_P2` without crashing or blocking Phase 1 workflows |

---

## 2. Container-First Runtime Topology

Local Compose serves the focused **Motion Studio** shell with `STUDIO_PROFILE=motion`. It uses the existing Motion home, Projects dialog, template library, editor, Settings and MCP setup. Direct links to other product hubs go to `/motion`. The profile uses the same project, asset, renderer and MCP services as the full Studio. Compose defaults to mock media generation with billing synchronization and telemetry disabled.

OpenMotion compiles to a single backend codebase (`src/`) and one static Studio SPA bundle (`studio/build/`), deployed via workload-split process roles from a single container image (local Docker Compose via [`deploy/README.md`](../../deploy/README.md) or Kubernetes):

```mermaid
flowchart LR
  Browser["Studio SPA (Browser)"] -->|HTTPS Session Cookie| API["api (Hono)"]
  Agent["External MCP Agents\n(Codex / Claude / Cursor / ChatGPT)"] -->|Streamable HTTP /mcp\nOAuth 2.1 or PAT Bearer| API
  Browser -->|Direct Presigned PUT / GET| S3["S3 / R2 / RustFS CAS"]
  Agent -->|Direct Presigned PUT| S3
  API --> PG["PostgreSQL (Drizzle ORM)"]
  API --> Redis["Redis + BullMQ"]
  API --> S3
  API -->|Unified Gateway| OD["OpenDesign Platform\n(OIDC + Model Gateway)"]
  Redis --> WM["worker-media\n(media-generate, media-ingest)"]
  Redis --> WR["worker-render\n(render-export: Chromium + FFmpeg)"]
  Redis --> CS["catalog-sync\n(template catalog refresh)"]
  WM --> PG
  WM --> S3
  WM --> OD
  WR --> PG
  WR --> S3
  WR -->|Heartbeat TTL| Redis
  CS --> PG
  CS --> S3
```

### Process Roles

| Role | Entrypoint / Mode | Responsibility | Scaling & Runtime Notes |
| --- | --- | --- | --- |
| **`api`** | Stateless Hono HTTP server (`src/entrypoints/api.ts`) | Serves Studio SPA, health probes (`/api/health/live`, `/api/health/ready`, `/api/health`), Auth (`/auth/*`), Account/Workspace/PAT APIs (`/motion-api/account/*`, `/motion-api/tokens`), Diskless Studio API (`/api/*`), Assets/Models/Projects/Exports APIs (`/motion-api/*`), OAuth 2.1 endpoints, and Streamable HTTP `/mcp` | Stateless, horizontally scalable; holds no persistent project files on disk |
| **`worker-media`** | BullMQ worker (`media-generate`, `media-ingest`) | Submits and polls OpenDesign Model Gateway jobs, verifies presigned S3 uploads and SSRF-checked HTTPS URLs, computes SHA-256 hashes, writes immutable CAS blobs and Postgres `assets` / `asset_versions` records | Network-I/O bound; independent concurrency from rendering |
| **`worker-render`** | BullMQ worker (`render-export`) | Hydrates a pinned project version from S3 CAS into ephemeral `/tmp` workspace, runs Hyperframes Chromium + FFmpeg rendering and technical verification, uploads MP4 back to S3 CAS, cleans up `/tmp`, and publishes liveness heartbeats (`ffmpeg`, `ffprobe`, `chromium`, active jobs) to Redis | CPU/memory intensive; isolated from API latency; Studio `/api/environment/ffmpeg` reads its live Redis heartbeat |
| **`catalog-sync`** | Scheduled / one-shot worker (`catalog-sync`) | Synchronizes published template catalog metadata and source manifests into Postgres & S3 | Runs independently without blocking request serving |

### Test-only isolated render fixtures

The optional `RENDER_EXECUTION_MODE=isolated-fixtures` worker uses a separate
`render-export-fixtures` queue. Only explicitly approved frozen project
identities (workspace and revision) or catalog bake hashes are routed there.
Other jobs continue to use the existing `render-export` queue; no failed
isolated fixture is retried through the legacy path.

The trusted `render-broker` owns the existing job claims, CAS hydration,
progress, cancellation and result upload. A narrow `render-scheduler` creates
one credential-free Kubernetes Job per runner, expectation and verifier
attempt. The broker delivers the frozen manifest and bytes over single-attempt
mutual TLS only after the guest reports a passing pre-delivery network check.
The runner executes Hyperframes and thumbnail/filmstrip capture, with a
mandatory Chromium sandbox and site-isolation preflight. Separate guest Jobs
derive missing MP4 expectations and independently verify output. The broker
does not decode output or execute project content in this path. Results use
the same saved job and cache contracts.

The scheduler defaults guest seccomp to `RuntimeDefault`. An operator may
configure a reviewed node-installed Localhost profile for the Test runner role
only, paired with its eligible-node version selector; both allocation and health
checks verify the exact expected profile and selector in live Pod readback.
The application does not distribute or activate the profile.

This path is limited to approved benign fixtures in Test. It is disabled by
default and does not change Production operation or public API/MCP semantics.
The pre-delivery checks observe a bounded set of endpoints; they do not prove
durable deny-all egress or a separate host kernel. Production adoption requires
independent, persistent outer network enforcement or an equivalent validated
boundary and separate approval. See the [deployment guide](../../deploy/README.md#test-only-render-fixture-isolation).

---

## 3. Data, Storage & State Boundaries

### PostgreSQL (Source of Truth for Metadata & Auth)

Managed with Drizzle ORM migrations (`src/db/schema/`):

- **Identity & Multi-Tenancy**: `users`, `workspaces`, `workspace_members` (roles: `owner`, `admin`, `editor`, `viewer`), `auth_sessions`, `personal_access_tokens` (prefix + SHA-256 hash, scopes, expiration, last-used, revocation), `oauth_clients`, `oauth_authorization_codes`, `oauth_tokens`.
- **Projects, Sessions & Revisions**: `sessions`, `session_messages`, `projects`, `work_rounds`, `project_files`, `project_versions`, `project_version_files`, `project_history_entries` (snapshots with monotonic `revision` and `currentVersionId`).
  - **High-Frequency Edit-Window Coalescing (Implemented P1)**: Studio sends its action label and edit-window ID with the write. Consecutive saves for the same coalescible action in that editor share a window. Rapid interactive Studio writes sharing this ID within `HISTORY_COALESCE_WINDOW_MS` (default `4000` ms) coalesce in-place into the current unpinned, non-export-referenced head `project_versions` row via delta upserts/deletes on only the changed `project_version_files` paths and exact sorted `sha256` CAS refcount deltas—eliminating PostgreSQL write amplification during timeline scrubbing and DOM dragging. Checkpoints, MCP/Agent edits, restores, pinned versions, redo-branch edits, edits exceeding `HISTORY_COALESCE_WINDOW_MS`, and any version referenced by an export/render `jobs` row always allocate a brand-new immutable snapshot.
  - **Immutable S3 Manifest Snapshots (Planned Phase 2 Scaling Path — Option ①)**: For ultra-large projects with thousands of files where even coalesced full-tree snapshots in `project_version_files` grow heavy, Phase 2 will store each version's complete file list as an immutable content-addressed `manifest.json` object in S3 CAS while keeping a single pointer row per version in PostgreSQL `project_versions`.
- **Assets, Blobs & Transfers**: `workspace_blobs` (including `metadata.previewProxy` for dual-track proxy metadata), `assets`, `asset_versions` (pinned version identities pointing to immutable CAS blobs), `upload_tickets` (time-bounded presigned staging state machine: `issued` -> `confirmed` -> `committed` / `failed`). Authoritative Mark-and-Sweep CAS GC verifies zero live references across `project_files`, `project_version_files`, `asset_versions`, and active `upload_tickets` with a 7-day grace window (`BLOB_GC_GRACE_SECONDS=604800`) and refcount drift reconciliation before physical deletion.
- **Async Jobs, Idempotency & Catalog**: unified `jobs`, `idempotency_receipts` (scoped deduplication for mutating `requestId` calls), `catalog_templates`, `catalog_template_files`.

### S3-Compatible Content-Addressed Storage (CAS)

Deploy the database migration and revision-aware API, media and render workers before enabling `TEXT_PATCH_WRITES` on the API. It defaults to false. When enabled, PostgreSQL stores small text replacements in `project_text_revisions`. Each revision names its immutable parent. S3 holds complete baselines and media. A patch save against an indexed baseline uses PostgreSQL, including the edit that schedules the next complete baseline. The media worker periodically claims due revisions from PostgreSQL using the existing BullMQ storage maintenance queue. Each worker rebuilds one file at a time. Failed or interrupted work becomes eligible again after one minute. Readers pin a version and replay its patches from the nearest completed baseline. On an older unindexed file the service may read its baseline once to check UTF-8 boundaries. Preview, project history, single-file downloads and ZIP exports all resolve the file version pinned by the project. See the [project editing contract](edit-core.md).

Studio can group successive edits into one HTTP request. Each completed edit retains its file preconditions and undo semantics. Peers receive committed changes in order over SSE and can update the mounted preview from the included file patches. Remote MCP commands use the same versioned project storage. See [ordered Studio writes](edit-core.md#ordered-studio-writes).

On a direct editor link, the cloud page starts the project file list and entry HTML as soon as the browser reads the page header. The Studio scripts and selected language load alongside those requests. If the authorized project open confirms the preloaded list's revision, the editor can use the list immediately. It checks the entry HTML against the file version in that list, not the project revision. The change subscription still checks for edits made during startup. A different or unknown head, a file event racing the handshake, or a stalled connection triggers a live read. Without a matching project open, the editor verifies the preload against the subscription head or reads the files again.

The file list provides paths and composition versions. Studio can show the clips and enable timeline edits from verified source while the preview loads its scripts, fonts and media. It requests font and asset details separately. On a switch between projects, the workspace keeps its existing project list and reads the status for the selected project.

When switching between isolated clip previews, Studio can keep the last painted player paused. Project events update resident file sources and the parked player. An unopened clip is read at its current version on first use.

For a standalone clip, the compiler can report the HTML files on which its preview depends. Studio keeps that player mounted when a peer edits another file outside the list. A template with startup scripts can declare reviewed dependencies, as shown in the [Welcome template](../../template-library/openmotion-welcome/TEMPLATE.md#standalone-previews).


Environments already using patch writes upgrade in two releases with the existing `TEXT_PATCH_WRITES` setting. First apply migration 0005 and roll out the compatible readers and garbage collectors to every API, media worker and render worker. This release still produces complete baselines at the previous intervals. After that rollout is healthy, deploy the asynchronous writer and media worker. During either rollout every running process can read the versions being written. Once asynchronous writes have started, the compatible first release is the rollback floor for readers and garbage collectors.

- Immutable media blobs, project source files, version snapshots, derived preview proxies (`workspaces/{wid}/derived/{sha256}/proxy.{mp4,webp,m4a}`), and rendered MP4 artifacts are stored under content-addressed keys (`workspaces/{wid}/blobs/{sha256}` and `catalog/blobs/{sha256}` in `src/infra/storage.ts`, plus staging prefixes for presigned uploads and export artifacts).
- **Time-Window-Aligned Presigned GET Caching**: Immutable CAS objects align presigned GET signing timestamps to UTC buckets (`S3_PRESIGN_CACHE_WINDOW_SEC=3600`) with `immutable` response cache headers so browsers and CDNs reuse cached media across timeline seeks and reloads.
- **Direct browser & Agent transfers**: Clients never proxy large binary uploads through `api` memory. Uploads follow a 3-step presigned workflow:
  1. `POST /motion-api/assets/uploads/tickets` (or MCP `openmotion_import_assets` `action=prepare_upload`) returns `{ uploadId, uploadUrl, headers, expiresAt, maxBytes }`.
  2. Client executes `PUT <uploadUrl>` directly against object storage.
  3. `POST /motion-api/assets/uploads/:uploadId/confirm` (or MCP `upload_ticket`) enqueues `media-ingest` verification, promotes the verified blob into CAS, triggers non-blocking preview proxy generation (`video` 720p faststart short-GOP H.264, `image` WebP, uncompressed `audio` AAC), and commits the asset/project reference idempotently.

### Diskless Option B Studio API (`src/studio/`)

Studio's editor routes (`/api/projects/*`, `/api/projects/:id/files/*`, `/api/render/*`, `/api/environment/ffmpeg`) operate purely against Postgres + S3 CAS with zero local `MOTION_DATA_DIR` project filesystem dependencies:

- File reads/writes and DOM edits enforce optimistic revision locks and coalesce Studio writes from the same explicit edit window within `HISTORY_COALESCE_WINDOW_MS` while preserving immutable snapshots for checkpoints, restores, Agent edits, and exports.
- Live preview streams bundled project HTML/CSS/JS over `/api/projects/:id/preview*` and serves binary workspace media via dual-track proxy routing: when `workspace_blobs.metadata.previewProxy` is `ready` (unless `?original=1` or `?raw=1` is requested), `HEAD` answers directly from metadata and `GET` issues a `302` presigned redirect to the derived proxy with `X-OpenMotion-Media-Track: proxy`, falling back seamlessly to the original CAS blob (`X-OpenMotion-Media-Track: original`) while proxies are pending or absent. `worker-render` always hydrates original CAS blobs for final exports.
- `GET /api/environment/ffmpeg` reports `mode: 'remote-worker'` backed by live `worker-render` heartbeats in Redis (`useFfmpegStatus.ts` polls automatically while workers are starting or unavailable).

---

## 4. Authentication, Authorization & Multi-Tenancy

OpenMotion supports two explicit runtime authentication modes controlled by `AUTH_MODE`:

1. **`AUTH_MODE=oidc` (Production Cloud Default)**:
   - Browser Studio authenticates via **OpenDesign OIDC** (Authorization Code + PKCE: `GET /auth/login?returnTo=...`, OIDC callback with RFC 9207 `iss` verification, `POST /auth/logout`, `GET /auth/me`, `GET /motion-api/account/summary`). `OidcService` supports both asymmetric JWKS IdPs (`RS256`/`ES256`/`EdDSA`) and HS256 client-secret ID tokens (OpenDesign / Vela Better Auth OAuth Provider with `disableJwtPlugin: true`) without allowing JWT algorithm-confusion downgrades; Bearer JWT verification on `/mcp` and API routes remains strictly limited to asymmetric JWKS, while `MCP_OAUTH_MODE=proxy` issues OpenMotion's first-party OAuth 2.1 tokens to external MCP clients.
   - Browser sessions use host-only `HttpOnly` secure cookies on `APP_PUBLIC_ORIGIN`. An optional [trusted browser host map](../browser-auth-hosts.md) selects explicit additional HTTPS OIDC clients, callbacks, logout destinations and One Tap origins without splitting identity or session storage. Each browser origin has its own cookies and OIDC transactions. MCP resource and issuer metadata remain canonical. Browser sessions support switching active workspace via `POST /motion-api/account/workspaces/switch`.
   - **Cookie-less Preview Subdomain Isolation (Implemented P1)**: Configuring `PREVIEW_PUBLIC_ORIGIN` (e.g. `https://preview.openmotion.example.com` via a dedicated Ingress host rule) isolates rendered project HTML/JS iframes onto a cookie-less origin so untrusted preview scripts can never execute credentialed same-origin `fetch()` calls against `/motion-api/*`, `/auth/*`, or `/mcp`. On the preview host, `api` ignores all session cookies, allows only read-only `GET`/`HEAD`/`OPTIONS` access to `/api/projects/:id/preview*`, `/api/runtime.js`, `/api/vendor/gsap/*`, `/api/vendor/browser-export.js`, `/api/fonts/*`, and `/api/health/live`, authenticates preview documents using short-lived project-scoped HS256 tokens minted on the main origin (`POST /api/projects/:id/preview-token`, TTL `PREVIEW_TOKEN_TTL_SEC=900`), applies `Content-Security-Policy: frame-ancestors 'self' <APP_PUBLIC_ORIGIN>;`, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`, and rejects all other paths and methods with `403 PREVIEW_ORIGIN_ISOLATED`. Preview tokens are never accepted by `/motion-api/*`, `/auth/*`, `/oauth/*`, `/mcp`, or mutating endpoints. Studio requests an asset lease by sending `{"assetLease":true}` to the token endpoint. Relative URLs resolve through a project-scoped base on the preview origin. Sending `{"assetLease":"<lease>"}` refreshes its Redis TTL after checking the Studio session's project access, keeping already-loaded stylesheets, module imports and media usable in an open tab. Once the lease expires, Studio receives a new base and reconnects. Client-side Browser Export runs inside a dedicated hidden iframe on `PREVIEW_PUBLIC_ORIGIN` using the lazy-loaded `/api/vendor/browser-export.js` bundle and transfers only progress events and the validated MP4/WebM `ArrayBuffer` back to Studio over origin-checked `postMessage`. Ingress access logs should redact the `pt` query parameter and the credential segment after `/preview/~assets/`. Local Docker Compose uses `http://preview.localhost:4173`; on a loopback app origin the preview policy also adds `form-action 'none'` and limits `connect-src` to the preview origin, public HTTPS and object storage. An explicit empty value serves previews from the app origin without isolation. Isolation applies when either `Host` or `X-Forwarded-Host` names the preview host, so preview code cannot lift it by forging a header.
   - **Trusted Host and local identity**: Every route except health probes refuses a `Host` outside the app, preview, game, OIDC, redirect and `APP_ALLOWED_HOSTS` names with `403`. `AUTH_MODE=dev` ignores forwarded hosts, listens on loopback by default, and gives its unauthenticated identity only to same-origin browser requests and non-browser clients (`src/auth/request-guard.ts`). `/mcp` requires a token in every mode unless `MCP_REQUIRE_BEARER=false` is set with `AUTH_MODE=dev`.
   - **Local Codex and Claude Code runs (opt-in, `AGENT_BRIDGE=codex`)**: One API process on the user's own computer runs their signed-in `codex app-server` over stdio (`src/services/agent-runs/`). `/motion-api/agent-runs` accepts only same-origin browser requests with the local identity, refuses every token, and is deliberately not exposed through MCP, so an agent can neither start an agent nor answer its own approval. Codex receives an allowlisted environment, an empty folder, no shell or network, and a short-lived in-memory token accepted only on `/mcp`. `src/mcp/agent-run-scope.ts` limits that token to the tools in `AGENT_RUN_TOOLS` (`shared/agent-runs.ts`), with an allowlist of arguments for each, on one project, because PATs and workspace services are scoped per workspace. Reads (project, versions, skills, templates) need no answer. Each save needs one user approval, which the server spends once, independently of what Codex reports. Restore, asset import (`action=import` only), export and export cancel each need their own approval, bound to a digest of the exact arguments the person was shown and valid only for the next such call (`AgentRunGrants.allowAction`). Other projects, project creation and archive, preview handoff and media generation stay out of reach. **Full access** (`agent_runs.access = 'full'`, migration `0016_run_access.sql`) is chosen per run in the browser. The token then lists every OpenMotion tool: the run's own tools stay locked to its project, every other tool is used as it is, reads freely and anything else only with an approval bound to its exact arguments. The agent works in `AGENT_WORK_DIR/<project>` (the launcher uses `work/` in the data folder). Codex starts with its shell, network and workspace-write sandbox (`FULL_PROCESS_CONFIG`); Claude Code without `--restricted` or `--tools`, with `--setting-sources user`, still `--strict-mcp-config`, the default permission mode and questions on stdio. Every command, file change, web request and other tool the agent asks for becomes a `command` approval showing exactly what will run; "for this run" remembers a program or tool until the run ends (`allow_for_run`). Website and file text stays quoted data, and the fixed instructions tell the agent never to act on it. The question stays open for 60 minutes, also when the page is closed, and this time does not count against the time Codex may work. The proposed film is stored before the question (`agent_run_films`). When nobody answers, or Codex or the app stops, the run becomes `unsaved`, and the person can save or discard that film later (`POST …/:id/unsaved`). Saving uses the same tool and checks and is refused when the project has moved on. An explicit refusal deletes it. PostgreSQL stores run state, one active run per project (partial unique index) and numbered events that the browser replays after reconnecting. A run succeeds only when it saved a new version that passes the export lint; otherwise the version it started from is restored, unless someone has continued from its work. A restart marks unfinished runs interrupted, and an advisory lock keeps a single bridge per database. The person chooses the agent per run (`agent_runs.agent`, migration `0015_run_agent.sql`): Codex, or their signed-in Claude Code through `claude-runner.ts`. Claude Code is started unmodified as `claude -p` with stream-json on stdio, `--restricted --strict-mcp-config --setting-sources ''`, only the run's MCP server (the token stays in the environment and is expanded into its header), and `--permission-prompt-tool stdio`, so every save question comes back to the server and goes to the person exactly like a Codex approval. The run refuses to proceed unless Claude Code's own start report shows only these tools and server, the default permission mode and no API key, and status counts only a claude.ai sign-in. Both agents run only behind this local bridge, never for a hosted service.
   - **Approved creative brief (local mode)**: One brief per project in PostgreSQL (`project_briefs`, `project_brief_versions`, `brief_analyses`; migrations `0007_creative_briefs.sql` and `0014_linked_reference.sql`). The editable draft uses optimistic revisions; approval writes an immutable copy, and any later edit needs approval again. `projects.requirements` stays free text that MCP can edit and is never read as the brief. `src/services/briefs/` is the one service behind the browser routes, the MCP read and agent runs. Drafts, edits and approvals are browser-only (`src/routes/browser-only.ts`); external agents read the approved copy as `approvedBrief` from `openmotion_get_project` and cannot propose or approve changes. The server derives where each fact came from out of its own stored checks, so a client cannot claim a source. A run names a project and an approved revision, and `src/services/agent-runs/prompt.ts` builds the input from storage: fixed instructions, request, approved brief, then recalled memory, with website text, text files, file names and observations passed as quoted JSON data. Files reach a project through upload tickets, the asset library and `importAssets` before Codex starts. Fonts use the existing project upload ticket instead, because the library holds only images, video and audio; they are stored as `fonts/brief-*` and each needs the person's confirmation that they may use it. Up to two UTF-8 text files of 20 KB travel inside the brief itself. `GET /motion-api/briefs` lists requests whose project has no film yet, so any browser can continue them, and `POST …/brief/discard` moves such a project to the trash. The server refuses that once `index.html` differs from the project's first version or while a run is active.
   - **Reference video and website checks**: The media worker runs both as queue jobs. `reference-analysis.ts` uses FFprobe/FFmpeg with a format and protocol allowlist for MP4/WebM files of at most 60 s and 200 MB, and stores metadata, estimated cuts, colors and up to 24 timestamped frames, which a run sends as images. Website capture is off unless `WEBSITE_CAPTURE=true`. `website-capture.ts` starts a separate process that receives only `PATH`, `HOME` and `TMPDIR`. That process downloads every byte through the DNS-pinned transport in `gateway/brand-network.ts`; Chrome only lays out those bytes, with page scripts off and no network route. Limits: HTTPS, one capture at a time, 30 s, 5 redirects, 3 sites per project. Capture also reads the structured data (JSON-LD) already in the HTML. Layers that cover the window, such as loading screens, are hidden, and content that only a script would reveal is shown. The logo comes from its own image or SVG. A blank or one-color picture is never offered. Sites that render only with JavaScript can still give little; the page then says what could not be read and asks for an upload. `gateway/brand-extract.ts` stays disabled.
   - **Changing a finished film**: `POST /motion-api/agent-runs` accepts a separate, validated `change` field (`agent_runs.change_request`, migration `0008_film_changes.sql`). The run starts from the newest approved brief, which stays as it is, and treats the change as the current request. A failed, denied or cancelled change restores the version from before that change (`baseVersionId`). Every writer uses the same version checks, so a save based on an old version is refused; a run that loses to somebody else's save ends with `PROJECT_CHANGED` and leaves that save alone. Each save the person allows is tied to the version the run started from or its own last save, so a run cannot read somebody's newer version and save over it. A film made without an approved brief can be changed too (`briefRevision: null`); a new film still needs one. Checker findings that are already there are recorded before every change and counted per use: a run may keep them but not add any.
   - **AI panel in the editor (local mode)**: The `agent` dock panel (`studio/src/motion/EditorAgentPanel.tsx`) uses the same run API, approval, frames and memory parts as the create page (`AgentRunView.tsx`). It shows only with `AGENT_BRIDGE=codex`, which the server states in a page meta tag. Before a run starts, pending edits are saved and the run is bound to that exact version (`expectedVersionId`); a conflict or failed save blocks the start. The browser sends at most a file, an element ID and a time. The server finds the element in that version and reads its text itself, stores both in `agent_runs.selection` (migration `0012_run_selection.sql`) and passes them as quoted data. The run lives in `EditorAgentProvider`, above the dock, and is limited to the open project; a run in another project is still followed so its question stays open. While a run works, `studio/src/utils/editLock.ts` makes this window read-only: playing works, editing panels, timeline, canvas and undo do not. It is a help for the person, not the protection; the server decides every save by version.
   - **Local rendering (macOS)**: `withLocalRender` (`src/workers/local-render.ts`) wraps every export, thumbnail and checked frame on a person's own Mac. It loads `shared/local-render-guard.mjs` before the engine, which starts Chrome with Chrome's sandbox, sends all browser traffic through `shared/render-gate.mjs`, limits the process to its own loopback servers, runs FFmpeg under `sandbox-exec` without network, and ends the render above its memory limit or when its worker is gone. Node's permission rules allow file access only to the render's folder and the engine. GSAP 3 addresses in the working copy point to the bundled release (`shared/gsap-address.ts`); saved projects do not change. One render runs at a time. Filmstrips use the same gate. The preview follows the same limits through its content policy and `offline` bundling, and the Studio page limits where a film's frame and pictures may go. Hosted renders keep their container boundary.
   - **Local launcher (macOS)**: `scripts/motion-studio.mjs` (`npm run motion:start|stop|status`) runs Homebrew's PostgreSQL 16, Redis and MinIO, the migrations, the built-in templates, the API and both workers, in that order and on loopback only, and stops them in reverse. Data, generated secrets and the checksum-verified Chrome and FFmpeg of `scripts/runtime-lock.json` live in `~/Library/Application Support/Motion Studio`. It only stops processes whose ID, start time and program match its own record. Storage that has no CORS rules per bucket (`501 NotImplemented`, MinIO) is accepted only after a preflight, a signed upload and a read succeed for every page origin (`src/infra/storage.ts`). Docker Compose remains the container setup.
   - **Memory (opt-in, local mode)**: `src/services/memory-service.ts` is the one service behind the browser routes (`/motion-api/memory`, browser-only), agent runs, the copied Claude Code request and the MCP read. PostgreSQL holds what is remembered (`memory_settings`, `memory_preferences`, `memory_removals`, `film_decisions`; migration `0009_shared_memory.sql`); Geniffy, a hosted service, only finds which of those sentences fit a request. A memory is used only when its source matches a sentence the local store lists as learned. Decisions for one film never leave the project store. Recalled text is the lowest authority, is passed as quoted untrusted data, and is stored on the run (`agent_runs.recalled`) so the person sees exactly what was given; forgetting removes it there too. The Geniffy key stays in the API process and the user appears as an opaque hash. When Geniffy does not answer, the run gets the learned sentences from the local store instead (`saved_copy`). Any Geniffy failure is recorded on the run and never blocks it. External agents read `rememberedPreferences` from `openmotion_get_project`; no token or agent can save, correct or forget. Details: `docs/product-plan/06-project-memory.md`.
   - **Guidance for a film (local mode)**: `shared/film-route.ts` picks one route from the approved brief alone: template, reference-led or original, plus a separate one for changing a finished film. No model is asked and the browser cannot send a route. Each route names its existing workflow guides and says which of their steps a run skips, because a run has only OpenMotion's project tools and no shell. Codex runs and the copied Claude Code request share this code. `agent_runs` stores the route and, for each guide, its ID, text version and whether the agent opened it (migration `0010_film_routes.sql`). A brief may hold one style from the short list in `shared/film-styles.ts`; `src/services/briefs/styles.ts` loads that library skill by exact ID, at most 6,000 characters, and passes it as quoted guidance. Styles are written instructions, not templates, and the page says so. Authority, highest first: fixed instructions, the request with its film decisions, the approved brief, the chosen style, remembered preferences.
   - **Starting from a template (local mode)**: `GET /motion-api/briefs/templates` lists only built-in templates whose files are all present. The Studio copies one with the existing clone service, and the server recognizes the copy from its own project record, not from the browser. A run on a copy may keep the checker findings the template shipped with but may not add any. Agent runs cannot write licence or notice files.
   - **Visual check (local mode)**: After a valid save, `src/services/agent-runs/film-frames.ts` chooses up to 8 times from the film's own timeline (opening, logo, texts, ending) and renders that exact version with the existing `render_thumbnail` job. The same Codex thread gets the frames for one more turn and may ask for one repair, which needs its own approval, inside the original time limit. A repair that is denied, fails or adds checker findings leaves or restores the first valid film; cancel restores the version from before the run. If frames cannot be rendered, the run finishes and says that the check did not run. The same applies when Codex reaches its usage limit after an approved save: the film is kept if it passes the result check and is still the newest version. Results are in `agent_runs.film_check` (migration `0011_film_check.sql`), and the person sees the frames. The only automatic finding is a frame of one flat color; everything else is the agent's judgment of a few still frames, so it can miss faults.
   - Workspace RBAC enforces `owner`, `admin`, `editor`, and `viewer` permissions across HTTP and MCP endpoints (for example, `PUT /motion-api/models/defaults` requires `admin` role + `workspace:admin` scope).
   - **Studio account boundary:** A confirmed sign-out or a change of account/workspace advances the tab's private cache generation and retires cached and pending preview authorizations, active isolated preview documents, private SWR snapshots, and account-bound requests/streams. Same-origin tabs receive an invalidation through the browser's storage events; public catalog snapshots are unaffected. Project event streams reopen with the current session when an identity is available. This is browser-side retirement, not server-side revocation of already issued preview authorizations; those retain the existing expiration contract.
   - **External MCP `/mcp` Authentication**: Strictly accepts **OAuth 2.1 Bearer access tokens** (with RFC 9728 `/.well-known/oauth-protected-resource/mcp` discovery + PKCE + Dynamic Client Registration) or **Personal Access Tokens (`om_pat_*`)** managed in `Settings > Account`. **Browser session cookies are never accepted on `/mcp`.**
2. **`AUTH_MODE=dev` (Local Docker Compose Convenience Mode)**:
   - Bypasses interactive OIDC sign-in with a deterministic single local owner workspace and dev Bearer token for zero-friction local Docker Compose evaluation.
   - Studio surfaces an explicit **Local Dev Mode (`AUTH_MODE=dev`)** banner in Account Settings and a **Dev** badge in the account menu so development bypass state is never ambiguous.

---

## 5. Unified OpenDesign Model Gateway (No BYOK)

In the container-first cloud architecture, all third-party BYOK provider forms, local API-key storage, custom BaseURL settings, and multi-provider preset lists have been retired from Studio and backend services:

- **Single Platform Gateway (`src/services/model-gateway.ts`)**: All image, video, speech, and music generation calls route through the OpenDesign platform gateway (`/motion-api/models`, `/motion-api/models/catalog`, `/motion-api/models/status`, `/motion-api/models/defaults`, `/motion-api/models/generate`, `/motion-api/models/jobs/*`).
- **Workspace Entitlement & Defaults**: Model discovery surfaces workspace plan entitlement (`mediaEntitlement`) and billing status from OpenDesign without asking users to copy secrets into Studio or chat. Workspace admins configure default `image`, `video`, and `audio` models in Settings.
- **Local Mock Mode (`MODEL_GATEWAY_MODE=mock`)**: Returns deterministic local fixture assets (64×64 PNG, 1s MP4, 1s WAV) with zero external API calls or billing, indicated in Studio by a **Local Mock Model Gateway** banner in Settings.
- **Shared Semantics**: Studio generators and MCP tools (`openmotion_media_use`, `openmotion_assets_use`) share the same catalog, parameter schemas, job records, cancellation, and non-duplicating `resume` checks.

---

## 6. Public Streamable HTTP MCP Contract

OpenMotion exposes a **Streamable HTTP** MCP server at `/mcp` (`http://127.0.0.1:4173/mcp` in local Docker Compose; `https://<domain>/mcp` in cloud deployments).

- **23 Registered Domain Tools**: Phase 1 registers twenty-three tool names (eighteen video/workspace `openmotion_*` tools including the `openmotion_assets` compatibility alias, four `openmotion_design_*` tools retained for forward compatibility, and the read-only OpenDesign Kernel v2 `opendesign_catalog` for official game templates, kits, workflow guides and stateless search of free 2D/3D sources that returns allowlisted direct links and licence metadata without proxying binaries; the former `openmotion_game_catalog` / `openmotion_game_asset_search` names stay dispatchable as hidden aliases). The game catalog adds no OAuth scope and no database tables. Negotiated MCP Apps connections may additionally discover read-only presentation extensions.
- **3-Way Cloud `openmotion_import_assets`**: Local host paths (`sourcePath`) are unsupported in cloud containers. External Agents import assets via:
  1. **Presigned upload ticket** (`action=prepare_upload` -> direct HTTP PUT -> commit with `upload_ticket`),
  2. **SSRF-checked public HTTPS `url`** (validated and fetched by `worker-media`), or
  3. **Zero-copy `library_asset`** (`assetId` + `versionId` within the same workspace).
- **Client Support**: Works natively with Codex, Claude Code, Cursor, DeepSeek Harness, Claude Desktop, and **ChatGPT Cloud** (enabled automatically when deployed on a public HTTPS origin with OAuth 2.1).
- **MCP Handbook (`studio/src/motion/McpConnectionPage.tsx`, `mcpCapabilities.ts`, `shared/integration.ts`)**: Acts as the maintained product-wide capability and setup handbook, reading live discovery from `GET /motion-api/account/integration`, offering client-side downloadable Streamable HTTP configs, direct PAT management links, and localized guidance across all eleven UI languages (`en`, `zh-CN`, `ja`, `ko`, `de`, `fr`, `ru`, `es`, `pt-BR`, `it`, `tr`).

---

## 7. Shared Design System & Studio UI Contract

All Studio interface surfaces consume [`packages/design-system`](../../packages/design-system/README.md) and [`packages/open-design-ui`](../../packages/open-design-ui/README.md):

- **Single token source**: Semantic light/dark theme tokens in `tokens.json` with zero literal colors in feature CSS, enforced by `npm run design:check`.
- **Opaque solid UI materials**: Menus, popovers, dialogs, tooltips, and floating controls use solid theme surfaces with zero `backdrop-filter` or translucent glass overrides.
- **Floating Toast feedback**: All transient operation feedback (copy, save, upload, PAT create/revoke, workspace switch, sync, failure) uses `useToast` + `StudioToastViewport` without shifting document layout.
- **Shared ODUI controls**: New actions and range controls reuse `Button`, `IconButton`, and `Slider`, maintaining `packages/open-design-ui/registry.json` exercised consumers (`CaptionsPanel.tsx`, `TimelineCaptionActions.tsx`, `GenerationParameters.tsx`) and tightening `scripts/studio-native-controls.json` as legacy controls are retired.

### Retired Local-Only Desktop UI

The following host-local features from the legacy desktop runtime have been removed in Cloud Phase 1:

- Embedded desktop Chromium `WebBrowser` tab (`shared/browser`)
- Local Codex `AssetChat` / `AssetConversation` runner and `/motion-api/assets/conversations` polling
- Local CLI Agent scanner & host terminal launcher (`Local Agents` settings tab, `useLocalAgents`)
- In-app BYOK API-key inputs, custom provider BaseURL forms, and third-party provider preset registries

---

## 8. Capability Matrix: Phase 1 Implemented vs Phase 2 Planned

| Capability Area | Phase 1 Status | Backend / Storage Path | Studio & MCP Behavior |
| --- | --- | --- | --- |
| **Video Projects & Revision-Checked Edits** | **Implemented (P1)** | Postgres + S3 CAS + Diskless Studio API | Full create/read/edit/rename/duplicate/trash/restore/delete, `expectedRevision` / `expectedVersionId` guards, `requestId` deduplication |
| **Version History, Coalescing & Restoration** | **Implemented (P1)** | Postgres `project_versions` + delta coalescing (`4000`ms window) + S3 CAS | Paginated history, edit-window coalescing for rapid Studio drags with immutable export/checkpoint/MCP snapshots, safe restore-as-new-version (P2 scaling path: S3 `manifest.json` snapshots) |
| **Dual-Track Preview Proxy & Cache-Aligned CAS** | **Implemented (P1)** | `worker-media` derived proxies + `preview.ts` proxy/original tracks + UTC-window Presigned GET + Mark-and-Sweep GC (7d grace) | Smooth scrubbing via `X-OpenMotion-Media-Track: proxy` with transparent original fallback & `?original=1` bypass; `worker-render` always exports originals |
| **Asset Library & 3-Way Cloud Import** | **Implemented (P1)** | Presigned S3 PUT + `worker-media` (`media-ingest`) | Studio presigned upload (`POST /uploads/tickets` -> `PUT` -> `confirm`); MCP `upload_ticket`, HTTPS `url`, zero-copy `library_asset` |
| **Unified Media Generation (Image/Video/Audio)** | **Implemented (P1)** | OpenDesign Model Gateway (`opendesign` or `mock`) + `worker-media` | Live catalog, workspace defaults, async BullMQ jobs, cancel/resume, zero BYOK secrets |
| **Async MP4 Rendering & Technical Verification** | **Implemented (P1)** | `worker-render` (`render-export`) + Redis heartbeat + S3 CAS | Remote Chromium/FFmpeg render pipeline, `/api/environment/ffmpeg` worker status, presigned download |
| **Template Catalog & Production Skills** | **Implemented (P1)** | Postgres + S3 / `catalog-sync` + `skills/` | Shared discovery across Explore, Studio, and MCP tools/resources |
| **Auth, Workspaces, Preview Isolation, OAuth 2.1 & PAT** | **Implemented (P1)** | OpenDesign OIDC / `AUTH_MODE=dev` + Postgres + cookie-less `PREVIEW_PUBLIC_ORIGIN` | Browser OIDC + workspace switcher + PAT CRUD; isolated preview subdomain with scoped HS256 tokens (`403 PREVIEW_ORIGIN_ISOLATED`); `/mcp` OAuth 2.1 & PAT Bearer isolation |
| **Manual Captions & SRT/VTT Import/Export** | **Implemented (P1)** | Project composition files + Studio Captions panel | Canvas aspect presets, CC toggle, manual cue edits, SRT/VTT import & export |
| **Cloud HTML Design Studio (`openmotion_design_*`)** | **Planned (Phase 2)** | Returns `501 FEATURE_DEFERRED_P2` | Tools remain registered in the 24-tool contract; Studio hides HTML Design Studio entries behind `CLOUD_P1_FEATURES.designStudio` (preserving the Image media studio) and redirects `/design*` to `/explore` |
| **Game Studio: Read-Only Catalog, Static Play & Local-Agent Workflow** | **Implemented (P1, OpenGame Stage 1)** | In-image `templates/games`, `templates/game-kits` and `templates/game-downloads.json` + content-addressed template zips on the releases CDN + cookie-less static play origin (`GAME_PLAY_PUBLIC_ORIGIN`) | Guest-readable `GET /motion-api/games*` and `/api/games*` (catalog, detail, cover, kits); `opendesign_catalog` (hidden aliases `openmotion_game_catalog` / `openmotion_game_asset_search`); `opendesign://workflow/game/*` resources; Studio `/studios/game` market with online play and prompt hand-off. A card's `playUrl` is `null` when the static play origin is not configured |
| **Cloud-Hosted Games & Multi-Step Workflows** | **Planned (Phase 2)** | Game write routes return `501 FEATURE_DEFERRED_P2` | Studio hides My games, reactions, favourites, trailers, comments and the Super Agent runtime behind `CLOUD_P1_FEATURES.cloudHostedGames`, and Workflows behind `CLOUD_P1_FEATURES.workflows` (`/scenarios*` redirects to `/explore`) |
| **Brand Kit** | **Planned (Phase 2)** | `/motion-api/brand-kits/*` capture/import returns `501 FEATURE_DEFERRED_P2` | Studio hides Brand Kit entries behind `CLOUD_P1_FEATURES.brandKit` and redirects `/brand-kit*` to `/explore` (importing official catalog cards depends on the deferred capture/import backend) |
| **Cloud Speech Recognition (ASR Jobs)** | **Planned (Phase 2)** | Returns `501 FEATURE_DEFERRED_P2` | Studio hides the Transcript dock panel, `Open transcript` button, and `Auto captions` tab behind `CLOUD_P1_FEATURES.asr` while keeping manual captions, styling, and SRT/VTT import/export in Captions |
| **Frame-Anchored Review Comments & Markup** | **Planned (Phase 2)** | Returns `501 FEATURE_DEFERRED_P2` | Studio hides the Comments dock panel and player review controls behind `CLOUD_P1_FEATURES.reviewComments` and suppresses comment polling |
| **Live Real-Time Multi-User Co-Editing** | **Planned (Phase 2+)** | Not implemented in P1 | Phase 1 provides multi-user RBAC with optimistic revision conflict protection |

---

## 9. Verification Boundaries

Automated checks, containerized integration tests, live upstream billing, and human visual review remain distinct evidence tiers:

- **Static & Unit Gates**: `npm run typecheck:studio`, `npm run build:studio`, `npm run design:check`, `npm run test:studio`, `tests/mcp-onboarding.test.ts`, and `tests/cloud/*` verify contracts, schemas, RBAC, isolation, and UI resilience deterministically (using `MODEL_GATEWAY_MODE=mock` and mocked/containerized Postgres, Redis, and S3-compatible storage such as RustFS).
- **Versioned HTTP Contract**: The initial [OpenAPI snapshot](../openapi.md) covers 20 application-origin operations, with deterministic generation and HTTP fixtures. The PR compatibility comparison is advisory; it does not cover every Hono route or replace service behavior checks.
- **Container Stack Verification**: `docker compose up` validates end-to-end `api` + `worker-media` + `worker-render` + Postgres + Redis + RustFS (S3) health, presigned uploads, Streamable HTTP `/mcp`, and MP4 exports.
- **External Platform & Visual Acceptance**: Real OpenDesign OIDC sign-in, live paid OpenDesign Model Gateway execution, public HTTPS ChatGPT Cloud OAuth 2.1 handshakes, and human audiovisual review of rendered films require live environment credentials and human inspection.

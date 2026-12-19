# 02 — System architecture

## Decisions
A browser UI served from a local Node/TypeScript runtime using existing Studio React/Vite and upstream local APIs. Reuse native composition engine, local project store, MCP, skills, media import and export. No Next.js rewrite or hosted workers. **Revised 16 December 2026:** the current codebase requires PostgreSQL, Redis and S3-compatible storage, so V1 keeps them, runs them locally and hides them behind one launcher (M8). Replacing them would mean rewriting the storage layer. No new inference gateway. Agent bridge runs on host OS, not browser JS, a container or a remote server, because it starts the user's signed-in CLI. Prefer Codex app-server for rich native streaming; Claude native integration gated by current provider rules; external MCP fallback supported. See 03.

```mermaid
flowchart TD
 U[Browser Studio] <-->|Same-origin local API + SSE| S[Existing local server + product adapter]
 S <--> A[Native agent bridge]
 A <--> C[Codex native runtime]
 A <--> H[Claude Code native runtime or external handoff]
 C <--> M[Existing local MCP and creative skills]
 H <--> M
 S <--> P[Canonical project store: PostgreSQL + S3, with approved brief]
 S <-->|Opt-in: briefing, corrections| G[Geniffy hosted memory]
 M <--> P
 S --> I[Isolated website and reference ingestion]
 I --> P
 P --> V[Isolated composition preview]
 P --> R[Chromium / FFmpeg renderer]
 R --> E[Local exports]
```

## Boundaries
- UI: routes, panels, forms, user intent, playback view; no secrets or arbitrary shell access.
- Product API adapter: validates session, input, project scope, orchestrates tasks; delegates canonical writes to upstream.
- Agent adapter: native provider protocol, event normalization, approval/cancel, capability detection. No provider credentials handled by app.
- Ingestion workers: bounded network, screenshot and media probe; return data, not instructions.
- Project service: one source of truth for composition; sidecar context only; revision and write lock.
- Memory service: the only code that talks to Geniffy; optional, opt-in and never the source of truth (see 06). Projects and rendering stay local; opted-in memory does not.
- Preview and renderer: untrusted code isolated from privileged local API, deterministic frames and resource budget.

Suggested new modules (locate equivalents before adding): `product/branding`, `product/create`, `product/agents`, `product/context`, `product/jobs`, `product/security`, `product/ui`. Integrate in existing layout and backend conventions. Avoid duplicating editor stores or creating a second composition schema. Use adapters and feature flags. A process supervisor owns children, validates versions, detects stale sessions and closes workers safely. Use one active mutating task per project; allow concurrent read/preview. No background agent runs without a user starting them. Local server binds to loopback only. Preview origin separate and unprivileged before any browser-started agent run (M3); see security.

## Failure model
Job ID and project revision identify every run. Server logs redacted error category and stage. Failed/cancelled runs leave previous valid revision accessible; staging cleaned or retained for diagnostics by consent. Client disconnect does not imply success or restart job. On server restart mark in-flight run interrupted and offer recovery from last good revision. Avoid competing native external writes: detect upstream change and block conflicting edits; never overwrite blindly.

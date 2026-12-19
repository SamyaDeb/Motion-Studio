# 13 — Sequential phase-wise implementation roadmap

Do not begin next milestone until gate passes or user explicitly accepts reduced scope. No deadline has been supplied. Priority is functional vertical slice, not feature count. Work only within event timing rules.

**Revised 16 December 2026** after the M0–M2 audit. OpenMotion already provides the engine, editor, export, skills, templates and version history, so work moves to what it lacks: in-browser agent runs, one approved brief, and memory that improves the next film. Milestone IDs are unchanged so earlier evidence and test references stay valid. The build order below is authoritative.

| Order | Milestone | Goal | Size against the original plan |
|---|---|---|---|
| Done | M0, M1, M2 | Baseline, product shell, native agent proof | — |
| 0 | Before M3 | Event rules checked, work and evidence saved | New |
| 1 | M3 | Local security, then the browser agent bridge | Larger |
| 2 | M4 | One creative brief with approval | Same |
| 3 | M6 | Shared memory with Geniffy | Refocused |
| 4 | M5 | Connect existing skills; two demos | Smaller |
| 5 | M7 | AI panel in the current editor | Much smaller |
| 6 | M8 | Local launcher, then export checks and release | Larger |
| 7 | M9 | Demo and submission | Same |

The original per-milestone day estimates no longer apply.

## Before M3
- Read the event rules: forks and pre-existing code, the coding window, and whether Geniffy is mandatory or one sponsor track. A rule against forks stops the plan here.
- Accept or reject Claude Code as an external handoff for V1 (recommended: accept).
- With the user's approval, commit M1 and M2 and move the evidence out of `/private/tmp`.

## M0 — Baseline and audit
Read 01, 02, 15. Pin actual commit/runtime; identify routes and native project/storage/renderer APIs; establish local source run; connect MCP; baseline edit, save, reopen, MP4 export. Document inventory KEEP/REFACTOR/HIDE/REMOVE and proof. Record initial security concerns and upstream license scope. Gate T01 and actual audit. Output audit-local.md and status; no redesign. If baseline fails, fix or get approval to change checkout.

## M1 — Product identity and cleanup
Read 01, 07, 10. Add brand configuration, original placeholder branding (name TBD), route allowlist and core navigation; hide unrelated products and upstream marketing. Disable unneeded telemetry/publishing or media API actions. Retain library, internal APIs, legal notices, runtime. Add credits and change ledger. Keep baseline functional. Gate T02 + T01 regression. Output screenshot and precise changed modules list.

## M2 — Native subscription proof (critical blocker)
Read 03, 10, 15. Confirm user-installed native CLIs; verify native sign-in eligibility, supported integration methods, MCP same data root. Generate short actual motion composition using each available agent and render. Prototype Codex app-server or supported native mode; verify approval and cancel; Claude embedded only if permitted and safe, else native terminal fallback. No paid APIs. Gate T03–T05 (record any unavailable provider, request user decision before continuing with reduced scope). Output compatibility matrix with actual versions and run evidence.

## M3 — Secure local runtime and browser agent bridge
Read 03, 06, 09, 10.

**M3a, security first.** No agent can be started from the browser until these pass:
- Reject untrusted `Host` headers and foreign origins, including in `AUTH_MODE=dev`, where the tenant bypass currently skips the CSRF check.
- Require a token on `/mcp`. The middleware already has `requireBearerOnDevMcp`; no configuration sets it yet.
- Serve previews from a separate origin through the existing `PREVIEW_PUBLIC_ORIGIN` support, and prove generated code cannot call the app API.
- Bind to loopback.

**M3b, one real run.** Prompt in the browser -> Codex app-server -> saved, validated project, with events, approval and cancel. The bridge runs as the signed-in user on the host; a containerized API cannot launch the host's Codex. Backing services may stay in containers. Start from `scripts/codex-app-server-probe.mjs`. OpenMotion's removed `gateway/asset-chat.ts` (commit `74a3d1e79`) is a reference for Codex conversations and approvals; credit any reuse. Claude Code uses a copyable brief and revision detection, with no simulated progress.

**M3c, memory read.** Call Geniffy `briefing()` before each run when memory is enabled (see 06). Follow the tested limits and decision in 06.

Gate T06, T16, the preview part of T17, the off, no-key, empty and unavailable cases of T22, and one real browser-initiated run. Stop if the embedded path fails and the user requires one-click generation.

## M4 — One creative brief
Read 04, 07. Build one composer for prompt, website, reference clip, logo and assets, then a review step where the user corrects and approves extracted facts. The approved brief is stored with the project and readable through MCP, so either agent gets the same one. Reuse asset import and the `openmotion-recreate` analysis tools. Website capture exists in `gateway/brand-extract.ts` but the API returns 501; enable it only after the URL-ingestion review in 10, otherwise use manual screenshots. Each input can be retried or removed. Gate T07–T09. Output one real project combining all inputs. No extra media APIs.

## M5 — Connect existing motion capabilities
Build after M6. Read 05. Skills, templates, engine and validation already exist; do not rebuild them. Route original, reference-led and template briefs to the matching skill, and label instruction-only entries. Produce two original demos in distinct genres, the second showing memory learned from the first. Gate T10, T11 and T21. Output project files and real MP4s. Storyboard review stays P1.

## M6 — Shared memory with Geniffy
Build after M4. Read 06, 08, 09, 10. Versions, history and restore already exist; reuse them and add a single-writer guard for agent runs. Save only general preferences learned from approvals, rejections and corrections to Geniffy; keep project-only decisions in the project store. Add a memory panel showing what was remembered, with correct, forget and off controls. Pass the approved brief and current memory to whichever agent runs next. External-mode limits stay explicit. Gate T13, T14, T21, T22.

## M7 — AI panel in the current editor
Read 07, 08. Keep the existing canvas, timeline and inspector. Add one panel that sends the selection, playhead and instruction to the agent, shows real progress and approvals, then lets the user keep or restore the result. Use the shared design system. Gate T12, T18 and baseline frame regression. The full editor redesign is deferred until after V1.

## M8 — Local launcher, export checks and release
Read 10–12.

**M8a, launcher.** One documented command starts and stops PostgreSQL, Redis, S3 storage, the API, workers and host bridge in dependency order, on loopback, without touching unrelated processes. Resolve the MinIO CORS failure and the Chrome/FFmpeg version drift.

**M8b, release.** Export already works, so verify 1080p, 720p and vertical output, cancel and retry. Bundle GSAP locally so films play and render offline. Finish renderer isolation, setup docs, credits and recovery. Gate T15, T17, T19, T20 and a T16 rerun. No public service or tunnel.

## M9 — Submission
Read 14. Rehearse the full flow with a real site, permitted reference and own assets: brief, generation, correction, a second film that applies the correction, export, and an agent switch if verified. Record actual results and known limits. Final contribution ledger with upstream SHA and event-created diff. No fake traction or novelty. Gate all relevant P0 tests and confirmed eligibility.

## 48-hour cut line
Event rules, M3 with the Geniffy read, M4 with prompt, logo and one other input, M6 with save, correct and forget, then two short films proving memory. Use the current editor and exporter as they are, the existing documented startup, and M9. Defer the editor AI panel, launcher, website capture if its review is unfinished, storyboard, extra formats and 4K. Never cut M3a security or misstate agent or memory behavior.

## Per-milestone agent execution protocol
Read current status, inspect actual source, propose exact files and tests, implement smallest vertical slice, test live and fixtures, inspect browser, update ledger with evidence and known gaps, commit if authorized, stop. Re-read plan before every milestone. Do not do all phases in a single unreviewed refactor.

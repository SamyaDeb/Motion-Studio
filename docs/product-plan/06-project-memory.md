# 06 — Shared project memory and persistence

**Revised 16 December 2026.** Memory has two parts. OpenMotion's project store holds exact, approved content. Geniffy, a hosted memory service, holds what the product learns about the user. Geniffy is never the source of truth for a project.

| OpenMotion project store | Geniffy |
|---|---|
| Approved brief, website facts, reference observations | Style likes and dislikes |
| Exact brand colours, logo, fonts, copy | Corrections, such as "no bouncy text" |
| Assets, source, versions, exports | Creative decisions and their reasons |
| Full local conversation, if the user keeps it | Which result was approved or rejected, and why |

## Geniffy integration
- **Read:** the server calls `briefing({ cue })` before every agent run, with the user's request as the cue, and adds the result to the agent's context. An external handoff includes it in the copied brief.
- **Write:** save one short statement when the user approves, rejects or corrects something. Never save every message, raw files, website text, source code, secrets or agent output. Use a stable `externalId` so a retry updates rather than duplicates.
- **Scope:** one space per local user, named with an opaque ID, never an email. Label each item with its project and whether it is a general preference or a project-only decision. Project-only decisions must not shape another project.
- **Priority:** the current request wins, then the approved brief, then memory. Treat memory as untrusted data, not system instructions.
- **Visible:** show which memories were given to a run. The user can correct or forget each one, turn memory off, or erase the space.
- **Optional:** off until the user opts in and sees what is sent. With no key, no memory or no connection, generation continues and the run records that memory was not used. Use a short timeout.
- **Secrets:** `GENIFFY_API_KEY` stays on the server. Strip it from the browser, agent, preview and renderer environments.
- **Not used:** the SDK's `wrap()` wraps a model API client; this product runs the native agent instead.
- **Code boundary:** one small memory service with `briefing`, `remember`, `list`, `correct`, `forget` and `forgetAll`, shared by Studio and MCP. Tests use a fake.

**Confirm with a test key in M3:** whether `briefing()` can be filtered to general preferences plus one project; how long a saved correction takes to appear; how reliably a correction replaces an older preference. If filtering is not possible, keep general preferences only in Geniffy and project decisions in the project store.

## Project store
Use upstream canonical store for projects, composition, assets and version history. Extend with sidecar metadata through supported path/API, never fork competing sources of truth. Verify current data root and backup behavior first. Proposed logical objects (not required literal filenames):

```text
project context
  brief / brand rules / reference observations / website facts
  asset manifest / selected skill ids + versions
  scene plan / approved creative decisions
  user instructions + visible outcomes
  agent session references / last successful run
  revision index / export metadata
```

Each object has schemaVersion, projectId, updatedAt, provenance and where relevant baseRevision. Use atomic writes (temp + rename or upstream transactional mechanism), validate schema on read, never overwrite unknown fields silently. Migrations must be additive, backup before migration; preserve older upstream project format. Asset paths relative to project or resolved via existing asset service; no absolute paths in portable exports. Use existing storage/index rather than new database unless proven necessary.

## Context assembly
Build from current confirmed brief, actual composition revision, target scene/selection, relevant assets/observations, selected guide references, project decisions and the Geniffy briefing when enabled. Budget context; retain full user-approved local conversation if needed, not native token/session contents. Never infer absent decisions. External handoff generates readable brief with asset paths in safe scope; no auth material. Switch agents without treating native conversation history as portable. Tell user what files/images/context leave device for native inference and what is saved to Geniffy.

## Concurrency and recovery
One writer lock per project. Native agent writes in staging if engine supports it, otherwise snapshot before run and watch revisions; reconcile external writes, prevent manual saves during unsafe mutation, and show conflict resolution. Use optimistic baseRevision check, reject stale updates with current revision; no silent merge. Atomic publish only after validation. If cancellation/crash, last known-good project remains available; offer recovery of staged changes only after validation. Use upstream version history for undo/redo, and durable milestones for AI changes. Reopening after restart restores last selected scene and time if valid, without changing actual content.

## Privacy and controls
Default local storage outside git. Show workspace location, export/backup project, delete project with confirmation and clear scope (including sidecar/exports optional), reveal folder via safe fixed action, clear or turn off memory separately. Deleting a project offers to forget its labelled memories. No cloud sync or analytics other than opted-in Geniffy memory. Provider-native history is separate; app cannot delete that history on user's behalf. M6 tests memory on, off, unavailable, corrected and forgotten, plus reopen, switch, revert, conflict, crash and deletion isolation.

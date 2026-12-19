# 06 — Shared project memory and persistence

**Revised 16 December 2026.** Memory has two parts. OpenMotion's project store holds exact, approved content. Geniffy, a hosted memory service, holds what the product learns about the user. Geniffy is never the source of truth for a project.

| OpenMotion project store | Geniffy |
|---|---|
| Approved brief, website facts, reference observations | Style likes and dislikes |
| Exact brand colours, logo, fonts, copy | Corrections, such as "no bouncy text" |
| Project-only decisions, assets, source, versions, exports | General creative rules and their reasons |
| Full local conversation, if the user keeps it | Which result was approved or rejected, and why |

## Geniffy integration
- **Read:** before every agent run with memory on, the server looks up the memories that fit the user's request, and keeps only those that belong to a sentence the local store still lists as learned. It uses the individual memories from `briefingFull()`, never the text of `briefing()` (see M6 below). The copied Claude Code request includes the same sentences.
- **Write:** save exactly the sentence the user confirms after changing a film, and nothing automatically. Never save messages, prompts, files, website text, source code, secrets or agent output. Each version of a sentence has its own `externalId`, so a retry updates rather than duplicates.
- **Scope:** one space per local user, named with an opaque ID, never an email. Save general preferences only, labelled with the project they came from. Project-only decisions stay in the project store and must not shape another project.
- **Priority:** the fixed instructions, then the current request or correction together with decisions for this film only, then the approved brief, then memory. Treat memory as untrusted data, not system instructions.
- **Visible:** show which memories were given to a run. The user can correct or forget each one, turn memory off, or erase the space.
- **Optional:** off until the user opts in and sees what is sent. With no key, no memory or no connection, generation continues and the run records that memory was not used. Use a short timeout.
- **Secrets:** `GENIFFY_API_KEY` stays on the server. Strip it from the browser, agent, preview and renderer environments.
- **Not used:** the SDK's `wrap()` wraps a model API client; this product runs the native agent instead.
- **Code boundary:** one small memory service with `briefing`, `remember`, `list`, `correct`, `forget` and `forgetAll`, shared by Studio and MCP. Tests use a fake.

**Tested 16 December 2026** with `geniffy@0.8.0`, synthetic text and a test space, since erased:
- `briefing({ project })` did not filter learned facts. A decision labelled for film A appeared in film B's briefing. `briefing()` has no label option; `search({ labels })` did filter.
- Four short notes took about 3 to 9 seconds each to learn. One timed briefing took 231 ms.
- One correction (logo hold from 2 to 4 seconds) replaced the older preference in the next briefing.
- `forgetSpace` left an empty briefing.

**Decision:** save only general preferences to Geniffy, so `briefing()` is safe for every film. Keep project-only decisions in the project store and add them to the agent's context from there. Film 2 must wait until the correction has been learned.

## As built in M6 (16 December 2026)
Live checks against `geniffy@0.8.0` in throwaway spaces changed the design:

- The text of `briefing()` kept repeating corrected and forgotten sentences in its derived sections for at least 1 to 2 minutes. `memories.correct` and `memories.delete` behaved the same way. Deleting the source and adding the new sentence under a **new** `externalId` removed the old text at once. Re-adding under the same `externalId` is used for retries only.
- Learning usually took seconds but sometimes up to about a minute, and it sometimes finished without learning anything. The service tries once more, then shows "Not learned" with a retry.

| Part | Where |
|---|---|
| Confirmed sentence, source film, status, consent | PostgreSQL: `memory_preferences`, `memory_settings` |
| Decisions for one film | PostgreSQL: `film_decisions`. Never sent to Geniffy |
| Deletions still owed at Geniffy | `memory_removals`. IDs only, no text. Retried, also after a restart |
| Exact text given to a run | `agent_runs.recalled`. Forgetting removes it there too |

- **The local list decides.** A sentence that is forgotten, corrected or turned off is never used again, even if Geniffy still holds it.
- **Forget everything** starts a new space and erases the old one, so a late write to the old space cannot return.
- **When Geniffy does not answer** a lookup, the run gets all learned sentences from the local list, in the person's own words, and the page says so. They are not chosen to fit the film. Sentences that were never learned are not used. Decided by the user on 16 December 2026.
- **Limits:** a lookup may take 4 seconds. A run waits up to 10 seconds for a sentence that is still being learned, then continues and records that memory was not ready. Up to 50 sentences and 30 decisions per film, 300 characters each.
- **Agents:** outside agents read the sentences as `rememberedPreferences` from `openmotion_get_project`. Saving, correcting and forgetting are browser-only.
- **Not built:** offering to forget a film's sentences when the film is deleted. The sentence stays and is shown as coming from a deleted film.
- **Known gap:** the agent's own short messages in a run's history could repeat a remembered sentence in other words. Forgetting does not change those messages.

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

# 12 — Verification and test plan

## Evidence rules
Record actual commands and results, environment and SHA. Use existing test scripts after checking package.json. Tests not run = NOT RUN; mocks prove only adapter/contract behavior, not live AI. Do not count screenshots alone as successful generation. Keep fixtures original/licensed, avoid paid media calls and sensitive data. Test plan is prospective.

| ID | Test | Expected evidence |
|---|---|---|
| T01 | Upstream startup / edit / save / reopen / export | Real baseline project + playable MP4 and ffprobe |
| T02 | Branding/routes | No irrelevant visible features; credits retained; legacy links work |
| T03 | Native agent probe and connection | Actual executable/version, supported login status, MCP discovery |
| T04 | Codex real generation | Native subscription mode verified; editable composition and output |
| T05 | Claude real generation | Same; explicit native external fallback if embedded blocked |
| T06 | Agent failure/approval/cancel | Real or controlled fixture failure; no false success, previous revision retained |
| T07 | Composer mixed inputs | Real prompt + website + reference + logo persisted and passed to agent |
| T08 | Website extraction failure and SSRF | Valid public site data, blocked loopback/private/redirect, manual alternative |
| T09 | Media import | Valid assets, bounded invalid/oversize files, traversal rejection |
| T10 | Skill library | Actual guide loading, missing LFS handled, template vs guide distinctions |
| T11 | Two genres | Two distinct real short motion compositions with validated outputs |
| T12 | Editor regression | Play/seek/selection/edit/save/undo/reload; responsive panel layout |
| T13 | Context switching | Agent B receives actual latest brief/revision/selected assets and produces valid edit |
| T14 | Revision conflict/crash | Stale write rejected, last valid project recoverable |
| T15 | Export formats | Real 1080p and 720p, one vertical output if supported; playable MP4 |
| T16 | Local API security | Foreign origin denied, Host guard, no credential leakage, safe download ID |
| T17 | Preview and render isolation | Generated script cannot reach privileged local API or private file; network restrictions |
| T18 | Accessibility | Keyboard create flow, focus states, dialogs, contrast, 1280/1440/1920 screenshots |
| T19 | Clean setup and docs | Reproduce startup, connect, edit, export using README |
| T20 | Attribution and submission | LICENSE/NOTICE, changed-file evidence, hackathon rules checked |
| T21 | Memory changes the result | A correction from film 1 is saved, returned by `briefing()` and followed in film 2 without being repeated; compared with memory off over several runs, all results reported |
| T22 | Memory limits | Off, no key, empty and unavailable cases still generate; forgotten items do not return; project-only decisions stay out of other projects; key absent from browser, agent, preview and renderer |

## Test layers
Unit: parsers, schema, path validation, event reducers, state machine, revision checks, URL guard, command allowlist. Integration: local API authorization, actual upstream project adapter, mock native protocol fixtures with malformed events, cancellation and restart; FFmpeg/Chromium on short controlled composition. E2E browser (Playwright or existing framework): create/attach/review, editor playback and persistence, render/download, disconnected and failed agent paths. Manual live provider tests are user-authorized due to quota usage; record provider/agent version and observed auth mode without credentials. Test screenshots and inspect rendered frames at time 0, midpoint and end. Security tests must use controlled local fixtures, not third-party attacks.

## Release gates
All relevant P0 tests pass with evidence, no critical security or licensing blocker, no undisclosed mock, both native workflows tested or explicitly report unavailable provider (do not advertise both as functional). At least one actual browser-initiated embedded generation if selling seamless in-browser agent UX; external handoff only is reduced scope. Validate real final demo using all mixed inputs and manual/AI edit. Measure durations and local resource usage on target device; report actuals, not promises.

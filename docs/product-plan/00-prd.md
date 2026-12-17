# 00 — Product requirements document

## Vision
A professional, browser-based creative workspace that turns a brief, website, motion reference and real brand assets into editable code-driven motion graphics. User directs; native coding agent creates; user refines; local renderer exports. Initial audience: startup founders, designers, marketers and developers making short launch films. Not a generic footage generator or CapCut replacement.

## V1 requirements

| ID | Requirement | Priority | Acceptance |
|---|---|---|---|
| R01 | Local browser studio, no cloud account required for editor | P0 | App opens on loopback, projects survive restart |
| R02 | Original product identity and focused motion navigation | P0 | No upstream commercial promotions in normal flow; attribution retained |
| R03 | Native Codex connection | P0 | Real user-owned subscription session or supported native handoff creates project |
| R04 | Native Claude Code connection | P0 | Same; embedded only if verified permitted and supported |
| R05 | Unified multi-input creative brief | P0 | Prompt, URLs, references and assets coexist and persist |
| R06 | Website context extraction | P0 | Real website screenshots, source URL, editable facts and palette |
| R07 | Reference analysis | P0 | Timestamped frames and motion observations guide an original result. A file, or a link to a video or its page ([rules](04-creative-inputs.md)) |
| R08 | OpenMotion motion workflows and skills | P0 | Catalog searchable; agent receives relevant actual guides |
| R09 | Editable composition | P0 | Generated source opens in existing runtime; supported elements editable |
| R10 | Editor | P0 | Play, seek, timeline, selection, text/transform edit and save |
| R11 | AI revisions | P0 | Targeted changes via agent with revision rollback |
| R12 | Shared project memory | P0 | Second provider receives current brief, source and decisions |
| R17 | Memory that improves the next film (Geniffy, opt-in) | P0 | A correction from one film is applied to a later film without being repeated; generation still works with memory off |
| R13 | Render and export | P0 | Playable MP4, at least 1080p target, correct aspect/duration |
| R14 | Scene/storyboard review | P1 | Edit plan and reorder before production; per-scene regenerate only if supported |
| R15 | Reusable brand kits and animated style discovery | P1 | Saved assets and genuine previews |
| R16 | Local launcher | P0 command, P1 installer | One documented command starts and stops everything, including PostgreSQL, Redis and S3 storage; installers optional |

P0 is mandatory for release, except embedded provider connection may be a documented fallback rather than falsely advertised. P1 only after P0 end-to-end works. P2/deferred: cloud hosting, collaboration, pricing, generative image/video/voice services, advanced 3D authoring, long-form nonlinear video editor, marketplace, mobile editing, model fine-tuning.

## Workflows
1. First run: local readiness check -> choose native agent -> complete native login if needed -> verify connection -> create project. If no agent, browse templates and manually edit; no fabricated generation.
2. Create: start project from blank/template/brief. Attach multiple kinds of inputs. Review extracted facts/assets, choose optional style and duration (default 15 s, 16:9). Generate -> progress/cancel -> preview -> edit -> export. Optional storyboard review; skip for quick mode.
3. Reference: permitted MP4, or a link and the part to use -> contact sheet -> mark desired traits -> combine with own brand materials -> original composition, not copied logos/music.
4. Revise: select scene/element -> instruction -> review diff/preview -> accept or revert. If agent changes arbitrary code, inspect supported properties rather than implying all elements have visual controls.
5. Resume: reopen from project list, continue with either provider using project context; history remains intact.

## Output categories
Product launch, UI showcase, website reveal, kinetic typography, logo reveal, abstract technology, data storytelling, editorial/graphic collage, developer explainers and brand promos. Style examples: Swiss, Bauhaus, glass, chrome, grid, brutalist, retro, minimal, cinematic, particle/geometry. Exact catalog and fidelity depend on local source/engine. Separate type (purpose), style (appearance), motion (effects), pace and aspect ratio. Allow free-form direction; not limited to presets.

## Quality goals (proposed, measure on reference machine)
- 3 real demo projects, at least 2 creative genres; both agents separately smoke tested where available.
- Local UI ready within 5 s after server readiness, ordinary local edits responsive; 1080p preview may be downscaled, no unsupported performance guarantee.
- Target 5–30 s clips for V1; 60 s only after resource testing. 16:9, 9:16, 1:1; 4:5 if renderer accepts. 24/30 fps; 60 optional.
- No silent data loss on refresh, cancelled run or crash; no missing assets; export metadata matches request.
- Track real generation latency, render latency, failed runs and memory consumption locally; no telemetry by default. Opted-in Geniffy memory is the only product data sent to a hosted service besides the agent provider.

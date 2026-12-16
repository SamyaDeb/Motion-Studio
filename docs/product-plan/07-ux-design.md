# 07 — Product design and UI/UX

## Design direction
Original brand, professional motion software, desktop-first. Reference principles: Jitter's approachable motion workflow, After Effects' workspace hierarchy, Cursor's contextual agent, Linear's restraint. Do not clone third-party logos or screen designs. Name TBD; use centralized product config. **Revised 16 December 2026:** use the light and dark tokens, fonts, icons and controls in `packages/design-system/`. Add any missing role there, not in a feature. No separate product palette. Ensure WCAG AA contrast for normal text; visible focus, semantic controls, reduced-motion mode. Tabular numerals for timecodes. 4/8 px spacing, 4–8 px corner radius, restrained shadows. No gratuitous gradients or excessive card containers in editor. No unlicensed assets.

## Screen inventory
| Screen | Layout and action |
|---|---|
| Welcome / readiness | Local runtime health, agent executable/version and native connection, open settings, skip to editor |
| Home / create | Main composer centered, recent projects and curated motion examples below; no marketing clutter |
| Projects | Thumbnail grid/list, search, rename, duplicate, open, delete with confirmation |
| Explore / styles | Filter by genre, visual style, motion effect; authentic previews, guide vs editable badge, use as reference or create |
| Creation review | Attachment processing and user-approved website facts/reference traits; optional storyboard (P1) |
| Memory | What was remembered and which film it came from; correct, forget, turn off; shown before a run as “Remembered from your last film” |
| Editor | Resizable panels, preview, timeline, inspector, asset library, contextual agent, export |
| Settings | Native provider status, local paths, resource limits, shortcut help, privacy, licenses |
| Export dialog/history | Preset, duration, FPS, progress, cancel, retry, reveal/download file |

## Unified create screen
Prompt multiline with placeholder: “Describe a motion graphics video…”; drop files; buttons Add website, Reference video, Assets. Multiple attachments simultaneously with roles and state chips. Optional controls: style Auto or chosen guide, 15s default, 16:9 default, pace, agent selector with actual ready status. Primary Create button only active if valid input and ready provider; external mode says Prepare brief. Advanced options collapsible, avoid mandatory storyboard or multi-step wizard. User sees extraction preview with editable facts and reference contact sheet. Progress view displays real stages and cancellation if supported. Recover previous prompt on error. Gallery uses bundled licensed previews or honest placeholders, never marketing stock art passed off as generated output.

## Editor wireframe at 1440x900
V1 adds only the AI panel to the current editor. The full layout below is a post-V1 target.

```text
┌──────────────────────────────────────────────────────────────────────┐
│ Logo / Projects    Project name · Saved     Undo Redo   Export      │
├──────┬─────────────────────┬───────────────────────┬────────────────┤
│ AI   │ Director / assets   │ Canvas toolbar        │ Inspector      │
│ Media│ context + messages  │                       │ selection      │
│ Text │ actual activity     │    composition        │ transform      │
│ Style│ approvals           │     16:9 preview      │ typography     │
│ Layers│ prompt + attachments│                       │ animation*     │
│      │ agent selector      │ transport / timecode  │ appearance     │
├──────┴─────────────────────┴───────────────────────┴────────────────┤
│ Timeline tools   ruler / playhead / zoom                             │
│ layer labels       scene/clip blocks and supported keyframes         │
└──────────────────────────────────────────────────────────────────────┘
```
*Show supported animation controls only. At 1440px: toolbar ~48px, left ~300px, right ~260px, remaining canvas; timeline 220–300px resizable. At 1280px collapse inspector/agent via tabs. At narrower widths offer reduced layout (not mobile full editing). Panels resizable with persisted preference; canvas fit/zoom, safe area overlay toggle. Shortcut hints: Space play/pause when not in text input, Cmd/Ctrl+Z undo, Cmd/Ctrl+Shift+Z redo, Delete selection only with focus/safe action; verify existing keybindings and avoid conflicts.

## State and polish
Every async action has loading, success, empty, failure and retry state. Use actual save status, not timer-based fake saved label. Preserve typed input on route/back. Accessible dialog focus trap, keyboard navigation, aria labels, live progress, pointer and keyboard alternatives to dragging when possible. Cancel/approve buttons do actual work; external mode clearly shows native-terminal instructions. No fake “agent thinking” messages, mock media or fabricated progress. Development fixtures visibly labeled. Screenshot review at 1280x800, 1440x900, 1920x1080; test long project names, large file counts, narrow inspector and keyboard-only create flow.

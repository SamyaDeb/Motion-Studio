# 08 — Motion graphics editor specification

## Engine-first implementation
Find actual Studio layout, playback player, canvas overlay/selection, inspector, timeline stores, undo/redo, save and export modules during M0. Recompose existing components behind product design tokens; do not rewrite playback or duplicate project state. Keep generated source and runtime metadata canonical. Existing routes may be renamed at UI boundary only with safe legacy redirects. Validate upstream integration with baseline fixture after every refactor.

| Capability | Priority | Acceptance |
|---|---|---|
| Play/pause/seek/loop | P0 | Timeline and preview share same time, seek frame repeatable |
| Layers/selection | P0 | Stable supported element IDs across inspector and canvas |
| Manual text/color/transform | P0 | Changes persist, export reflects them |
| Timeline edit | P0 | Move/trim/split only supported clips; snapping, zoom and bounds |
| Assets | P0 | Import and reuse local file, relink/replace, missing asset state |
| Undo/redo | P0 | Supported manual edits recoverable; AI revision history separate or integrated correctly |
| AI contextual editing | P0 | Sends current selection, playhead, revision, user instruction; inspect result |
| Code view | P1 | Actual source edit validated before apply, no broken preview |
| Keyframe/easing controls | P1 | Only upstream-supported properties, no synthetic fake data |
| Storyboard/scene editing | P1 | Safe mapping to actual scene metadata; reordering only if verified |
| Audio timeline | P1 | Actual native track timing/volume; no fabricated waveform |

## Rules
Timeline units follow native engine (seconds/frame); conversions only at UI adapter, no cumulative drift. Preserve natural duration and aspect. Prevent negative clip length and out-of-range playhead. On manual edit use upstream transaction/save; debounce as appropriate, flush on project change or warn unsaved. Selection clears if ID removed. Playback does not mutate composition. If engine stores code-only animation with no editable native field, mark read-only in visual inspector and offer AI or source revision. No claims of arbitrary HTML editable like Figma. Use scene preview thumbnails only from actual generated frames or placeholders clearly labeled.

## AI revision workflow
Select text, layer or scene -> prompt -> snapshot -> run -> validate -> show changed preview -> accept or restore. Context includes stable ID, current scene/time, source revision, user-selected assets and constraints. Display current agent and actual progress, approvals, failure and cancel. If native agent must edit upstream directly, lock concurrent editing and snapshot before run; reload only on validated change. If result is broken, previous revision remains usable. Project changes during pending run must trigger conflict, not overwrite. Preserve playhead where valid and refresh timeline/preview consistently.

**As built in M7 (17 December 2026).** One **AI** panel in the existing dock uses the same run service as the create page. The selection is one element or the whole film; scenes and several elements are not supported. Pending edits are saved first and the run is tied to that version. Editing is locked while a run works; play and seek stay available. A save from another window always wins. The person keeps the result or goes back through version history, and only while nobody has saved later. See the M7 log in [16](16-status.md).

## Regression tests
Compare baseline project rendered sample frames before/after visual redesign (composition unchanged); assert supported field edit changes expected frame. Test manual undo, reload, resize, seek, long text, missing fonts, timeline zoom, cancelled AI edit, project switch during run, export edited result. Do not add general video trimming promises beyond actual native semantics.

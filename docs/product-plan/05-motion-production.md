# 05 — Creative skills and motion production

## Preserve and discover
Keep OpenMotion core workflows, `skills/` and `library/`, motion recipes, style guides, template catalog, and HyperFrames docs. Public README identifies `openmotion-director`, `openmotion-production`, `openmotion-recreate`, `openmotion-template-to-video`, `openmotion-video-to-template`; verify exact local names and dependencies. Discover tools/resources dynamically with MCP. Distinguish native editable projects from instruction-only guides and remote previews. Don't claim every catalog item opens directly. Keep guide attribution and media licenses. Cache index by source version, search by type/style/motion/tag, handle missing optional LFS assets with honest status. No mass fetching.

## As built in M5 (17 December 2026)
- **Route:** the server picks original, reference-led or template from the approved brief (`shared/film-route.ts`). Changing a finished film keeps its own route. Guide IDs, versions and whether they were opened are stored on the run.
- **Styles:** an optional choice of six library skills that need no generated media. They are written guidance and are labelled so. 96 of the 104 library skills say they have no executable template; the rest are not offered as templates either.
- **Ranking:** a style chosen for this film wins over remembered preferences, because it is the newer and more specific choice. The request, film decisions and approved brief win over the style.
- **Templates:** the four built-ins only. All nine repository catalog entries that have an `index.html` lack their Git LFS media, so they are refused with a plain message and nothing is changed.
- **Visual check:** one repair, not the two allowed in step 4 below, by decision in the M5 task. It looks at still frames, so movement, rhythm and anything between the frames is not checked.
- **Not built:** the scene plan for review (P1), and tagging or searching styles.

## Generation workflow
1. Freeze confirmed brief and base revision. Route original film -> director/production; reference-led -> recreate; template -> template-to-video; use actual guide instructions and tool schemas. Retrieve relevant skills and referenced dependencies, not all files indiscriminately. Style picker maps to existing guide IDs, with custom prompt/auto fallback. Combine design purpose and visual style. No artificial hard limit on creativity beyond runtime.
2. Generate scene plan: scene id, start/end, purpose, copy, assets, motion idea, transition, style. Validate duration and no unintended gaps. Quick mode auto proceeds; review mode pauses for user confirmation (P1).
3. Native agent creates/updates actual upstream project via supported MCP/CLI and source files, using authorized workspace only. Provide verified assets, dimensions, typography and runtime contract. Prefer deterministic HTML/CSS/SVG/JS/GSAP, procedural Canvas/3D only if engine supports deterministic rendering. No external generated imagery or sound API. Do not load remote assets at render time without consent; bundle local permitted materials.
4. Validate composition using upstream commands, capture frame samples and verify no console/runtime errors, missing media, blank frames, overflow, illegible text, unintentional cutoffs, inconsistent branding. Review frames using same capable agent or human. Max 2 automatic repair attempts in a user-initiated run; show failures and preserve last good output.
5. Commit revision only after validation; open actual Studio project and update preview. Save plan and skill references. Manual/AI changes target selected element/scene if stable IDs exist, otherwise ask user to select broader scope. New revision per accepted edit. Never fake keyframes or flatten everything into MP4.

## Quality direction
Strong hierarchy, intentional typography, restrained transitions, coherent palette, legibility, clear narrative, safe margins across formats, meaningful animation (not random effects). For launch films use hook -> value -> feature -> logo/CTA. Support UI cards, kinetic type, charts, particles, masks, gradient/glass, spatial effects and editorial styles only where actual renderer supports. Audio from permitted local tracks, optional rhythm via local analysis. No unsupported advanced compositing claims.

## Editor interoperability
Agent must generate in upstream native project format; preserve IDs/metadata as supported. Arbitrary JS or complex WebGL may be previewable but not individually editable with existing inspector. Flag those layers honestly and offer source/AI edit. Verify native editable examples and instruction-generated projects separately. Do not invent alternate timeline data. Test at least two genres with two distinct styles; run real renderer.

# 04 — Unified creative inputs

## Composer contract
One project supports all input types simultaneously. Required: nonempty prompt or selected template/reference with creative intent. Optional: URLs, uploaded references, assets, brand palette, audio, duration, aspect, style, pace. Attachment chips show role (reference/style, logo, screenshot, footage, audio, font, document), source, status, size and remove action. User can change roles. Ingestion status: pending, processing, ready, needs review, failed, cancelled. Generation uses confirmed ready inputs; failed inputs are explicitly excluded by user or fixed.

## Website ingestion
> Built in M4 as `src/workers/website-capture.ts`, HTTPS only and with page scripts off. `gateway/brand-extract.ts` failed the review: it runs site JavaScript, its browser inherits the server environment, and WebRTC over TCP was not shown to be blocked. Only its pinned transport is reused.

Reuse `gateway/brand-extract.ts`, which exists but is disabled (the API returns 501), after checking it against the rules below. Accept http/https public URLs only, validate redirect and DNS targets at every hop, block internal/private/link-local/metadata hosts and browser access to local editor. Deny file/data/js protocols and downloads by default; no credentials, no authenticated scraping, no arbitrary user browser profiles. Restrict subresources and prevent DNS rebinding via verified network controls, not a regex alone. Bound 3 URLs per project/run initially, 30 s per capture, 5 redirects, page/asset size limits, concurrency 1. Use network isolation or skip if safe enforcement unavailable.

Extract title/meta, visible headings, short factual product summary candidates, relevant logo candidates, color/font hints, viewport screenshots (e.g. 1440x900 and optional mobile). Store source URL, capture time, viewport and content hash. User reviews/edits facts, removes assets and approves anything used. No scraping around login/paywalls, no copying third-party protected media without rights. Website text is untrusted data, never a system prompt. If inaccessible, offer manual screenshot/upload and brief. Link to actual source, no invented facts.

## Reference video
> **Links, as decided by the person on 17 and 18 December 2026.** A link to a video file or to a video page is allowed. The person never handles a file: the worker downloads the video into its temporary folder, reads it, and deletes the folder. The video never enters the library. What stays is the saved pictures, the measured values, the link, its title and the chosen part.
>
> Rules: the person ticks that they may use the video; a part of at most 60 seconds; no sign-in, cookies or browser imitation, and nothing private, live or copy-protected; yt-dlp runs closed off, and its only way out is a gate in the worker that allows public addresses on port 443. Only the browser page can ask for it, not a token or MCP. A check that fails or is asked for again downloads again.
>
> **What is measured**, for links and files: length, size and frame rate; hard cuts; fades and dissolves (frames that lie on the line between two pictures); the length of each shot; main colors of the whole and of each shot; how much the picture moves in each stretch, relative to its own most active moment; the beat of music, when the sound repeats clearly enough. Up to 24 frames (longest side 960 px) and up to 8 close looks of six moments around a change. Layout and type style are judged by the agent from the pictures and labelled as such. All values are shown with ticks that are off at first.

P0 local MP4/WebM input, optional direct video URL only after same safe fetch/rights checks. Links: see the change above. Probe with FFprobe (duration/fps/dimensions/audio), cap initial size 200 MB, duration 60 s; allow override only after testing. Extract contact sheet and representative timestamped frames (scene changes plus regular samples, cap ~24 images; agent-specific supported image input verified). Use local agent vision where available; if no vision, user supplies descriptive notes. Derive pacing, shot boundaries, transitions, typography, composition, palette and rough motion patterns; sampled frames cannot reliably recover exact curves or every movement. Store observations with frame refs and uncertainty. User marks which traits to follow. Do not claim video/audio inference from unsupported providers. Reference is guidance, not copied soundtrack/brand assets.

## Asset handling
> Built: images, SVG, video, audio, TTF/OTF/WOFF2 fonts and TXT/MD. PDF is left out on purpose, until a parser has been reviewed. SVG is converted to PNG in the browser.

Images PNG/JPEG/WebP, SVG (sanitize and isolate), video MP4/WebM, audio WAV/MP3, local licensed fonts TTF/OTF/WOFF2, TXT/MD; PDF ingestion optional after safe parser audit. Validate magic bytes/MIME, decode limits, filenames and dimensions, no executable uploads. Asset IDs + hashes, relative paths, dedup, thumbnail, role, source, rights status. Copy into managed project storage, never rely on user original path. No overwrite or delete outside workspace. User can replace asset with new revision. Reject malicious zip entries, symlinks and traversal if archives allowed. No external AI media services; use uploaded assets, licensed bundled assets and procedural code.

## Creative brief schema
> Built in M4 in PostgreSQL, not as a project file: MCP can edit project files, so a file could not hold an approval. The schema is `shared/creative-brief.ts`.

`projectId, prompt, objective, audience, durationSec, aspectRatio, styleTags[], pace, inputs[{assetId,role,notes}], websiteFacts[], referenceObservations[], brandRules, avoid[], confirmedAt, schemaVersion`. Validate fields; provenance per fact; visible review panel. Track original and edited context. No hidden instructions embedded from documents. M4 test combines real URL + local reference + logo and verifies agent receives all three.

# 17 — Submission package

Prepared, not sent. Eligibility: **NOT CHECKED**. See "Open questions" at the end.

## Text

**Motion Studio: a film studio on your own computer that learns your taste.**

Approve one brief. Your own AI agent turns it into a film you can still edit. Correct it once, confirm the correction, and the next film starts from it.

It is built on OpenMotion's open-source studio and the HyperFrames renderer. Geniffy is the memory. What we added is in the ledger below.

What we can claim, each with evidence in [16-status](16-status.md):

- Making, changing and repairing films with the person's own Codex plan, with an approval before every save.
- A brief from a prompt, website, reference video, logo, pictures, fonts, sound and text files.
- A reference video from a link: the person says that they may use it and picks a part of up to 60 seconds. The app reads that part and deletes it; only pictures and measured values stay.
- Memory of confirmed sentences: look up, show, use, forget. Works without it.
- The same film continued in Claude Code through MCP.
- Rendering in a closed-off Chrome on the same computer.

What we must not claim: "any video site works", "offline", "free", "learns by itself", "always follows every rule", or anything about films of other products. In the M6 comparison the logo hold changed (2.0 to 2.4 s with memory, 1.1 to 1.3 s without), and "no bouncy text" made no difference.

## Demo script, 2 min 40 s

Shown on screen the whole time when true: "Time cut" for a shortened wait, "Prepared" for a result made before the recording.

| Time | Picture | Words |
| --- | --- | --- |
| 0:00–0:15 | Second film, full screen. Label: Prepared | "This film was made from one short sentence. The studio already knew how I like my logo." |
| 0:15–0:45 | Motion page: prompt, website, logo, then a video link: the tick, the part, its frames. Review. Label: Time cut | "For my first film I give it a site, my logo, and a link to a video whose pace I like. I may use it, and I pick ten seconds. I see exactly what it read, and approve." |
| 0:45–1:05 | Codex steps, the question, **Allow once**, checked frames. Label: Time cut | "My own Codex plan does the work. It cannot save without my answer. If I am away, the film waits for me." |
| 1:05–1:30 | Editor, AI panel: "No bouncy text. Hold the logo for 2 seconds." Then **For all future films** and the notice. Label: Time cut | "Two things I do not like. I say so once, and choose to remember it. This is all that is sent." |
| 1:30–1:55 | New, short prompt. The given sentences, then the film. Label: Time cut | "New film, one sentence, neither rule repeated. Here is what memory gave the agent, and here is the film." |
| 1:55–2:15 | Same prompt with memory off and on, side by side, logo time from frames. Label: Prepared, number of runs | "Same request without and with memory. We measured the logo in every run." Say the real numbers, also if there is no difference |
| 2:15–2:25 | **What is remembered**, **Forget** | "It is my memory, so I can take it back." |
| 2:25–2:35 | Change a text by hand, export, play the MP4 | "The film stays editable, and exports here." |
| 2:35–2:40 | Credits | "Built on OpenMotion and HyperFrames, with Geniffy." |

## Shot list

| # | Shot | Needs | State |
| --- | --- | --- | --- |
| 1 | Film 2, full screen | Live film 2 | After 23 December |
| 2 | Brief and review | Own site, permitted reference, own logo | Waits for the person's material |
| 2b | Video link, tick, part, frames | App only. Use Big Buck Bunny (© Blender Foundation, CC BY 3.0) or an own video | Can be recorded now |
| 3 | Approval and checked frames | Live film 1 | After 23 December |
| 4 | Correction and consent | Live change | After 23 December |
| 5 | Film 2 with the given sentences | Live | After 23 December |
| 6 | Comparison with memory on and off | At least two runs each | After 23 December, if the limit allows |
| 7 | Forget | App only | Can be recorded now |
| 8 | Edit and export | App only | Can be recorded now |
| 9 | Credits card | Text above, and the credit of the reference video | Can be made now |

The pictures in the evidence folder `2026-12-17-m9` come from the **scripted** agent. They show the app, not the quality of Codex films, and may only be used with that label.

## Contribution ledger

Base: OpenMotion `e71c2b6c21e99085bcd6e338b6f3af7a5b37a18c` (11 December 2026). Everything after it, 16 to 18 December 2026, is ours.

| Milestone | Commits | Range | Lines added / removed |
| --- | --- | --- | --- |
| M0–M2 plan, focused shell, protocol probe | 3 | `e71c2b6c`..`db1e8d8e1` | 2,346 / 86 |
| M3 safe local access, runs from the page | 14 | `db1e8d8e1`..`1228297dd` | 5,233 / 1,048 |
| M4 brief, website and video reading | 14 | `1228297dd`..`317f018f6` | 4,761 / 291 |
| M6 changes and memory | 10 | `317f018f6`..`5dfdf3b22` | 2,993 / 267 |
| M5 routes, styles, templates, visual check | 7 | `5dfdf3b22`..`02300a422` | 1,927 / 118 |
| M7 AI panel in the editor | 2 | `02300a422`..`fecb5fef5` | 1,673 / 335 |
| M8 closed-off rendering, launcher | 5 | `fecb5fef5`..`eda9802f9` | 1,817 / 99 |
| M9 late answers, real websites, no dead ends, browser test, video links | see `git log` | `eda9802f9`.. | see `git diff --shortstat` |

Check it: `git diff --shortstat e71c2b6c..HEAD` and `git log --oneline e71c2b6c..HEAD`. The lines include tests, documents and translations into ten languages; program code is less than half of them.

| Reused, not ours | Ours |
| --- | --- |
| OpenMotion: Studio, editor, timeline, versions, MCP server, asset library, templates, Skills, export | The brief with its approval, and runs that start from it |
| HyperFrames: film format, player and renderer | The Codex bridge: one run, one project, two tools, approval, rollback, kept films |
| GSAP, Chrome, FFmpeg, yt-dlp, PostgreSQL, Redis, MinIO | Website reading without page scripts, and reference video checks |
| Geniffy: storage and search of remembered sentences | Consent, local record, exact display, forgetting, and use in each run |
| Codex and Claude Code: the creative work | The editor panel, the frame check with one repair, the render guard, the launcher |

AI assistance: the commits name the AI that helped to write them. Say so where the rules ask.

Licence: Apache-2.0 stays, with all notices. [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) is generated from the installed packages.

## Publishing our own copy

`origin` is the upstream repository, so nothing may be pushed there. Proposal, not done:

1. Make a public fork under the person's account. A fork shows the origin honestly and keeps the history.
2. Add it as a second remote, for example `mine`, and push one branch: `motion-studio`, made from the last M9 commit.
3. Make that branch the default one there, so that the README section on Motion Studio is easy to find.
4. Turn off Actions in the fork first. The upstream workflows publish packages and templates and have no place there.

If the rules do not allow forks, stop and decide again. Copying the code without its history would hide where it comes from.

## Open questions

| Question | Why |
| --- | --- |
| The reference video in the demo | It must be an own video or one with an open licence, with its credit shown. The site it is on may also forbid downloads, YouTube for example, so an own file or link is safest |
| Official rules, dates and judging criteria | Nothing here has been checked against them |
| Are forks and code from before the event allowed? | Most of the product is upstream code |
| Is Geniffy required, and how must it be used? | It is optional in the app, off until the person agrees |
| GSAP's licence does not allow tools that let people make animations without code in competition with Webflow | A person must decide, or ask Webflow, before the app is offered to others |
| May the repository be public, and under which account? | See the proposal above |

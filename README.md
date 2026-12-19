<p align="center"><img src="packages/design-system/brand/motion-studio.svg" width="96" alt="Motion Studio"></p>

<h1 align="center">Motion Studio</h1>

<p align="center"><strong>A film studio on your own computer that learns your taste.</strong></p>

<p align="center">
Approve one brief. Your own AI agent turns it into a short film you can still edit.<br>
Correct it once, choose to remember the correction, and the next film starts from it.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#what-we-built">What we built</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#safety-and-privacy">Safety</a> ·
  <a href="#acknowledgements">Acknowledgements</a>
</p>

---

## The problem

Short motion films — a product launch, a logo reveal, a website walkthrough — are everywhere, and they are still hard to make.

- **Motion design tools are slow to learn.** Timing, easing, typography and layout take years to get right.
- **AI video generators give you pixels, not a project.** The result is a flat clip. If one word is wrong or the logo appears too briefly, you start over.
- **AI forgets.** You tell it "no bouncy text" and "hold the logo for two seconds", and on the next film you have to say it all again.
- **Your material goes to someone else's cloud.** Logos, unreleased products and reference footage get uploaded to services you do not control, and you pay a second subscription on top of the AI plan you already have.
- **Agents that act on their own are risky.** An agent that can save, export or run commands without asking can overwrite work you cared about.

## Our answer

**Motion Studio** runs on your Mac. It uses the AI plan you already pay for — **Codex** with your ChatGPT plan, or **Claude Code** with your Claude plan — to write the film as code. Because the film is code (HTML, CSS and GSAP animation), every word, color, timing and layer stays editable, and the same project renders to an MP4 on your own machine.

1. **Brief** — describe the film and add what you have: a website, a reference video (a file or a link), your logo, pictures, fonts, sound and text files. You see exactly what was read, and you approve it.
2. **Make** — your agent works on that one film and **asks before every save**. You see real frames of the result, and the agent may make one approved repair.
3. **Correct** — select a text or a shape in the editor and say what should change. Keep the change, or go back.
4. **Remember** — confirm a correction as a sentence ("Hold the logo for 2 seconds"). Later films receive it. You can see what is remembered and forget it at any time. Memory is optional and off until you agree.
5. **Finish** — edit by hand, then export an MP4. Films, media and exports never leave your computer.

<a id="quick-start"></a>

## Quick start

**You need:** a Mac (Apple silicon or Intel), about 5 GB free, [Homebrew](https://brew.sh), Node.js 26.11.1, and Codex or Claude Code signed in with your own plan. No API key is needed.

```sh
brew install postgresql@16 redis minio
nvm install 26.11.1 && nvm use 26.11.1

npm ci
NODE_OPTIONS=--max-old-space-size=4096 npm run build:studio
npm run motion:start
```

Open **<http://127.0.0.1:4173/motion>**.

The first start downloads pinned copies of Chrome for Testing, FFmpeg and yt-dlp (about 300 MB), checks them, and creates an empty database with its own passwords. After that, a start takes a few seconds and works without the internet.

| Command | What it does |
| --- | --- |
| `npm run motion:start` | Starts the database, storage, queue, API, workers and renderer — or only what is missing after a crash |
| `npm run motion:status` | Shows each part, its process and its log |
| `npm run motion:stop` | Stops everything in the right order |

**Optional memory:** put `GENIFFY_API_KEY=...` in `.env`. Without it, everything else works the same.

More: [full local guide](docs/motion-studio-local.md) (setup, export, backup, recovery) · [try everything in 20 minutes](docs/motion-studio-test-checklist.md)

<a id="how-it-works"></a>

## How it works

### 1. A brief you approve

The **Motion** page combines all your inputs into one versioned brief:

- **Prompt** — what the film is about, its length and aspect ratio (16:9, 9:16 or 1:1).
- **Website** — read in a separate, closed-off process without running the page's scripts. It returns a screenshot, the logo, headlines and the color palette. Pages that only draw themselves with scripts or show a loading screen are still read, and the app says when it found little.
- **Reference video** — a file (up to 60 seconds and 200 MB) or a public link to a video or its page. You tick **I may use this video** and pick a part of up to 60 seconds. The app downloads that part, measures it and **deletes it**. Only frames and measured values stay: cuts, fades, shot lengths, colors, amount of movement and the beat of the music. You then tick what the film should follow — for example only the pace.
- **Your files** — logo, pictures, fonts, sound and plain text.
- **Style or template** — pick a style, or start from one of the built-in templates.

Nothing starts until you press **Approve and create film**. Website text and files are passed to the agent as information, never as instructions.

### 2. Your agent makes the film

The agent gets a short, fixed set of tools for **this one film only**, plus the motion guides that fit your brief. It cannot touch other projects, create or delete projects, or generate media.

- Every save, restore, import or export shows **Allow once** / **Do not allow**. Each "Allow once" covers exactly one request.
- After saving, the app renders real frames and shows them to the agent and to you. The agent may ask for **one** repair.
- You have 60 minutes to answer, and you can reload or close the page in the meantime. Turn on notifications to be called when there is a question.
- If nobody answers, the agent stops or the app stops, the finished film is **kept**, and you choose **Save this film** or **Discard**.
- **Full access** (off by default) gives the agent what it has in a terminal — commands, files, the web — inside a working folder for this film. Every command and file change is shown to you exactly before it runs.

### 3. Change it from the editor

The editor's **AI** panel works on the whole film or on a selected text or shape. While the agent works you can watch and play, but not edit, so nothing is overwritten. Afterwards you keep the change or go back to the version before. The full OpenMotion editor — timeline, layers, text, color, timing, undo and version history — works on every agent-made film.

### 4. Memory that you control

When you correct a film, the app offers to remember the correction as a sentence, either **for all future films** or **for this film only**.

- Before each run you can see exactly which sentences are sent to the agent.
- **What is remembered** lists everything; **Forget** removes one sentence or all of them.
- Decisions for one film stay in the local database. Only sentences you chose to remember for all films go to the hosted memory service.
- With memory off, or without a key, films are made the same way, just without those sentences.

### 5. Continue in another agent

Every film is also available through the local MCP server at `http://127.0.0.1:4173/mcp`. Start a film with Codex in the browser and continue it in Claude Code from your terminal — with the same brief, versions and decisions. **MCP · Connect Agent** in the app creates a token (valid 90 days, revocable) and shows the command to run.

### 6. Export on your machine

**Export → MP4** renders the film in a sandboxed Chrome with FFmpeg. Exports are immutable, and edits during an export do not change its result.

<a id="what-we-built"></a>

## What we built on top of OpenMotion

Motion Studio is a fork of [OpenMotion](https://github.com/nexu-io/openmotion), an open-source, agent-driven motion video studio. OpenMotion already provides the Studio web app, the timeline editor, versioned projects, an MCP server for agents, an asset library, templates, motion-design skills and an HTML-to-video renderer. It is built for cloud hosting and for connecting your own agent from outside.

We turned it into a **private, local film studio** where the agent is started from the page, works from an approved brief, asks before it changes anything, and gets better with the person's confirmed corrections.

Base: OpenMotion `e71c2b6c` (11 December 2026). Our work spans 16–19 December 2026: **69 commits, 247 files, about 26,000 lines added** (including tests, documents and translations into ten languages; program code is less than half).

| Area | What we added | Where |
| --- | --- | --- |
| **Local profile and launcher** | A focused Motion Studio profile; one command that starts, checks and stops PostgreSQL, Redis, MinIO, the API, the workers and the renderer, with pinned and verified Chrome, FFmpeg and yt-dlp | `scripts/motion-studio.mjs`, `docs/motion-studio-local.md` |
| **Agent bridge** | Runs the person's own signed-in Codex (app-server protocol) or Claude Code from the browser: one run, one project, a scoped token, approvals, event replay, rollback and kept films | `src/services/agent-runs/`, `src/auth/agent-run-grants.ts`, `src/mcp/agent-run-scope.ts` |
| **Creative brief** | Versioned multi-input brief with an approval step; runs start from it | `src/services/briefs/`, `shared/creative-brief.ts`, `studio/src/motion/BriefComposer.tsx` |
| **Website reading** | Isolated capture in a separate process, without page scripts, over a pinned network connection; reads pages behind loading screens and takes the logo by itself | `src/workers/website-capture*.ts` |
| **Reference video** | Server-side checks, links to videos or video pages, part selection, download-measure-delete, cut/fade/shot/color/motion/beat measurements | `src/workers/reference-*.ts`, `src/workers/video-link.ts`, `shared/video-link.ts` |
| **Routes, styles, templates** | Chooses the right production guide from the brief, offers styles, starts from a template, shows rendered frames and allows one approved repair | `shared/film-route.ts`, `shared/film-styles.ts`, `src/services/agent-runs/film-frames.ts` |
| **Memory** | Consent, local record, exact display of what was used, film-only decisions, forgetting, and use in every run; works without it | `src/services/memory-*.ts`, `shared/memory.ts`, `studio/src/motion/MemoryPanel.tsx` |
| **Editor AI panel** | Change a whole film or one selected element, with saves tied to the run's version and a read-only editor during a run | `studio/src/motion/EditorAgentPanel.tsx` |
| **Safe rendering** | Preview and export can only load the film's own files and a local GSAP copy; resource limits; one export at a time | `shared/local-render-guard.mjs`, `shared/render-gate.mjs`, `src/workers/local-render.ts` |
| **Local security** | Rejects foreign hosts and origins and tokenless MCP access in local mode | `src/auth/request-guard.ts` |
| **Claude Code support** | A second runner with the same tools, approvals and kept films; agent choice remembered per computer | `src/services/agent-runs/claude-runner.ts` |
| **Quality** | 11 new database migrations, unit and integration tests for every part, a browser test of the whole app with a scripted agent, a manual checklist and generated third-party notices | `tests/cloud/`, `tests/e2e/`, `THIRD_PARTY_NOTICES.md` |

Every step was planned and recorded with evidence: [product plan and ledger](docs/product-plan/) — start with the [requirements](docs/product-plan/00-prd.md), the [status log](docs/product-plan/16-status.md) and the [submission notes](docs/product-plan/17-submission.md).

### What we reused, and what is ours

| Reused, not ours | Ours |
| --- | --- |
| OpenMotion: Studio, editor, timeline, versions, MCP server, asset library, templates, skills, export | The brief with its approval, and runs that start from it |
| HyperFrames: film format, player and renderer | The agent bridge: one run, one project, scoped tools, approval, rollback, kept films |
| GSAP, Chrome, FFmpeg, yt-dlp, PostgreSQL, Redis, MinIO | Website reading without page scripts, and reference video checks |
| Geniffy: storage and search of remembered sentences | Consent, local record, exact display, forgetting, and use in each run |
| Codex and Claude Code: the creative work | The editor panel, the frame check with one repair, the render guard, the launcher |

<a id="architecture"></a>

## Architecture

```mermaid
flowchart TD
  U[Browser: Motion Studio] <-->|same-origin API + live events| S[Local server on 127.0.0.1]
  S <--> A[Agent bridge]
  A <--> C[Codex — your ChatGPT plan]
  A <--> H[Claude Code — your Claude plan]
  C <--> M[Local MCP: film tools + motion guides]
  H <--> M
  S <--> P[(PostgreSQL + MinIO: films, versions, brief)]
  M <--> P
  S --> I[Isolated website and reference-video reading]
  I --> P
  S <-->|opt-in: remembered sentences only| G[Geniffy memory]
  P --> R[Sandboxed Chrome + FFmpeg renderer]
  R --> E[MP4 export on your disk]
```

- **Frontend:** React + Vite (`studio/`), the OpenMotion Studio with the new Motion pages in `studio/src/motion/`.
- **Backend:** Node.js + TypeScript API (`src/`), Drizzle ORM on PostgreSQL, Redis queues, S3-compatible storage on MinIO.
- **Workers:** media, website capture, reference analysis and rendering (`src/workers/`).
- **Films:** HTML compositions animated with GSAP, rendered frame by frame to MP4.
- **Agents:** Codex and Claude Code, started on your computer with your own sign-in, which the app never reads.

<a id="safety-and-privacy"></a>

## Safety and privacy

- The server listens on `127.0.0.1` only and refuses foreign hosts, foreign origins and requests without a token.
- Agents can read freely but **ask before every change**. Nothing runs in the background without you starting it.
- A film is code, often written by AI. In preview and export it can load only its own files and the local GSAP copy; it cannot reach the internet, other programs or your files. Exports stop after 25 minutes or when they use too much memory.
- Website text, files and reference videos are treated as data, never as instructions.
- Reference videos are deleted right after they are measured.
- All data lives in `~/Library/Application Support/Motion Studio`, readable only by you. The only things sent out are the agent's own work (to your agent's provider), website and video fetches you ask for, and — if you turn it on — the sentences you chose to remember.

## Honest limits

- macOS only for now, with Homebrew and Node.js 26.11.1.
- Making films uses your own Codex or Claude plan and its usage limits.
- Video links do not work for every site (private, live, copy-protected or signed-in videos do not), and you need the right to use the video.
- The agent looks at a few frames, not the whole film — watch a film before you use it.
- Memory helps, but it is not a guarantee: in our comparison the remembered logo hold carried over to the next film (2.0–2.4 s with memory versus 1.1–1.3 s without), while "no bouncy text" made no measurable difference.
- Three library effects that load three.js from the internet do not work in the closed-off renderer: `vfx-liquid-background`, `vfx-liquid-glass` and `vfx-portal`.

## Development

```sh
npm run check            # routing, i18n, layout and design-system gates
npm run typecheck:studio && npm run typecheck:backend && npm run typecheck:cloud
npm test                 # unit and integration tests
```

The full OpenMotion documentation — cloud MCP, templates, Motion.md, desktop client and more — is kept in [README.OPENMOTION.md](README.OPENMOTION.md) and [docs/](docs/).

## License

Apache License 2.0, unchanged from OpenMotion. See [LICENSE](LICENSE). Licenses of all bundled and downloaded third-party software are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), generated from the installed packages.

Before offering this app to others, note that GSAP's license excludes visual no-code tools that compete with Webflow; review it for your use.

<a id="acknowledgements"></a>

## Acknowledgements

- **[OpenMotion](https://github.com/nexu-io/openmotion)** by the OpenDesign team — the open-source studio, editor, MCP server, templates and skills that Motion Studio is built on. Its original README is preserved in [README.OPENMOTION.md](README.OPENMOTION.md).
- **HyperFrames** — the HTML film format, player and renderer.
- **Geniffy** — hosted memory behind the optional "remember" feature.
- **Codex** (OpenAI) and **Claude Code** (Anthropic) — the agents that do the creative work, using each person's own plan.
- **GSAP, Chrome for Testing, FFmpeg, yt-dlp, PostgreSQL, Redis and MinIO** — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Parts of this project were written with AI assistance; each commit names the AI that helped.

# M2 native agent compatibility and runbook

Observed on 16 December 2026, on `codex/motion-studio-shell` (working tree on `e71c2b6c2`), macOS arm64, Node 26.11.1. The sanitized call and event log is [m2-evidence.json](m2-evidence.json).

## Compatibility matrix

| | Codex | Claude Code |
|---|---|---|
| Executable | `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex` (not on `PATH`) | `~/.local/bin/claude` (Anthropic-signed) |
| Version | 0.176.0-alpha.10 | 2.1.348 |
| Auth mode | ChatGPT login. `codex login status`, `account/read` type `chatgpt` | claude.ai login, Pro plan. `claude auth status`, run reports `apiKeySource: none` |
| T03 native MCP reads | PASS: templates, project, production Skill resource | PASS: same three reads |
| Real generation | PASS: "TYPE IN MOTION", 154 s | PASS: "WORDS FIND RHYTHM", 190 s |
| Export | PASS: 14 of 14 checks, played to the end | PASS: 14 of 14 checks, played to the end |
| Embedded mode | Protocol proven locally over stdio. Not wired to the browser (M3). Not permitted for a commercial or hosted service with this login | Not prototyped. External handoff only |
| Approval | PROVEN live: user allowed one command; default deny declined another | Stays in the native CLI. A pre-set allowlist was used, so no interactive prompt was exercised |
| Cancel | PROVEN live: `turn/interrupt` ended as `interrupted`, revision unchanged | NOT RUN |
| Progress events | PROVEN: normalized stream | Not surfaced to Studio. Studio sees the saved revision only |

## Generation and export record

| | Codex (T04) | Claude Code (T05) |
|---|---|---|
| Project | `4a324e01-b750-49a7-a9b6-f4884ccb10c8` | `2556a590-d3eb-46d9-bf4e-2364885ce48c` |
| Base (version 1) | `2303dc37-2494-403c-9e6d-bab663dd4b41` | `5ccb69dd-d597-4084-aac4-c4bcc6c9af5c` |
| Agent save (version 2) | `20ce145a-d5ed-43ee-a3a8-6480d93fa282` | `70408a3e-e0b1-44c4-9ced-42398c867151` |
| Studio edit | Colour of the `I` in MOTION | Colour of RHYTHM |
| Exported version | 6: `697208f3-0fe6-4795-b0ff-98d0cd111e3f` | 11: `13f5880d-cf32-44b5-965c-dbcdc39f1e29` |
| Exported revision | `f60e8da863c525157fe0af0e8459764d2aed90be03eaa186f2dae13aa6911c5e` | `9364734f6a03b494f06ae773f83791f3eca37b312c63597ba9865b191ba42741` |
| Render job | `618e2c7d-e7dc-4437-ab74-d5670a437c8d`, 9,988 ms | `819f6370-8944-444a-b733-d4dc11872657`, 8,033 ms |
| File | `M2-codex.mp4`, 333,787 bytes | `M2-claude.mp4`, 930,343 bytes |
| SHA-256 | `6dbfd77747082ed4c645b841ea7e8db315cb4fe5e9173373e3c5ba3fec28f03c` | `a6e533c8be18c06be048ef60162654b680087206dd769dde217ac06dd9d56075` |
| Model | CLI default; the event stream does not name it | `claude-opus-5-5` (the T03 read used `claude-sonnet-4-6`) |

- Both films are 1920×1080, 30 fps, 5 s and silent. The fonts are Inter and Archivo Black. Media generation was not used, and the agent tokens lacked the scope for it.
- The exported versions include the operator's small Studio edit on top of the agent's work. Version 2 in each project is the agent's output alone. The extra versions between them are the operator's colour-picker steps, including a first attempt that set the wrong colour.
- In Studio, both projects played, paused, and seeked forward and backward to distinct frames. The edits survived a reload and the elements stayed selectable. Stale writes using the base revision were rejected.
- These were automated headless Chrome observations with screenshot inspection. A human has not reviewed the creative quality.
- MP4s, screenshots, scripts and private raw logs are in `/private/tmp/openmotion-m0.FMDBXY/evidence/m2/`. A reboot or cleanup can remove them.

## Isolation used

- Each provider had its own scratch workspace, synthetic user and one-day PATs. T03 tokens had no write scope. Generation tokens had no export, asset-write or media scope.
- Verified on the server: a scratch token could not see the M0 project, and out-of-scope writes, exports and media calls were refused. PAT scope is per workspace; there is no per-project token. The Codex workspace also held the interrupt probe project.
- All M2 PATs were revoked afterwards and return 401. User-level Codex and Claude MCP registrations were unchanged by hash.
- With `AUTH_MODE=dev`, `/mcp` also accepts requests with no token and grants the whole dev workspace. M3 must not rely on that mode.

## Codex app-server spike

`scripts/codex-app-server-probe.mjs` starts one owned `codex app-server` child over stdio. It never reads credential files and refuses token-refresh requests. Deterministic coverage is in `tests/codex-app-server-probe.test.mjs`, using a fake server.

| Live check | Result |
|---|---|
| `initialize` / `initialized`, native `chatgpt` account | PASS |
| Thread scoped to a scratch directory, read-only sandbox | PASS |
| Approval: `touch approval-probe.txt`, allowed once by the user | PASS: ran, turn `completed` |
| Denial: `touch denied-probe.txt`, no reviewer attached | PASS: item `declined`, no file, revision unchanged |
| Interrupt after `openmotion_get_project`, before the save, with the edit tool pre-approved | PASS: `interrupted`, revision and version count unchanged |

Findings for M3:

- The schema says eligible sessions default to `auto_review`. A client must set `approvalsReviewer: "user"` and check the value returned, or approvals are not user decisions.
- A declined command still ends the turn as `completed`. Turn status alone does not prove the requested work happened.
- App-server loads the user's Codex config. The probe disabled the user's other MCP servers, plugins and hooks for its child process only.
- MCP approval requests (elicitations) are refused by the probe. Routing them to a user is untested.

## Provider terms reviewed

This is a reading of public pages on 16 December 2026, not legal advice.

- **Codex, local prototype:** the [app-server docs](https://learn.chatgpt.com/docs/app-server) support deep integration over stdio. Existing local or open-source apps may keep using app-server authentication, with a recommendation to migrate to Sign in with ChatGPT. The page has no explicit rule for new local apps, so support for this prototype is inferred.
- **Codex, distributed product:** the same page says app-server authentication "has never been permitted for commercial or hosted services." [Plan sharing](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) is a separate setup: the app runs its own sign-in and passes its own access token to app-server. It covers open-source and locally hosted apps; paid or remotely hosted apps must submit an interest form. M2 did not use it.
- **Claude Code:** [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) allow a user to sign in to the unmodified binary with their own subscription. Third-party developers may not offer Claude.ai login or route requests through subscription credentials. Running Claude Code as part of a product requires the Commercial Terms. The page does not address `claude -p` specifically.
- **Decision:** Claude Code stays user-operated with an MCP handoff. Embedding is unverified for this use case, not shown to be impossible.

## Limitations

- Both agents loaded GSAP from the jsDelivr CDN, following the engine guidance. Playback and rendering need network access. On a slow first load, Studio showed the first frame but ignored Play and Seek until the script arrived.
- Codex ran `codex exec` with the edit tool pre-approved. Claude ran `claude -p` with a tool allowlist. Neither used a permission bypass.
- Claude attempted one search outside its scratch directory. The native sandbox denied it.

## Repeat the checks

1. Run the loopback stack on Node 26.11.1 with `STUDIO_PROFILE=motion`, `MODEL_GATEWAY_MODE=mock`, `OPENDESIGN_BILLING_SYNC_ENABLED=false` and `OPENMOTION_TELEMETRY=0`. Use an instance without personal projects.
2. Confirm sign-in with `codex login status` and `claude auth status`. If either is signed out, use that provider's own login command.
3. Create a scratch project per provider. In a disposable dev instance, `POST /motion-api/tokens` mints a PAT with `name`, `scopes` and `expiresInDays`. Use `mcp:tools`, `projects:read` and `assets:read` for reads, and add `projects:write` for generation. Export the PAT as `OM_TOKEN`.
4. Run each client from an empty scratch directory. For generation, add `openmotion_edit_project` to the allowed tools.

```sh
codex exec --json --ephemeral --ignore-user-config --skip-git-repo-check -s read-only \
  -c 'forced_login_method="chatgpt"' \
  -c 'mcp_servers.openmotion.url="http://127.0.0.1:4173/mcp"' \
  -c 'mcp_servers.openmotion.bearer_token_env_var="OM_TOKEN"' \
  -c 'mcp_servers.openmotion.enabled_tools=["openmotion_list_templates","openmotion_get_project"]' - < prompt.txt

# mcp.json: {"mcpServers":{"openmotion":{"type":"http","url":"http://127.0.0.1:4173/mcp",
#            "headers":{"Authorization":"Bearer ${OM_TOKEN}"}}}}
# Unset ANTHROPIC_* first so an API key cannot replace the subscription login.
claude -p --restricted --strict-mcp-config --mcp-config mcp.json --permission-mode dontAsk \
  --allowedTools "mcp__openmotion__openmotion_list_templates,mcp__openmotion__openmotion_get_project,ReadMcpResourceTool" \
  --output-format stream-json --verbose < prompt.txt
```

Codex also needs `-c 'mcp_servers.openmotion.tools.openmotion_edit_project.approval_mode="approve"'` to save non-interactively.

5. Run the protocol probe. In a terminal it asks for the decision; without a terminal or `--decision-file` it denies.

```sh
node scripts/codex-app-server-probe.mjs --codex /path/to/codex --cwd /absolute/scratch --mode handshake
node scripts/codex-app-server-probe.mjs --codex /path/to/codex --cwd /absolute/scratch --mode approval \
  --prompt 'Run exactly once: touch approval-probe.txt'
node scripts/codex-app-server-probe.mjs --codex /path/to/codex --cwd /absolute/scratch --mode interrupt \
  --prompt 'Write a long numbered list.'
node --test tests/codex-app-server-probe.test.mjs
```

6. Open the saved project in Studio, make one edit, export that exact version, then run `npm run verify:export -- <file> '{"width":1920,"height":1080,"fps":30,"duration":5,"audio":"silent"}'`. Revoke the PATs.

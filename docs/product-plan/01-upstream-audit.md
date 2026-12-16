# 01 — Upstream audit and cleanup

## M0 first commands (from existing checkout)
```sh
git status --short
git rev-parse HEAD
git remote -v
node --version
npm --version
ffmpeg -version
ffprobe -version
npm run
```
Read README, AGENTS.md, package.json, lockfile, local setup and agent docs, runtime prerequisites and licenses. Preserve user changes; use a new branch if clean or ask before changing branch with dirty tree. Record upstream SHA, package versions, OS, browser path, data root and local port. Current upstream README documents Node 26.11.1, `npm ci`, `npm run build:studio`, `npm start`; your clone may differ. Use its actual supported version. Use the printed Studio URL. Keep `MOTION_DATA_DIR` outside checkout, with absolute path and owner permissions, and check actual config semantics. Do not use production cloud Docker for this local-first scope. Download only necessary LFS assets per upstream docs.

Baseline: create/open a built-in project, play/scrub, edit supported property, save/restart/reopen, export/ffprobe, connect local MCP to a native agent and list tools/templates. Record command output without credentials. Document failing gates, no false passes. Compare test scripts in package manifest before executing. If branch has cloud-only features, identify local entrypoint or pin a compatible upstream commit with user approval; no silent downgrade.

## Inventory worksheet (agent must fill actual paths)
| Area | Intent | Evidence to collect |
|---|---|---|
| studio/ | refactor UI in place | routes, state, editor render components, CSS, build |
| src/, root server/launcher files | retain | local API, storage, process lifecycle, mode flags |
| shared/, packages/ | retain | types, runtime compatibility, dependency graph |
| skills/, library/ | retain | catalog, guide loaders, templates, licenses, media availability |
| mcp.ts / .mcp.json / adapter configs | retain | same data root, tools and permissions, host setup |
| HyperFrames integration and render worker | retain | import, preview, local engine CLI, validation and export |
| gateway / media providers | disable unused paths | no paid inference by default; avoid breaking project reads |
| cloud, desktop, distribution modules | hide then audit | shared launcher/runtime dependencies |
| tests and docs | retain | supported commands, license provenance |

Candidates are based on public docs, not a file manifest from your machine. Use `git ls-files`, `rg`, package graph, router registrations, imports, runtime scripts and tests. Create `audit-local.md` containing exact paths, action, dependency evidence and risk; list source-derived contracts. A file is safe to delete only after confirming no build/runtime/docs/license dependency and passing regression gates. Prefer feature flags, no wholesale directory removal.

## Rebrand in stages
1. Central product configuration: name (TBD), tagline, logo, icon, browser title, metadata, UI strings, loading/error messages. Original logo and fonts with rights. Settings > About credits.
2. Remove from public navigation: cloud account promotions, upstream pricing/marketplace links, desktop download promos, game/design/presentation/standalone 3D and unrelated pages; retain audio tracks, relevant 3D motion tools and media management. Direct routes should redirect safely, not 404 into unrelated products.
3. Disable external tracking/update/publishing calls for own app where safe; audit telemetry and hidden requests. Keep native agent networking unchanged. Keep source provenance, copyright, LICENSE, NOTICE if applicable, third-party license files, template-specific licenses, modified-file notices. Do not replace upstream trademarks in required attribution.
4. Audit upstream CI publishing workflows before running; do not publish to upstream registries. Use own package identity for actual distribution if needed; do not globally replace `openmotion_*`, MCP resources, schemas, migrations or storage identifiers. Retain internal names for compatibility.

## Baseline evidence and rollback
Save screenshot, demo project, playable MP4, ffprobe report, API/tool schema inventory and test summary outside git if large. Never commit personal media/credentials. Commit baseline docs and small licensed fixtures. Tag baseline locally if desired. Each later milestone compares this same fixture; rollback via own commits without rewriting upstream history.

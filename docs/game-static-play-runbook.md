# OpenGame Stage 1: Static Playable Domain & 375-Template R2 Runbook

This runbook covers the deterministic, idempotent pipelines for OpenGame Stage 1 (`OPEND-5936`):

1. **Packaging the 27 in-repo templates into immutable R2/CDN zips** so all **375/375** listed official templates are downloadable uniformly from CDN.
2. **Pure-static unpacking & deployment of all 375 official templates** to an **independent cookieless static playable domain** (separate host from `APP_PUBLIC_ORIGIN`, zero main-site cookies/auth) supporting both desktop iframe embeds and direct mobile browser touch play.
3. **Automated verification** of all 375 official templates (including 243 `TOP赚钱` templates) and community links.

---

## 1. Stage 1 Catalog Audit & 3 Historical 503 Root Causes

| Category | Count | Details |
| --- | ---: | --- |
| Total dirs in `templates/games/` | 378 | 375 listed + 3 withdrawn |
| Withdrawn / blacklisted official templates | 3 | `school-tycoon-3d`, `arrow-pop-clear`, `shaman-block-pop` (excluded from catalog, R2 unified cloud manifest, and static playable routes) |
| Listed official templates | **375** | 27 with in-repo source + 348 with hosted-only source (`243` tagged `TOP赚钱`; `284` portrait, `91` landscape) |
| In-repo official templates | **27** | Local `index.html` (`castle-crush`, `comet-guard`, `drift-dash`, `fruit-gym`, `gate-legion`, `glyph-garden`, `harbor-skirmish`, `jingyang-ridge`, `lane-turret`, `lantern-hop`, `last-light`, `lighthouse-log`, `merge-bakery`, `neon-drift`, `night-train`, `periscope-depth`, `pin-rescue`, `rooftop-roast`, `sky-runner`, `skyline-courier`, `slacking-evo`, `slime-swell`, `sort-stack`, `stack-the-moon`, `starlight-bastion`, `tidebreaker`, `tilt-temple`). **27/27** are live at HTTP 200 on R2 and recorded in `templates/game-downloads.json`. |
| R2-hosted official templates | **375 / 375** | All 375 listed official templates have immutable ZIP pins under `open-game/games/objects/<sha256>.zip`. The manifest also retains 3 withdrawn entries. |
| Community games shown in Studio | **43** | Curated playable links on the community shelf |
| **Combined Studio catalog** | **418** | 375 official templates and 43 community games after the Motion deployment |

### Root Cause & Fix of the 3 Historical 503 Games

All 3 historical 503 games were external community Vercel deployments authored by `@kevin_t_ngo` that were listed in `studio/src/motion/game/community/more-games.json`:

1. `what-the-water-keeps` (`https://what-the-water-keeps.vercel.app/`) — HTTP **503** (`x-vercel-error: DEPLOYMENT_PAUSED`)
2. `evensong` (`https://evensong-phi.vercel.app/`) — HTTP **503** (`x-vercel-error: DEPLOYMENT_PAUSED`)
3. `gilt-and-gutter` (`https://gilt-and-gutter.vercel.app/`) — HTTP **503** (`x-vercel-error: DEPLOYMENT_PAUSED`)

**Resolution**: Removed from `studio/src/motion/game/community/more-games.json` (matching `opengame` PR #182) and enforced by `HISTORICAL_503_COMMUNITY_GAME_IDS` in `shared/game-static-play.ts` and `scripts/verify-static-game-templates.ts`.

---

## 2. Environment Variable & URL Contract (Zero Hardcoded Production Domains)

All origins are injected dynamically via environment variables:

| Env Var | Purpose | Example |
| --- | --- | --- |
| `APP_PUBLIC_ORIGIN` | Canonical main authenticated app origin | `https://apps.open-design.ai` |
| `GAME_PLAY_PUBLIC_ORIGIN` | Independent **cookieless** static playable domain (MUST be a distinct host, never the same host or a subdomain of `APP_PUBLIC_ORIGIN`) | `https://<static-play-domain>` |
| `GAME_BUNDLE_PUBLIC_ORIGIN` | Optional override for R2 zip CDN origin (defaults to `mediaOrigin` in `shared/repository-media.ts`) | `https://<releases-cdn-domain>` |
| `MOTION_R2_ENDPOINT` / `MOTION_R2_BUCKET` | R2 S3 endpoint & bucket for immutable template zips (`open-game/games/objects/<sha256>.zip`) | `https://<account>.r2.cloudflarestorage.com` |
| `GAME_PLAY_R2_ENDPOINT` / `GAME_PLAY_R2_BUCKET` | Dedicated R2 S3 endpoint & bucket backing `GAME_PLAY_PUBLIC_ORIGIN` | `https://<account>.r2.cloudflarestorage.com` |

**Canonical static playable URL pattern**:

```text
${GAME_PLAY_PUBLIC_ORIGIN}/games/${encodeURIComponent(id)}/index.html
```

- Using explicit `/index.html` works across R2 custom domains, S3/CloudFront, Cloudflare Pages, and Nginx without requiring directory-index rewriting, while keeping relative paths (`style.css`, `./assets/...`, `./src/...`) scoped cleanly under `/games/<id>/`.
- `shared/game-static-play.ts` enforces cookieless host isolation (`assertDistinctCookielessPlayOrigin`) and rejects withdrawn template IDs.

---

## 3. One-Command Runbooks

### Prerequisites

- Node.js 22+ (`node --experimental-strip-types`)
- For remote R2 uploads only: a scoped R2 access key in `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`. Step 1 `--publish` also needs `aws` CLI v2; Step 2 `--upload` writes through the bundled S3 SDK. Dry-run and local staging require **zero** cloud credentials.

### Step 1 — Package the 27 In-Repo Templates into R2 Zips (375/375 Uniform CDN)

**Dry-run & local staging (safe default, zero remote writes):**

```bash
node --experimental-strip-types scripts/package-in-repo-game-templates.ts \
  --dry-run \
  --output /tmp/opengame-inrepo-stage
```

- Produces deterministic deflate zips under `/tmp/opengame-inrepo-stage/objects/<sha256>.zip`, a unified 375-template manifest at `/tmp/opengame-inrepo-stage/game-downloads.unified.json`, and an audit report.
- If a checkout contains unhydrated Git LFS pointers, run `git lfs pull` first or pass `--fallback-source-dir <hydrated-templates-games-dir>`.

**Production R2 publish (idempotent — skips existing immutable 200 objects, uses `--if-none-match '*'`):**

```bash
MOTION_R2_ENDPOINT="https://<account>.r2.cloudflarestorage.com" \
MOTION_R2_BUCKET="<releases-bucket>" \
node --experimental-strip-types scripts/package-in-repo-game-templates.ts \
  --publish \
  --output /tmp/opengame-inrepo-stage
```

### Step 2 — Unpack & Deploy All 375 Official Templates to the Cookieless Static Playable Domain

During unpack, `scripts/deploy-static-game-play.ts` automatically:
- Excludes the 3 withdrawn templates (`school-tycoon-3d`, `arrow-pop-clear`, `shaman-block-pop`).
- Verifies SHA-256 + byte length of every R2 zip (cached in `--cache-dir` for instant idempotent re-runs).
- Runs `prepareStaticPlayHtml` (idempotent mobile `<meta name="viewport">`, non-intrusive mobile touch guard, and Cocos Creator `system.bundle.js` chunk-order guard).
- Runs `auditStaticGameFiles` on every unpacked game before writing `games/<id>/...`, `manifest.json`, and `_headers`.

For OPEND-6119, the pinned legacy Cocos `catch-goose-3d` archive has a static-only startup transform: restore its split internal JSON byte-for-byte at the original JSON URL (so the CDN can compress it), retain the split objects for cached older entry pages, and preload the measured startup dependencies. The transform is gated by both game ID and ZIP SHA-256; replacement versions and other games are untouched. The downloadable ZIP stays immutable. The new JSON object is uploaded before the changed entry page by the existing asset-first sync, so no metadata-only force upload is needed.

**Plan-only dry-run (zero downloads, zero writes):**

```bash
GAME_PLAY_PUBLIC_ORIGIN="https://<static-play-domain>" \
APP_PUBLIC_ORIGIN="https://<app-domain>" \
node --experimental-strip-types scripts/deploy-static-game-play.ts --dry-run
```

**Local staging (prioritize 243 `TOP赚钱` first, or omit `--top-only` for all 375):**

```bash
GAME_PLAY_PUBLIC_ORIGIN="https://<static-play-domain>" \
APP_PUBLIC_ORIGIN="https://<app-domain>" \
node --experimental-strip-types scripts/deploy-static-game-play.ts \
  --dry-run \
  --cache-dir /tmp/opengame-zip-cache \
  --output /tmp/opengame-static-site
```

**Production upload to the dedicated cookieless static bucket (1-command):**

```bash
GAME_PLAY_PUBLIC_ORIGIN="https://<static-play-domain>" \
APP_PUBLIC_ORIGIN="https://<app-domain>" \
GAME_PLAY_R2_ENDPOINT="https://<account>.r2.cloudflarestorage.com" \
GAME_PLAY_R2_BUCKET="<static-play-bucket>" \
node --experimental-strip-types scripts/deploy-static-game-play.ts \
  --upload \
  --cache-dir /tmp/opengame-zip-cache \
  --output /tmp/opengame-static-site
```

- The full site is about 115k files (2.2 GB). The upload lists the bucket first and skips every object whose ETag already matches the local MD5, so a re-run after an interruption only sends what is missing. `--force-upload` rewrites everything (use it after changing cache or content-type rules); `--upload-concurrency` (default 16) sets parallel writes, and each write retries up to six times with backoff.
- Assets are written first, then every `games/<id>/index.html`, then `manifest.json`, so a live page never points at a file that has not arrived yet.
- Filtered staging and uploads (`--ids` or `--top-only`) require the existing root `manifest.json` from `GAME_PLAY_PUBLIC_ORIGIN`. They stage/upload only selected game directories, replace or add the selected manifest entries, preserve every unselected entry's serialized bytes and order, and recompute the full catalog counts. Before writing, the merged manifest must retain every unselected entry's SHA-256 and cannot contain fewer entries than the live snapshot. The root upload uses the matching strong ETag from the fetched manifest as an R2 `If-Match` condition; a missing, malformed, mismatched or concurrently changed manifest fails closed rather than publishing a partial catalog. Dry-run staging performs the same merge and reports the before/after counts, preserved entries and changed IDs without uploading anything. Use an unfiltered deployment to initialize the catalog or change its global origins or withdrawals.
- Bundle downloads allow two minutes plus time for a 64 KB/s link, so the 30 MB games no longer time out on a slow network; the zip cache makes re-runs resume.

### Step 3 — Verify All 375 Official Templates, R2 Bundles & Live Cookieless Domain

**Pre-deploy local & R2 verification (checks 375 listed, 243 `TOP赚钱`, 3 withdrawn excluded, 3 historical 503 community IDs excluded, in-repo audit, staged audit, and R2 HEAD checks):**

```bash
node --experimental-strip-types scripts/verify-static-game-templates.ts \
  --expect-listed 375 \
  --expect-top-earning 243 \
  --staged-dir /tmp/opengame-static-site \
  --check-r2
```

**Post-deploy live verification (verifies HTTP 200, zero `Set-Cookie`, no `X-Frame-Options: DENY/SAMEORIGIN` iframe blockers, all 3 Cloudflare Transform Rule security headers `nosniff` / `no-referrer` / `cross-origin`, 3 withdrawn 404s, valid mobile `<meta name="viewport">`, optional `--check-live-assets` referenced-asset HEAD sweep, and live community URLs):**

```bash
GAME_PLAY_PUBLIC_ORIGIN="https://play.open-design.app" \
APP_PUBLIC_ORIGIN="https://apps.open-design.ai" \
node --experimental-strip-types scripts/verify-static-game-templates.ts \
  --expect-listed 375 \
  --expect-top-earning 243 \
  --check-live \
  --check-live-assets \
  --check-r2 \
  --check-community
```

### Step 4 — One-Click GitHub Actions Workflow (`.github/workflows/publish-game-static-play.yml`)

Operators can also trigger `.github/workflows/publish-game-static-play.yml` via `workflow_dispatch` (safe `dry_run: true` by default):

- `publish_in_repo_zips` (uses existing `CLOUDFLARE_R2_RELEASES_AK` / `SK` / `URL` / `BUCKET` to upload only missing in-repo zips such as the remaining 92 KB `tidebreaker` zip to reach 375/375 on `releases.open-design.ai`).
- `deploy_static_play` (uses `GAME_PLAY_R2_AK` / `SK` / `ENDPOINT` / `BUCKET` + `GAME_PLAY_PUBLIC_ORIGIN` to sync updated templates to `opengame-static-play`).
- `verify_live` (runs `scripts/verify-static-game-templates.ts --expect-listed 375 --expect-top-earning 243 --check-live --check-r2 --check-community`).

---

## 4. Independent Cookieless Domain Provisioning Spec & Edge Checklist

### Production state (provisioned 2026-12-01)

| Item | Value |
| --- | --- |
| Play origin (`GAME_PLAY_PUBLIC_ORIGIN`) | `https://play.open-design.app` |
| R2 bucket (`GAME_PLAY_R2_BUCKET`) | `opengame-static-play`, custom domain `play.open-design.app`, minimum TLS 1.2 |
| Bucket CORS | `GET`/`HEAD` from any origin (Studio's code tab reads `index.html` cross-origin) |
| Deploy credential | Bucket-scoped token with Object Read & Write on `opengame-static-play` only, expires 2027-06-01. It is not stored in this repository. |

**Why `open-design.app` and not `open-design.ai`:** the main site writes JavaScript-readable cookies on the parent domain `.open-design.ai` (`od_attr`, `od_registration_utm`, `signals-sdk-user-id`, `signals-sdk-session-id`). A page on any `*.open-design.ai` host could read them and overwrite them for every other subdomain, and it would count as same-site to `apps.open-design.ai` and the sign-in service. Sign-in and session cookies are host-only today, but templates run third-party code, and stage 2 will host player-made games, so the play site lives on a separate registrable domain.

**Verified live (2026-12-01):** Cloudflare Modify Response Header Transform Rule (`http.host eq "play.open-design.app"`) is active and verified across all **274/274** live games (**243/243** `TOP赚钱`, **2,203/2,203** live referenced HTML assets & split-chunk parts, **99/99** Cocos chunk guards, **274/274** mobile viewport & touch guards): `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: cross-origin`, `Access-Control-Allow-Origin: *`, zero `Set-Cookie`, zero `X-Frame-Options`, and HTTP **404** for all 3 withdrawn templates (`school-tycoon-3d`, `arrow-pop-clear`, `shaman-block-pop`).

### Provisioning requirements

1. **Dedicated R2 bucket & custom domain (zero main-site cookies)**:
   - Create a dedicated Cloudflare R2 bucket (`opengame-static-play`) and attach an independent custom domain on a registrable domain that carries no main-site cookies (`play.open-design.app`; never `apps.open-design.ai`, a subdomain of it, or another `*.open-design.ai` host while the parent domain carries cookies).
   - Emit **zero `Set-Cookie`** response headers on the static play domain.
2. **Iframe & mobile compatibility**: Do **not** set `X-Frame-Options: DENY` or `SAMEORIGIN` on `/games/*`. Apply `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cross-Origin-Resource-Policy: cross-origin` (see generated `_headers`).
3. **Wire env vars in `infra/apps` (`kubernetes/charts/openmotion/templates/configmap.yaml` + `values.yaml`)**:
   - Set `GAME_PLAY_PUBLIC_ORIGIN` to the provisioned cookieless static play origin.
   - Set `APP_REDIRECT_FROM_HOSTS` (e.g. `app.open-design.ai`) for 301 redirect to `APP_PUBLIC_ORIGIN`.
4. **R2 write credentials source**:
   - Releases zip bucket (`releases.open-design.ai`): GitHub Actions secrets `CLOUDFLARE_R2_RELEASES_AK`, `CLOUDFLARE_R2_RELEASES_SK`, vars `CLOUDFLARE_R2_RELEASES_URL`, `CLOUDFLARE_R2_RELEASES_BUCKET` in `nexu-io/openmotion` (or `OPENGAME_R2_*` in `nexu-io/opengame`). Running Step 1 `--publish` with these creds uploads only the 1 remaining 92 KB `tidebreaker` zip and skips all 273 already-published zips idempotently.
   - Static play bucket: issue a scoped R2 API token with write access to `<static-play-bucket>` and run Step 2 `--upload`, followed by Step 3 `--check-live --check-community`.
5. **Cache policy & Rollback**: `games/*/index.html` and `manifest.json` use `public, max-age=300, must-revalidate`; hashed/static assets use `public, max-age=31536000, immutable` or `public, max-age=86400`. Because R2 zip objects (`open-game/games/objects/<sha256>.zip`) are immutable and content-addressed, reverting any template is simply re-running `deploy-static-game-play.ts --ids <id> --upload` against the previous `templates/game-downloads.json`.

# 09 — Proposed local API and event contracts

These are new product adapter contracts, not claimed upstream endpoints. Map to actual native routes in M0; reuse equivalents and document final route names and schemas. Use typed runtime validation, same-origin session authorization and project ID resolution; never accept an absolute filesystem path or executable from generic request bodies. Upload via bounded multipart streams. Bind every resource to current local session/project. No public CORS. All examples illustrative.

**Revised 16 December 2026:** do not create a parallel `/api/product` API. Extend the existing project, asset, catalog, history and export routes, and add only the missing ones: agents, runs, ingestions, brief and memory. Every new core capability must also be available through MCP using the same service, with the MCP handbook updated. Starting a run or answering an approval stays a local browser action, so an agent cannot start agents or approve itself. Paths below describe purpose; fix final names in M3.

| Proposed operation | Purpose |
|---|---|
| GET /health | Version, runtime and capability flags; no secret paths |
| GET /agents | Installed/status/mode/capabilities for both native agents |
| POST /agents/:provider/connect | Native setup instructions or approved native flow; no token payload |
| GET/POST /projects | List/create (delegate upstream) |
| GET/PATCH /projects/:id/context | Read/update confirmed brief with baseRevision |
| GET /memory | What is remembered, and whether memory is on |
| POST /memory, PATCH/DELETE /memory/:id | Remember, correct or forget one item |
| DELETE /memory | Forget everything for this user, after confirmation |
| POST /projects/:id/assets | Import local assets via validated upload |
| POST /projects/:id/ingestions | Start website/reference job |
| POST …/brief/inputs/:id/check on a reference input with `url`, `rightsConfirmed: true` and optional `part` | Reads a linked video. Browser only. Ends `ready` with pictures and values, or `failed` with `PART_NEEDED` and `result.linked` (title, length) when the person must choose a part. No file is kept |
| MCP `openmotion_get_project` with `referenceVideo: { frames?, changes? }` | Saved pictures of the approved reference video. Read only |
| GET /catalog | Actual indexed guides/templates with availability |
| POST /projects/:id/runs | Start generate/revise/review or return external handoff |
| GET /runs/:id | Run snapshot and current stage |
| GET /runs/:id/events | SSE with sequence, resume and heartbeat |
| POST /runs/:id/cancel | Cancel owned embedded run; external mode unsupported |
| POST /runs/:id/approvals/:approvalId | Allow once / deny, validated run scope |
| POST /runs/:id/unsaved | As built in M9: save or discard a finished film nobody answered about. 409 when the project moved on |
| POST /projects/:id/revisions/:rev/restore | Restore through upstream revision mechanism |
| POST /projects/:id/exports | Start render of immutable revision |
| GET /exports/:id | Actual render status and metadata |
| GET /exports/:id/file | Safe authorized download by ID |
| POST /exports/:id/cancel | Cancel owned render |

## Types
```ts
type RunState = 'queued'|'running'|'awaiting_approval'|'validating'|'unsaved'|
  'succeeded'|'failed'|'cancelled'|'interrupted'|'external_handoff';
type RunEvent = {
  runId: string; seq: number; at: string;
  type: 'state'|'message'|'activity'|'approval'|'revision'|'error'|'artifact';
  data: Record<string, unknown>;
};
```
Validate each event's payload via discriminated union in implementation; never stream raw subprocess stdout without redaction. State machine: queued -> running -> optionally awaiting approval -> running -> validating -> succeeded; active states can fail/cancel/interrupted, terminal states immutable. External handoff is not success. Use monotonic sequence; reconnect with last event ID, snapshot if history unavailable; no duplicate side effects on retry. Idempotency key for job creation; single mutating job per project. Job success requires validated artifact, not merely process exit 0. Export stage progress actual frames or indeterminate when unknown.

## Errors
Standard `{error:{code,message,retryable,requestId}}` with safe human text. Codes: VALIDATION, NOT_FOUND, UNAUTHORIZED, CONFLICT, AGENT_NOT_INSTALLED, NATIVE_AUTH_REQUIRED, UNSUPPORTED_MODE, PERMISSION_DENIED, RATE_LIMIT, OFFLINE, INGEST_BLOCKED, MEMORY_UNAVAILABLE (never fails a run), ASSET_INVALID, COMPOSITION_INVALID, RENDER_FAILED, RESOURCE_LIMIT, INTERRUPTED. 400 validation, 401/403 auth/permission, 404 unknown, 409 conflict, 429 limit, 503 unavailable, 422 unsupported input/artifact. No raw paths, stack traces or credentials. Local logs redacted. Document concrete API changes in status ledger, add contract tests and preserve compatibility with native frontend.

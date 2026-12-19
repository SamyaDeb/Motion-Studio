# 03 — Native Claude Code and Codex integration

## Non-negotiable authentication
User installs the official agent, signs in with their own account using its native flow and controls permissions. The product does not collect or read tokens, copy credential files, implement Claude OAuth, use reverse-engineered endpoints, share accounts, or send a user's subscription traffic via our own inference gateway. No API key fallback in V1. Respect plan quotas and organizational controls. For distribution, check provider conditions; Claude Code commercial integration requirements apply to running it as part of a product. Local personal demo does not automatically authorize public distribution. See 15.

## M2 spike sequence
1. Detect executable and version from trusted fixed paths/PATH; user can select executable through explicit settings; validate path, no shell interpolation. Check native status using installed help/docs. Native sign-in happens in terminal/provider browser flow, never inside a counterfeit form. No reading auth files. Report installed/not installed, native session ready/unknown, permission blocked, rate limit, offline, unsupported.
2. Connect existing local MCP using checkout instructions (stdio source setup or documented local HTTP where appropriate). Verify exact tool schema with discovery and list a real template and project. Ensure Studio and MCP share same absolute data directory and actual local instance. Preserve existing host configuration; add project-specific config only with user approval, no duplicate servers. Restrict MCP scope to intended workspace; if upstream tools are broad, wrap or disable unsafe mutation capabilities and document limitations.
3. Native terminal test for both: create 5 s typography animation from actual skills, preview and export. Inspect artifacts. Run without explicit API keys or paid media generation; prove native auth mode via supported status without logging sensitive values.
4. Codex embedded: prefer official local app-server protocol. Pin installed version/schema; initialize/initialized handshake, create/resume thread scoped to project, start a turn, normalize notifications, surface approval requests, interrupt and inspect terminal status. Protocol specifics from installed schema/docs, not guessed. Respect sandbox and approval policy. Use native authentication only if supported for this integration. If official third-party plan-sharing is required, verify eligibility and follow its docs; do not reuse tokens manually. A simple official `codex exec` job adapter is fallback only when supported, with actual JSON event schema and permissions verified.
5. Claude embedded: use unmodified official CLI in an explicitly user-controlled local environment only if documented/allowed for the integration. Verify version, native login, supported noninteractive/event and approval mechanisms; never assume `-p` mode can surface approvals. If permissions cannot be safely surfaced or terms unclear, use external native terminal/MCP handoff instead. Do not wrap subscription credentials as SDK/API auth. Keep external provider's native methods intact.
6. External fallback: show Copy brief/Open project and exact native connection instructions. User explicitly runs agent in terminal and authorizes actions; MCP updates shared project. Observe valid upstream revisions and refresh. Label as external mode, no fake streaming or cancellation. Support both providers in UI even if only one has verified embedded execution; advertise actual capability matrix.

## Proposed adapter interface (not upstream API)
```ts
type Provider = 'codex' | 'claude';
type Mode = 'embedded' | 'external';
interface AgentAdapter {
  probe(): Promise<{installed:boolean; version?:string; ready:boolean; mode:Mode; reason?:string}>;
  start(input: AgentRunInput, sink: EventSink): Promise<RunHandle>;
  cancel(runId: string): Promise<void>;
  respondToApproval(id: string, decision: 'allow-once'|'deny'): Promise<void>;
}
```
`AgentRunInput` contains project ID, base revision, operation, trusted instruction, asset manifest, allowed project workspace, selected skill refs, approved brief version and the Geniffy briefing when memory is on. Not arbitrary executable or flags from browser. Provider session IDs private local metadata, not bearer tokens. In external mode start returns handoff instructions, not an active process; cancel and approve unsupported.

## Runtime lifecycle
One user-initiated turn per project. Stream sanitized message/activity/tool/result events; distinguish waiting for approval from generation. No exposing raw credentials or hidden reasoning. Timeouts bounded and configurable; default 15 min per run, user can extend intentionally; cancel provider via documented protocol, then terminate owned process tree after grace; never kill unrelated processes. Run as ordinary user with project-scoped sandbox, deny elevated privileges and unsafe commands. Approvals bind tool, arguments, run and expiry; deny by default when client absent. Track actual terminal state plus composition validation; successful model response alone not success. Rate limits: show provider message, no automatic agent/account rotation to bypass quotas. No silent API billing.

## Agent switching
Persist the approved brief and project decisions in the project store, and learned preferences in Geniffy (see 06); provider threads are optional accelerators, not shared memory. On provider switch create/resume provider-native session only if associated with same project. Rebuild brief from latest revision, relevant assets and decisions; previous messages summarized with references, no fabricated facts. Never replay secrets or provider private context. Confirm data sent to new provider if needed. M2 acceptance includes real runs; M6 tests switching and recovery.

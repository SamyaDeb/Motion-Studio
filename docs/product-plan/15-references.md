# 15 — Sources and verification notes

Public documentation checked 16 December 2026. Local clone not supplied or executed. Upstream main and provider docs may change; pin actual versions and verify exact methods, names and flags from checkout and installed native agents. Do not copy external source code beyond applicable licenses. The files in this bundle specify target behavior and proposed contracts, not audited source paths or verified implementation results.

## Upstream
- https://github.com/nexu-io/openmotion — main repository, local source startup, motion use cases, skill descriptions, shared local project catalog, Apache-2.0 claim.
- https://github.com/nexu-io/openmotion/blob/main/AGENTS.md — current repository instructions and MCP entrypoints.
- https://github.com/nexu-io/openmotion/blob/main/docs/README.md — documentation index.
- https://github.com/nexu-io/openmotion/blob/main/docs/agent-adapters.md — native host integration and agent-to-Studio workflows.
- https://github.com/nexu-io/openmotion/blob/main/docs/npm-installation.md — local setup and diagnostics; archived workflow caveats.
- https://github.com/nexu-io/openmotion/blob/main/docs/templates/legacy-npm-install.md — archived local installation guidance, verify against actual source.
- https://github.com/nexu-io/openmotion/blob/main/docs/mcp-phase1-tools.md — tool discovery and library skill references; inspect actual local schema rather than assuming cloud parity.
- https://github.com/nexu-io/openmotion/blob/main/docs/product/architecture.md — cloud architecture and feature gates; not V1 deployment target.
- https://github.com/nexu-io/openmotion/tree/main/library — motion skills and creative catalog.
- https://github.com/nexu-io/openmotion/blob/main/docs/motion-design-examples.md — motion examples; verify paths and licenses at pinned checkout.
- https://www.apache.org/licenses/LICENSE-2.0 — Apache-2.0 conditions; inspect actual LICENSE/NOTICE in clone and each dependency.

## Native agents and provider restrictions
- https://developers.openai.com/blog/codex-as-a-platform — Codex app-server, CLI and SDK integration choices.
- https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server — official plan-sharing app-server integration; eligibility/preview conditions apply; no manual token extraction.
- https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations — current plan-sharing limitations; not equivalent to native local CLI behavior.
- https://code.claude.com/docs/en/legal-and-compliance — unmodified native binary, end-user authentication, commercial terms, prohibited credential intermediation and third-party Claude login.
- https://code.claude.com/docs/en/how-claude-code-works — local execution and permission scope.
- https://code.claude.com/docs/en/settings — settings and permission behavior.

## Geniffy memory
Public pages and the `geniffy@0.8.0` package README read on 16 December 2026. SDK tested with a key the same day; results in 06.
- https://docs.geniffy.com/recall/briefing — `briefing()` contents, project, cue and cost.
- https://docs.geniffy.com/sdks/typescript — official TypeScript SDK (MIT, Node 18+).
- https://docs.geniffy.com/keys-and-spaces — server-side keys and per-user spaces.
- https://docs.geniffy.com/plans-and-usage — plan limits; the free plan lists 500K learned tokens a month and unlimited briefings.
- https://docs.geniffy.com/overview/security — storage location, model providers and deletion.

## Remaining verification
Actual checkout SHA and local runtime availability; native plan auth and embedding eligibility per agent; agent protocol schemas and image input handling; exact MCP tools and project format; asset licenses; security boundaries for generated code; renderer formats; hackathon rules. No current tests performed. Design tokens, provisional schedule, API adapter names, storage sidecar and scope cutoffs are author-proposed decisions. Product name not supplied.

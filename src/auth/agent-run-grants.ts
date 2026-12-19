import { randomBytes } from 'node:crypto';
import type { AuthContext } from '../contracts/auth.ts';
import { CloudError } from '../contracts/errors.ts';
import { sha256Hex } from './store.ts';

export const AGENT_RUN_TOKEN_PREFIX = 'om_run_';

interface Grant {
  readonly tokenHash: string;
  readonly auth: AuthContext;
  expiresAt: number;
  /** Set while the person is being asked. That time is theirs, so it does not use up the token. */
  heldSince: number | null;
  revoked: boolean;
  /** The version each allowed save has to continue from. */
  readonly approvedSaves: string[];
  /** One entry per allowed action: the digest of that exact call. */
  readonly approvedActions: string[];
  inFlight: number;
  readonly opened: Set<string>;
  idle: (() => void)[];
}

/**
 * Short-lived `/mcp` credentials for one agent run. Personal access tokens are scoped to a whole
 * workspace and last at least a day, so they cannot express "this project, until this run ends".
 * Grants live only in memory: a restart invalidates all of them.
 */
export class AgentRunGrants {
  private readonly byHash = new Map<string, Grant>();
  private readonly byRun = new Map<string, Grant>();

  /** `full`: every OpenMotion tool, the ones outside the run's own set each allowed by the person (`allowAction`). */
  issue(input: { runId: string; projectId: string; owner: AuthContext; ttlMs: number; full?: boolean }): string {
    if (this.byRun.has(input.runId)) throw new Error('This run already has a grant');
    const token = AGENT_RUN_TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const { workspaceId, userId, authMode, appUserId } = input.owner;
    const grant: Grant = {
      tokenHash: sha256Hex(token),
      auth: {
        workspaceId, userId, authMode, appUserId,
        role: 'editor',
        scopes: ['mcp:tools', 'projects:read', 'projects:write', 'assets:write', 'exports:write', ...input.full ? ['assets:read', 'media:generate'] as const : []],
        authMethod: 'agent_run',
        tokenId: input.runId,
        displayName: 'Codex',
        entry: 'mcp',
        agentRun: { runId: input.runId, projectId: input.projectId, ...(input.full && { full: true }) },
      },
      expiresAt: Date.now() + input.ttlMs,
      heldSince: null, revoked: false, approvedSaves: [], approvedActions: [], inFlight: 0, idle: [], opened: new Set(),
    };
    this.byHash.set(grant.tokenHash, grant);
    this.byRun.set(input.runId, grant);
    return token;
  }

  private live(grant: Grant | undefined): grant is Grant {
    return Boolean(grant && !grant.revoked && (grant.heldSince ?? Date.now()) < grant.expiresAt);
  }

  /** Stops the token's clock until the returned function is called. A revoked or expired token stays that way. */
  hold(runId: string): () => void {
    const grant = this.byRun.get(runId);
    if (!this.live(grant) || grant.heldSince !== null) return () => {};
    const since = Date.now();
    grant.heldSince = since;
    return () => {
      if (grant.heldSince === null) return;
      grant.heldSince = null;
      grant.expiresAt += Date.now() - since;
    };
  }

  verify(token: string): AuthContext | null {
    const grant = this.byHash.get(sha256Hex(token));
    return this.live(grant) ? grant.auth : null;
  }

  /** Records that the user allowed exactly one save, on top of this version and no other. */
  allowSave(runId: string, versionId: string): void {
    const grant = this.byRun.get(runId);
    if (this.live(grant)) grant.approvedSaves.push(versionId);
  }

  /** Records that the user allowed exactly one call, named by `agentRunActionDigest`. */
  allowAction(runId: string, digest: string): void {
    const grant = this.byRun.get(runId);
    if (this.live(grant)) grant.approvedActions.push(digest);
  }

  /** Remembers a guide the run opened, for the record of what it really read. */
  noteOpened(runId: string, uri: string): void { this.byRun.get(runId)?.opened.add(uri); }
  opened(runId: string): string[] { return [...this.byRun.get(runId)?.opened ?? []]; }

  /** Holds the grant open for one tool call, so `revoke` can wait for a write already in progress. */
  enter(runId: string, call: { save: boolean; onVersion?: unknown; action?: string }): () => void {
    const grant = this.byRun.get(runId);
    if (!this.live(grant)) {
      throw new CloudError('UNAUTHORIZED', 'This run has ended.', { status: 401, applied: false });
    }
    if (call.save) {
      const versionId = grant.approvedSaves.shift();
      if (versionId === undefined) {
        throw new CloudError('FORBIDDEN', 'The user has not allowed this save.', { status: 403, applied: false });
      }
      if (call.onVersion !== versionId) {
        // It looked again after the person saved. Building on that would quietly mix or replace their work.
        throw new CloudError('VERSION_CONFLICT', 'The film was saved by someone else, so this save is refused. Stop here.', { status: 409, applied: false });
      }
    }
    if (call.action !== undefined) {
      // An answer allows only the next action call, and only if it is the call the person saw.
      if (!grant.approvedActions.splice(0).includes(call.action)) {
        throw new CloudError('FORBIDDEN', 'The user has not allowed this.', { status: 403, applied: false });
      }
    }
    grant.inFlight += 1;
    return () => {
      grant.inFlight -= 1;
      if (grant.inFlight === 0) for (const resolve of grant.idle.splice(0)) resolve();
    };
  }

  /** After this resolves, the run can no longer read or change anything. */
  async revoke(runId: string): Promise<void> {
    const grant = this.byRun.get(runId);
    if (!grant) return;
    grant.revoked = true;
    this.byHash.delete(grant.tokenHash);
    if (grant.inFlight > 0) await new Promise<void>(resolve => { grant.idle.push(resolve); });
    this.byRun.delete(runId);
  }
}

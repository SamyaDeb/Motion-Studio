// Development probe for the installed Codex app-server stdio protocol (M2 spike).
// The protocol client is shared with the product bridge in src/services/agent-runs. This command line has
// no browser API. See docs/product-plan/m2-native-agents.md.
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { AppServerClient, CodexClientError as ProbeError, normalizeEvent } from '../src/services/agent-runs/codex-client.ts';

export { AppServerClient, ProbeError, normalizeEvent };

/** Ask a person: the terminal when interactive, otherwise a request/decision file pair. */
function reviewer(decisionFile) {
  return async request => {
    const { signal, ...shown } = request;
    if (process.stdin.isTTY) {
      const prompt = createInterface({ input: process.stdin, output: process.stderr });
      try { return /^y(es)?$/i.test(await prompt.question(`Allow once?\n${JSON.stringify(shown, null, 2)}\n[y/N] `, { signal })) ? 'accept' : 'decline'; }
      finally { prompt.close(); }
    }
    if (!decisionFile) return 'decline';
    await rm(decisionFile, { force: true });
    await writeFile(`${decisionFile}.request.json`, JSON.stringify(shown, null, 2));
    while (!signal.aborted) {
      const answer = await readFile(decisionFile, 'utf8').catch(() => '');
      if (answer.trim()) return answer.trim();
      await sleep(250);
    }
    return 'decline';
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    codex: { type: 'string', default: 'codex' }, cwd: { type: 'string' }, mode: { type: 'string' }, prompt: { type: 'string' },
    'decision-file': { type: 'string' }, 'interrupt-on-tool': { type: 'string' }, effort: { type: 'string', default: 'low' },
    'timeout-ms': { type: 'string', default: '300000' }, 'approval-timeout-ms': { type: 'string', default: '120000' },
    config: { type: 'string', multiple: true, default: [] },
  } });
  if (!values.cwd || !path.isAbsolute(values.cwd)) throw new ProbeError('USAGE', '--cwd must be an absolute scratch directory');
  if (!['handshake', 'approval', 'interrupt'].includes(values.mode)) throw new ProbeError('USAGE', '--mode must be handshake, approval or interrupt');
  if (values.mode !== 'handshake' && !values.prompt) throw new ProbeError('USAGE', '--prompt is required to run a turn');
  const log = value => console.log(JSON.stringify(value));
  const env = { ...process.env };
  delete env.OPENAI_API_KEY; delete env.CODEX_API_KEY;
  const client = new AppServerClient({ command: values.codex, cwd: values.cwd, env,
    args: ['app-server', '--listen', 'stdio://', ...values.config.flatMap(item => ['-c', item])],
    approvalTimeoutMs: Number(values['approval-timeout-ms']), onApproval: reviewer(values['decision-file']), onEvent: log });
  const stop = () => { void client.close(); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    await client.initialize();
    log({ type: 'probe', step: 'initialized' });
    const { account } = await client.request('account/read', { refreshToken: false });
    log({ type: 'probe', step: 'auth', mode: account?.type ?? 'none' });
    if (account?.type !== 'chatgpt') throw new ProbeError('NATIVE_AUTH_REQUIRED', 'Sign in with the native Codex flow first');
    const started = await client.request('thread/start', { cwd: values.cwd, sandbox: 'read-only', ephemeral: true,
      // Eligible sessions otherwise default to automatic review, which is not a user decision.
      approvalPolicy: 'untrusted', approvalsReviewer: 'user' });
    log({ type: 'probe', step: 'thread', approvalPolicy: started.approvalPolicy, approvalsReviewer: started.approvalsReviewer,
      sandbox: started.sandbox.type, cwdMatches: path.resolve(started.cwd) === path.resolve(values.cwd) });
    if (started.approvalsReviewer !== 'user') throw new ProbeError('APPROVAL_NOT_USER_CONTROLLED');
    if (values.mode === 'handshake') return;
    const tool = values['interrupt-on-tool'];
    const result = await client.runTurn({ threadId: started.thread.id, text: values.prompt, effort: values.effort,
      timeoutMs: Number(values['timeout-ms']),
      interruptWhen: values.mode === 'interrupt' ? (method, params) => (tool
        ? method === 'item/completed' && params.item?.tool === tool : method === 'item/agentMessage/delta') : undefined });
    log({ type: 'probe', step: 'terminal', status: result.status, interruptRequested: result.interruptRequested ?? false, error: result.error ?? null });
    if (result.status !== (values.mode === 'interrupt' ? 'interrupted' : 'completed')) process.exitCode = 1;
  } finally {
    await client.close();
    log({ type: 'probe', step: 'closed', pid: client.pid });
  }
}

if (import.meta.main) main().catch(error => { console.error(error instanceof ProbeError ? `${error.code}: ${error.message}` : 'PROBE_FAILED'); process.exitCode = 1; });

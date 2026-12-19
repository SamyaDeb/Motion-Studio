/**
 * A scripted stand-in for `codex app-server`, started by the real app through CODEX_BIN. It speaks the recorded
 * protocol and uses the real /mcp address with the token it is given, but no model is involved. What it does in the
 * next run comes from plan.json. It proves our side only, never that the real Codex makes a good film.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { makeFilm } from './scripted-film.mjs';

export function scriptedCodex(folder) {
  if (process.argv.includes('--version')) { console.log('codex-cli 9.9.9-scripted'); return; }
  const plan = JSON.parse(readFileSync(path.join(folder, 'plan.json'), 'utf8'));
  const record = { plan, pid: process.pid, inputs: [], tools: [], saves: 0, refused: 0 };
  mkdirSync(path.join(folder, 'runs'), { recursive: true });
  const note = () => { if (record.inputs.length) writeFileSync(path.join(folder, 'runs', `${record.started}.json`), JSON.stringify(record, null, 1)); };
  const send = message => process.stdout.write(JSON.stringify(message) + '\n');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const ids = { threadId: 'thread', turnId: 'turn' };
  const item = (phase, value) => send({ method: `item/${phase}`, params: { ...ids, item: value } });
  const finish = (status, error) => send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status, error } } });
  const answers = new Map();
  let server, session, sequence = 0, question = 100;

  async function mcp(method, params) {
    const response = await fetch(server.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${process.env[server.bearer_token_env_var]}`, ...(session && { 'Mcp-Session-Id': session }) },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params }),
    });
    session = response.headers.get('mcp-session-id') || session;
    const body = JSON.parse(await response.text());
    if (body.error) throw new Error(body.error.message);
    return body.result;
  }
  async function tool(name, args) {
    const result = await mcp('tools/call', { name, arguments: args });
    record.tools.push({ name, error: result.isError ? result.content?.[0]?.text?.slice(0, 600) : undefined });
    note();
    if (result.isError) throw new Error(result.content?.[0]?.text);
    return result.structuredContent;
  }
  const ask = args => new Promise(resolve => {
    const id = ++question;
    answers.set(id, resolve);
    send({ id, method: 'mcpServer/elicitation/request', params: { ...ids, serverName: 'motion_studio', mode: 'form', message: 'Allow?', requestedSchema: { type: 'object', properties: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'openmotion_edit_project', tool_params: args } } });
  });
  async function save(change, summary, requestId) {
    item('started', { type: 'mcpToolCall', id: 'read', tool: 'openmotion_get_project', status: 'inProgress' });
    const project = await tool('openmotion_get_project', {});
    const listed = (project.project?.files ?? project.files ?? []).map(file => file.path).filter(name => name.endsWith('.html') && name !== 'index.html');
    const files = {};
    for (const name of ['index.html', ...change.everywhere ? listed : []]) files[name] = (await tool('openmotion_get_project', { file: { path: name, mode: 'read' } })).file.content;
    const changed = Object.entries(change(files)).filter(([name, content]) => content !== files[name]).map(([name, content]) => ({ path: name, content }));
    const args = { projectId: project.projectId, requestId, expectedRevision: project.revision, expectedVersionId: project.currentVersionId, summary, files: changed };
    item('started', { type: 'mcpToolCall', id: requestId, tool: 'openmotion_edit_project', status: 'inProgress' });
    if ((await ask(args))?.action !== 'accept') {
      record.refused++; note();
      item('completed', { type: 'mcpToolCall', id: requestId, tool: 'openmotion_edit_project', status: 'failed' });
      return false;
    }
    await tool('openmotion_edit_project', args);
    record.saves++; note();
    return true;
  }
  /** Applies the plan's replacements. A text that is not there is a mistake in the test, so it fails the run. */
  const replace = list => Object.assign(files => {
    for (const [from] of list) if (!Object.values(files).some(text => text.includes(from))) throw new Error(`not in the film: ${from}`);
    return Object.fromEntries(Object.entries(files).map(([name, text]) => [name, list.reduce((now, [from, to]) => now.replaceAll(from, to), text)]));
  }, { everywhere: true });

  async function work(input) {
    if (plan.then === 'limit') return finish('failed', { codexErrorInfo: 'usageLimitExceeded' });
    await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'scripted', version: '1' } });
    item('started', { type: 'reasoning', id: 'think' });
    await pause(plan.thinkMs ?? 1500);
    if (plan.then === 'wait') return;
    const text = input.filter(part => part.type === 'text').map(part => part.text).join('\n\n');
    const saved = await save(plan.replace ? replace(plan.replace) : () => ({ 'index.html': makeFilm({ ...plan.film, request: text }) }), plan.summary ?? 'A short film made by the scripted agent', 'save-1');
    if (plan.then === 'crash') process.exit(9);
    item('completed', { type: 'agentMessage', id: 'said', text: saved ? 'I made the film you asked for. (Scripted agent)' : 'You did not allow the save, so I stopped. (Scripted agent)' });
    finish('completed');
  }
  async function review() {
    if (plan.repair) await save(replace(plan.repair), plan.repairSummary ?? 'Fixes: the second line was too small to read at 4 s', 'save-2');
    item('completed', { type: 'agentMessage', id: 'reviewed', text: 'I looked at the frames and found no clear fault. (Scripted agent)' });
    finish('completed');
  }
  const failed = error => { record.error = String(error.stack ?? error); note(); finish('failed'); };

  createInterface({ input: process.stdin }).on('line', line => {
    const message = JSON.parse(line), reply = result => send({ id: message.id, result });
    if (!message.method) { answers.get(message.id)?.(message.result); answers.delete(message.id); return; }
    switch (message.method) {
      case 'initialize': return reply({});
      case 'account/read': return reply({ account: plan.signedIn === false ? null : { type: 'chatgpt', email: 'scripted@example.test', planType: 'plus' } });
      case 'config/read': return reply({ config: { mcp_servers: {} } });
      case 'thread/start':
        server = message.params.config.mcp_servers.motion_studio;
        record.instructions = message.params.developerInstructions;
        return reply({ thread: { id: 'thread' }, cwd: message.params.cwd, approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: { type: 'readOnly', networkAccess: false } });
      case 'mcpServerStatus/list': return reply({ data: [{ name: 'motion_studio', tools: { openmotion_get_project: {}, openmotion_edit_project: {} } }] });
      case 'turn/interrupt': reply({}); return finish('interrupted');
      case 'turn/start':
        record.started ??= Date.now();
        // Pictures are counted, not kept.
        record.inputs.push({ text: message.params.input.filter(part => part.type === 'text').map(part => part.text), images: message.params.input.filter(part => part.type === 'image').length });
        note();
        reply({ turn: { id: 'turn', status: 'inProgress' } });
        void (record.inputs.length > 1 ? review() : work(message.params.input)).catch(failed);
    }
  });
}

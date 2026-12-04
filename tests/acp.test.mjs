import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';

const temporary = await mkdtemp(join(tmpdir(), 'glitter-acp-'));
const outfile = join(temporary, 'acp.mjs');
await build({ entryPoints: [resolve('packages/glitter-harness/src/acp/server.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const { AcpServer } = await import(pathToFileURL(outfile).href);

function stubHost() {
  const calls = [];
  return {
    calls,
    async startSession(options) { calls.push(['startSession', options]); return { sessionId: 's1' }; },
    async sendTurn(options) { calls.push(['sendTurn', options]); return { turnId: 't1', disposition: 'started' }; },
    async cancelTurn(options) { calls.push(['cancelTurn', options]); return { status: 'stopping' }; },
    async decideApproval(options) { calls.push(['decideApproval', options]); return {}; },
    async closeSession(options) { calls.push(['closeSession', options]); return {}; },
    async stop() { calls.push(['stop']); },
  };
}

function peer(host, options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  let buffer = '';
  output.on('data', (chunk) => {
    buffer += chunk.toString();
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  const send = (message) => { input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
  const server = new AcpServer({ host, input, output, ...options });
  const run = server.run();
  const waitFor = async (predicate) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const found = lines.find(predicate);
      if (found) return found;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error(`Timed out waiting for a line; got ${JSON.stringify(lines)}`);
  };
  return { server, run, send, lines, waitFor, input };
}

const approval = (overrides = {}) => ({
  approvalId: 'a1', sessionId: 's1', turnId: 't1', toolName: 'bash',
  rawArgs: '{"command":"ls"}',
  availableChoices: [
    { choiceId: 'allow-once', label: 'Allow once', decision: 'approved', scope: 'once' },
    { choiceId: 'scope-1', label: 'Allow this command in thread', decision: 'approved', scope: 'session' },
    { choiceId: 'deny', label: 'Deny', decision: 'denied', scope: 'once' },
  ],
  ...overrides,
});

const selected = (optionId) => ({ outcome: { outcome: 'selected', optionId } });

test('D4.7: initialize negotiates ACP v1 without advertising unimplemented session listing', async () => {
  const { send, waitFor, input } = peer(stubHost());
  send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientInfo: { name: 'scripted' } } });
  const reply = await waitFor((line) => line.id === 1);
  send({ id: 2, method: 'session/list', params: {} });
  const listing = await waitFor((line) => line.id === 2);
  input.end();
  assert.equal(reply.result.protocolVersion, 1);
  assert.equal(reply.result.agentCapabilities.loadSession, false);
  assert.deepEqual(reply.result.agentCapabilities.sessionCapabilities, { close: {} });
  assert.equal(listing.error.code, -32601);
});

test('D4.7: session/new opens a real harness session and refuses an unsafe cwd', async () => {
  const host = stubHost();
  const { send, waitFor, input } = peer(host, { validateWorkspace: (cwd) => cwd === '/' ? 'Refusing the filesystem root.' : null });
  send({ id: 2, method: 'session/new', params: { cwd: '/' } });
  const refused = await waitFor((line) => line.id === 2);
  assert.match(refused.error.message, /filesystem root/);
  assert.equal(host.calls.length, 0, 'an unsafe cwd never reaches the host');
  send({ id: 3, method: 'session/new', params: { cwd: '/repo' } });
  const opened = await waitFor((line) => line.id === 3);
  assert.equal(opened.result.sessionId, 's1');
  assert.equal(host.calls[0][1].workspaceRoot, '/repo');
  input.end();
});

test('D3.7.1: session/new resolves the canonical settings root for the editor cwd', async () => {
  const host = stubHost();
  const { send, waitFor, input } = peer(host, { permissionRootFor: (cwd) => cwd === '/worktree' ? '/source' : cwd });
  send({ id: 9, method: 'session/new', params: { cwd: '/worktree' } });
  const opened = await waitFor((line) => line.id === 9);
  input.end();
  assert.equal(opened.result.sessionId, 's1');
  assert.equal(host.calls[0][0], 'startSession');
  assert.equal(host.calls[0][1].permissionWorkspaceRoot, '/source', 'an app-managed worktree uses its source root');
});

test('D4.7: a prompt streams message and thought deltas without replaying completed text', async () => {
  const host = stubHost();
  const { server, send, waitFor, lines, input } = peer(host);
  send({ id: 4, method: 'session/new', params: { cwd: '/repo' } });
  await waitFor((line) => line.id === 4);
  send({ id: 5, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'do the thing' }] } });
  assert.equal(host.calls.at(-1)[1].text, 'do the thing');
  const item = (itemId, kind, status, text) => server.onHostEvent('item', { sessionId: 's1', item: { itemId, kind, status, text } });
  const delta = (itemId, delta, sessionId = 's1') => server.onHostEvent('delta', { sessionId, itemId, field: 'text', delta });
  item('think', 'reasoning', 'inProgress', 'Reviewing');
  delta('think', ' the request');
  item('think', 'reasoning', 'completed', 'Reviewing the request');
  delta('think', ' stale');
  item('reply', 'agentMessage', 'inProgress', 'Working');
  delta('reply', ' from elsewhere', 'another-session');
  delta('reply', ' now');
  item('reply', 'agentMessage', 'completed', 'Working now');
  server.onHostEvent('turnCompleted', { sessionId: 's1', turnId: 't1', outcome: { kind: 'completed' } });
  const reply = await waitFor((line) => line.id === 5);
  assert.deepEqual(reply.result, { stopReason: 'end_turn' });
  input.end();
  assert.deepEqual(lines.filter((line) => line.method === 'session/update').map(({ params: { update } }) => [update.sessionUpdate, update.content.text]), [
    ['agent_thought_chunk', 'Reviewing'],
    ['agent_thought_chunk', ' the request'],
    ['agent_message_chunk', 'Working'],
    ['agent_message_chunk', ' now'],
  ]);
});

test('D4.7: permission requests map ACP option kinds back to harness choice ids', async () => {
  const host = stubHost();
  const { server, send, waitFor, input } = peer(host);
  send({ id: 60, method: 'session/new', params: { cwd: '/repo' } });
  await waitFor((line) => line.id === 60);
  send({ id: 6, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'go' }] } });
  server.onHostEvent('approval', approval({ itemId: 'tool-item-1' }));
  const request = await waitFor((line) => line.method === 'session/request_permission');
  assert.equal(request.params.toolCall.toolCallId, 'tool-item-1');
  assert.deepEqual(request.params.options.map((option) => option.kind), ['allow_once', 'allow_always', 'reject_once']);
  send({ id: request.id, result: selected('scope-1') });
  for (let attempt = 0; attempt < 200 && !host.calls.some((call) => call[0] === 'decideApproval'); attempt++) await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(host.calls.at(-1), ['decideApproval', { approvalId: 'a1', choiceId: 'scope-1' }]);
  server.onHostEvent('turnCompleted', { sessionId: 's1', turnId: 't1', outcome: { kind: 'completed' } });
  await waitFor((line) => line.id === 6);
  input.end();
});

test('D4.7: a rejected permission maps to deny, and a retracted answer is ignored', async () => {
  const host = stubHost();
  const { server, send, waitFor, input } = peer(host);
  send({ id: 70, method: 'session/new', params: { cwd: '/repo' } });
  await waitFor((line) => line.id === 70);
  send({ id: 7, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'go' }] } });
  server.onHostEvent('approval', approval({ approvalId: 'a2' }));
  const request = await waitFor((line) => line.method === 'session/request_permission');
  send({ id: request.id, result: selected('allow-once') });
  server.onHostEvent('approvalResolved', { approvalId: 'a2' });
  send({ id: request.id, result: selected('allow-once') });
  server.onHostEvent('turnCompleted', { sessionId: 's1', turnId: 't1', outcome: { kind: 'completed' } });
  await waitFor((line) => line.id === 7);
  send({ id: 8, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'again' }] } });
  server.onHostEvent('approval', approval({ approvalId: 'a3' }));
  const second = await waitFor((line) => line.method === 'session/request_permission' && line.params.toolCall.toolCallId === 'a3');
  send({ id: second.id, result: selected('deny') });
  for (let attempt = 0; attempt < 200 && host.calls.filter((call) => call[0] === 'decideApproval').length < 1; attempt++) await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(host.calls.filter((call) => call[0] === 'decideApproval'), [
    ['decideApproval', { approvalId: 'a3', choiceId: 'deny' }],
  ], 'neither the queued nor the late answer can decide a retracted permission');
  input.end();
});

test('D4.7: invalid permission replies settle as deny, even if they name an offered allow choice', async () => {
  const host = stubHost();
  const { server, send, waitFor, input } = peer(host);
  send({ id: 80, method: 'session/new', params: { cwd: '/repo' } });
  await waitFor((line) => line.id === 80);
  const replies = [
    { result: selected('unoffered') },
    { result: { outcome: { optionId: 'allow-once' } } },
    { result: { outcome: { outcome: 'cancelled', optionId: 'allow-once' } } },
    { error: { code: -32603, message: 'No decision' } },
    { jsonrpc: '1.0', result: selected('allow-once') },
  ];
  for (const [index, reply] of replies.entries()) {
    const approvalId = `invalid-${index}`;
    server.onHostEvent('approval', approval({ approvalId }));
    const request = await waitFor((line) => line.method === 'session/request_permission' && line.params.toolCall.toolCallId === approvalId);
    send({ id: request.id, ...reply });
  }
  await new Promise((done) => setImmediate(done));
  input.end();
  assert.deepEqual(host.calls.filter(([kind]) => kind === 'decideApproval'), replies.map((_, index) => [
    'decideApproval', { approvalId: `invalid-${index}`, choiceId: 'deny' },
  ]));
});

test('D4.7: a host rejection of an expired permission does not escape the ACP adapter', async () => {
  const host = stubHost();
  host.decideApproval = (decision) => {
    host.calls.push(['decideApproval', decision]);
    throw new Error('This approval expired.');
  };
  const { server, send, waitFor, input } = peer(host);
  send({ id: 81, method: 'session/new', params: { cwd: '/repo' } });
  await waitFor((line) => line.id === 81);
  server.onHostEvent('approval', approval());
  const request = await waitFor((line) => line.method === 'session/request_permission');
  send({ id: request.id, result: selected('allow-once') });
  await new Promise((done) => setImmediate(done));
  send({ id: 82, method: 'initialize', params: { protocolVersion: 1 } });
  const reply = await waitFor((line) => line.id === 82);
  input.end();
  assert.equal(reply.result.protocolVersion, 1);
  assert.deepEqual(host.calls.at(-1), ['decideApproval', { approvalId: 'a1', choiceId: 'allow-once' }]);
});

test('D4.7: cancel stops the turn and resolves the prompt as cancelled', async () => {
  const host = stubHost();
  const { send, waitFor, input } = peer(host);
  send({ id: 90, method: 'session/new', params: { cwd: '/repo' } });
  await waitFor((line) => line.id === 90);
  send({ id: 9, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'go' }] } });
  send({ method: 'session/cancel', params: { sessionId: 's1' } });
  const reply = await waitFor((line) => line.id === 9);
  assert.deepEqual(reply.result, { stopReason: 'cancelled' });
  assert.deepEqual(host.calls.at(-1), ['cancelTurn', { sessionId: 's1' }]);
  input.end();
});

test('D4.7: unknown methods get a JSON-RPC error without killing the server', async () => {
  const { send, waitFor, input } = peer(stubHost());
  send({ id: 10, method: 'session/teleport', params: {} });
  const error = await waitFor((line) => line.id === 10);
  assert.equal(error.error.code, -32601);
  send({ id: 11, method: 'initialize', params: { protocolVersion: 1 } });
  const ok = await waitFor((line) => line.id === 11);
  assert.equal(ok.result.protocolVersion, 1);
  input.end();
});

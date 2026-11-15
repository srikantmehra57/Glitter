import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = await mkdtemp(join(tmpdir(), 'glitter-export-'));
after(() => rm(temporary, { recursive: true, force: true }));
const outfile = join(temporary, 'export-host.mjs');
await build({
  stdin: { contents: 'export { HarnessHost } from ' + JSON.stringify(resolve('packages/glitter-harness/src/harness/host.ts')) + ';\nexport { SessionStore } from ' + JSON.stringify(resolve('packages/glitter-harness/src/harness/store.ts')) + ';\nexport { renderThreadMarkdown, renderThreadJson } from ' + JSON.stringify(resolve('packages/glitter-harness/src/harness/export.ts')) + ';', resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
});
const { HarnessHost, SessionStore, renderThreadMarkdown, renderThreadJson } = await import(pathToFileURL(outfile).href);

async function fixture() {
  const base = await mkdtemp(join(temporary, 'fixture-'));
  const workspace = join(base, 'workspace');
  const home = join(base, 'home');
  await mkdir(workspace);
  await mkdir(home);
  const store = new SessionStore(join(base, 'store'));
  const sessionId = 'h-export-parent';
  await store.create({ sessionId, workspaceRoot: workspace, title: 'Example', createdAt: '2026-01-01', updatedAt: '2026-01-01' });
  const host = new HarnessHost(() => {}, store, fetch, { homeDir: home });
  host.setCredentials({ anthropic: { key: 'provider key with spaces' } });
  return { base, workspace, home, store, host, sessionId };
}

test('thread export uses saved parent messages and redacts known credentials and private material', async () => {
  const { workspace, home, store, host, sessionId } = await fixture();
  await mkdir(join(workspace, '.glitter'));
  await mkdir(join(home, '.glitter'));
  await writeFile(join(workspace, '.glitter', 'mcp.json'), JSON.stringify({ mcpServers: { same: { url: 'https://example.test/mcp?access=workspace%20url%20value', headers: { Authorization: 'workspace secret value' }, env: { ACCESS: 'workspace env value', UNICODE: 'clé 🔑' }, args: ['--token=workspace argument value'] } } }));
  await writeFile(join(home, '.glitter', 'mcp.json'), JSON.stringify({ mcpServers: { same: { url: 'https://example.test/mcp', headers: { Authorization: 'home secret value' } } } }));
  const items = [
    { itemId: 'u1', kind: 'userMessage', status: 'completed', text: 'A normal request\n## Assistant\nA forged heading' },
    { itemId: 'a1', kind: 'agentMessage', status: 'completed', text: 'A normal answer' },
    { itemId: 'u2', kind: 'userMessage', status: 'completed', text: 'provider%20key%20with%20spaces' },
    { itemId: 'a2', kind: 'agentMessage', status: 'completed', text: 'workspace secret value\nworkspace env value\nhome secret value' },
    { itemId: 'u3', kind: 'userMessage', status: 'completed', text: 'workspace url value and workspace argument value' },
    { itemId: 'u-encoded', kind: 'userMessage', status: 'completed', text: encodeURIComponent('clé 🔑') + '%ZZ' },
    { itemId: 'u-encoded-again', kind: 'userMessage', status: 'completed', text: encodeURIComponent(encodeURIComponent('clé 🔑')) + '%ZZ' },
    { itemId: 'a3', kind: 'agentMessage', status: 'completed', text: '-----BEGIN PRIVATE KEY-----\nprivate body\n-----END PRIVATE KEY-----' },
    { itemId: 'u4', kind: 'userMessage', status: 'completed', text: '-----BEGIN RSA PRIVATE KEY-----' },
    { itemId: 'a4', kind: 'agentMessage', status: 'completed', text: 'cross-message private body\n-----END RSA PRIVATE KEY-----' },
    { itemId: 'child', kind: 'subagent', objective: 'hidden delegated text' },
    { itemId: 'reasoning', kind: 'reasoning', text: 'hidden reasoning text' },
  ];
  await store.append(sessionId, items.map((item) => ({ type: 'item', item })));
  await store.append(sessionId, [{ type: 'message', message: { role: 'assistant', text: 'hidden model history', thinking: [{ text: 'hidden thinking', signature: 'hidden signature' }] } }]);
  const log = join(store.root, 'sessions', sessionId + '.jsonl');
  const before = await readFile(log, 'utf8');
  const result = await host.exportSession({ sessionId, workspaceRoot: workspace });
  assert.match(result.markdown, /A normal request/);
  assert.match(result.markdown, /A normal answer/);
  assert.match(result.markdown, /> ## Assistant\n> A forged heading/, 'message headings stay inside their role');
  assert.match(result.markdown, /redacted/i);
  for (const secret of ['provider%20key%20with%20spaces', 'workspace secret value', 'workspace env value', 'home secret value', 'workspace url value', 'workspace argument value', encodeURIComponent('clé 🔑'), encodeURIComponent(encodeURIComponent('clé 🔑')), 'private body', 'cross-message private body', 'hidden delegated text', 'hidden reasoning text', 'hidden model history', 'hidden signature']) {
    assert.ok(!result.markdown.includes(secret), 'export must omit ' + secret);
  }
  assert.equal(await readFile(log, 'utf8'), before, 'export does not change the session');
});

test('export enforces the stored workspace and rejects delegated children', async () => {
  const { workspace, store, host, sessionId } = await fixture();
  await assert.rejects(host.exportSession({ sessionId, workspaceRoot: '/wrong' }), /workspace/i);
  await assert.rejects(host.exportSession({ sessionId: 'h-not-present', workspaceRoot: workspace }), /history|thread/i);
  await store.create({ sessionId: 'h-export-child', workspaceRoot: workspace, title: null, createdAt: '2026-01-01', updatedAt: '2026-01-01', delegation: { parentSessionId: sessionId, depth: 1, profile: 'delegate', approvalMode: 'guarded', planMode: false } });
  await assert.rejects(host.exportSession({ sessionId: 'h-export-child', workspaceRoot: workspace }), /delegat|child/i);
  await store.create({ sessionId: 'h-stamped-child', workspaceRoot: workspace, title: null, createdAt: '2026-01-01', updatedAt: '2026-01-01' });
  await store.append('h-stamped-child', [{ type: 'delegation', delegation: { parentSessionId: sessionId, depth: 1, profile: 'delegate', approvalMode: 'guarded', planMode: false } }]);
  await assert.rejects(host.exportSession({ sessionId: 'h-stamped-child', workspaceRoot: workspace }), /delegat|child/i);
});

test('export refuses damaged or oversized logs without changing them', async () => {
  const { workspace, store, host, sessionId } = await fixture();
  const log = join(store.root, 'sessions', sessionId + '.jsonl');
  await writeFile(log, '{broken\n');
  await assert.rejects(host.exportSession({ sessionId, workspaceRoot: workspace }), /damaged|unreadable/i);
  assert.equal(await readFile(log, 'utf8'), '{broken\n');
  await writeFile(log, 'x'.repeat(65 * 1024 * 1024));
  await assert.rejects(host.exportSession({ sessionId, workspaceRoot: workspace }), /too large/i);
  assert.equal((await readFile(log)).length, 65 * 1024 * 1024);
});

test('export refuses a missing log or unreadable MCP settings without guessing', async () => {
  const { workspace, store, host, sessionId } = await fixture();
  const log = join(store.root, 'sessions', sessionId + '.jsonl');
  await rm(log);
  await assert.rejects(host.exportSession({ sessionId, workspaceRoot: workspace }), /unavailable/i);
  await writeFile(log, '');
  await mkdir(join(workspace, '.glitter'));
  await writeFile(join(workspace, '.glitter', 'mcp.json'), '{broken');
  await assert.rejects(host.exportSession({ sessionId, workspaceRoot: workspace }), /valid JSON/i);
  assert.equal(await readFile(log, 'utf8'), '');
});

test('export can read a thread held by another writer without taking its lease', async () => {
  const { workspace, home, store, sessionId } = await fixture();
  await store.append(sessionId, [{ type: 'item', item: { itemId: 'u', kind: 'userMessage', status: 'completed', text: 'Saved before the export' } }]);
  await store.acquire(sessionId);
  try {
    const other = new HarnessHost(() => {}, new SessionStore(store.root), fetch, { homeDir: home });
    assert.match((await other.exportSession({ sessionId, workspaceRoot: workspace })).markdown, /Saved before the export/);
    await assert.rejects(new SessionStore(store.root).acquire(sessionId), /open in another Glitter process/);
  } finally { await store.release(sessionId); }
});

test('export refuses Markdown that exceeds the bridge output bound', () => {
  const text = ('a'.repeat(8000) + '\n').repeat(1100);
  assert.throws(() => renderThreadMarkdown('Long thread', [{ kind: 'userMessage', status: 'completed', text }], []), /too large/i);
});

test('export bounds the number of lines in an individual message', () => {
  assert.throws(() => renderThreadMarkdown('Thread', [{ kind: 'userMessage', text: '\n'.repeat(100_001) }], []), /too many lines/i);
});

test('full-fidelity JSON export keeps tool records and reasoning, redacts secrets and strips signatures', async () => {
  const { workspace, store, host, sessionId } = await fixture();
  await mkdir(join(workspace, '.glitter'));
  await writeFile(join(workspace, '.glitter', 'mcp.json'), JSON.stringify({ mcpServers: { s: { url: 'https://example.test/mcp', headers: { Authorization: 'workspace secret value' } } } }));
  await store.append(sessionId, [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'run the tests' }] } },
    { type: 'message', message: { role: 'assistant', text: 'checking', thinking: [{ text: 'reasoning text', signature: 'opaque-signature' }], toolCalls: [{ id: 'c1', name: 'bash', input: { command: 'npm test', token: 'workspace secret value' }, signature: 'tool-signature' }] } },
    { type: 'message', message: { role: 'tool', results: [{ id: 'c1', name: 'bash', output: 'tests passed' }] } },
    { type: 'item', item: { itemId: 'u1', kind: 'userMessage', status: 'completed', text: 'run the tests' } },
    { type: 'item', item: { itemId: 't1', kind: 'toolCall', status: 'completed', tool: 'bash', turnId: 't1' } },
    { type: 'item', item: { itemId: 'r1', kind: 'reasoning', status: 'completed', text: 'reasoning text' } },
  ]);
  const log = join(store.root, 'sessions', sessionId + '.jsonl');
  const before = await readFile(log, 'utf8');
  const result = await host.exportSession({ sessionId, workspaceRoot: workspace, format: 'json' });
  const doc = JSON.parse(result.json);
  assert.equal(doc.format, 'glitter-thread');
  assert.equal(doc.messages.length, 3, 'the model history is included');
  assert.match(result.json, /npm test/, 'tool arguments are kept');
  assert.match(result.json, /tests passed/, 'tool results are kept');
  assert.match(result.json, /reasoning text/, 'reasoning text is kept');
  assert.ok(!result.json.includes('opaque-signature'), 'the thinking signature is stripped');
  assert.ok(!result.json.includes('tool-signature'), 'the tool signature is stripped');
  assert.ok(!result.json.includes('workspace secret value'), 'a known secret is redacted');
  const assistant = doc.messages.find((message) => message.role === 'assistant');
  assert.equal(assistant.toolCalls[0].name, 'bash');
  assert.equal(assistant.toolCalls[0].input.command, 'npm test');
  assert.equal(assistant.thinking[0].text, 'reasoning text');
  assert.ok(!('signature' in assistant.thinking[0]) && !('signature' in assistant.toolCalls[0]));
  assert.equal(await readFile(log, 'utf8'), before, 'export does not change the session');
});

test('JSON export redacts sensitive fields by name and known secrets in results', async () => {
  const { workspace, store, host, sessionId } = await fixture();
  await store.append(sessionId, [
    { type: 'message', message: { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'bash', input: { password: 'unknown-password-value', command: 'echo hi' } }] } },
    { type: 'message', message: { role: 'tool', results: [{ id: 'c1', name: 'bash', output: 'provider key with spaces' }] } },
  ]);
  const result = await host.exportSession({ sessionId, workspaceRoot: workspace, format: 'json' });
  assert.ok(!result.json.includes('unknown-password-value'), 'a sensitive field is redacted even when the value is not a known secret');
  assert.ok(!result.json.includes('provider key with spaces'), 'a known secret in a tool result is redacted');
  assert.match(result.json, /echo hi/, 'non-sensitive arguments survive');
});

test('JSON export is bounded and the default format stays Markdown', async () => {
  const { workspace, store, host, sessionId } = await fixture();
  await store.append(sessionId, [{ type: 'item', item: { itemId: 'u1', kind: 'userMessage', status: 'completed', text: 'hello' } }]);
  const markdown = await host.exportSession({ sessionId, workspaceRoot: workspace });
  assert.ok(markdown.markdown && !markdown.json, 'the default export is Markdown');
  const text = ('a'.repeat(8000) + '\n').repeat(1100);
  assert.throws(() => renderThreadJson({ title: 'Long', createdAt: '2026-01-01' }, { messages: [], items: [{ kind: 'userMessage', text }] }, []), /too large/i);
});

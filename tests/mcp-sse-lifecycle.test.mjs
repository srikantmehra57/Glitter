import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners, once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const scratch = await mkdtemp(join(tmpdir(), 'glitter-mcp-sse-lifecycle-'));
test.after(() => rm(scratch, { recursive: true, force: true }));
const bundle = join(scratch, 'mcp.mjs');
await build({
  stdin: {
    contents: `
      export { McpManager, mcpToolName } from './mcp.ts';
      export { mcpConfigFingerprints } from './mcp-config.ts';
    `,
    resolveDir: resolve('packages/glitter-harness/src/harness'),
  },
  bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'silent',
});
const { McpManager, mcpToolName, mcpConfigFingerprints } = await import(pathToFileURL(bundle).href);

async function legacyFixture(t, opening = 'ready') {
  const dir = await mkdtemp(join(scratch, 'case-'));
  const root = join(dir, 'workspace');
  const home = join(dir, 'home');
  await mkdir(join(root, '.glitter'), { recursive: true });
  await mkdir(home);

  let events;
  const openStreams = new Set();
  let markStarted;
  let markClosed;
  const streamStarted = new Promise((resolveStarted) => { markStarted = resolveStarted; });
  const streamClosed = new Promise((resolveClosed) => { markClosed = resolveClosed; });
  const server = createServer(async (request, response) => {
    if (request.url === '/sse' && request.method === 'GET') {
      events = response;
      openStreams.add(response);
      response.once('close', () => { openStreams.delete(response); markClosed(); });
      if (opening !== 'no-headers') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.flushHeaders();
        if (opening === 'ready') response.write('event: endpoint\ndata: /messages\n\n');
      }
      markStarted();
      return;
    }
    if (request.url !== '/messages' || request.method !== 'POST') {
      request.resume();
      response.writeHead(405).end();
      return;
    }

    let raw = '';
    for await (const chunk of request) raw += chunk;
    const { id, method, params } = JSON.parse(raw);
    if (id == null) { response.writeHead(202).end(); return; }
    const mode = params?.arguments?.mode;
    if (mode === 'error') { response.writeHead(500).end('fixture error'); return; }
    if (mode === 'timeout') { response.writeHead(202).end(); return; }
    const result = method === 'initialize'
      ? { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } }
      : method === 'tools/list'
        ? { tools: [{ name: 'lookup', description: 'Read a fixture result.', inputSchema: { type: 'object', properties: { mode: { type: 'string' } } } }] }
        : { content: [{ type: 'text', text: `result:${mode}` }] };
    const message = JSON.stringify({ jsonrpc: '2.0', id, result });
    if (mode === 'direct') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(message);
    } else {
      response.writeHead(202).end();
      events.write(`event: message\ndata: ${message}\n\n`);
    }
  });
  const manager = new McpManager(home, () => {});
  const turn = { sessionId: 'legacy-fixture', turnId: 'turn-fixture', workspaceRoot: root, mode: 'build' };
  const close = async () => {
    manager.release(turn);
    await manager.close();
  };
  t.after(async () => {
    await close();
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await writeFile(join(root, '.glitter', 'mcp.json'), JSON.stringify({
    mcpServers: { legacy: { transport: 'sse', url: `http://127.0.0.1:${server.address().port}/sse`, timeoutMs: 1000 } },
  }));
  const consent = { workspaceTrusted: true, ...await mcpConfigFingerprints(root, home) };
  return {
    // ensure queues the server; connectSession runs the (atomic) connect
    // phase these lifecycle tests exercise — opening deadlines, teardown,
    // per-call abort listeners on the live stream.
    start: async () => {
      await manager.ensure(root, consent, turn.sessionId);
      await manager.connectSession(turn.sessionId);
    },
    status: () => manager.status(turn.sessionId),
    tool: () => {
      const definition = manager.acquire(turn)?.byName.get(mcpToolName('legacy', 'lookup'))?.definition;
      assert.ok(definition, 'the real legacy connection discovered the fixture tool');
      return (mode, signal) => definition.run(root, { mode }, signal);
    },
    disconnect: async () => {
      const stream = events;
      const closed = stream && !stream.destroyed ? once(stream, 'close') : Promise.resolve();
      manager.release(turn);
      await manager.closeSession(turn.sessionId);
      await closed;
    },
    openStreamCount: () => openStreams.size,
    streamStarted, streamClosed, close,
  };
}

test('legacy MCP SSE releases a turn’s abort listeners after every reply, error, or timeout', { timeout: 30_000 }, async (t) => {
  const fixture = await legacyFixture(t);
  await fixture.start();
  assert.equal(fixture.status().error, null);
  const run = fixture.tool();
  const { signal } = new AbortController();
  const before = getEventListeners(signal, 'abort').length;
  const modes = ['direct', 'error', 'sse'];
  for (let call = 0; call < 96; call += 1) {
    const mode = modes[call % modes.length];
    const result = run(mode, signal);
    if (mode === 'error') await assert.rejects(result, /HTTP 500.*fixture error/);
    else assert.equal((await result).value.text, `result:${mode}`);
    assert.equal(getEventListeners(signal, 'abort').length, before, `${mode} call ${call + 1} retained a listener`);
  }
  await assert.rejects(run('timeout', signal), /did not answer tools\/call in 1s/);
  assert.equal(getEventListeners(signal, 'abort').length, before, 'the reply timeout retained a listener');
  assert.equal((await run('sse', signal)).value.text, 'result:sse', 'the timeout did not close the shared stream');
});

test('reopening the same MCP session keeps only its current legacy stream', { timeout: 15_000 }, async (t) => {
  const fixture = await legacyFixture(t);
  const { signal } = new AbortController();
  const listeners = getEventListeners(signal, 'abort').length;
  for (let generation = 1; generation <= 24; generation += 1) {
    await fixture.start();
    assert.equal(fixture.status().error, null, `generation ${generation}`);
    assert.equal(fixture.openStreamCount(), 1, `opened generation ${generation}`);
    const run = fixture.tool();
    const marker = `sse-${generation}`;
    assert.equal((await run(marker, signal)).value.text, `result:${marker}`);
    await fixture.disconnect();
    assert.equal(fixture.openStreamCount(), 0, `closed generation ${generation}`);
    assert.deepEqual(fixture.status().servers, []);
    assert.equal(getEventListeners(signal, 'abort').length, listeners);
  }
});

/** Advance only the 15-second connect deadline; per-call and test timers stay real. */
function connectClock(t) {
  const schedule = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const signalTimeout = AbortSignal.timeout;
  const delay = 15_000;
  const timers = new Map();
  const controllers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms !== delay) return schedule(callback, ms, ...args);
    const handle = schedule(callback, ms, ...args);
    timers.set(handle, () => callback(...args));
    return handle;
  });
  t.mock.method(globalThis, 'clearTimeout', (handle) => {
    timers.delete(handle);
    clear(handle);
  });
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    if (ms !== delay) return signalTimeout(ms);
    const controller = new AbortController();
    controllers.push(controller);
    return controller.signal;
  });
  t.after(() => { for (const handle of timers.keys()) clear(handle); });
  return () => {
    for (const controller of controllers.splice(0)) controller.abort(new DOMException('Fixture deadline', 'TimeoutError'));
    for (const [handle, callback] of timers) {
      timers.delete(handle);
      clear(handle);
      callback();
    }
  };
}

test('legacy MCP SSE stays connected after the opening deadline and closes on teardown', { timeout: 10_000 }, async (t) => {
  const fixture = await legacyFixture(t);
  const expire = connectClock(t);
  await fixture.start();
  assert.equal(fixture.status().error, null);
  const run = fixture.tool();
  assert.equal((await run('before-deadline')).value.text, 'result:before-deadline');
  expire();
  assert.equal((await run('after-deadline')).value.text, 'result:after-deadline');
  await fixture.close();
  await fixture.streamClosed;
});

for (const opening of ['no-headers', 'no-endpoint']) {
  test(`legacy MCP SSE still times out while opening with ${opening}`, { timeout: 10_000 }, async (t) => {
    const fixture = await legacyFixture(t, opening);
    const expire = connectClock(t);
    const start = fixture.start();
    await fixture.streamStarted;
    expire();
    await start;
    assert.deepEqual(fixture.status().servers, []);
    assert.ok(fixture.status().error);
    await fixture.streamClosed;
  });
}

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { spawn } from 'node:child_process';

/**
 * Wire-protocol tests for the agent entrypoint (`packages/glitter-harness/src/index.ts`):
 * JSON-line framing, Harness routing, per-session queues and failure
 * serialization. The entrypoint is bundled with a stubbed Harness and driven
 * over stdio like the Tauri backend drives the real process.
 */

const temporary = await mkdtemp(join(tmpdir(), 'glitter-dispatch-'));
after(() => rm(temporary, { recursive: true, force: true }));

const harnessStub = `
export const HARNESS_ID = 'harness';
export const HARNESS_NAME = 'Harness';
export class HarnessHost {
  constructor(_emit, _store, _fetch, limits) { this.spec = { id: HARNESS_ID, name: HARNESS_NAME }; this.registry = { register() {} }; this.sessions = new Set(); this.limits = limits; }
  setCredentials(credentials) { this.credentials = credentials; }
  setMcpOAuthTokens(tokens) { this.mcpOAuthTokens = tokens; }
  async startMcpOAuth(options) { return { authorizeUrl: 'https://auth.example/authorize', serverUrl: 'https://mcp.example/mcp', options, oauthTokens: this.mcpOAuthTokens }; }
  async start() {}
  isolation() { return { env: 'minimal', osSandbox: 'enforced', platform: 'test', cwd: '/tmp', consentRequired: false }; }
  async stop() {}
  listSessions() { return { sessions: [...this.sessions].map((sessionId) => ({ sessionId })) }; }
  listModels() { return process.env.GLITTER_TEST_HANG_MODELS ? new Promise(() => {}) : { models: Object.keys(this.credentials ?? {}).sort() }; }
  modelLibraryList(options) { return { options }; }
  orchestratorProbe(options) { return { probe: options, providers: Object.keys(this.credentials ?? {}).sort() }; }
  async startSession(options) { this.sessions.add('h-owned'); return { sessionId: 'h-owned', options }; }
  async resumeSession(options) { this.sessions.add(options.sessionId); return { sessionId: options.sessionId, resumed: true, options }; }
  async closeSession(options) {
    if (options.sessionId && !this.sessions.has(options.sessionId) && options.sessionId !== 'never-opened') throw new Error('Unknown session');
    this.sessions.delete(options.sessionId);
    return { closed: true };
  }
  async deleteSession(options) { this.sessions.delete(options.sessionId); return { deleted: true, workspaceRoot: options.workspaceRoot }; }
  async setSessionMetadata(options) { return { sessionId: options.sessionId, metadata: options }; }
  async exportSession(options) { return { markdown: 'preview', options }; }
  async sessionHistory(options) { return { items: [{ itemId: 'i-1' }], exhausted: false, options }; }
  async forkSession(options) { return { sessionId: 'h-fork', options }; }
  async sendTurn(options) {
    if (options.text === 'wait-checkpoint') await this.limits.snapshotBarrier(options.sessionId, 'turn-1', 'item-1', new AbortController().signal);
    if (process.env.GLITTER_TEST_HANG_SUBMIT) return new Promise(() => {});
    if (options.text === 'throw-credential') throw new Error('Authorization: Bearer CANARY-DISPATCH');
    if (options.text === 'throw-known-key') throw new Error('rejected CANARY-KNOWN-KEY');
    if (options.text === 'throw-string') throw 'plain-string-boom';
    if (options.text === 'crash-async') setTimeout(() => { throw new Error('Authorization: Bearer CANARY-CRASH'); }, 10);
    if (options.text === 'throw-coded') {
      const coded = new Error('provider says slow down');
      coded.code = 'RATE_LIMIT';
      throw new Error('friendly wrapper', { cause: coded });
    }
    return { turnId: 'h-turn', via: 'harness', ...(options.ifBusy ? { ifBusy: options.ifBusy } : {}), ...(options.forcedShape ? { forcedShape: options.forcedShape } : {}), ...(options.skill ? { skill: options.skill } : {}), ...(options.continueTask ? { continueTask: true } : {}) };
  }
  async steerTurn(options) { return { turnId: 'h-steered', text: options.text }; }
  async unqueueTurn(options) { return { turnId: options.turnId, unqueued: true }; }
  async cancelTurn() { return { cancelled: true }; }
  decideApproval(options) { return { decided: options.approvalId, choice: options.choiceId }; }
  async respondUserInput() { return { status: 'accepted' }; }
  async compactSession(options) { return { status: 'compacting', via: 'harness', sessionId: options.sessionId }; }
  async compactSpan(options) { return { status: 'compacting', via: 'harness', sessionId: options.sessionId, startIndex: options.startIndex, endIndex: options.endIndex, instructions: options.instructions }; }
  async inspectContext(options) { return { sessionId: options.sessionId, windowTokens: 200000, provisional: false, inputBudget: 180000, outputReserve: 20000, estimatedTotal: 1000, savedTokens: 0, utilization: 0.005, evictedCount: 0, pinnedCount: 0, pinnedTokens: 0, pinCapChars: 80000, pinnedItems: [], messages: [], canCompactSpan: false, categories: [], cache: { status: 'unknown', hitRate: null, shifts: [] }, heavyItems: [] }; }
  async setContextEvictions(options) { return { sessionId: options.sessionId, windowTokens: 200000, provisional: false, inputBudget: 180000, outputReserve: 20000, estimatedTotal: 900, savedTokens: 100, utilization: 0.0045, evictedCount: options.callIds.length, pinnedCount: 0, pinnedTokens: 0, pinCapChars: 80000, pinnedItems: [], messages: [], canCompactSpan: false, categories: [], cache: { status: 'unknown', hitRate: null, shifts: [] }, heavyItems: [], callIds: options.callIds }; }
  async setContextPins(options) { return { sessionId: options.sessionId, windowTokens: 200000, provisional: false, inputBudget: 180000, outputReserve: 20000, estimatedTotal: 1000, savedTokens: 0, utilization: 0.005, evictedCount: 0, pinnedCount: options.pinIds.length, pinnedTokens: 400, pinCapChars: 80000, pinnedItems: [], messages: [], canCompactSpan: false, categories: [], cache: { status: 'unknown', hitRate: null, shifts: [] }, heavyItems: [], pinIds: options.pinIds }; }
  async setOrchestrator(options) { return { status: 'accepted', via: 'harness', orchestrator: options.orchestrator }; }
  async setModel(options) { return { model: options.modelId }; }
  async setOption(sessionId, option, value) { return { option, value }; }
  async setApprovalMode(sessionId, mode) { return { mode }; }
  setPermissionRules(rules, protectedPaths, workspaceRoot) { return { rules, protectedPaths, workspaceRoot }; }
  setHooks(hooks) { return { hooks }; }
  setWorkingStyle(style) { return { applied: true, leanLoop: style.leanLoop !== false, outputStyles: Array.isArray(style.outputStyles) ? style.outputStyles.length : 0, outputStyleId: typeof style.outputStyleId === "string" ? style.outputStyleId : null }; }
  setDiagnostics(settings) { return { ...settings, rules: settings.rules.filter((rule) => Array.isArray(rule.extensions) && typeof rule.command === 'string') }; }
  setDoneContract(workspaceRoot, contract) { return { workspaceRoot, ...contract }; }
  async runStatusCommand(options) { return { ok: true, text: 'branch-ok', options }; }
  async runVerifyCommand(options) { return { ok: true, exitCode: 0, timedOut: false, durationMs: 12, output: '3 passed', options }; }
  async memoryList(options) { return { op: 'list', options }; }
  async memorySave(options) { return { op: 'save', options }; }
  async memoryDelete(options) { return { op: 'delete', options }; }
}`;

const browserStub = `
export class BrowserManager { async closeAll() {} async control() {} }
export function browserExtension() { return { id: 'browser', tools: [] }; }
`;
const replacements = { './harness/host.js': harnessStub, './browser.js': browserStub };
const outfile = join(temporary, 'bridge.mjs');
await build({
  entryPoints: [resolve('packages/glitter-harness/src/index.ts')],
  bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
  plugins: [{ name: 'test-boundaries', setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path, importer }) => {
      // A store slice in lib/slices/ names lib/ modules one level up; it gets the same stub.
      const sliced = /[\\/]lib[\\/]slices[\\/]/.test(importer) && path.startsWith('../') ? posix.normalize(`slices/${path}`) : path;
      const key = sliced === path || sliced.startsWith('.') ? sliced : `./${sliced}`;
      return Object.hasOwn(replacements, key) ? { path: key, namespace: 'test-boundary' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'test-boundary' }, ({ path }) => ({ contents: replacements[path], loader: 'ts', resolveDir: resolve('packages/glitter-harness/src') }));
  } }],
});

function link(child) {
  let buffer = '';
  const waiters = new Map();
  const stderr = [];
  const events = [];
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.type === 'event') events.push(message);
      const waiter = waiters.get(message.id ?? null);
      if (waiter) { waiters.delete(message.id ?? null); waiter(message); }
    }
  });
  const pending = (id, write) => new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      waiters.delete(id);
      reject(new Error(`timed out waiting for response ${String(id)}${stderr.length ? `: ${stderr.join('')}` : ''}`));
    }, 5000);
    waiters.set(id, (message) => { clearTimeout(timer); resolvePromise(message); });
    write();
  });
  let sequence = 0;
  return {
    request: (method, params, extra = {}) => {
      const id = `t${sequence++}`;
      const line = params === undefined ? { id, method, ...extra } : { id, method, params, ...extra };
      return pending(id, () => child.stdin.write(`${JSON.stringify(line)}\n`));
    },
    raw: (line) => pending(null, () => child.stdin.write(`${line}\n`)),
    send: (line) => child.stdin.write(`${line}\n`),
    events,
    stderr,
  };
}

test('model-library migration reaches the host without the UI acknowledgement or unknown fields', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('modelLibraryList', {
      migration: { models: ['openai/hidden'], providers: ['anthropic'], acknowledged: true },
      defaults: ['openai/visible'],
      ignored: 'not forwarded',
    });
    assert.equal(response.ok, true);
    assert.deepEqual(response.result.options, { migration: { models: ['openai/hidden'], providers: ['anthropic'] }, defaults: ['openai/visible'] });
  });
});

test('native checkpoint acknowledgement bypasses the waiting session queue', async () => {
  await withBridge(async (bridge) => {
    await bridge.request('startSession', { workspaceRoot: '/repo' });
    let finished = false;
    const pending = bridge.request('sendTurn', { sessionId: 'h-owned', text: 'wait-checkpoint' }).then((result) => { finished = true; return result; });
    for (let n = 0; n < 300 && !bridge.events.some((event) => event.event === 'snapshotBarrier'); n += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const barrier = bridge.events.find((event) => event.event === 'snapshotBarrier');
    assert.equal(barrier?.payload.sessionId, 'h-owned');
    assert.equal(barrier?.payload.turnId, 'turn-1');
    assert.equal(finished, false);
    bridge.send(JSON.stringify({ id: 'native-ack', method: 'snapshotBarrierAck', params: { barrierId: barrier.payload.barrierId } }));
    assert.equal((await pending).ok, true);
  }, { GLITTER_SNAPSHOT_BARRIER: '1' });
});

async function withBridge(body, env = {}) {
  const child = spawn(process.execPath, [outfile], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  try {
    await body(link(child));
  } finally {
    child.stdin.end();
    await Promise.race([new Promise((r) => child.on('exit', r)), new Promise((r) => setTimeout(r, 2000))]);
    if (child.exitCode === null) child.kill();
  }
}

test('an expired deadline fails before dispatch', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('ping', undefined, { deadlineInMs: 0 });
    assert.equal(response.ok, false);
    assert.match(response.error, /deadline/);
  });
});

test('ping answers without params', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('ping');
    assert.equal(response.ok, true);
    assert.deepEqual(response.result, { pong: true });
  });
});

test('blank lines are ignored', async () => {
  await withBridge(async (bridge) => {
    bridge.send('');
    bridge.send('   ');
    const response = await bridge.request('ping');
    assert.deepEqual(response.result, { pong: true });
  });
});

test('invalid JSON reports id null and the bridge keeps serving', async () => {
  await withBridge(async (bridge) => {
    const bad = await bridge.raw('{not json');
    assert.equal(bad.id, null);
    assert.equal(bad.ok, false);
    assert.match(bad.error, /Invalid JSON/);
    const response = await bridge.request('ping');
    assert.deepEqual(response.result, { pong: true });
  });
});

test('Harness reads providers from the native credential payload', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('listModels', {
      agentId: 'harness',
      providerKeys: {
        kilo: { key: 'CANARY-KILO-KEY' },
        nvidia: { key: 'CANARY-NVIDIA-KEY' },
        'custom-1': { key: 'CANARY-CUSTOM-KEY', baseUrl: 'https://zenmux.ai/api/v1', name: 'ZenMux', wire: 'openai' },
      },
    });
    assert.equal(response.ok, true, response.error);
    assert.deepEqual(response.result.models, ['custom-1', 'kilo', 'nvidia']);
  });
});

test('an Orchestrator role check names its role, provider and model after native credential injection', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('orchestratorProbe', {
      agentId: 'harness',
      role: 'builder',
      providerId: 'anthropic',
      modelId: 'anthropic/claude-sonnet-9',
      refresh: true,
      providerKeys: { anthropic: { key: 'CANARY-ANTHROPIC-KEY' } },
    });
    assert.equal(response.ok, true, response.error);
    assert.deepEqual(response.result, {
      probe: { role: 'builder', providerId: 'anthropic', modelId: 'anthropic/claude-sonnet-9', refresh: true },
      providers: ['anthropic'],
    });
  });
});

test('a Harness start forwards the Orchestrator role settings intact', async () => {
  await withBridge(async (bridge) => {
    const orchestrator = {
      goal: 'output',
      models: {
        lead: { modelId: 'anthropic/lead', providerId: 'anthropic' },
        builder: { modelId: 'deepseek/build' },
      },
    };
    const started = await bridge.request('startSession', { agentId: 'harness', workspaceRoot: '/repo', orchestrator });
    assert.equal(started.ok, true, started.error);
    assert.equal(started.result.sessionId, 'h-owned');
    assert.deepEqual(started.result.options.orchestrator, orchestrator, 'goal and role models reach the harness unchanged');
    assert.equal(started.result.options.modelId, undefined, 'Orchestrator chooses the models, not the manual picker');
  });
});

test('a Harness compaction is routed to its host', async () => {
  await withBridge(async (bridge) => {
    await bridge.request('startSession', { agentId: 'harness', workspaceRoot: '/repo' });
    const compacted = await bridge.request('compactSession', { agentId: 'harness', sessionId: 'h-owned' });
    assert.deepEqual(compacted.result, { status: 'compacting', via: 'harness', sessionId: 'h-owned' });
  });
});

test('a live Orchestrator switch forwards its settings and its off state', async () => {
  await withBridge(async (bridge) => {
    const orchestrator = {
      goal: 'cost',
      models: {
        lead: { modelId: 'anthropic/lead' },
        builder: { modelId: 'deepseek/build' },
      },
    };
    const enabled = await bridge.request('setOrchestrator', { agentId: 'harness', sessionId: 'h-owned', orchestrator });
    assert.equal(enabled.ok, true, enabled.error);
    assert.deepEqual(enabled.result, { status: 'accepted', via: 'harness', orchestrator });
    const disabled = await bridge.request('setOrchestrator', { agentId: 'harness', sessionId: 'h-owned', orchestrator: null });
    assert.deepEqual(disabled.result, { status: 'accepted', via: 'harness', orchestrator: null });
  });
});

test('a forced shape reaches the Harness turn, and an unknown one is refused', async () => {
  await withBridge(async (bridge) => {
    const sent = await bridge.request('sendTurn', { agentId: 'harness', sessionId: 'h-owned', text: 'hi', forcedShape: 'direct-builder' });
    assert.equal(sent.ok, true, sent.error);
    assert.equal(sent.result.forcedShape, 'direct-builder');
    const bad = await bridge.request('sendTurn', { agentId: 'harness', sessionId: 'h-owned', text: 'hi', forcedShape: 'router' });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'A forced shape must be direct-small, direct-builder, lead-guided or lead-only.');
  });
});

test('an uncaught async crash reports a redacted bridgeExit, not a raw stack', async () => {
  const child = spawn(process.execPath, [outfile], { stdio: ['pipe', 'pipe', 'pipe'] });
  const bridge = link(child);
  try {
    const turn = await bridge.request('sendTurn', { sessionId: 's', text: 'crash-async' });
    assert.equal(turn.ok, true);
    // `raw('')` parks a waiter on the next id-less message: the crash event.
    const event = await bridge.raw('');
    assert.equal(event.type, 'event');
    assert.equal(event.event, 'bridgeExit');
    assert.ok(!JSON.stringify(event).includes('CANARY'));
    await Promise.race([new Promise((r) => child.on('exit', r)), new Promise((r) => setTimeout(r, 3000))]);
    assert.ok(!bridge.stderr.join('').includes('CANARY'), bridge.stderr.join(''));
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
});

test('a long-running turn is never cut by the ceiling', async () => {

  await withBridge(async (bridge) => {
    // sendTurn awaits the turn to completion, so its duration is the agent's.
    const sent = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'go' });
    assert.equal(sent.ok, true);
  }, { GLITTER_WORK_CEILING_MS: '1' });
});

test('startSession replays an idempotency key', async () => {
  await withBridge(async (bridge) => {
    const first = await bridge.request('startSession', { workspaceRoot: '/repo', clientRequestId: 'create-1' });
    const second = await bridge.request('startSession', { workspaceRoot: '/other', clientRequestId: 'create-1' });
    assert.deepEqual(first.result, second.result);
    assert.equal(first.result.sessionId, 'h-owned');
    assert.equal(first.result.options.workspaceRoot, '/repo');
  });
});

test('unknown methods fail closed', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('bogus');
    assert.equal(response.ok, false);
    assert.equal(response.error, 'Harness does not support bogus.');
  });
});

test('retired agent verbs are refused', async () => {
  await withBridge(async (bridge) => {
    for (const method of ['startLogin', 'cancelLogin', 'usage', 'readOutput', 'pageHistory', 'userShell', 'updateCli']) {
      const response = await bridge.request(method, {});
      assert.equal(response.ok, false, method);
      assert.match(response.error, /does not support/, method);
    }
  });
});

test('non-Error failures serialize through String()', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'throw-string' });
    assert.equal(response.ok, false);
    assert.equal(response.error, 'plain-string-boom');
  });
});

test('detect reports the built-in agent, ready once a provider has a key', async () => {
  await withBridge(async (bridge) => {
    const bare = await bridge.request('detect', {});
    assert.equal(bare.ok, true);
    assert.equal(bare.result.agents.length, 1);
    assert.equal(bare.result.agents[0].id, 'harness');
    assert.equal(bare.result.agents[0].found, true);
    assert.equal(bare.result.agents[0].authenticated, false);
    const ready = await bridge.request('detect', { harnessProviders: ['anthropic'] });
    assert.equal(ready.result.agents[0].authenticated, true);
  });
});

test('lifecycle verbs start and stop the Harness', async () => {
  await withBridge(async (bridge) => {
    const started = await bridge.request('startHost', {});
    assert.equal(started.result.started, true);
    assert.equal(started.result.agentId, 'harness');
    assert.equal(started.result.isolation.osSandbox, 'enforced');
    assert.deepEqual((await bridge.request('stopHost', {})).result, { stopped: true });
  });
});

test('session verbs route to the Harness with their parameters', async () => {
  await withBridge(async (bridge) => {
    await bridge.request('startSession', { workspaceRoot: '/repo' });
    assert.deepEqual((await bridge.request('steerTurn', { sessionId: 'h-owned', text: 'also this' })).result, { turnId: 'h-steered', text: 'also this' });
    assert.deepEqual((await bridge.request('unqueueTurn', { sessionId: 'h-owned', turnId: 't-2' })).result, { turnId: 't-2', unqueued: true });
    assert.deepEqual((await bridge.request('cancelTurn', { sessionId: 'h-owned' })).result, { cancelled: true });
    assert.deepEqual((await bridge.request('decideApproval', { approvalId: 'h-1', choiceId: 'allow' })).result, { decided: 'h-1', choice: 'allow' });
    assert.deepEqual((await bridge.request('setModel', { sessionId: 'h-owned', modelId: 'anthropic/x' })).result, { model: 'anthropic/x' });
    assert.deepEqual((await bridge.request('setSessionOption', { sessionId: 'h-owned', option: 'effort', value: 'high' })).result, { option: 'effort', value: 'high' });
    assert.deepEqual((await bridge.request('setApprovalMode', { sessionId: 'h-owned', mode: 'auto' })).result, { mode: 'auto' });
    assert.deepEqual((await bridge.request('listSessions', { workspaceRoot: '/repo' })).result, { sessions: [{ sessionId: 'h-owned' }] });
    const skill = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'go', skill: { selector: 'review', arguments: 42 } });
    assert.deepEqual(skill.result.skill, { selector: 'review' }, 'non-string skill arguments are dropped');
  });
});

test('deletion forwards the authorized workspace to the Harness', async () => {
  await withBridge(async (bridge) => {
    const result = await bridge.request('deleteSession', { sessionId: 'h-owned', workspaceRoot: '/repo' });
    assert.deepEqual(result.result, { deleted: true, workspaceRoot: '/repo' });
  });
});

test('metadata updates forward the authorized workspace and shared fields', async () => {
  await withBridge(async (bridge) => {
    const result = await bridge.request('setSessionMetadata', { sessionId: 'h-owned', workspaceRoot: '/repo', title: 'Shared', customTitle: true, pinned: true, archived: false, order: 7, onlyIfAbsent: true });
    assert.equal(result.result.sessionId, 'h-owned');
    assert.equal(result.result.metadata.workspaceRoot, '/repo');
    assert.equal(result.result.metadata.title, 'Shared');
    assert.equal(result.result.metadata.pinned, true);
    assert.equal(result.result.metadata.onlyIfAbsent, true);
  });
});

test('export forwards the native workspace and session to the Harness', async () => {
  await withBridge(async (bridge) => {
    const result = await bridge.request('exportSession', { sessionId: 'h-owned', workspaceRoot: '/repo' });
    assert.deepEqual(result.result, { markdown: 'preview', options: { sessionId: 'h-owned', workspaceRoot: '/repo' } });
    const json = await bridge.request('exportSession', { sessionId: 'h-owned', workspaceRoot: '/repo', format: 'json' });
    assert.equal(json.result.options.format, 'json', 'the export format reaches the Harness');
  });
});

test('history paging forwards the session, cursor and limit to the Harness', async () => {
  await withBridge(async (bridge) => {
    const result = await bridge.request('sessionHistory', { sessionId: 'h-owned', before: 'i-2', limit: 50 });
    assert.equal(result.result.options.sessionId, 'h-owned');
    assert.equal(result.result.options.before, 'i-2');
    assert.equal(result.result.options.limit, 50);
    assert.deepEqual(result.result.items, [{ itemId: 'i-1' }]);
    const newest = await bridge.request('sessionHistory', { sessionId: 'h-owned' });
    assert.equal(newest.result.options.before, undefined, 'no cursor asks for the newest page');
    const resumed = await bridge.request('resumeSession', { sessionId: 'h-owned', workspaceRoot: '/repo', historyLimit: 80 });
    assert.equal(resumed.result.options.historyLimit, 80, 'the resume window reaches the Harness');
  });
});

test('fork forwards the native workspace and source session to the Harness', async () => {
  await withBridge(async (bridge) => {
    const result = await bridge.request('forkSession', { sessionId: 'h-owned', workspaceRoot: '/repo' });
    assert.deepEqual(result.result, { sessionId: 'h-fork', options: { sessionId: 'h-owned', workspaceRoot: '/repo' } });
    const cut = await bridge.request('forkSession', { sessionId: 'h-owned', workspaceRoot: '/repo', cutTurnId: 'turn-1' });
    assert.equal(cut.result.options.cutTurnId, 'turn-1', 'the cut turn reaches the Harness');
    const child = await bridge.request('forkSession', { sessionId: 'h-owned', workspaceRoot: '/repo', childSessionId: 'h-child' });
    assert.equal(child.result.options.childSessionId, 'h-child', 'the delegated child reaches the Harness through its parent');
    const side = await bridge.request('forkSession', { sessionId: 'h-owned', workspaceRoot: '/repo', sideChat: true });
    assert.equal(side.result.options.sideChat, true, 'the side-chat flag reaches the Harness');
  });
});

test('permission rules keep only allow and deny entries with a rule', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('harnessRules', { rules: [
      { effect: 'allow', rule: 'Bash(git status)' },
      { effect: 'maybe', rule: 'Bash(rm)' },
      { effect: 'deny', rule: 7 },
      { effect: 'deny', rule: 'Read(.env)' },
    ] });
    assert.deepEqual(response.result.rules, [{ effect: 'allow', rule: 'Bash(git status)' }, { effect: 'deny', rule: 'Read(.env)' }]);
  });
});

test('workspace permission roots reach rule updates and session start and resume', async () => {
  await withBridge(async (bridge) => {
    const rules = await bridge.request('harnessRules', { workspaceRoot: '/repo', rules: [{ effect: 'deny', rule: 'Edit(local.txt)' }] });
    assert.equal(rules.result.workspaceRoot, '/repo');
    const started = await bridge.request('startSession', { workspaceRoot: '/worktree', permissionWorkspaceRoot: '/repo' });
    assert.equal(started.result.options.permissionWorkspaceRoot, '/repo');
    const resumed = await bridge.request('resumeSession', { sessionId: 'h-owned', workspaceRoot: '/worktree', permissionWorkspaceRoot: '/repo' });
    assert.equal(resumed.result.options.permissionWorkspaceRoot, '/repo');
  });
});

test('post-tool hooks keep only entries with a tool and a command', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('harnessHooks', { hooks: [
      { tool: 'edit_file', command: 'npm run format' },
      { tool: 'bash', command: 7 },
      { tool: 7, command: 'echo x' },
      { tool: '*', command: 'echo done' },
    ] });
    assert.deepEqual(response.result.hooks, [{ tool: 'edit_file', command: 'npm run format' }, { tool: '*', command: 'echo done' }]);
  });
});

test('post-edit diagnostics keep only rules with extensions and a command', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('harnessDiagnostics', { enabled: true, rules: [
      { extensions: ['.ts'], command: 'npm run typecheck' },
      { extensions: '.ts', command: 'echo wrong' },
      { extensions: ['.py'], command: 7 },
    ] });
    assert.equal(response.result.enabled, true);
    assert.deepEqual(response.result.rules, [{ extensions: ['.ts'], command: 'npm run typecheck' }]);
  });
});

test('a Done contract reaches the host with the root the native side resolved, and needs one', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('harnessDoneContract', { workspaceRoot: '/repo', enabled: true, checks: ['npm test'], maxChangedFiles: 10, protectedUntouched: true, noNewBrowserErrors: true });
    assert.deepEqual(response.result, { workspaceRoot: '/repo', enabled: true, checks: ['npm test'], maxChangedFiles: 10, protectedUntouched: true, noNewBrowserErrors: true });
    const loose = await bridge.request('harnessDoneContract', { workspaceRoot: '/repo', enabled: 'yes', checks: 'npm test' });
    assert.deepEqual(loose.result, { workspaceRoot: '/repo', enabled: false, checks: [], maxChangedFiles: null, protectedUntouched: true, noNewBrowserErrors: false });
    const rootless = await bridge.request('harnessDoneContract', { enabled: true, checks: [] });
    assert.match(rootless.error ?? '', /needs its workspace/);
  });
});

test('working style passes Lean Loop through and keeps it on unless it is explicitly off', async () => {
  await withBridge(async (bridge) => {
    assert.deepEqual((await bridge.request('harnessWorkingStyle', { leanLoop: false })).result, { applied: true, leanLoop: false, outputStyles: 0, outputStyleId: null });
    assert.deepEqual((await bridge.request('harnessWorkingStyle', { leanLoop: 'no' })).result, { applied: true, leanLoop: true, outputStyles: 0, outputStyleId: null });
    assert.deepEqual((await bridge.request('harnessWorkingStyle', { leanLoop: true, outputStyles: [{ name: 'Concise', instructions: 'Keep answers under 120 words.' }], outputStyleId: 'concise' })).result, { applied: true, leanLoop: true, outputStyles: 1, outputStyleId: 'concise' });
  });
});

test('question responses require a response object', async () => {
  await withBridge(async (bridge) => {
    const missing = await bridge.request('respondUserInput', { sessionId: 'h-owned', userInputId: 'q-1' });
    assert.equal(missing.ok, false);
    assert.equal(missing.error, 'Question response is required.');
    const answered = await bridge.request('respondUserInput', { sessionId: 'h-owned', userInputId: 'q-1', response: { answers: {} } });
    assert.deepEqual(answered.result, { status: 'accepted' });
  });
});

test('sendTurn validates the busy disposition', async () => {
  await withBridge(async (bridge) => {
    const queued = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'go', ifBusy: 'queue' });
    assert.equal(queued.result.ifBusy, 'queue');
    const bad = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'go', ifBusy: 'later' });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'Busy disposition must be queue, steer, or replace.');
  });
});

test('sendTurn forwards an explicit task continuation to the host', async () => {
  await withBridge(async (bridge) => {
    const continued = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'Continue', continueTask: true });
    assert.equal(continued.result.continueTask, true);
    const ordinary = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'Continue' });
    assert.equal(ordinary.result.continueTask, undefined);
  });
});

test('failures keep the provider failure code beside the message', async () => {
  await withBridge(async (bridge) => {
    const response = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'throw-coded' });
    assert.equal(response.ok, false);
    assert.equal(response.error, 'friendly wrapper');
    assert.equal(response.code, 'RATE_LIMIT');
  });
});

test('dispatch failures redact labelled and natively supplied credential canaries', async () => {
  await withBridge(async (bridge) => {
    const labelled = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'throw-credential' });
    assert.equal(labelled.ok, false);
    assert.ok(!JSON.stringify(labelled).includes('CANARY'));
    const known = await bridge.request('sendTurn', { sessionId: 'h-owned', text: 'throw-known-key', providerKeys: { anthropic: { key: 'CANARY-KNOWN-KEY' } } });
    assert.equal(known.ok, false);
    assert.ok(!JSON.stringify(known).includes('CANARY'));
  });
});

// A verb that never answers holds its queue slot, and enqueue serializes per
// session, so a wedged request blocks every later call on that key - including
// the cancelTurn the user reaches for to stop the thing that is stuck.
test('a verb that never answers releases its queue slot instead of blocking the session', async () => {
  await withBridge(async (bridge) => {
    const hung = bridge.request('listModels', {});
    const guarded = hung.then((response) => response, (error) => ({ ok: false, error: String(error) }));
    const after = await bridge.request('ping', undefined);
    assert.equal(after.ok, true, 'a wedged verb must not take the process down with it');
    const settled = await guarded;
    assert.equal(settled.ok, false);
    assert.match(settled.error, /result is unknown/, 'the renderer needs the unknown-result wording to keep the turn retryable');
  }, { GLITTER_WORK_CEILING_MS: '150', GLITTER_TEST_HANG_MODELS: '1' });
});

// sendTurn awaits the submit acknowledgement, not the turn itself. A wedged
// ack would park the session's queue slot forever, the user's Stop included.
test('a wedged send acknowledgement is bounded instead of freezing the session', async () => {
  await withBridge(async (bridge) => {
    const hung = bridge.request('sendTurn', { sessionId: 'h-owned', text: 'go' });
    const guarded = hung.then((response) => response, (error) => ({ ok: false, error: String(error) }));
    const after = await bridge.request('cancelTurn', { sessionId: 'h-owned' });
    assert.equal(after.ok, true, 'the user must still be able to stop the turn');
    const settled = await guarded;
    assert.equal(settled.ok, false);
    assert.match(settled.error, /result is unknown/);
  }, { GLITTER_WORK_CEILING_MS: '150', GLITTER_TEST_HANG_SUBMIT: '1' });
});

// `closeSession` is the one verb that ends a session's life, and it must
// release the session so the process does not grow for its lifetime.
test('closeSession releases the session and can be resumed afterwards', async () => {
  await withBridge(async (bridge) => {
    const started = await bridge.request('startSession', { workspaceRoot: '/ws-a' });
    const sessionId = started.result.sessionId;
    assert.deepEqual((await bridge.request('closeSession', { sessionId })).result, { closed: true });
    assert.deepEqual((await bridge.request('listSessions', {})).result, { sessions: [] });
    const resumed = await bridge.request('resumeSession', { sessionId, workspaceRoot: '/ws-a' });
    assert.equal(resumed.ok, true, 'a released session can be resumed again');
    assert.equal((await bridge.request('closeSession', { sessionId: 'never-opened' })).ok, true, 'closing an unknown session is a no-op');
    assert.equal((await bridge.request('closeSession', { sessionId: 'someone-else' })).ok, false);
  });
});

test('harnessMcpOAuthStart routes serverName and ingests native mcpOAuthTokens', async () => {
  await withBridge(async (bridge) => {
    const started = await bridge.request('startSession', { workspaceRoot: '/ws-a' });
    const sessionId = started.result.sessionId;
    const response = await bridge.request('harnessMcpOAuthStart', {
      sessionId,
      serverName: 'remote',
      mcpOAuthTokens: {
        'https://mcp.example/mcp': {
          accessToken: 'secret-access',
          tokenEndpoint: 'https://auth.example/token',
        },
      },
    });
    assert.equal(response.ok, true);
    assert.equal(response.result.options.serverName, 'remote');
    assert.equal(response.result.oauthTokens['https://mcp.example/mcp'].accessToken, 'secret-access');
  });
});

test('memoryList, memorySave, and memoryDelete route grant scope and native trust cleanly', async () => {
  await withBridge(async (bridge) => {
    const listed = await bridge.request('memoryList', {
      workspaceRoot: '/ws-mem',
      harnessMcpTrust: { workspaceTrusted: true },
    });
    assert.equal(listed.ok, true);
    assert.equal(listed.result.op, 'list');
    assert.equal(listed.result.options.workspaceRoot, '/ws-mem');
    assert.equal(listed.result.options.projectTrusted, true);

    // Trust does not leak to a subsequent untrusted call without a session or trust header.
    const nextList = await bridge.request('memoryList', { workspaceRoot: '/ws-mem' });
    assert.equal(nextList.ok, true);
    assert.equal(nextList.result.options.projectTrusted, false);

    const saved = await bridge.request('memorySave', {
      workspaceRoot: '/ws-mem',
      harnessMcpTrust: { workspaceTrusted: true },
      scope: 'project',
      kind: 'decision',
      title: 'Tests',
      content: 'Run tests sequentially.',
      tags: ['testing'],
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.result.op, 'save');
    assert.equal(saved.result.options.scope, 'project');
    assert.equal(saved.result.options.projectTrusted, true);

    const deleted = await bridge.request('memoryDelete', {
      scope: 'global',
      id: 'm-abc12345',
      clearAll: false,
    });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.result.op, 'delete');
    assert.equal(deleted.result.options.id, 'm-abc12345');
  });
});

test('listSessions does not wait behind a hung listModels call', async () => {
  await withBridge(async (bridge) => {
    const hung = bridge.request('listModels', {});
    const guarded = hung.then((response) => response, (error) => ({ ok: false, error: String(error) }));
    const started = performance.now();
    const listed = await bridge.request('listSessions', {});
    const elapsed = performance.now() - started;
    assert.equal(listed.ok, true, 'session listing must bypass the models queue');
    assert.ok(elapsed < 1000, `listSessions waited ${elapsed.toFixed(1)}ms behind listModels`);
    const settled = await guarded;
    assert.equal(settled.ok, false);
  }, { GLITTER_WORK_CEILING_MS: '1500', GLITTER_TEST_HANG_MODELS: '1' });
});

test('statusLineRun routes workspaceRoot, command, and timeoutMs to the host', async () => {
  await withBridge(async (bridge) => {
    const res = await bridge.request('statusLineRun', {
      workspaceRoot: '/repo',
      command: 'git rev-parse --short HEAD',
      timeoutMs: 1200,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.result, {
      ok: true,
      text: 'branch-ok',
      options: { workspaceRoot: '/repo', command: 'git rev-parse --short HEAD', timeoutMs: 1200 },
    });
  });
});

test('verifyWorkspace routes workspaceRoot, command, and timeoutMs to the host', async () => {
  await withBridge(async (bridge) => {
    const res = await bridge.request('verifyWorkspace', {
      workspaceRoot: '/worktree-a',
      command: 'npm test',
      timeoutMs: 30_000,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.result, {
      ok: true,
      exitCode: 0,
      timedOut: false,
      durationMs: 12,
      output: '3 passed',
      options: { workspaceRoot: '/worktree-a', command: 'npm test', timeoutMs: 30_000 },
    });
  });
});

test('inspectContext and setContextEvictions route sessionId and callIds to the host', async () => {
  await withBridge(async (bridge) => {
    const inspected = await bridge.request('inspectContext', { sessionId: 'h-xray-1' });
    assert.equal(inspected.ok, true);
    assert.equal(inspected.result.sessionId, 'h-xray-1');

    const updated = await bridge.request('setContextEvictions', { sessionId: 'h-xray-1', callIds: ['call-1', 42, 'call-2'] });
    assert.equal(updated.ok, true);
    assert.equal(updated.result.sessionId, 'h-xray-1');
    assert.deepEqual(updated.result.callIds, ['call-1', 'call-2']);
    assert.equal(updated.result.evictedCount, 2);
  });
});

test('setContextPins and compactSpan route pinIds and span boundaries to the host', async () => {
  await withBridge(async (bridge) => {
    const pinned = await bridge.request('setContextPins', { sessionId: 'h-xray-2', pinIds: ['tool:call-1', 99, 'msg:abc'] });
    assert.equal(pinned.ok, true);
    assert.equal(pinned.result.sessionId, 'h-xray-2');
    assert.deepEqual(pinned.result.pinIds, ['tool:call-1', 'msg:abc']);
    assert.equal(pinned.result.pinnedCount, 2);

    const compacted = await bridge.request('compactSpan', { sessionId: 'h-xray-2', startIndex: 0, endIndex: 3, instructions: 'Keep file paths' });
    assert.equal(compacted.ok, true);
    assert.deepEqual(compacted.result, { status: 'compacting', via: 'harness', sessionId: 'h-xray-2', startIndex: 0, endIndex: 3, instructions: 'Keep file paths' });
  });
});

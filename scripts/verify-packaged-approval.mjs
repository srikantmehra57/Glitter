#!/usr/bin/env node
// Exercise the bundled bridge and shell sandbox without launching the app.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { approvalCases, handoffReply, modelId, recoveryReply, startApprovalProvider } from '../tests/fixtures/delegated-approval-provider.mjs';

assert.equal(process.platform, 'darwin', 'This check requires macOS Seatbelt.');
assert.equal(process.argv.length, 3, 'Usage: node scripts/verify-packaged-approval.mjs /path/to/Glitter.app');
const app = resolve(process.argv[2]);
const runtime = join(app, 'Contents/MacOS/glitter-node');
const resources = join(app, 'Contents/Resources/glitter-harness');
const temporary = await realpath(await mkdtemp(join(tmpdir(), 'glitter-packaged-approval-')));
let provider;
let bridge;

function startBridge(workspaceRoot, env, providerKeys) {
  const child = spawn(runtime, [join(resources, 'index.js')], {
    cwd: workspaceRoot,
    env: { ...env, GLITTER_SNAPSHOT_BARRIER: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let childError;
  child.on('error', (error) => { childError ??= error; });
  child.stdin.on('error', (error) => { childError ??= error; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  const closed = new Promise((done) => child.once('close', (code) => {
    clearTimeout(timer);
    done(code);
  }));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const pending = [];
  async function receive(label, matches) {
    const index = pending.findIndex(matches);
    if (index >= 0) return pending.splice(index, 1)[0];
    while (true) {
      const { value, done } = await lines.next();
      assert.ok(!done, childError?.message ?? `Bridge exited or timed out waiting for ${label}.`);
      const frame = JSON.parse(value);
      assert.notEqual(frame.event, 'bridgeExit', frame.payload?.error);
      if (matches(frame)) return frame;
      pending.push(frame);
      assert.ok(pending.length <= 256, `Unexpected bridge traffic while waiting for ${label}.`);
    }
  }
  let sequence = 0;
  const send = (method, params) => {
    const id = `approval-smoke-${++sequence}`;
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    return id;
  };
  async function request(method, params) {
    const id = send(method, { ...params, providerKeys });
    const response = await receive(method, (frame) => frame.id === id);
    assert.equal(response.ok, true, `${method}: ${response.error}`);
    return response.result;
  }
  return {
    receive, send, request,
    close() {
      if (!child.stdin.writableEnded) child.stdin.end();
      return closed;
    },
  };
}

try {
  const workspaceRoot = join(temporary, 'workspace');
  const home = join(temporary, 'home');
  const harnessDir = join(home, 'harness');
  const env = { PATH: '/usr/bin:/bin', HOME: home, GLITTER_HARNESS_DIR: harnessDir };
  await mkdir(workspaceRoot);
  await mkdir(home);
  provider = await startApprovalProvider({ lifecycle: true });
  const { providerKeys } = provider;
  bridge = startBridge(workspaceRoot, env, providerKeys);
  const { receive, send, request } = bridge;
  const { isolation } = await request('startHost');
  assert.equal(isolation.osSandbox, 'enforced');
  const { sessionId } = await request('startSession', { workspaceRoot, modelId, approvalMode: 'promptUnmatched' });
  const childSessionIds = [];
  for (const { choiceId, file, description, command, taskId, shellId } of approvalCases) {
    const marker = join(workspaceRoot, file);
    const { turnId } = await request('sendTurn', { sessionId, text: `Delegate writing ${file}.` });
    async function next(...expected) {
      const frame = await receive(expected.join(' or '), (entry) => entry.payload?.turnId === turnId
        && ['approval', 'snapshotBarrier', 'turnCompleted'].includes(entry.event));
      assert.ok(expected.includes(frame.event), `Expected ${expected.join(' or ')}, got ${frame.event}: ${JSON.stringify(frame.payload)}`);
      assert.equal(frame.payload.sessionId, sessionId);
      return frame;
    }
    async function acknowledge(checkpoint, callId) {
      assert.ok(checkpoint.itemId.endsWith(`:tool:${callId}`), `Unexpected checkpoint for ${checkpoint.itemId}`);
      await assert.rejects(readFile(marker), { code: 'ENOENT' });
      // Stand in for Tauri's acknowledgement, not native snapshot capture.
      send('snapshotBarrierAck', { barrierId: checkpoint.barrierId });
    }
    let asked = await next('approval', 'snapshotBarrier');
    if (asked.event === 'snapshotBarrier') {
      await acknowledge(asked.payload, taskId);
      asked = await next('approval');
    }
    const approval = asked.payload;
    assert.equal(approval.delegatedTask, description);
    assert.equal(approval.toolName, 'bash');
    assert.equal(JSON.parse(approval.rawArgs).command, command);
    assert.deepEqual(approval.availableChoices.map((choice) => choice.choiceId), ['allow-once', 'deny']);
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
    await request('decideApproval', { approvalId: approval.approvalId, choiceId });
    if (choiceId === 'allow-once') await acknowledge((await next('snapshotBarrier')).payload, shellId);
    const { payload: done } = await next('turnCompleted');
    assert.equal(done.outcome.params.terminal, 'completed');
    const receipt = await receive('completed child receipt', (frame) => (
      frame.event === 'item' && frame.payload.sessionId === sessionId && frame.payload.item.turnId === turnId
      && frame.payload.item.kind === 'subagent' && frame.payload.item.status === 'completed'
    ));
    childSessionIds.push(receipt.payload.item.childSessionId);
    if (choiceId === 'allow-once') {
      assert.equal(await readFile(marker, 'utf8'), 'checked');
    } else {
      await assert.rejects(readFile(marker), { code: 'ENOENT' });
    }
  }
  console.log('PASS: packaged bridge routed delegated shell approvals to the parent; Allow once ran, Deny did not.');

  const cli = promisify(execFile);
  async function runCli(...args) {
    try {
      const running = cli(runtime, [join(resources, 'cli.js'), '--no-keychain', ...args], {
        cwd: workspaceRoot,
        env: {
          ...env,
          ANTHROPIC_API_KEY: 'local-fixture-key',
          ANTHROPIC_BASE_URL: providerKeys['custom-1'].baseUrl,
        },
        timeout: 10_000,
      });
      running.child.stdin.end();
      return { code: 0, ...await running };
    } catch (error) {
      if (!Number.isInteger(error.code) || error.killed) throw error;
      return error;
    }
  }
  const continuation = ['--resume', sessionId, '--model', 'anthropic/claude-fixture', '-p', 'Continue in the CLI.', '--output-format', 'json'];
  const chatCallsBeforeRefusal = provider.chatCalls;
  const refused = await runCli(...continuation);
  assert.equal(refused.code, 1, refused.stderr);
  assert.match(refused.stderr, /open in another Glitter process/);
  assert.equal(provider.chatCalls, chatCallsBeforeRefusal, 'The refused CLI must not call the provider.');
  assert.equal((await request('closeSession', { sessionId })).closed, true);
  const continued = await runCli(...continuation);
  assert.equal(continued.code, 0, continued.stderr);
  const result = JSON.parse(continued.stdout);
  assert.equal(result.sessionId, sessionId);
  assert.equal(result.outcome, 'completed');
  assert.equal(result.text, handoffReply);
  await request('resumeSession', { sessionId, workspaceRoot });
  const exported = await request('exportSession', { sessionId, workspaceRoot });
  assert.ok(exported.markdown.includes('Delegate writing allowed.txt.'), 'The original bridge turn survives the handoff.');
  assert.ok(exported.markdown.includes(handoffReply), 'The bridge sees the CLI turn in the same thread.');
  console.log('PASS: bundled CLI could not resume a bridge-owned thread; after close it continued the same thread.');

  const { sessionId: kept } = await request('startSession', { workspaceRoot, modelId });
  const { turnId: keptTurn } = await request('sendTurn', { sessionId: kept, text: 'Leave a message for the recovery check.' });
  const keptDone = await receive('surviving thread completion', (frame) => (
    frame.event === 'turnCompleted' && frame.payload.sessionId === kept && frame.payload.turnId === keptTurn
  ));
  assert.equal(keptDone.payload.outcome.params.terminal, 'completed');
  assert.ok(provider.finished(), 'Expected every fixture response to be used.');
  const keptExport = await request('exportSession', { sessionId: kept, workspaceRoot });
  assert.ok(keptExport.markdown.includes(recoveryReply));
  const removed = [sessionId, ...childSessionIds];
  const log = (id) => {
    assert.match(id, /^h-[a-z0-9-]{8,64}$/);
    return join(harnessDir, 'sessions', `${id}.jsonl`);
  };
  assert.equal(new Set(removed).size, 1 + approvalCases.length, 'Every delegated turn must produce its own child.');
  const indexRows = async (file) => JSON.parse(await readFile(join(harnessDir, file), 'utf8'));
  const before = await indexRows('index.json');
  for (const childId of childSessionIds) {
    assert.equal(before.find((row) => row.sessionId === childId)?.delegation?.parentSessionId, sessionId);
  }
  for (const id of removed) assert.ok((await readFile(log(id))).length > 0);
  const keptLog = await readFile(log(kept));
  assert.equal((await request('deleteSession', { sessionId, workspaceRoot })).deleted, true);
  for (const id of removed) await assert.rejects(readFile(log(id)), { code: 'ENOENT' });
  assert.deepEqual(await readFile(log(kept)), keptLog);
  for (const file of ['index.json', 'index.json.bak']) {
    assert.deepEqual((await indexRows(file)).map((row) => row.sessionId), [kept]);
  }
  const { sessions } = await request('listSessions', { workspaceRoot });
  assert.deepEqual(sessions.map((row) => row.sessionId), [kept]);
  async function expectCliListsSurvivor() {
    const listing = await runCli('sessions');
    assert.equal(listing.code, 0, listing.stderr);
    assert.deepEqual(listing.stdout.trim().split('\n').map((line) => line.split(/\s+/, 1)[0]), [kept]);
  }
  await expectCliListsSurvivor();
  assert.equal(await readFile(join(workspaceRoot, 'allowed.txt'), 'utf8'), 'checked', 'Deleting a conversation must not alter workspace files.');
  console.log('PASS: packaged delete removed the parent and child logs and index rows, leaving the sibling and workspace intact.');

  assert.equal(await bridge.close(), 0, 'Bridge failed to shut down cleanly.');
  const backup = await indexRows('index.json.bak');
  const damaged = Buffer.from('{incomplete fixture index');
  await writeFile(join(harnessDir, 'index.json'), damaged);
  bridge = startBridge(workspaceRoot, env, providerKeys);
  const recovered = await bridge.request('listSessions', { workspaceRoot });
  assert.deepEqual(recovered.sessions.map((row) => row.sessionId), [kept]);
  const notice = await bridge.receive('storage recovery warning', (frame) => (
    frame.event === 'agentNotice' && frame.payload.scope === 'storage' && frame.payload.level === 'warning'
  ));
  assert.match(notice.payload.message, /restored from its last good copy/);
  assert.deepEqual(await indexRows('index.json'), backup, 'A read repairs the on-disk index.');
  assert.deepEqual(await indexRows('index.json.bak'), backup);
  const quarantined = (await readdir(harnessDir)).filter((name) => name.startsWith('index.json.corrupt-'));
  assert.equal(quarantined.length, 1);
  assert.deepEqual(await readFile(join(harnessDir, quarantined[0])), damaged);
  assert.deepEqual(await readFile(log(kept)), keptLog);
  const reopened = await bridge.request('exportSession', { sessionId: kept, workspaceRoot });
  assert.equal(reopened.markdown, keptExport.markdown);
  for (const id of removed) await assert.rejects(readFile(log(id)), { code: 'ENOENT' });
  await expectCliListsSurvivor();
  assert.equal(await bridge.close(), 0, 'Recovered bridge failed to shut down cleanly.');
  console.log('PASS: a fresh packaged bridge repaired the index, preserved the damaged copy and transcript, and did not resurrect deleted threads.');
  console.log('Not covered: desktop interactions, native snapshot capture, or a live provider.');
} finally {
  await bridge?.close();
  await provider?.close();
  await rm(temporary, { recursive: true, force: true });
}

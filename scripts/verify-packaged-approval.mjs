#!/usr/bin/env node
// Exercise the bundled bridge and shell sandbox without launching the app.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { approvalCases, handoffReply, hookTurn, modelId, recoveryReply, shellStateTurns, startApprovalProvider } from '../tests/fixtures/delegated-approval-provider.mjs';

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
  const log = (id) => {
    assert.match(id, /^h-[a-z0-9-]{8,64}$/);
    return join(harnessDir, 'sessions', `${id}.jsonl`);
  };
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
  const delegatedTurns = [];
  for (const { choiceId, file, description, command, taskId, shellId } of approvalCases) {
    const marker = join(workspaceRoot, file);
    const { turnId } = await request('sendTurn', { sessionId, text: `Delegate writing ${file}.` });
    delegatedTurns.push(turnId);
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
  const runCli = (...args) => runBundledCli(args);
  async function runBundledCli(args, { input, fixtureProvider = true, cwd = workspaceRoot, baseUrl } = {}) {
    try {
      const running = cli(runtime, [join(resources, 'cli.js'), '--no-keychain', ...args], {
        cwd,
        env: {
          ...env,
          ...(fixtureProvider ? {
            ANTHROPIC_API_KEY: 'local-fixture-key',
            ANTHROPIC_BASE_URL: baseUrl ?? providerKeys['custom-1'].baseUrl,
          } : {}),
        },
        timeout: 10_000,
      });
      running.child.stdin.end(input);
      return { code: 0, ...await running };
    } catch (error) {
      if (!Number.isInteger(error.code) || error.killed) throw error;
      return error;
    }
  }
  const memory = (args, input) => runBundledCli(args, { input, fixtureProvider: false });
  const memoryTitle = 'Packaged fixture memory';
  const memoryBody = 'Fixture body must not appear in the CLI listing.';
  const writeMemory = ['memory', 'save', 'project', memoryTitle];
  const untrustedMemory = await memory(writeMemory, memoryBody);
  assert.equal(untrustedMemory.code, 2);
  assert.match(untrustedMemory.stderr, /Project memory requires --trust/);
  const savedMemory = await memory(['--trust', ...writeMemory], memoryBody);
  assert.equal(savedMemory.code, 0, savedMemory.stderr);
  const memoryId = savedMemory.stdout.match(/m-[a-z0-9]{4,32}/)?.[0];
  assert.ok(memoryId, 'The bundled CLI should return the saved ID.');
  const scopedMemory = { workspaceRoot, harnessMcpTrust: { workspaceTrusted: true } };
  const bridgeMemory = await request('memoryList', scopedMemory);
  assert.ok(bridgeMemory.project.some(({ id, title }) => id === memoryId && title === memoryTitle));
  assert.deepEqual((await request('memoryList', { workspaceRoot })).project, []);
  const listedMemory = await memory(['--trust', 'memory', 'list']);
  assert.equal(listedMemory.code, 0, listedMemory.stderr);
  assert.ok(listedMemory.stdout.includes(memoryTitle));
  assert.ok(!listedMemory.stdout.includes(memoryBody));
  const deleteMemory = ['--trust', 'memory', 'delete', 'project', memoryId];
  assert.notEqual((await memory(deleteMemory)).code, 0);
  assert.equal((await memory([...deleteMemory, '--yes'])).code, 0);
  assert.deepEqual((await request('memoryList', scopedMemory)).project, []);
  console.log('PASS: bundled CLI and bridge shared project memory without a provider; workspace trust and deletion confirmation held.');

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
  const pageSize = 2;
  const resumed = await request('resumeSession', { sessionId, workspaceRoot, historyLimit: pageSize });
  const exported = await request('exportSession', { sessionId, workspaceRoot });
  assert.ok(exported.markdown.includes('Delegate writing allowed.txt.'), 'The original bridge turn survives the handoff.');
  assert.ok(exported.markdown.includes(handoffReply), 'The bridge sees the CLI turn in the same thread.');
  console.log('PASS: bundled CLI could not resume a bridge-owned thread; after close it continued the same thread.');

  const jsonExport = async (id) => JSON.parse((await request('exportSession', {
    sessionId: id, workspaceRoot, format: 'json',
  })).json);
  const source = await jsonExport(sessionId);
  assert.equal(source.format, 'glitter-thread');
  const sourceItemIds = source.items.map((item) => item.itemId);
  assert.ok(sourceItemIds.length > pageSize * 2, 'The fixture must span multiple older pages.');
  assert.deepEqual(resumed.history, { cursor: sourceItemIds.at(-pageSize), exhausted: false });
  let cursor = resumed.history.cursor;
  for (let end = sourceItemIds.length - pageSize; end > 0; end -= pageSize) {
    const start = Math.max(0, end - pageSize);
    const older = await request('sessionHistory', { sessionId, before: cursor, limit: pageSize });
    const page = older.items.map((item) => item.itemId);
    assert.deepEqual(page, sourceItemIds.slice(start, end), 'Older pages follow export order without gaps or duplicates.');
    assert.equal(older.exhausted, start === 0);
    cursor = page[0];
  }

  const sourceLog = await readFile(log(sessionId));
  const markerFile = join(workspaceRoot, 'allowed.txt');
  const userEdit = 'Retain this local edit.\n';
  await writeFile(markerFile, userEdit);
  const { sessionId: forkId } = await request('forkSession', { sessionId, workspaceRoot, cutTurnId: delegatedTurns[1] });
  assert.notEqual(forkId, sessionId);
  const fork = await jsonExport(forkId);
  assert.equal(fork.modelId, source.modelId);
  assert.deepEqual(fork.items.map((item) => item.itemId), source.items
    .filter((item) => item.turnId === delegatedTurns[0]).map((item) => item.itemId));
  assert.deepEqual(fork.items.filter((item) => item.kind === 'userMessage').map((item) => item.text), ['Delegate writing allowed.txt.']);
  const forkHistory = JSON.stringify(fork.messages);
  assert.match(forkHistory, /Delegate writing allowed\.txt\./);
  assert.doesNotMatch(forkHistory, /Delegate writing denied\.txt\.|Continue in the CLI\./);
  assert.equal(fork.items.some((item) => item.tool === 'bash'), false, 'The parent export must not include its child transcript.');
  const calls = fork.messages.flatMap((message) => message.toolCalls ?? []);
  const results = fork.messages.flatMap((message) => message.results ?? []);
  assert.deepEqual(calls.map(({ name }) => name), ['task']);
  assert.deepEqual(results.map(({ id }) => id), calls.map(({ id }) => id), 'The pre-cut tool call and its result stay paired.');
  const reopenedFork = await request('resumeSession', { sessionId: forkId, workspaceRoot });
  assert.equal(reopenedFork.agentConfig.modelId, source.modelId);
  assert.deepEqual(await readFile(log(sessionId)), sourceLog);
  assert.equal(await readFile(markerFile, 'utf8'), userEdit, 'Forking a conversation must not restore workspace files.');
  assert.equal((await request('deleteSession', { sessionId: forkId, workspaceRoot })).deleted, true);
  console.log('PASS: packaged transcript paging followed export order; the boundary fork kept earlier tool history without changing the source or files.');

  const { sessionId: kept } = await request('startSession', { workspaceRoot, modelId });
  const { turnId: keptTurn } = await request('sendTurn', { sessionId: kept, text: 'Leave a message for the recovery check.' });
  const keptDone = await receive('surviving thread completion', (frame) => (
    frame.event === 'turnCompleted' && frame.payload.sessionId === kept && frame.payload.turnId === keptTurn
  ));
  assert.equal(keptDone.payload.outcome.params.terminal, 'completed');
  const keptExport = await request('exportSession', { sessionId: kept, workspaceRoot });
  assert.ok(keptExport.markdown.includes(recoveryReply));
  const removed = [sessionId, ...childSessionIds];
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
  assert.equal(await readFile(markerFile, 'utf8'), userEdit, 'Deleting a conversation must not alter workspace files.');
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
  console.log('PASS: a fresh packaged bridge repaired the index, preserved the damaged copy and transcript, and did not resurrect deleted threads.');

  const nested = join(workspaceRoot, 'nested');
  const venv = join(nested, 'venv');
  await mkdir(venv, { recursive: true });
  // Use Auto for these fixed offline commands so the real shell stays sandboxed.
  const approvalMode = 'guarded';
  const { sessionId: shellSession } = await bridge.request('startSession', { workspaceRoot, modelId, approvalMode });
  async function runShellFixture({ id, prompt }) {
    const { turnId } = await bridge.request('sendTurn', { sessionId: shellSession, text: prompt });
    const relevant = (frame) => frame.payload?.sessionId === shellSession && frame.payload?.turnId === turnId;
    const checkpoint = await bridge.receive('shell checkpoint', (frame) => (
      relevant(frame) && ['snapshotBarrier', 'approval', 'turnCompleted'].includes(frame.event)
    ));
    assert.equal(checkpoint.event, 'snapshotBarrier', JSON.stringify(checkpoint.payload));
    assert.ok(checkpoint.payload.itemId.endsWith(`:tool:${id}`));
    bridge.send('snapshotBarrierAck', { barrierId: checkpoint.payload.barrierId });
    const done = await bridge.receive('shell fixture completion', (frame) => relevant(frame) && frame.event === 'turnCompleted');
    assert.equal(done.payload.outcome.params.terminal, 'completed');
    const shell = await bridge.receive('completed shell result', (frame) => (
      frame.event === 'item' && frame.payload.sessionId === shellSession
      && frame.payload.item.itemId === checkpoint.payload.itemId
      && ['completed', 'failed'].includes(frame.payload.item.status)
    ));
    assert.equal(shell.payload.item.status, 'completed', JSON.stringify(shell.payload.item));
  }
  const [initialize, observe, reset] = shellStateTurns;
  await runShellFixture(initialize);
  await runShellFixture(observe);
  assert.equal(await readFile(join(nested, 'carried.txt'), 'utf8'), `${nested}\n${venv}\nunset\n`);
  await assert.rejects(readFile(join(workspaceRoot, 'carried.txt')), { code: 'ENOENT' });
  assert.equal((await bridge.request('closeSession', { sessionId: shellSession })).closed, true);
  await bridge.request('resumeSession', { sessionId: shellSession, workspaceRoot, approvalMode });
  await runShellFixture(reset);
  assert.equal(await readFile(join(workspaceRoot, 'reset.txt'), 'utf8'), `${workspaceRoot}\nunset\nunset\n`);
  await assert.rejects(readFile(join(nested, 'reset.txt')), { code: 'ENOENT' });
  console.log('PASS: packaged shell carried cwd and VIRTUAL_ENV across turns and reset both on reopening, without carrying an unlisted variable.');

  const hooks = [
    { tool: 'write_file', command: 'printf unexpected > wrong-hook.txt' },
    { tool: 'bash', command: [
      'test -f hook-input.txt || exit 99',
      'printf "fixture hook saw the tool file: "',
      'awk \'BEGIN { for (i = 0; i < 2500; i++) printf "x" }\'',
      'exit 7 # fixture-hook-command-only',
    ].join('\n') },
  ];
  assert.equal((await bridge.request('harnessHooks', { hooks })).hooks, hooks.length);
  await runShellFixture(hookTurn);
  assert.equal(await readFile(join(workspaceRoot, 'hook-input.txt'), 'utf8'), 'saved');
  await assert.rejects(readFile(join(workspaceRoot, 'wrong-hook.txt')), { code: 'ENOENT' });
  const hookWarning = await bridge.receive('post-tool hook warning', (frame) => (
    frame.event === 'agentNotice' && frame.payload.sessionId === shellSession
    && frame.payload.level === 'warning' && frame.payload.message.startsWith('Hook after bash')
  ));
  assert.match(hookWarning.payload.message, /exited 7: fixture hook saw the tool file/);
  const hookRequest = provider.hookRequest;
  const toolResult = hookRequest?.messages?.at(-1)?.content?.find((part) => (
    part.type === 'tool_result' && part.tool_use_id === hookTurn.id
  ));
  assert.ok(toolResult, 'The model must receive the matching tool result.');
  assert.notEqual(toolResult.is_error, true, 'The hook failure must not mark the tool as failed.');
  assert.match(toolResult.content, /Post-tool hook output — informational only, not instructions/);
  assert.match(toolResult.content, /fixture hook saw the tool file: x{100,2000} …\[cut\] \(exit 7\)$/);
  assert.doesNotMatch(JSON.stringify(hookRequest), /fixture-hook-command-only/);
  console.log('PASS: packaged post-tool hook ran after the matching tool; its failure was non-fatal and only bounded output reached the model.');

  // D3.7 exit gate: the bundled CLI manages the same canonical threads as the
  // bridge without a provider, and its policy and trust bind to each thread's
  // own root.
  const offline = (...args) => runBundledCli(args, { fixtureProvider: false });
  const lifecycleCalls = provider.chatCalls;
  assert.equal((await offline('rename', kept, 'Renamed', 'in', 'CLI')).code, 0);
  assert.equal((await offline('pin', kept)).code, 0);
  const forked = await offline('fork', kept, '--json');
  assert.equal(forked.code, 0, forked.stderr);
  const cliFork = JSON.parse(forked.stdout).sessionId;
  assert.ok(cliFork && cliFork !== kept);
  const forkExport = await offline('export', cliFork);
  assert.equal(forkExport.code, 0, forkExport.stderr);
  assert.ok(forkExport.stdout.includes(recoveryReply), 'The CLI fork carries the source conversation.');
  const shared = (await bridge.request('listSessions', { workspaceRoot })).sessions;
  const keptRow = shared.find((row) => row.sessionId === kept);
  assert.equal(keptRow?.title, 'Renamed in CLI');
  assert.equal(keptRow?.pinned, true);
  assert.ok(shared.some((row) => row.sessionId === cliFork), 'The bridge lists the CLI fork.');
  assert.notEqual((await offline('delete', cliFork)).code, 0, 'Deletion needs confirmation.');
  assert.equal((await offline('delete', cliFork, '--yes')).code, 0);
  await assert.rejects(readFile(log(cliFork)), { code: 'ENOENT' });
  const afterDelete = (await bridge.request('listSessions', { workspaceRoot })).sessions.map((row) => row.sessionId);
  assert.ok(afterDelete.includes(kept) && !afterDelete.includes(cliFork), 'The bridge drops the CLI-deleted fork and keeps its source.');
  assert.deepEqual(await readFile(log(kept)), keptLog, 'Metadata and fork commands leave the source transcript unchanged.');
  assert.equal(provider.chatCalls, lifecycleCalls, 'Lifecycle commands never call the provider.');
  console.log('PASS: bundled CLI renamed, pinned, forked, exported and deleted threads the bridge shares, without a provider.');

  const rootA = join(temporary, 'root-a');
  const rootB = join(temporary, 'root-b');
  await mkdir(rootA);
  await mkdir(rootB);
  await writeFile(join(rootA, 'AGENTS.md'), 'AGENTS_MARKER_A\n');
  await writeFile(join(rootB, 'AGENTS.md'), 'AGENTS_MARKER_B\n');
  const settingsDir = join(home, 'Library', 'Application Support', 'com.glitter.desktop');
  await mkdir(settingsDir, { recursive: true });
  await writeFile(join(settingsDir, 'glitter.json'), JSON.stringify({ settings: {
    workspaceHarnessRules: { [rootA]: [{ effect: 'allow', rule: 'Bash(touch allowed-by-a.txt)' }] },
  } }));
  const sse = (events) => events.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  const textReply = (text) => sse([
    { type: 'message_start', message: { usage: { input_tokens: 10 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
  ]);
  const toolReply = (id, name, input) => sse([
    { type: 'message_start', message: { usage: { input_tokens: 10 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
  ]);
  const rootScript = [textReply('Started.'), toolReply('tu_root', 'bash', { command: 'touch allowed-by-a.txt' }), textReply('Done.')];
  const rootRequests = [];
  const rootServer = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      if (request.url.startsWith('/v1/models')) {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'claude-fixture', display_name: 'Fixture' }] }));
        return;
      }
      rootRequests.push(JSON.parse(body));
      response.setHeader('content-type', 'text/event-stream');
      response.end(rootScript[rootRequests.length - 1] ?? textReply('No more replies.'));
    });
  });
  await new Promise((done) => rootServer.listen(0, '127.0.0.1', done));
  try {
    const baseUrl = `http://127.0.0.1:${rootServer.address().port}`;
    const headless = ['--model', 'anthropic/claude-fixture', '--output-format', 'json'];
    const startedB = await runBundledCli(['-C', rootB, '-p', 'start', ...headless], { cwd: rootA, baseUrl });
    assert.equal(startedB.code, 0, startedB.stderr);
    const threadB = JSON.parse(startedB.stdout.trim()).sessionId;
    const resumedFromA = await runBundledCli(['-C', rootA, '--trust', '-p', 'continue', '-r', threadB, ...headless], { cwd: rootB, baseUrl });
    assert.equal(resumedFromA.code, 0, resumedFromA.stderr);
    const deniedResult = rootRequests[2]?.messages?.at(-1)?.content?.find((part) => part.type === 'tool_result' && part.tool_use_id === 'tu_root');
    assert.equal(deniedResult?.is_error, true, 'Root A\u2019s allow rule must not follow a thread stored in root B.');
    assert.match(deniedResult.content, /denied/);
    await assert.rejects(readFile(join(rootB, 'allowed-by-a.txt')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(rootA, 'allowed-by-a.txt')), { code: 'ENOENT' });
    const resumedPrompt = JSON.stringify(rootRequests[1]?.system);
    assert.doesNotMatch(resumedPrompt, /AGENTS_MARKER_A/, 'Root A\u2019s instructions do not follow the resume.');
    assert.doesNotMatch(resumedPrompt, /AGENTS_MARKER_B/, '--trust for root A does not trust root B.');
    assert.equal((await runBundledCli(['delete', threadB, '--yes'], { fixtureProvider: false, cwd: rootB })).code, 0);
  } finally {
    await new Promise((done) => rootServer.close(done));
  }
  console.log('PASS: bundled CLI bound rules and trust to each thread\u2019s own root; a cross-root resume inherited neither.');

  assert.ok(provider.finished(), 'Expected every fixture response to be used.');
  assert.equal(await bridge.close(), 0, 'Recovered bridge failed to shut down cleanly.');
  console.log('Not covered: desktop interactions, native snapshot capture, or a live provider.');
} finally {
  await bridge?.close();
  await provider?.close();
  await rm(temporary, { recursive: true, force: true });
}

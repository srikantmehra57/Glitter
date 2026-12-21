// Harness tests: Session lifecycle: start, resume, fork, delete, queueing, steering, Stop and checklists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  temporary,
  HarnessHost,
  SessionStore,
  repairHistory,
  interruptedOutput,
  retryBudgetOpen,
  sse,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  orchestratorRoles,
  seedProbes,
  settled,
  until,
  seededStore,
  watchRejections,
  turnEnds,
  notices,
} from './helpers/harness.mjs';

test('a stopped turn\'s unanswered tool calls are filled in before the next request', () => {
  const repaired = repairHistory([
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 't1', name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'text', text: 'again' }] },
  ]);
  assert.deepEqual(repaired.map((message) => message.role), ['user', 'assistant', 'tool', 'user']);
  assert.equal(repaired[2].results[0].id, 't1');
  assert.match(repaired[2].results[0].output, /interrupted before it started/);
  const started = repairHistory([
    { role: 'assistant', text: '', toolCalls: [{ id: 't2', name: 'bash', input: {}, started: true }] },
  ]);
  assert.match(started[1].results[0].output, /outcome is unknown/);
  assert.match(started[1].results[0].output, /Do not retry blindly/);
});

test('thread deletion removes persisted descendants and survives index recovery', async () => {
  const root = await workspace();
  const directory = await seededStore();
  const store = new SessionStore(directory);
  const { instance } = host(async () => { throw new Error('no provider call expected'); }, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const parent = await store.meta(sessionId);
  const child = { ...parent, sessionId: 'h-delete-child', delegation: { parentSessionId: sessionId, depth: 1, profile: 'delegate', approvalMode: 'guarded', planMode: false } };
  const leaf = { ...child, sessionId: 'h-delete-leaf', delegation: { ...child.delegation, parentSessionId: child.sessionId, depth: 2 } };
  const other = { ...parent, sessionId: 'h-keep-thread' };
  for (const meta of [child, leaf, other]) {
    await store.create(meta);
    await store.append(meta.sessionId, [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'saved' }] } }]);
  }
  await assert.rejects(instance.deleteSession({ sessionId, workspaceRoot: '/wrong' }), /does not belong/);
  const deleted = await instance.deleteSession({ sessionId, workspaceRoot: root });
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.receipt.state, 'complete');
  assert.deepEqual(new Set(deleted.receipt.sessionIds), new Set([sessionId, child.sessionId, leaf.sessionId]));
  assert.deepEqual((await store.list()).map((meta) => meta.sessionId), ['h-keep-thread']);
  for (const id of [sessionId, child.sessionId, leaf.sessionId]) await assert.rejects(stat(join(directory, 'sessions', `${id}.jsonl`)), { code: 'ENOENT' });
  await writeFile(join(directory, 'index.json'), '{broken');
  assert.deepEqual((await new SessionStore(directory).list()).map((meta) => meta.sessionId), ['h-keep-thread'], 'backup recovery must not resurrect deleted sessions');
  const again = await instance.deleteSession({ sessionId, workspaceRoot: root });
  assert.equal(again.deleted, true);
  assert.deepEqual(again.receipt, deleted.receipt, 'a repeated deletion returns the same receipt');
  await assert.rejects(store.create({ ...parent, sessionId }), /permanently deleted/, 'a tombstone cannot be recreated');
});

test('host start replays completed deletion receipts for native and desktop cleanup', async () => {
  const root = await workspace();
  const directory = await seededStore();
  const firstStore = new SessionStore(directory);
  const first = host(async () => { throw new Error('no provider call expected'); }, firstStore);
  const { sessionId } = await first.instance.startSession({ workspaceRoot: root, nativeManaged: true });
  const deleted = await first.instance.deleteSession({ sessionId, workspaceRoot: root });
  const second = host(async () => { throw new Error('no provider call expected'); }, new SessionStore(directory));
  await second.instance.start();
  const replayed = second.events.find(({ event }) => event === 'threadDeleted');
  assert.equal(replayed.payload.receipt.receiptId, deleted.receipt.receiptId);
  assert.deepEqual(replayed.payload.receipt.sessionIds, [sessionId]);
  assert.equal(replayed.payload.receipt.nativeManaged, true);
  assert.deepEqual(replayed.payload.remainingWorkspaceRoots, []);
});

test('shared session metadata is authoritative and migration only fills absent fields', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance } = host(async () => { throw new Error('no provider call expected'); }, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.setSessionMetadata({ sessionId, workspaceRoot: root, title: 'Shared title', customTitle: true, pinned: true, archived: true, order: 42 });
  const row = (await instance.listSessions(root)).sessions.find((entry) => entry.sessionId === sessionId);
  assert.equal(row.title, 'Shared title');
  assert.equal(row.customTitle, true);
  assert.equal(row.pinned, true);
  assert.equal(row.archived, true);
  assert.equal(row.order, 42);
  await instance.setSessionMetadata({ sessionId, workspaceRoot: root, title: 'Stale migration', pinned: false, archived: false, order: 1, onlyIfAbsent: true });
  const unchanged = (await instance.listSessions(root)).sessions.find((entry) => entry.sessionId === sessionId);
  assert.equal(unchanged.title, 'Shared title');
  assert.equal(unchanged.pinned, true);
  assert.equal(unchanged.archived, true);
  assert.equal(unchanged.order, 42);
  await instance.setSessionMetadata({ sessionId, workspaceRoot: root, pinned: false, archived: false });
  assert.equal((await store.meta(sessionId)).pinned, false);
  await assert.rejects(instance.setSessionMetadata({ sessionId, workspaceRoot: '/wrong', title: 'Nope' }), /another workspace/);
  await assert.rejects(instance.setSessionMetadata({ sessionId, workspaceRoot: root, title: 'bad\u0001title' }), /control characters/);
});

test('deletion waits for an active turn to settle before removing its log', async () => {
  const root = await workspace();
  const directory = await seededStore();
  const store = new SessionStore(directory);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let started = false;
  const { fetchImpl } = anthropicStub([() => toolReply('w1', 'write_file', { path: 'new.txt', content: 'must not land' })]);
  const { instance } = host(fetchImpl, store, { beforeTool: async () => { started = true; await held; } });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'guarded' });
  await instance.sendTurn({ sessionId, text: 'write' });
  for (let n = 0; n < 400 && !started; n += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(started, true);
  let deleted = false;
  const deletion = instance.deleteSession({ sessionId, workspaceRoot: root }).then(() => { deleted = true; });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(deleted, false);
  assert.ok(await stat(join(directory, 'sessions', `${sessionId}.jsonl`)));
  release();
  await deletion;
  await store.settled();
  await assert.rejects(stat(join(directory, 'sessions', `${sessionId}.jsonl`)), { code: 'ENOENT' });
  await assert.rejects(stat(join(root, 'new.txt')), { code: 'ENOENT' });
  assert.deepEqual((await instance.listSessions(root)).sessions, []);
});

test('fork clones the settled history into a new idle thread without mutating the source', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub(Array.from({ length: 12 }, () => () => textReply('reply')));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  for (const text of ['first request', 'second request']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  await store.update(sessionId, { title: 'Original' });
  const sourceBefore = await store.read(sessionId);
  const forked = await instance.forkSession({ sessionId, workspaceRoot: root });
  assert.notEqual(forked.sessionId, sessionId);
  const sourceMeta = await store.meta(sessionId);
  const forkMeta = await store.meta(forked.sessionId);
  assert.equal(forkMeta.workspaceRoot, root);
  assert.equal(forkMeta.modelId, sourceMeta.modelId);
  assert.equal(forkMeta.title, 'Original (fork)');
  assert.ok(!forkMeta.delegation && !forkMeta.orchestrator);
  const forkedRead = await store.read(forked.sessionId);
  assert.deepEqual(forkedRead.messages, sourceBefore.messages, 'the model history is cloned');
  assert.equal(forkedRead.items.length, sourceBefore.items.length, 'the transcript is cloned');
  assert.deepEqual((await store.read(sessionId)).messages, sourceBefore.messages, 'the source is unchanged');
  await instance.resumeSession({ sessionId: forked.sessionId, workspaceRoot: root });
  events.length = 0;
  await instance.sendTurn({ sessionId: forked.sessionId, text: 'third request' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.match(JSON.stringify((await store.read(forked.sessionId)).messages), /third request/);
  assert.doesNotMatch(JSON.stringify((await store.read(sessionId)).messages), /third request/, 'the fork continues independently');
  await instance.stop();
});

test('fork refuses a foreign workspace, a missing thread and a delegated child', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance } = host(async () => sse(textReply('ok')), store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await assert.rejects(instance.forkSession({ sessionId, workspaceRoot: '/wrong' }), /another workspace/);
  await assert.rejects(instance.forkSession({ sessionId: 'h-missing-thread', workspaceRoot: root }), /no longer on this device/);
  const parent = await store.meta(sessionId);
  const childId = 'h-fork-child';
  await store.create({ ...parent, sessionId: childId, delegation: { parentSessionId: sessionId, depth: 1, profile: 'delegate', approvalMode: 'guarded', planMode: false } });
  await assert.rejects(instance.forkSession({ sessionId: childId, workspaceRoot: root }), /delegated child/);
  await instance.stop();
});

test('D3.4: a delegated child forks into its own visible thread through its parent', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance } = host(anthropicStub([() => textReply('child done')]).fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const child = await instance.delegate(
    { sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 },
    { description: 'Investigate', prompt: 'Investigate the workspace.' },
  );
  const forked = await instance.forkSession({ sessionId, workspaceRoot: root, childSessionId: child.childSessionId });
  const forkMeta = await store.meta(forked.sessionId);
  assert.ok(!forkMeta.delegation, 'the fork is a visible manual thread');
  assert.equal(forkMeta.title, 'Investigate (fork)');
  const forkRead = await store.read(forked.sessionId);
  assert.equal(forkRead.delegation, undefined, 'the delegation record is not cloned');
  assert.deepEqual(forkRead.messages.map((message) => message.role), ['user', 'assistant'], 'the child conversation is cloned');
  assert.equal((await store.meta(child.childSessionId)).delegation.parentSessionId, sessionId, 'the child is unchanged');
  assert.deepEqual(
    (await instance.listSessions(root)).sessions.map((row) => row.sessionId).sort(),
    [sessionId, forked.sessionId].sort(),
    'the child stays hidden and the fork is listed',
  );
  await instance.resumeSession({ sessionId: forked.sessionId, workspaceRoot: root });
  await assert.rejects(instance.forkSession({ sessionId: 'h-someone-else', workspaceRoot: root, childSessionId: child.childSessionId }), /not a delegated child/);
  await assert.rejects(instance.forkSession({ sessionId, workspaceRoot: root, childSessionId: sessionId }), /not a delegated child/);
  await instance.stop();
});

test('D4.13: a side chat is hidden, read-only, and discarded without touching its source', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(anthropicStub(Array.from({ length: 4 }, () => () => textReply('ok'))).fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'first question' });
  await settled(events, 1);
  const side = await instance.forkSession({ sessionId, workspaceRoot: root, sideChat: true });
  const meta = await store.meta(side.sessionId);
  assert.equal(meta.sideChat, true);
  assert.equal(meta.mode, 'plan');
  assert.match(meta.title, /^Side chat · /);
  assert.deepEqual((await instance.listSessions(root)).sessions.map((row) => row.sessionId), [sessionId], 'the side chat is hidden from the sidebar');
  const resumed = await instance.resumeSession({ sessionId: side.sessionId, workspaceRoot: root });
  assert.equal(resumed.agentConfig.mode, 'plan');
  await assert.rejects(instance.setMode(side.sessionId, 'build'), /read-only/);
  assert.match(JSON.stringify((await store.read(side.sessionId)).messages), /first question/, 'the source conversation is cloned');
  await instance.sendTurn({ sessionId: side.sessionId, text: 'why?' });
  await settled(events, 2);
  assert.match(JSON.stringify((await store.read(side.sessionId)).messages), /why\?/);
  assert.doesNotMatch(JSON.stringify((await store.read(sessionId)).messages), /why\?/, 'the source is untouched');
  await instance.deleteSession({ sessionId: side.sessionId, workspaceRoot: root });
  assert.ok(await store.meta(sessionId), 'the source remains');
  await instance.stop();
});

test('5.1: forkSession cuts cleanly after one tool call and keeps parallel tool pairing valid', async () => {
  const root = await workspace();
  const branchRoot = await workspace();
  const store = new SessionStore(await seededStore());
  const parallelReply = [
    { type: 'message_start', message: { usage: { input_tokens: 100 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'c1', name: 'write_file' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ path: 'a.txt', content: 'first\n' }) } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'c2', name: 'write_file' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ path: 'b.txt', content: 'second\n' }) } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
    { type: 'message_stop' },
  ];
  const { instance, events } = host(anthropicStub([
    () => parallelReply,
    () => textReply('both written'),
  ]).fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'write both files' });
  await settled(events, 1);
  const sourceBefore = await readFile(join(store.sessionsDir, `${sessionId}.jsonl`), 'utf8');
  const firstTool = events.find(({ event, payload }) => event === 'item' && payload.item.itemId.endsWith(':tool:c1') && payload.item.status === 'completed');
  assert.ok(firstTool, 'first tool completed');
  const forked = await instance.forkSession({
    sessionId,
    workspaceRoot: root,
    cutAfterItemId: firstTool.payload.item.itemId,
    targetWorkspaceRoot: branchRoot,
  });
  const forkMeta = await store.meta(forked.sessionId);
  assert.equal(forkMeta.workspaceRoot, branchRoot);
  assert.match(forkMeta.title ?? '', /\(branch\)$/);
  const forkRead = await store.read(forked.sessionId);
  assert.equal(forkRead.checkpoint.turn?.state ?? 'closed', 'closed');
  assert.equal(forkRead.items.some((item) => item.itemId.endsWith(':tool:c1')), true, 'kept cut tool item');
  assert.equal(forkRead.items.some((item) => item.itemId.endsWith(':tool:c2')), false, 'dropped later sibling item');
  const lastToolMsg = forkRead.messages.at(-1);
  assert.equal(lastToolMsg.role, 'tool');
  assert.deepEqual(lastToolMsg.results.map((r) => [r.id, Boolean(r.isError)]), [['c1', false], ['c2', true]]);
  assert.equal(await readFile(join(store.sessionsDir, `${sessionId}.jsonl`), 'utf8'), sourceBefore, 'source log stays byte-identical');
  await assert.rejects(
    instance.forkSession({ sessionId, workspaceRoot: root, cutAfterItemId: 's:t:tool:absent' }),
    /no longer in this thread/,
  );
  await instance.stop();
});

test('fork cancels in-progress items and refuses an unsettled or damaged source', async () => {
  const root = await workspace();
  const directory = await seededStore();
  const store = new SessionStore(directory);
  const { instance } = host(async () => sse(textReply('ok')), store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await store.append(sessionId, [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'go' }] } },
    { type: 'item', item: { itemId: 'i-running', kind: 'command', status: 'inProgress', turnId: 't1' } },
    { type: 'item', item: { itemId: 'i-done', kind: 'agentMessage', status: 'completed', turnId: 't1', text: 'done' } },
  ]);
  const forked = await instance.forkSession({ sessionId, workspaceRoot: root });
  const items = (await store.read(forked.sessionId)).items;
  assert.equal(items.find((item) => item.itemId === 'i-running').status, 'cancelled', 'a running item is not copied as running');
  assert.equal(items.find((item) => item.itemId === 'i-done').status, 'completed');
  // An open turn refuses the fork.
  await store.append(sessionId, [{ type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 't2', state: 'open' } }]);
  await assert.rejects(instance.forkSession({ sessionId, workspaceRoot: root }), /turn to finish/);
  // A damaged source refuses the fork.
  await writeFile(join(directory, 'sessions', `${sessionId}.jsonl`), '{"type":"message","message":{broken\n');
  await assert.rejects(instance.forkSession({ sessionId, workspaceRoot: root }), /damaged/);
  await instance.stop();
});

test('per-turn checklists revise in place and survive stop, paging, reopen and a cut fork', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const checklist = (id, rows) => toolReply(id, 'todo_write', { todos: rows.map(([content, status]) => ({ content, status })) });
  const { fetchImpl } = anthropicStub([
    () => checklist('p1', [['Read', 'in_progress'], ['Edit', 'pending']]),
    () => toolReply('read', 'read_file', { path: 'hello.txt' }),
    () => checklist('p2', [['Read', 'completed'], ['Test', 'in_progress'], ['Edit', 'pending']]),
    () => toolReply('ask', 'bash', { command: 'rm hello.txt' }),
    () => textReply('Quick answer'),
    () => checklist('p3', [['Document', 'completed']]),
    () => textReply('Second task done'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const first = await instance.sendTurn({ sessionId, text: 'First task' });
  assert.ok(await until(events, ({ event }) => event === 'approval'));
  const offset = events.length;
  await instance.resumeSession({ sessionId, workspaceRoot: root, historyLimit: 1 });
  const replay = events.slice(offset).filter(({ event }) => event === 'item').map(({ payload }) => payload.item);
  assert.ok(replay.some((item) => item.turnId === first.turnId && item.kind === 'taskChecklist' && item.plan.length === 3));
  await instance.cancelTurn({ sessionId });
  await settled(events, 1);
  await instance.sendTurn({ sessionId, text: 'Quick question' });
  await settled(events, 2);
  const third = await instance.sendTurn({ sessionId, text: 'Second task' });
  await settled(events, 3);

  const { items } = await store.read(sessionId);
  const cards = items.filter((item) => item.kind === 'taskChecklist');
  assert.deepEqual(cards.map((item) => [item.turnId, item.status]), [[first.turnId, 'cancelled'], [third.turnId, 'completed']]);
  assert.deepEqual(cards[0].plan.map((row) => [row.text, row.status]), [['Read', 'completed'], ['Test', 'inProgress'], ['Edit', 'pending']]);
  assert.ok(items.indexOf(cards[0]) < items.findIndex((item) => item.tool === 'read_file'));
  const paged = [];
  let before;
  for (;;) {
    const page = await instance.sessionHistory({ sessionId, before, limit: 2 });
    paged.unshift(...page.items);
    if (page.exhausted) break;
    before = page.items[0].itemId;
  }
  assert.deepEqual(paged, items);
  const fork = await instance.forkSession({ sessionId, workspaceRoot: root, cutTurnId: third.turnId });
  assert.deepEqual((await store.read(fork.sessionId)).items.filter((item) => item.kind === 'taskChecklist'), [cards[0]]);
  await instance.closeSession({ sessionId });
  events.length = 0;
  await instance.resumeSession({ sessionId, workspaceRoot: root });
  assert.deepEqual(events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'taskChecklist').map(({ payload }) => payload.item), cards);
});

test('a turn that stops with checklist steps open is sent back to finish them until it stops twice in a row', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const checklist = (id, rows) => toolReply(id, 'todo_write', { todos: rows.map(([content, status]) => ({ content, status })) });
  const { calls, fetchImpl } = anthropicStub([
    () => checklist('p1', [['Read', 'in_progress'], ['Edit', 'pending']]),
    () => textReply('Read it, stopping here'),
    () => checklist('p2', [['Read', 'completed'], ['Edit', 'in_progress']]),
    () => textReply('Edit is next'),
    () => textReply('Need your call on the edit'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const turn = await instance.sendTurn({ sessionId, text: 'Do the task' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(calls.length, 5, 'each stop after progress is sent back; a stop straight after the note ends the turn');
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages), /harness-checklist/);
  const note = JSON.stringify(calls[2].body.messages);
  assert.match(note, /harness-checklist/);
  assert.match(note, /not the user/);
  assert.match(note, /2 unfinished steps/);
  assert.match(JSON.stringify(calls[4].body.messages.at(-1)), /1 unfinished step:/, 'the second note lists only what is still open');
  const { items } = await store.read(sessionId);
  assert.ok(!items.some((item) => item.kind === 'userMessage' && /harness-checklist/.test(item.text ?? '')), 'the note never shows as a user message');
  const card = items.find((item) => item.kind === 'taskChecklist' && item.turnId === turn.turnId);
  assert.deepEqual(card.plan.map((row) => row.status), ['completed', 'inProgress']);
});

test('a turn still completing Plan steps at the step limit gets another window; one without progress stops and says so', async () => {
  const root = await workspace();
  const checklist = (id, rows) => toolReply(id, 'todo_write', { todos: rows.map(([content, status]) => ({ content, status })) });
  const { calls, fetchImpl } = anthropicStub([
    () => checklist('p1', [['Read', 'in_progress'], ['Edit', 'pending']]),
    () => checklist('p2', [['Read', 'completed'], ['Edit', 'in_progress']]),
    () => toolReply('r1', 'read_file', { path: 'hello.txt' }),
    () => toolReply('r2', 'list_files', { path: '.' }),
    () => textReply('never reached'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { homeDir: await mkdtemp(join(temporary, 'home-')) });
  instance.setLimits({ maxSteps: 2 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'Do the task' });
  const doneAt = events.indexOf(await until(events, ({ event }) => event === 'turnCompleted'));
  assert.equal(calls.length, 4, 'a step completed in the first window earns a second; the second made no Plan progress');
  const notices = events.slice(0, doneAt).filter(({ event }) => event === 'agentNotice').map(({ payload }) => payload.message);
  assert.match(notices.find((message) => message) ?? '', /stopped after 4 steps/);
  assert.match(notices.at(-1) ?? '', /stopped after 4 steps/, 'the limit notice outlives the end-of-turn clear');
});

test('a turn writing new work at the step limit gets another window without a Plan; rewriting the same content does not count', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('w1', 'write_file', { path: 'a.txt', content: 'one' }),
    () => toolReply('w2', 'write_file', { path: 'b.txt', content: 'two' }),
    () => toolReply('w3', 'write_file', { path: 'a.txt', content: 'one' }),
    () => toolReply('r1', 'read_file', { path: 'b.txt' }),
    () => textReply('never reached'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { homeDir: await mkdtemp(join(temporary, 'home-')) });
  instance.setLimits({ maxSteps: 2 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'Do the task' });
  const doneAt = events.indexOf(await until(events, ({ event }) => event === 'turnCompleted'));
  assert.equal(calls.length, 4, 'new files earn a second window; the same content again earns no third');
  assert.equal(await readFile(join(root, 'b.txt'), 'utf8'), 'two');
  const notices = events.slice(0, doneAt).filter(({ event }) => event === 'agentNotice').map(({ payload }) => payload.message);
  assert.match(notices.at(-1) ?? '', /stopped after 4 steps/);
});

test('a command passing after it failed this turn counts as progress at the step limit', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('c1', 'bash', { command: 'test -f flag.txt' }),
    () => toolReply('c2', 'bash', { command: 'touch flag.txt' }),
    () => toolReply('c3', 'bash', { command: 'test -f flag.txt' }),
    () => toolReply('c4', 'bash', { command: 'test -f flag.txt' }),
    () => textReply('done'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { homeDir: await mkdtemp(join(temporary, 'home-')) });
  instance.setLimits({ maxSteps: 3 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'Make the check pass' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(calls.length, 5, 'the fixed check earns another window, where the turn finishes');
  assert.ok(!events.some(({ event, payload }) => event === 'agentNotice' && /stopped after/.test(payload.message ?? '')), 'a finished turn shows no limit notice');
});

test('a checklist can still be reconciled when the last step in the window is a text reply', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'todo_write', { todos: [{ content: 'Read', status: 'completed' }, { content: 'Verify', status: 'pending' }] }),
    () => textReply('The file is read.'),
    () => toolReply('p2', 'todo_write', { todos: [{ content: 'Read', status: 'completed' }, { content: 'Verify', status: 'completed' }] }),
    () => textReply('Verified.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.setLimits({ maxSteps: 2 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'Read and verify.' });
  assert.equal((await settled(events, 1)).length, 1);
  assert.equal(calls.length, 4);
  assert.match(JSON.stringify(calls[2].body.messages.at(-1)), /1 unfinished step/);
});

test('the final checklist update at the step limit leaves room to report the result', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('r1', 'read_file', { path: 'hello.txt' }),
    () => toolReply('p1', 'todo_write', { todos: [{ content: 'Read', status: 'completed' }] }),
    () => textReply('Finished reading.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.setLimits({ maxSteps: 2 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'Read the file.' });
  assert.equal((await settled(events, 1)).length, 1);
  assert.equal(calls.length, 3);
  assert.ok(events.some(({ event, payload }) => event === 'item' && payload.item.text === 'Finished reading.'));
  assert.ok(!events.some(({ event, payload }) => event === 'agentNotice' && /stopped after/.test(payload.message ?? '')));
});

test('older logs recover only confirmed checklist writes and retain their place on fork', async () => {
  const store = new SessionStore(await seededStore());
  const { instance } = host(anthropicStub([]).fetchImpl, store);
  const root = await workspace();
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const call = (id, text) => ({ type: 'message', message: { role: 'assistant', text: '', toolCalls: [{ id, name: 'todo_write', input: { todos: [{ content: text, status: 'pending' }] } }] } });
  const receipt = (id, isError = false) => ({ type: 'message', message: { role: 'tool', results: [{ id, name: 'todo_write', output: 'Plan updated (0 of 1 done).', isError }] } });
  await store.append(sessionId, [
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'legacy', state: 'open' } },
    { type: 'item', item: { itemId: 'user', kind: 'userMessage', turnId: 'legacy', status: 'completed' } },
    call('a', 'Draft'), receipt('a'),
    { type: 'item', item: { itemId: 'note', kind: 'agentMessage', turnId: 'legacy', status: 'completed' } },
    call('b', 'Revised'), receipt('b'), call('c', 'Denied'), receipt('c', true), call('d', 'Never ran'),
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'legacy', state: 'cancelled' } },
  ]);
  const { items } = await store.read(sessionId);
  assert.deepEqual(items.map((item) => item.itemId), ['user', 'legacy:checklist', 'note']);
  assert.equal(items[1].plan[0].text, 'Revised');
  assert.equal(items[1].status, 'cancelled');
  const fork = await instance.forkSession({ sessionId, workspaceRoot: root });
  assert.deepEqual((await store.read(fork.sessionId)).items, items);
});

test('fork cuts before a turn, keeping earlier history and tool pairing', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub([
    () => toolReply('c1', 'read_file', { path: 'hello.txt' }),
    () => textReply('first done'),
    () => textReply('second done'),
    () => textReply('third done'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const t1 = await instance.sendTurn({ sessionId, text: 'first' });
  await until(events, ({ event }) => event === 'turnCompleted');
  events.length = 0;
  await instance.sendTurn({ sessionId, text: 'second' });
  await until(events, ({ event }) => event === 'turnCompleted');
  events.length = 0;
  const t3 = await instance.sendTurn({ sessionId, text: 'third' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const forked = await instance.forkSession({ sessionId, workspaceRoot: root, cutTurnId: t3.turnId });
  const cut = await store.read(forked.sessionId);
  assert.match(JSON.stringify(cut.messages), /first/);
  assert.match(JSON.stringify(cut.messages), /second/);
  assert.doesNotMatch(JSON.stringify(cut.messages), /third/, 'the cut turn and its reply are excluded');
  const assistant = cut.messages.find((message) => message.role === 'assistant' && message.toolCalls?.length);
  const toolMessage = cut.messages.find((message) => message.role === 'tool');
  assert.ok(assistant && toolMessage, 'the earlier tool call and its result both survive');
  assert.equal(toolMessage.results[0].id, assistant.toolCalls[0].id, 'tool pairing is preserved');
  assert.ok(cut.items.every((item) => item.turnId !== t3.turnId), 'no cut-turn items');
  assert.ok(cut.items.some((item) => item.turnId === t1.turnId), 'earlier items remain');
  await assert.rejects(instance.forkSession({ sessionId, workspaceRoot: root, cutTurnId: 'h-not-a-turn' }), /no longer in this thread/);
  const empty = await instance.forkSession({ sessionId, workspaceRoot: root, cutTurnId: t1.turnId });
  const emptyRead = await store.read(empty.sessionId);
  assert.equal(emptyRead.messages.length, 0, 'cutting the first turn yields an empty history');
  assert.equal(emptyRead.items.length, 0);
  await instance.stop();
});

test('F3.2: a second host cannot resume or delete an open thread, and close hands it off', async (t) => {
  const root = await workspace();
  const directory = await seededStore();
  const appStore = new SessionStore(directory);
  const { instance: app } = host(async () => { throw new Error('no provider call expected'); }, appStore);
  const { instance: cli, events } = host(async () => { throw new Error('no provider call expected'); }, new SessionStore(directory));
  t.after(() => app.stop());
  t.after(() => cli.stop());
  const { sessionId } = await app.startSession({ workspaceRoot: root });
  await appStore.append(sessionId, [{ type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'still-owned', state: 'open' } }]);
  const log = join(directory, 'sessions', `${sessionId}.jsonl`);
  const before = await readFile(log, 'utf8');
  await assert.rejects(cli.resumeSession({ sessionId, workspaceRoot: root }), /open in another Glitter process/);
  await assert.rejects(cli.deleteSession({ sessionId, workspaceRoot: root }), /open in another Glitter process/);
  assert.equal(await readFile(log, 'utf8'), before, 'refusal must not reconcile or remove another writer\'s history');
  assert.equal(cli.owns(sessionId), false);
  assert.equal(events.length, 0);
  await app.closeSession({ sessionId });
  await cli.resumeSession({ sessionId, workspaceRoot: root });
  assert.equal(cli.owns(sessionId), true);
  assert.equal((await appStore.read(sessionId)).checkpoint.turn.state, 'interrupted');
});

for (const shutdown of ['close', 'stop']) test(`F3.2: ${shutdown} retains ownership through a blocked tool and drops queued turns`, async (t) => {
  const root = await workspace();
  const directory = await seededStore();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let inTool = false;
  const { fetchImpl, calls } = anthropicStub([() => toolReply('held', 'write_file', { path: 'held.txt', content: 'no' })]);
  const app = host(fetchImpl, new SessionStore(directory), { beforeTool: async () => { inTool = true; await gate; } }).instance;
  const cli = host(fetchImpl, new SessionStore(directory)).instance;
  t.after(async () => { release(); await app.stop(); await cli.stop(); });
  const { sessionId } = await app.startSession({ workspaceRoot: root, approvalMode: 'guarded' });
  await app.sendTurn({ sessionId, text: 'Write' });
  for (let n = 0; n < 400 && !inTool; n += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(inTool, true);
  await app.sendTurn({ sessionId, text: 'Queued', ifBusy: 'queue' });
  let closed = false;
  const closing = (shutdown === 'close' ? app.closeSession({ sessionId }) : app.stop()).then(() => { closed = true; });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(closed, false);
  await assert.rejects(cli.resumeSession({ sessionId, workspaceRoot: root }), /open in another Glitter process/);
  await assert.rejects(app.sendTurn({ sessionId, text: 'Too late' }), /closing|stopping/);
  release();
  await closing;
  await cli.resumeSession({ sessionId, workspaceRoot: root });
  assert.equal(calls.length, 1, 'close must not pump queued work');
  await assert.rejects(stat(join(root, 'held.txt')), { code: 'ENOENT' });
});

test('F3.2: one host cannot project a session twice while it is opening and can restart after stop', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const instance = host(fetch, store).instance;
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.closeSession({ sessionId });
  const read = store.read.bind(store);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(async () => { release(); await instance.stop(); });
  let reading = false;
  store.read = async (id) => { reading = true; await gate; return read(id); };
  const opening = instance.resumeSession({ sessionId, workspaceRoot: root });
  for (let n = 0; n < 400 && !reading; n += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(reading, true);
  await assert.rejects(instance.resumeSession({ sessionId, workspaceRoot: root }), /opening/);
  await assert.rejects(instance.sendTurn({ sessionId, text: 'Not ready' }), /opening/);
  release();
  await opening;
  await instance.stop();
  store.read = read;
  await instance.start();
  await instance.resumeSession({ sessionId, workspaceRoot: root });
});

test('F3.2: a failed lease release stays exclusive and shutdown can retry it', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const other = new SessionStore(store.root);
  const instance = host(fetch, store).instance;
  const release = store.release.bind(store);
  t.after(async () => { store.release = release; await instance.stop(); });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  store.release = async () => { throw new Error('lease release failed'); };
  await assert.rejects(instance.stop(), /lease release failed/);
  await assert.rejects(other.acquire(sessionId), /open in another Glitter process/);
  store.release = release;
  await instance.stop();
  await other.acquire(sessionId);
  await other.release(sessionId);
});

test('F3.2: failed resume releases its lease and never leaves a half-open session', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const meta = { sessionId: 'h-failed-resume', workspaceRoot: root, title: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await store.create(meta);
  const { instance } = host(fetch, store);
  const other = host(fetch, new SessionStore(store.root)).instance;
  t.after(() => instance.stop());
  t.after(() => other.stop());
  const read = store.read.bind(store);
  store.read = async () => { throw new Error('disk read failed'); };
  await assert.rejects(instance.resumeSession({ sessionId: meta.sessionId, workspaceRoot: root }), /disk read failed/);
  assert.equal(instance.owns(meta.sessionId), false);
  store.read = read;
  await other.resumeSession({ sessionId: meta.sessionId, workspaceRoot: root });
  await other.stop();
  await instance.resumeSession({ sessionId: meta.sessionId, workspaceRoot: root });
});

test('F3.2: deletion acquires every descendant before removing any conversation', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const app = host(fetch, store).instance;
  const foreign = new SessionStore(store.root);
  t.after(async () => { await foreign.release('h-foreign-child'); await app.stop(); });
  const { sessionId } = await app.startSession({ workspaceRoot: root });
  const parent = await store.meta(sessionId);
  const child = { ...parent, sessionId: 'h-foreign-child', delegation: { parentSessionId: sessionId, depth: 1, profile: 'delegate', approvalMode: 'guarded', planMode: false } };
  await store.create(child);
  await foreign.acquire(child.sessionId);
  await assert.rejects(app.deleteSession({ sessionId, workspaceRoot: root }), /open in another Glitter process/);
  assert.ok(await stat(join(store.root, 'sessions', `${sessionId}.jsonl`)));
  assert.ok(await stat(join(store.root, 'sessions', `${child.sessionId}.jsonl`)));
  await foreign.release(child.sessionId);
  await app.deleteSession({ sessionId, workspaceRoot: root });
  await foreign.acquire(sessionId);
  await foreign.release(sessionId);
});

test('a turn streams thinking and text, runs a read tool, and persists for resume', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('tu_1', 'read_file', { path: 'hello.txt' }),
    () => textReply('It says one, two, three.'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  const models = await instance.listModels();
  assert.deepEqual(models.modes.map((mode) => mode.value), ['build', 'plan']);
  assert.ok(models.models.find((model) => model.modelId === 'anthropic/claude-sonnet-9').isDefault, 'the seeded library entry is the default');
  assert.equal(models.source, 'library', 'the picker lists the library, not every fetched model');
  const started = await instance.startSession({ workspaceRoot: root, effort: 'high' });
  assert.equal(started.agentConfig.modelId, 'anthropic/claude-sonnet-9', 'the default model is chosen');
  await instance.sendTurn({ sessionId: started.sessionId, text: 'What is in hello.txt?' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(calls[0].headers['x-api-key'], 'sk-ant-test-key');
  assert.equal(calls[0].body.thinking.type, 'adaptive', 'a current Claude model thinks adaptively');
  assert.equal(calls[0].body.output_config.effort, 'high', 'effort travels as output_config.effort, not a token budget');
  assert.equal(calls[0].body.thinking.budget_tokens, undefined);
  assert.equal(calls[0].body.thinking.block_binding.prefix_mismatch_behavior, 'drop_block', 'a mismatched replayed block is dropped, not a 400');
  assert.equal(calls[0].headers['anthropic-beta'], 'thinking-binding-controls-2026-08-01');
  assert.equal(calls[1].body.messages.at(-1).content.at(-1).cache_control.type, 'ephemeral', 'the history carries a cache breakpoint');
  // The second call carries the tool result and replays the signed thinking block.
  const sent = calls[1].body.messages;
  assert.equal(sent[1].content[0].type, 'thinking');
  assert.equal(sent[1].content[0].signature, 'sig-1');
  assert.equal(sent[2].content[0].type, 'tool_result');
  assert.match(sent[2].content[0].content, /three/);
  const tool = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'toolCall').at(-1);
  assert.equal(tool.payload.item.status, 'completed');
  assert.equal(tool.payload.item.tool, 'read_file');
  const reply = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'agentMessage').at(-1);
  assert.equal(reply.payload.item.text, 'It says one, two, three.');
  assert.ok(events.some(({ event }) => event === 'sessionTitle'));
  assert.ok(events.some(({ event, payload }) => event === 'sessionFacts' && payload.context?.windowTokens === 200000));
  // A fresh host resumes from disk and replays the transcript without calling the model.
  await instance.closeSession({ sessionId: started.sessionId });
  const replayed = [];
  const fresh = new HarnessHost((event, payload) => replayed.push({ event, payload }), new SessionStore(store.root), fetchImpl);
  const listed = await fresh.listSessions(root);
  assert.equal(listed.sessions[0].name, 'What is in hello.txt?');
  const callsBefore = calls.length;
  await fresh.resumeSession({ sessionId: started.sessionId, workspaceRoot: root });
  assert.equal(calls.length, callsBefore, 'resuming runs nothing');
  assert.ok(replayed.some(({ payload }) => payload.item?.text === 'It says one, two, three.'));
  const other = new HarnessHost(() => {}, new SessionStore(store.root), fetchImpl);
  await assert.rejects(other.resumeSession({ sessionId: started.sessionId, workspaceRoot: '/elsewhere' }), /another workspace/);
});

test('resume opens the newest transcript page and sessionHistory walks older pages', async () => {
  const root = await workspace();
  const storeRoot = await seededStore();
  const store = new SessionStore(storeRoot);
  const { instance } = host(() => {}, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const items = Array.from({ length: 5 }, (_, at) => ({ itemId: `i-${at}`, kind: 'agentMessage', status: 'completed', text: `reply ${at}`, turnId: 't1' }));
  await store.append(sessionId, items.map((item) => ({ type: 'item', item })));
  await instance.closeSession({ sessionId });

  const fresh = host(() => {}, new SessionStore(storeRoot));
  const resumed = await fresh.instance.resumeSession({ sessionId, workspaceRoot: root, historyLimit: 2 });
  assert.deepEqual(fresh.events.filter(({ event }) => event === 'item').map(({ payload }) => payload.item.itemId), ['i-3', 'i-4'], 'only the newest page is replayed');
  assert.deepEqual(resumed.history, { cursor: 'i-3', exhausted: false });

  const older = await fresh.instance.sessionHistory({ sessionId, before: 'i-3', limit: 2 });
  assert.deepEqual(older.items.map((item) => item.itemId), ['i-1', 'i-2']);
  assert.equal(older.exhausted, false);
  const oldest = await fresh.instance.sessionHistory({ sessionId, before: 'i-1', limit: 2 });
  assert.deepEqual(oldest.items.map((item) => item.itemId), ['i-0']);
  assert.equal(oldest.exhausted, true);
  await assert.rejects(fresh.instance.sessionHistory({ sessionId, before: 'i-gone' }), /unavailable/);

  // A reconnecting renderer asks again: re-emitting the page is idempotent.
  const again = await fresh.instance.resumeSession({ sessionId, workspaceRoot: root, historyLimit: 2 });
  assert.equal(again.alreadyOpen, true);
  assert.deepEqual(again.history, { cursor: 'i-3', exhausted: false });
  // Without a limit a fresh resume replays the whole transcript, as before paging existed.
  await fresh.instance.closeSession({ sessionId });
  const whole = host(() => {}, new SessionStore(storeRoot));
  const full = await whole.instance.resumeSession({ sessionId, workspaceRoot: root });
  assert.equal(whole.events.filter(({ event }) => event === 'item').length, 5);
  assert.deepEqual(full.history, { cursor: null, exhausted: true });
});

test('F2.2: restore notices reach the next model request once and survive resume and compaction', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 4 }, () => () => textReply('Ready.')));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const undo = { id: 'restore-undo', text: 'The user undid turn t1. Restored paths (data): ["hello.txt"]. Re-read these files before editing.' };
  const reapply = { id: 'restore-reapply', text: 'The user reapplied turn t1. Restored paths (data): ["hello.txt"]. Re-read these files before editing.' };
  await instance.sendTurn({ sessionId, text: 'Continue', workspaceRestores: [undo] });
  await settled(events, 1);
  assert.match(JSON.stringify(calls[0].body.messages.at(-1)), /user undid turn t1/);
  assert.equal(events.find(({ payload }) => payload.item?.kind === 'userMessage').payload.item.text, 'Continue');
  let saved = await store.read(sessionId);
  assert.deepEqual(saved.workspaceRestoreIds, ['restore-undo']);
  assert.match(JSON.stringify(saved.messages), /hello.txt/);
  // A compacted history still remembers delivery, independently of the summary.
  await store.append(sessionId, [{ type: 'compaction', messages: [{ role: 'user', content: [{ type: 'text', text: 'Summary of earlier work.' }] }] }]);
  await instance.closeSession({ sessionId });
  const fresh = host(fetchImpl, new SessionStore(store.root));
  await fresh.instance.resumeSession({ sessionId, workspaceRoot: root });
  fresh.events.length = 0;
  await fresh.instance.sendTurn({ sessionId, text: 'Continue again', workspaceRestores: [undo] });
  await settled(fresh.events, 1);
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages), /user undid turn t1/);
  fresh.events.length = 0;
  await fresh.instance.sendTurn({ sessionId, text: 'After reapply', workspaceRestores: [reapply] });
  await settled(fresh.events, 1);
  assert.match(JSON.stringify(calls[2].body.messages.at(-1)), /user reapplied turn t1/);
  saved = await store.read(sessionId);
  assert.deepEqual(saved.workspaceRestoreIds, ['restore-undo', 'restore-reapply']);
  await fresh.instance.closeSession({ sessionId });
});

test('F2.2: a rejected send does not consume its restore notice', async () => {
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([() => textReply('Ready.')]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'anthropic/claude-sonnet-9' });
  const workspaceRestores = [{ id: 'restore-retry', text: 'The user undid turn t1. Re-read hello.txt.' }];
  const append = store.append.bind(store);
  store.append = async () => { throw new Error('disk unavailable'); };
  await assert.rejects(instance.sendTurn({ sessionId, text: 'Continue', workspaceRestores }), /disk unavailable/);
  store.append = append;
  await instance.sendTurn({ sessionId, text: 'Retry', workspaceRestores });
  await settled(events, 1);
  assert.match(JSON.stringify(calls[0].body.messages.at(-1)), /user undid turn t1/);
  await instance.closeSession({ sessionId });
});

test('session index recovery emits a host-wide storage warning', async () => {
  const root = await seededStore();
  const store = new SessionStore(root);
  await store.create({ sessionId: 'h-index-warning', workspaceRoot: '/workspace', title: null, createdAt: '2026-01-01', updatedAt: '2026-01-01' });
  await writeFile(join(root, 'index.json'), '{broken');
  const { instance, events } = host(fetch, new SessionStore(root));
  assert.equal((await instance.listSessions()).sessions.length, 1);
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && payload.scope === 'storage' && /restored/.test(payload.message)));
});

test('a corrupt or missing session index never hides logs or gets overwritten', async () => {
  const root = await seededStore();
  const original = new SessionStore(root);
  const meta = { sessionId: 'h-test-session-1', workspaceRoot: '/workspace', title: 'Saved thread', createdAt: '2026-01-01', updatedAt: '2026-01-01' };
  await original.create(meta);
  await original.append(meta.sessionId, [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'saved history' }] } }]);
  const indexPath = join(root, 'index.json');
  const logPath = join(root, 'sessions', `${meta.sessionId}.jsonl`);
  const log = await readFile(logPath, 'utf8');
  // With no usable backup, refuse to guess a workspace or overwrite history.
  await rm(`${indexPath}.bak`, { force: true });
  for (const damaged of ['{broken', '{}', '[{"sessionId":"h-test-session-1"}]']) {
    await writeFile(indexPath, damaged);
    const reopened = new SessionStore(root);
    await assert.rejects(() => reopened.list(), /session index/i);
    await assert.rejects(() => reopened.create({ ...meta, sessionId: 'h-test-session-2' }), /session index/i);
    assert.equal(await readFile(indexPath, 'utf8'), damaged);
    assert.equal(await readFile(logPath, 'utf8'), log);
  }
  await rm(indexPath);
  const missing = new SessionStore(root);
  await assert.rejects(() => missing.list(), /session index/i);
  await assert.rejects(() => missing.create({ ...meta, sessionId: 'h-test-session-2' }), /session index/i);
  assert.equal(await stat(indexPath).catch(() => null), null);
  assert.equal(await readFile(logPath, 'utf8'), log);
});

test('a cancelled turn settles its approval and reports cancelled', async () => {
  const root = await workspace();
  // `echo` is read-only and would run without asking; `touch` writes, so it waits for approval.
  const { fetchImpl } = anthropicStub([() => toolReply('tu_1', 'bash', { command: 'touch made.txt' })]);
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'run it' });
  assert.ok(await until(events, ({ event }) => event === 'approval'), 'the command asks first');
  await instance.cancelTurn({ sessionId });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'cancelled');
  const { checkpoint } = await store.read(sessionId);
  assert.equal(checkpoint.turn.state, 'cancelled');
  assert.equal(checkpoint.approvals.find((entry) => entry.callId === 'tu_1').state, 'cancelled');
});

test('Stop still ends a request that is waiting for headers', async () => {
  const root = await workspace();
  const fetchImpl = (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Promise.resolve(Response.json({ data: [{ id: 'claude-sonnet-9' }] }));
    return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  await new Promise((done) => setTimeout(done, 100));
  await instance.cancelTurn({ sessionId });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 8000);
  assert.equal(done.payload.outcome.params.terminal, 'cancelled');
});

test('a queued message keeps the shape it was sent with', async () => {
  const root = await workspace();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-haiku-9' }, { id: 'claude-sonnet-9' }] });
    calls.push(JSON.parse(init.body));
    const index = calls.length;
    if (index === 1) await gate;
    return sse(textReply(index === 1 ? 'Small did it.' : 'Builder did it too.'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  const first = await instance.sendTurn({ sessionId, text: 'rename the helper', forcedShape: 'direct-small' });
  const queued = await instance.sendTurn({ sessionId, text: 'and the other one', ifBusy: 'queue', forcedShape: 'direct-builder' });
  assert.equal(queued.disposition, 'queued');
  release();
  const done = await settled(events, 2, 8000);
  assert.equal(done.filter(({ payload }) => payload.outcome?.params?.terminal === 'completed').length, 2);
  const routes = events.filter(({ event }) => event === 'route').map(({ payload }) => payload);
  assert.deepEqual(routes.map(({ turnId }) => turnId), [first.turnId, queued.turnId]);
  assert.deepEqual(routes.map(({ route }) => [route.requestedShape, route.shape]), [['direct-small', 'direct-small'], ['direct-builder', 'direct-builder']]);
  assert.equal(calls.length, 2, 'both queued turns skipped the Router');
});

test('D5.1: queued and steered admissions are bounded while a turn runs', async () => {
  const root = await workspace();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    await gate;
    return sse(textReply('Done.'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'first' });
  const live = instance.sessions.get(sessionId);
  assert.equal(live.prompting, true, 'the first turn is running against the gate');

  for (let index = 0; index < 8; index += 1) {
    const queued = await instance.sendTurn({ sessionId, text: `follow-up ${index}`, ifBusy: 'queue' });
    assert.equal(queued.disposition, 'queued');
  }
  await assert.rejects(instance.sendTurn({ sessionId, text: 'one too many', ifBusy: 'queue' }), /Too many queued messages/, 'the 9th queued turn is refused');
  assert.equal(live.queue.length, 8, 'the queue itself never grew past the cap');

  // One steer folds into history at the next step boundary; the rest stay
  // pending, and admission refuses once 8 are pending.
  let refused = false;
  for (let index = 0; index < 24 && !refused; index += 1) {
    try {
      const steered = await instance.sendTurn({ sessionId, text: `steer ${index}`, ifBusy: 'steer' });
      assert.equal(steered.disposition, 'steered');
      assert.ok(live.steering.length <= 8, `pending steering bounded: ${live.steering.length} <= 8`);
    } catch (error) {
      assert.match(error.message, /Too many steered messages/, 'steering admission refuses past the cap');
      refused = true;
    }
  }
  assert.ok(refused, 'steering admission eventually refuses while the turn is stuck');
  assert.equal(live.steering.length, 8, 'the steering list never grew past the cap');

  release();
  await settled(events, 1, 8000);
  await instance.stop();
});

test('D5.1: a thread log past the read cap fails explicitly instead of loading unbounded', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance } = host(anthropicStub([]).fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const live = instance.sessions.get(sessionId);
  // Grow the saved log past a small explicit cap with real records.
  const filler = 'x'.repeat(4096);
  for (let index = 0; index < 40; index += 1) {
    await store.append(sessionId, [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: `${index}:${filler}` }] } }]);
  }
  await assert.rejects(store.read(sessionId, { maxBytes: 32 * 1024 }), /too large to read/, 'an explicit small cap refuses');
  const ok = await store.read(sessionId, { maxBytes: 64 * 1024 * 1024 });
  assert.ok(ok.messages.length >= 40, 'the same log reads fine under the default cap');
  assert.equal(live.meta.sessionId, sessionId);
  await instance.stop();
});

test('a failed save when a turn ends is a notice on that thread; the app still hears the turn end and the thread is free', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const append = store.append.bind(store);
  let failing = true;
  store.append = async (sessionId, records) => {
    if (failing && records.some((record) => record.type === 'checkpoint' && record.checkpoint.kind === 'turn' && record.checkpoint.state === 'completed')) throw new Error('disk full');
    return append(sessionId, records);
  };
  const { calls, fetchImpl } = anthropicStub([() => textReply('first'), () => textReply('second')]);
  const { instance, events } = host(fetchImpl, store);
  const watch = watchRejections();
  try {
    const one = await instance.startSession({ workspaceRoot: root });
    const other = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId: one.sessionId, text: 'first' });
    await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.sessionId === one.sessionId);
    assert.equal(turnEnds(events, one.sessionId).length, 1, 'the end of the turn was reported despite the failed save');
    assert.equal(notices(events, /Could not save the end of this turn \(disk full\)/).length, 1, 'one warning, on the thread');
    assert.equal(notices(events, /disk full/)[0].payload.sessionId, one.sessionId);
    failing = false;
    // Not stuck busy, and another thread was never touched.
    await instance.sendTurn({ sessionId: one.sessionId, text: 'second' });
    await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.sessionId === one.sessionId && events.filter((entry) => entry.event === 'turnCompleted' && entry.payload.sessionId === one.sessionId).length === 2);
    assert.equal(calls.length, 2);
    assert.equal(other.sessionId !== one.sessionId, true);
  } finally { watch.stop(); }
  assert.deepEqual(watch.seen, [], 'nothing became an unhandled rejection');
});

test('a failing index save warns once, not on every model call, and never ends the process', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  store.update = async () => { throw new Error('index is locked'); };
  const { fetchImpl } = anthropicStub([() => toolReply('t1', 'read_file', { path: 'hello.txt' }), () => toolReply('t2', 'read_file', { path: 'hello.txt', offset: 2 }), () => textReply('done')]);
  const { instance, events } = host(fetchImpl, store);
  const watch = watchRejections();
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'read it twice' });
    await until(events, ({ event }) => event === 'turnCompleted');
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(events.find(({ event }) => event === 'turnCompleted').payload.outcome.params.terminal, 'completed', 'the turn itself succeeded');
    assert.equal(notices(events, /index is locked/).length, 1, 'one warning for three failed saves');
  } finally { watch.stop(); }
  assert.deepEqual(watch.seen, []);
});

test('a turn that cannot start after its message was saved is settled, so the thread is not left busy', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([() => textReply('recovered')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const watch = watchRejections();
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    const ensure = instance.mcp.ensure.bind(instance.mcp);
    instance.mcp.ensure = async () => { throw new Error('config exploded'); };
    await assert.rejects(instance.sendTurn({ sessionId, text: 'start' }), /config exploded/);
    const ended = turnEnds(events, sessionId);
    assert.equal(ended.length, 1);
    assert.equal(ended[0].payload.outcome.kind, 'failed', 'the app is told the turn failed');
    instance.mcp.ensure = ensure;
    await instance.sendTurn({ sessionId, text: 'try again' });
    await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.outcome?.params?.terminal === 'completed');
  } finally { watch.stop(); }
  assert.deepEqual(watch.seen, []);
});

test('a queued follow-up that fails to start is reported and dropped, not an unhandled rejection', async () => {
  const root = await workspace();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let started;
  const running = new Promise((resolve) => { started = resolve; });
  let calls = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    calls += 1;
    if (calls === 1) { started(); await gate; }
    return sse(textReply('ok'));
  };
  const store = new SessionStore(await seededStore());
  const append = store.append.bind(store);
  store.append = async (sessionId, records) => {
    if (records.some((record) => record.type === 'message' && JSON.stringify(record.message).includes('queued one'))) throw new Error('index is locked');
    return append(sessionId, records);
  };
  const { instance, events } = host(fetchImpl, store);
  const watch = watchRejections();
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'first' });
    await running;
    const queued = await instance.sendTurn({ sessionId, text: 'queued one', ifBusy: 'queue' });
    release();
    await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.turnId === queued.turnId);
    assert.equal(events.find(({ event, payload }) => event === 'turnCompleted' && payload.turnId === queued.turnId).payload.outcome.kind, 'failed');
    assert.equal(notices(events, /This turn ended unexpectedly: index is locked/).length, 1);
    store.append = append;
    await instance.sendTurn({ sessionId, text: 'after' });
    await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.outcome?.params?.terminal === 'completed' && events.filter((entry) => entry.event === 'turnCompleted').length >= 3);
  } finally { watch.stop(); }
  assert.deepEqual(watch.seen, []);
});

// F1.6 / M10. Stop answered `terminal` after three seconds whether or not the turn had ended.
test('Stop says stopping while a tool still runs, and terminal once the turn has ended', async () => {
  const root = await workspace();
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  const { fetchImpl } = anthropicStub([() => toolReply('t1', 'read_file', { path: 'hello.txt' }), () => textReply('unused')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { cancelWaitMs: 200, beforeTool: () => hold });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  assert.deepEqual(await instance.cancelTurn({ sessionId }), { status: 'terminal' }, 'nothing running: already terminal');
  await instance.sendTurn({ sessionId, text: 'read it' });
  await new Promise((done) => setTimeout(done, 150));
  assert.deepEqual(await instance.cancelTurn({ sessionId }), { status: 'stopping' }, 'the tool has not ended, so the turn has not');
  assert.equal(events.some(({ event }) => event === 'turnCompleted'), false, 'and no end has been reported');
  release();
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'cancelled');
  assert.deepEqual(await instance.cancelTurn({ sessionId }), { status: 'terminal' });
});

// F1.7. A damaged line and a restored index are announced; usage is saved in a few
// writes, not one per model call; a compaction after a restart has its own id.
test('resuming a thread with an unreadable entry says so and keeps the rest', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(anthropicStub([() => textReply('hello')]).fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'first message' });
  await until(events, ({ event }) => event === 'turnCompleted');
  await instance.closeSession({ sessionId });
  const log = join(store.root, 'sessions', `${sessionId}.jsonl`);
  const lines = (await readFile(log, 'utf8')).split('\n');
  lines.splice(1, 0, '{this line is damaged');
  await writeFile(log, lines.join('\n'));
  const { instance: reopened, events: reopenedEvents } = host(anthropicStub([]).fetchImpl, store);
  await reopened.resumeSession({ sessionId, workspaceRoot: root });
  const notice = reopenedEvents.find(({ event, payload }) => event === 'agentNotice' && /could not be read/.test(payload.message ?? ''));
  assert.ok(notice, 'the damage is announced');
  assert.match(notice.payload.message, /1 saved entry in this thread could not be read and was skipped/);
  assert.equal(notice.payload.sessionId, sessionId);
  assert.ok(reopenedEvents.some(({ event, payload }) => event === 'item' && payload.item.kind === 'userMessage'), 'the readable history is still there');
});

test('an item id minted before the first turn of a run is distinct from the previous run’s', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance } = host(anthropicStub([]).fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const first = instance.itemId(instance.sessions.get(sessionId), 'compaction');
  await instance.closeSession({ sessionId });
  const { instance: restarted } = host(anthropicStub([]).fetchImpl, store);
  await restarted.resumeSession({ sessionId, workspaceRoot: root });
  const second = restarted.itemId(restarted.sessions.get(sessionId), 'compaction');
  assert.notEqual(first, second, 'the same counter value after a restart no longer collides');
  assert.match(first, /:idle-[0-9a-f]{8}:compaction:1$/);
});

test('a follow-up can queue, steer, or replace a running turn', async () => {
  const root = await workspace();
  let release;
  let entered;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) { entered(); await gate; }
    return sse(textReply('done'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await assert.rejects(instance.sendTurn({ sessionId, text: 'too soon', ifBusy: 'steer' }), /no running turn to steer/);
  const first = await instance.sendTurn({ sessionId, text: 'first message' });
  assert.equal(first.disposition, 'started');
  await started;
  const queued = await instance.sendTurn({ sessionId, text: 'queued follow up', ifBusy: 'queue' });
  assert.equal(queued.disposition, 'queued');
  assert.notEqual(queued.turnId, first.turnId);
  await assert.rejects(instance.sendTurn({ sessionId, text: 'no disposition' }), /still working/);
  const dropped = await instance.unqueueTurn({ sessionId, turnId: queued.turnId });
  assert.equal(dropped.unqueued, true);
  const again = await instance.sendTurn({ sessionId, text: 'queued follow up', ifBusy: 'queue' });
  release();
  for (let waited = 0; waited < 8000 && events.filter(({ event, payload }) => event === 'turnCompleted' && payload.outcome?.params?.terminal === 'completed').length < 2; waited += 10) await new Promise((r) => setTimeout(r, 10));
  const dones = events.filter(({ event }) => event === 'turnCompleted');
  assert.equal(dones.filter(({ payload }) => payload.outcome?.kind === 'unqueued').length, 1);
  assert.equal(dones.filter(({ payload }) => payload.outcome?.params?.terminal === 'completed').length, 2);
  assert.ok(events.some(({ event, payload }) => event === 'turnStarted' && payload.turnId === again.turnId));
  assert.match(JSON.stringify(bodies.at(-1)), /queued follow up/);
  assert.equal(retryBudgetOpen(0, 1), true);
  assert.equal(retryBudgetOpen(120_000, 1), false);
  assert.equal(retryBudgetOpen(0, 4), false);
});

test('a steered message is folded in after the tool result, not between the call and its result', async () => {
  const root = await workspace();
  let release;
  let entered;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) {
      entered();
      await gate;
      return sse(toolReply('tu_1', 'read_file', { path: 'hello.txt' }));
    }
    return sse(textReply('saw the steer'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const first = await instance.sendTurn({ sessionId, text: 'look' });
  await started;
  const steered = await instance.sendTurn({ sessionId, text: 'also check the date', ifBusy: 'steer' });
  assert.equal(steered.disposition, 'steered');
  assert.equal(steered.turnId, first.turnId);
  assert.ok(events.some(({ payload }) => payload.item?.text === 'also check the date'));
  release();
  const dones = await settled(events, 1);
  assert.equal(dones.filter(({ payload }) => payload.outcome?.params?.terminal === 'completed').length, 1);
  const messages = bodies[1].messages;
  const assistant = messages.findIndex((message) => message.role === 'assistant');
  const follow = messages[assistant + 1];
  assert.equal(follow.content[0].type, 'tool_result');
  assert.ok(follow.content.some((block) => block.type === 'text' && /also check the date/.test(block.text)));
  assert.equal(messages.slice(0, assistant + 1).some((message) => JSON.stringify(message).includes('also check the date')), false);
});

test('a steered message survives cancellation before the next provider call', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    calls.push(JSON.parse(init.body));
    await gate;
    return sse(textReply('done'));
  };
  const { instance, events } = host(fetchImpl, store);
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'initial' });
    for (let waited = 0; waited < 2000 && !calls.length; waited += 10) await new Promise((r) => setTimeout(r, 10));
    assert.ok(calls.length, 'the first model call is pending');
    await instance.sendTurn({ sessionId, text: 'steer me', ifBusy: 'steer' });
    const cancelling = instance.cancelTurn({ sessionId });
    release();
    await cancelling;
    await settled(events, 1);
    const persisted = await store.read(sessionId);
    assert.equal(persisted.steering, undefined, 'cancellation settles the pending steer');
    assert.match(JSON.stringify(persisted.messages), /steer me/);
    const freshStub = anthropicStub([() => textReply('after cancel')]);
    const freshEvents = [];
    const fresh = new HarnessHost((event, payload) => freshEvents.push({ event, payload }), store, freshStub.fetchImpl);
    fresh.setCredentials({ anthropic: { key: 'sk-ant-test-key' } });
    await fresh.resumeSession({ sessionId, workspaceRoot: root });
    await fresh.sendTurn({ sessionId, text: 'after cancel' });
    await settled(freshEvents, 1);
    assert.match(JSON.stringify(freshStub.calls[0].body.messages), /steer me/);
    await fresh.stop();
  } finally {
    await instance.stop();
  }
});

test('an unsettled steer is reconstructed by a fresh host after an abandoned turn', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    calls.push(JSON.parse(init.body));
    await gate;
    return sse(textReply('done'));
  };
  const { instance } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'initial' });
  for (let waited = 0; waited < 2000 && !calls.length; waited += 10) await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.length, 'the first model call is pending');
  await instance.sendTurn({ sessionId, text: 'steer me', ifBusy: 'steer' });
  const freshStub = anthropicStub([() => textReply('after restart')]);
  const freshEvents = [];
  const fresh = new HarnessHost((event, payload) => freshEvents.push({ event, payload }), store, freshStub.fetchImpl);
  fresh.setCredentials({ anthropic: { key: 'sk-ant-test-key' } });
  await fresh.resumeSession({ sessionId, workspaceRoot: root });
  await fresh.sendTurn({ sessionId, text: 'after restart' });
  await settled(freshEvents, 1);
  assert.match(JSON.stringify(freshStub.calls[0].body.messages), /steer me/);
  release();
  await instance.stop();
  await fresh.stop();
});

test('replacing a running turn aborts it and starts the new one', async () => {
  const root = await workspace();
  let release;
  let entered;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) { entered(); await gate; }
    return sse(textReply('done'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const first = await instance.sendTurn({ sessionId, text: 'first message' });
  await started;
  const replaced = await instance.sendTurn({ sessionId, text: 'replacement text', ifBusy: 'replace' });
  assert.equal(replaced.disposition, 'started');
  assert.notEqual(replaced.turnId, first.turnId);
  release();
  const dones = await settled(events, 2, 8000);
  assert.equal(dones[0].payload.turnId, first.turnId);
  assert.equal(dones[0].payload.outcome.params.terminal, 'cancelled');
  assert.equal(dones.at(-1).payload.outcome.params.terminal, 'completed');
  assert.match(JSON.stringify(bodies.at(-1)), /replacement text/);
});

test('D3.7.6: cancellation during turn startup prevents the provider call', async () => {
  const root = await workspace();
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const { calls, fetchImpl } = anthropicStub([() => textReply('must not run')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.mcp.ensure = async () => { entered.resolve(); await gate.promise; };
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    const starting = instance.sendTurn({ sessionId, text: 'Starting' });
    await entered.promise;
    const cancelling = instance.cancelTurn({ sessionId });
    gate.resolve();
    const sent = await starting;
    await cancelling;
    const end = await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.turnId === sent.turnId);
    assert.equal(end.payload.outcome.params.terminal, 'cancelled');
    assert.equal(calls.length, 0, 'stopping a starting turn never reaches the model');
  } finally {
    gate.resolve();
    await instance.stop();
  }
});

test('D3.7.6: a startup error after Stop is reported as cancellation', async () => {
  const root = await workspace();
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const { calls, fetchImpl } = anthropicStub([() => textReply('must not run')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.mcp.ensure = async () => { entered.resolve(); await gate.promise; throw new Error('MCP setup failed'); };
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    const starting = instance.sendTurn({ sessionId, text: 'Starting' });
    await entered.promise;
    const cancelling = instance.cancelTurn({ sessionId });
    gate.resolve();
    const sent = await starting;
    await cancelling;
    const end = await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.turnId === sent.turnId);
    assert.equal(end.payload.outcome.params.terminal, 'cancelled');
    assert.equal(calls.length, 0);
  } finally {
    gate.resolve();
    await instance.stop();
  }
});

test('D3.7.6: replacing a queued turn during startup cancels it before the provider call', async () => {
  const root = await workspace();
  const firstEntered = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const startupEntered = Promise.withResolvers();
  const releaseStartup = Promise.withResolvers();
  const { calls, fetchImpl } = anthropicStub([
    async () => { firstEntered.resolve(); await releaseFirst.promise; return textReply('first'); },
    () => textReply('replacement'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  let setups = 0;
  instance.mcp.ensure = async () => { if (++setups === 2) { startupEntered.resolve(); await releaseStartup.promise; } };
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'First' });
    await firstEntered.promise;
    const queued = await instance.sendTurn({ sessionId, text: 'Queued task', ifBusy: 'queue' });
    releaseFirst.resolve();
    await startupEntered.promise;
    const replacement = await instance.sendTurn({ sessionId, text: 'Replacement task', ifBusy: 'replace' });
    releaseStartup.resolve();
    const ends = await settled(events, 3, 8000);
    assert.equal(ends.find(({ payload }) => payload.turnId === queued.turnId).payload.outcome.params.terminal, 'cancelled');
    assert.equal(ends.find(({ payload }) => payload.turnId === replacement.turnId).payload.outcome.params.terminal, 'completed');
    assert.equal(calls.length, 2, 'the queued task never reaches the model');
    assert.match(JSON.stringify(calls[1].body.messages.at(-1)), /Replacement task/);
  } finally {
    releaseFirst.resolve();
    releaseStartup.resolve();
    await instance.stop();
  }
});

test('D3.7.6: cancelling while a replacement is pending does not start it', async () => {
  const root = await workspace();
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const { calls, fetchImpl } = anthropicStub([
    async () => { entered.resolve(); await gate.promise; return textReply('old'); },
    () => textReply('replacement must not run'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    const first = await instance.sendTurn({ sessionId, text: 'First' });
    await entered.promise;
    const replacement = await instance.sendTurn({ sessionId, text: 'Replacement', ifBusy: 'replace' });
    const cancelling = instance.cancelTurn({ sessionId });
    gate.resolve();
    await cancelling;
    const end = await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.turnId === first.turnId);
    assert.equal(end.payload.outcome.params.terminal, 'cancelled');
    assert.equal(calls.length, 1, 'the stopped replacement did not contact the model');
    assert.equal(events.some(({ event, payload }) => event === 'turnStarted' && payload.turnId === replacement.turnId), false);
  } finally {
    gate.resolve();
    await instance.stop();
  }
});

test('D3.7.6: cancellation while an answer is being saved prevents its continuation', async () => {
  const root = await workspace();
  const entered = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('question', 'ask_user', { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }),
    () => textReply('must not run'),
  ]);
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(fetchImpl, store);
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'Ask' });
    const asked = await until(events, ({ event, payload }) => event === 'userInputs' && payload.requests?.length);
    const append = store.append.bind(store);
    store.append = async (id, records) => {
      if (records.some((record) => record.type === 'questionSettled')) { entered.resolve(); await gate.promise; }
      return append(id, records);
    };
    const answering = instance.respondUserInput({ sessionId, userInputId: asked.payload.requests[0].userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'A' }] } });
    await entered.promise;
    const cancelling = instance.cancelTurn({ sessionId });
    gate.resolve();
    const response = await answering;
    await cancelling;
    const end = await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.turnId === response.turnId);
    assert.equal(end.payload.outcome.params.terminal, 'cancelled');
    assert.equal(calls.length, 1, 'the answered task does not resume after Stop');
  } finally {
    gate.resolve();
    await instance.stop();
  }
});

test('an interrupted read-only call is safe to retry; other started calls stay unknown', () => {
  const messages = [
    { role: 'assistant', text: '', toolCalls: [
      { id: 'r1', name: 'read_file', input: { path: 'a' }, started: true, replaySafe: true },
      { id: 'b1', name: 'bash', input: { command: 'rm x' }, started: true },
      { id: 'g1', name: 'grep', input: { pattern: 'x' } },
    ] },
  ];
  const results = repairHistory(messages)[1].results;
  assert.match(results.find((result) => result.id === 'r1').output, /read-only tool with no side effects/);
  assert.match(results.find((result) => result.id === 'b1').output, /outcome is unknown/);
  assert.match(results.find((result) => result.id === 'g1').output, /interrupted before it started/);
  assert.match(interruptedOutput({ id: 'x', name: 'read_file', input: {}, started: true, replaySafe: true }), /safe to call again/);
});

test('the store records which interrupted calls are safe to replay', async () => {
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  await store.create({ sessionId: 'h-replay-safe', workspaceRoot: '/tmp/ws', title: null, createdAt: now, updatedAt: now });
  await store.append('h-replay-safe', [
    { type: 'message', message: { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a' } }, { id: 'c2', name: 'bash', input: { command: 'ls' } }] } },
    { type: 'toolStarted', id: 'c1', replay: 'safe' },
    { type: 'toolStarted', id: 'c2' },
  ]);
  const { messages } = await store.read('h-replay-safe');
  assert.equal(messages[0].toolCalls[0].started, true);
  assert.equal(messages[0].toolCalls[0].replaySafe, true);
  assert.equal(messages[0].toolCalls[1].started, true);
  assert.equal(messages[0].toolCalls[1].replaySafe, undefined);
});

test('resuming an interrupted turn settles the missing results once and tells the user', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  await store.create({ sessionId: 'h-crash-resume', workspaceRoot: root, title: null, createdAt: now, updatedAt: now });
  await store.append('h-crash-resume', [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'do it' }] } },
    { type: 'message', message: { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'hello.txt' } }, { id: 'c2', name: 'bash', input: { command: 'rm x' } }] } },
    { type: 'toolStarted', id: 'c1', replay: 'safe' },
    { type: 'toolStarted', id: 'c2' },
  ]);
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    throw new Error('resume must not call the model');
  };
  const { instance, events } = host(fetchImpl, store);
  await instance.resumeSession({ sessionId: 'h-crash-resume', workspaceRoot: root });
  const notices = events.filter(({ event }) => event === 'agentNotice');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].payload.level, 'warning');
  assert.match(notices[0].payload.message, /interrupted/);
  const { messages } = await store.read('h-crash-resume');
  const last = messages.at(-1);
  assert.equal(last.role, 'tool');
  assert.match(last.results.find((result) => result.id === 'c1').output, /safe to call again/);
  assert.match(last.results.find((result) => result.id === 'c2').output, /outcome is unknown/);

  // A second resume settles nothing again and stays quiet.
  const second = host(fetchImpl, store);
  await second.instance.resumeSession({ sessionId: 'h-crash-resume', workspaceRoot: root });
  assert.equal(second.events.filter(({ event }) => event === 'agentNotice').length, 0);
  const reread = await store.read('h-crash-resume');
  assert.equal(reread.messages.filter((message) => message.role === 'tool').length, 1, 'the repair is recorded once');
});

test('an open turn is not resumed, and a second open is quiet', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  await store.create({ sessionId: 'h-open-turn1', workspaceRoot: root, title: null, createdAt: now, updatedAt: now });
  await store.append('h-open-turn1', [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'do it' }] } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'turn-open', state: 'open' } },
    { type: 'item', item: { itemId: 'stream-1', kind: 'agentMessage', status: 'inProgress', text: 'partial' } },
  ]);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('resume must not call the model'); };
  const { instance, events } = host(fetchImpl, store);
  await instance.resumeSession({ sessionId: 'h-open-turn1', workspaceRoot: root });
  assert.equal(calls, 0, 'an open turn does not start a model call');
  const notices = events.filter(({ event }) => event === 'agentNotice');
  assert.equal(notices.length, 1);
  assert.match(notices[0].payload.message, /not resumed/);
  const streamed = events.find(({ event, payload }) => event === 'item' && payload.item?.itemId === 'stream-1');
  assert.equal(streamed.payload.item.status, 'cancelled');
  const first = await store.read('h-open-turn1');
  assert.equal(first.checkpoint.turn.state, 'interrupted');
  assert.equal(first.items.find((item) => item.itemId === 'stream-1').status, 'cancelled');
  const second = host(fetchImpl, store);
  await second.instance.resumeSession({ sessionId: 'h-open-turn1', workspaceRoot: root });
  assert.equal(second.events.filter(({ event }) => event === 'agentNotice').length, 0);
  assert.equal(calls, 0);
});

test('a parent restart settles an interrupted child in place and does not start another', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  const child = {
    sessionId: 'h-child-task1', workspaceRoot: root, title: 'Look', createdAt: now, updatedAt: now,
    delegation: { parentSessionId: 'h-parent-task1', depth: 1, profile: 'delegate', approvalMode: 'promptUnmatched', planMode: false },
  };
  await store.create({ sessionId: 'h-parent-task1', workspaceRoot: root, title: null, createdAt: now, updatedAt: now });
  await store.create(child);
  await store.append('h-child-task1', [
    { type: 'delegation', delegation: child.delegation },
    { type: 'message', message: { role: 'assistant', text: '', toolCalls: [{ id: 'bash-1', name: 'bash', input: { command: 'rm x' } }] } },
    { type: 'toolStarted', id: 'bash-1' },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'child-turn', state: 'open' } },
  ]);
  await store.append('h-parent-task1', [
    { type: 'message', message: { role: 'assistant', text: '', toolCalls: [
      { id: 'task-1', name: 'task', input: { description: 'Look', prompt: 'Look around' } },
      { id: 'mcp-1', name: 'mcp__srv__echo', input: { text: 'hi' } },
    ] } },
    { type: 'toolStarted', id: 'task-1' },
    { type: 'toolStarted', id: 'mcp-1' },
    { type: 'item', item: { itemId: 'sub-1', kind: 'subagent', status: 'inProgress', childSessionId: 'h-child-task1', turnId: 'parent-turn' } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'parent-turn', state: 'completed' } },
  ]);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('resume must not call the model or start another child'); };
  const { instance } = host(fetchImpl, store);
  await instance.resumeSession({ sessionId: 'h-parent-task1', workspaceRoot: root, approvalMode: 'allowAll' });
  assert.equal(calls, 0, 'resume does not start a model call or a new child');
  const parent = await store.read('h-parent-task1');
  const results = parent.messages.at(-1).results;
  assert.match(results.find((result) => result.id === 'task-1').output, /child session is h-child-task1/);
  assert.match(results.find((result) => result.id === 'task-1').output, /Do not start another child/);
  assert.match(results.find((result) => result.id === 'mcp-1').output, /outcome is unknown/);
  assert.doesNotMatch(results.find((result) => result.id === 'mcp-1').output, /safe to call again|did not run/);
  const childLog = await store.read('h-child-task1');
  assert.equal(childLog.checkpoint.turn.state, 'interrupted');
  assert.match(childLog.messages.at(-1).results[0].output, /outcome is unknown/);
  const meta = await store.meta('h-child-task1');
  assert.equal(meta.delegation.approvalMode, 'promptUnmatched', 'the child keeps the mode it was created with');
  const again = host(fetchImpl, store);
  await again.instance.resumeSession({ sessionId: 'h-parent-task1', workspaceRoot: root, approvalMode: 'allowAll' });
  const reread = await store.read('h-parent-task1');
  assert.equal(reread.messages.filter((message) => message.role === 'tool').length, 1);
  assert.equal(calls, 0);
});

test('a crash at each persistence boundary resumes once and does not replay side effects', async () => {
  const root = await workspace();
  await writeFile(join(root, 'hello.txt'), 'CHANGED-BY-TOOL\n');
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  const user = (text) => ({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } });
  const assistant = (calls) => ({ type: 'message', message: { role: 'assistant', text: '', toolCalls: calls } });
  const tool = (results) => ({ type: 'message', message: { role: 'tool', results } });
  const open = (turnId) => ({ type: 'checkpoint', checkpoint: { kind: 'turn', turnId, state: 'open' } });
  const approval = (callId, state) => ({ type: 'checkpoint', checkpoint: { kind: 'approval', turnId: 't', callId, state } });
  const started = (id, safe = false) => ({ type: 'toolStarted', id, ...(safe ? { replay: 'safe' } : {}) });
  const bash = (id, command) => ({ id, name: 'bash', input: { command } });
  const cases = [
    { id: 'h-fault-01', records: [user('before the model call'), open('t')], check: (log) => { assert.equal(log.checkpoint.turn.state, 'interrupted'); assert.equal(log.messages.at(-1).role, 'user'); } },
    { id: 'h-fault-02', records: [user('partial stream'), open('t'), { type: 'item', item: { itemId: 'stream', kind: 'agentMessage', status: 'inProgress', text: 'partial' } }], check: (log) => { assert.equal(log.items.find((item) => item.itemId === 'stream').status, 'cancelled'); assert.equal(log.messages.filter((message) => message.role === 'assistant').length, 0); } },
    { id: 'h-fault-03', records: [assistant([bash('c', 'touch made.txt')]), open('t')], check: (log) => assert.match(log.messages.at(-1).results[0].output, /interrupted before it started/) },
    { id: 'h-fault-04', records: [assistant([bash('c', 'touch made.txt')]), approval('c', 'allowed'), open('t')], check: (log) => assert.match(log.messages.at(-1).results[0].output, /approval was not kept/) },
    { id: 'h-fault-05', records: [assistant([bash('c', 'touch made.txt')]), approval('c', 'expired'), open('t')], check: (log) => assert.match(log.messages.at(-1).results[0].output, /was not approved/) },
    { id: 'h-fault-06', records: [assistant([{ id: 'c', name: 'read_file', input: { path: 'hello.txt' } }]), open('t')], check: (log) => { assert.match(log.messages.at(-1).results[0].output, /interrupted before it started/); assert.doesNotMatch(log.messages.at(-1).results[0].output, /safe to call again/); } },
    { id: 'h-fault-07', records: [assistant([{ id: 'c', name: 'read_file', input: { path: 'hello.txt' } }]), started('c', true), open('t')], check: (log) => assert.match(log.messages.at(-1).results[0].output, /safe to call again/) },
    { id: 'h-fault-08', records: [assistant([{ id: 'c', name: 'edit_file', input: { path: 'hello.txt', old_string: 'one', new_string: 'TWO' } }]), started('c'), open('t')], check: (log) => assert.match(log.messages.at(-1).results[0].output, /outcome is unknown/) },
    { id: 'h-fault-09', records: [assistant([{ id: 'c', name: 'read_file', input: { path: 'hello.txt' } }]), tool([{ id: 'c', name: 'read_file', output: 'COMMITTED-RESULT' }]), open('t')], check: (log) => { assert.equal(log.messages.filter((message) => message.role === 'tool').length, 1); assert.equal(log.messages.at(-1).results[0].output, 'COMMITTED-RESULT'); } },
    { id: 'h-fault-10', records: [user('ORIGINAL-REQUEST'), open('t'), { type: 'item', item: { itemId: 'compact', kind: 'compaction', status: 'inProgress', text: '' } }], check: (log) => { assert.match(JSON.stringify(log.messages), /ORIGINAL-REQUEST/); assert.equal(log.items.find((item) => item.itemId === 'compact').status, 'cancelled'); assert.equal(log.messages.some((message) => message.role === 'user' && JSON.stringify(message).includes('SUMMARY-KEEP')), false); } },
    { id: 'h-fault-11', records: [user('ORIGINAL-REQUEST'), { type: 'compaction', messages: [{ role: 'user', content: [{ type: 'text', text: 'SUMMARY-KEEP' }] }] }, { type: 'item', item: { itemId: 'compact', kind: 'compaction', status: 'inProgress', text: '' } }], check: (log) => { assert.equal(log.messages[0].content[0].text, 'SUMMARY-KEEP'); assert.equal(log.messages.length, 1); assert.equal(log.items.find((item) => item.itemId === 'compact').status, 'cancelled'); } },
  ];
  for (const entry of cases) {
    await store.create({ sessionId: entry.id, workspaceRoot: root, title: null, createdAt: now, updatedAt: now });
    await store.append(entry.id, entry.records);
  }
  const childDelegation = { parentSessionId: 'h-fault-12', depth: 1, profile: 'delegate', approvalMode: 'promptUnmatched', planMode: false };
  await store.create({ sessionId: 'h-fault-12c', workspaceRoot: root, title: null, createdAt: now, updatedAt: now, delegation: childDelegation });
  await store.append('h-fault-12c', [
    { type: 'delegation', delegation: childDelegation },
    assistant([{ id: 'edit-1', name: 'edit_file', input: { path: 'hello.txt', old_string: 'a', new_string: 'b' } }]),
    tool([{ id: 'edit-1', name: 'edit_file', output: 'EDIT-KEPT' }]),
    assistant([bash('bash-1', 'rm x')]),
    started('bash-1'),
    open('child'),
  ]);
  await store.create({ sessionId: 'h-fault-12', workspaceRoot: root, title: null, createdAt: now, updatedAt: now });
  await store.append('h-fault-12', [
    assistant([{ id: 'task-1', name: 'task', input: { description: 'Look', prompt: 'Look' } }]),
    started('task-1'),
    { type: 'item', item: { itemId: 'sub', kind: 'subagent', status: 'inProgress', childSessionId: 'h-fault-12c', turnId: 'parent' } },
    open('parent'),
  ]);
  await store.create({ sessionId: 'h-fault-13', workspaceRoot: root, title: null, createdAt: now, updatedAt: now });
  await store.append('h-fault-13', [assistant([bash('c', 'rm x')]), started('c')]);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('fault resume must not call the model'); };
  const first = host(fetchImpl, store);
  for (const id of [...cases.map((entry) => entry.id), 'h-fault-12', 'h-fault-13']) {
    await first.instance.resumeSession({ sessionId: id, workspaceRoot: root, approvalMode: 'allowAll' });
  }
  assert.equal(calls, 0, 'no boundary starts a model call');
  for (const entry of cases) entry.check(await store.read(entry.id));
  const child = await store.read('h-fault-12c');
  assert.equal(child.messages.filter((message) => message.role === 'tool' && message.results.some((result) => result.output === 'EDIT-KEPT')).length, 1);
  assert.match(child.messages.at(-1).results[0].output, /outcome is unknown/);
  assert.equal(child.checkpoint.turn.state, 'interrupted');
  const parent = await store.read('h-fault-12');
  assert.match(parent.messages.at(-1).results[0].output, /h-fault-12c/);
  assert.match(parent.messages.at(-1).results[0].output, /Do not start another child/);
  const legacy = await store.read('h-fault-13');
  assert.match(legacy.messages.at(-1).results[0].output, /outcome is unknown/);
  assert.equal(legacy.checkpoint.turn, undefined, 'an old log gains no invented success');
  const second = host(fetchImpl, store);
  for (const id of [...cases.map((entry) => entry.id), 'h-fault-12', 'h-fault-12c', 'h-fault-13']) {
    await second.instance.resumeSession({ sessionId: id, workspaceRoot: root, approvalMode: 'allowAll' });
  }
  assert.equal(calls, 0);
  for (const entry of cases) entry.check(await store.read(entry.id));
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'CHANGED-BY-TOOL\n');
  const childAgain = await store.read('h-fault-12c');
  assert.equal(childAgain.messages.filter((message) => message.role === 'tool').length, 2);
});

test('resuming a child with a wider mode does not record that wider mode', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  const delegation = { parentSessionId: 'h-parent-mode1', depth: 1, profile: 'delegate', approvalMode: 'promptUnmatched', planMode: true };
  await store.create({ sessionId: 'h-child-mode1', workspaceRoot: root, title: null, createdAt: now, updatedAt: now, mode: 'plan', delegation });
  await store.append('h-child-mode1', [{ type: 'delegation', delegation }]);
  const fetchImpl = async () => { throw new Error('resume must not call the model'); };
  const { instance } = host(fetchImpl, store);
  await instance.resumeSession({ sessionId: 'h-child-mode1', workspaceRoot: root, approvalMode: 'allowAll' });
  const meta = await store.meta('h-child-mode1');
  assert.equal(meta.delegation.approvalMode, 'promptUnmatched');
  assert.equal(meta.mode, 'plan');
});

test('a torn last line does not swallow the next record', async () => {
  const dir = await seededStore();
  const store = new SessionStore(dir);
  const now = new Date().toISOString();
  await store.create({ sessionId: 'h-torn-tail', workspaceRoot: '/tmp/ws', title: null, createdAt: now, updatedAt: now });
  await store.append('h-torn-tail', [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'first' }] } }]);
  // A crash mid-write leaves a partial record with no trailing newline.
  await writeFile(join(dir, 'sessions', 'h-torn-tail.jsonl'), '{"type":"message","message":{"role":"user","content":[{"type":"text","text":"tor', { flag: 'a' });
  await store.append('h-torn-tail', [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'second' }] } }]);
  const { messages } = await store.read('h-torn-tail');
  const texts = messages.filter((message) => message.role === 'user').map((message) => message.content[0].text);
  assert.deepEqual(texts, ['first', 'second'], 'the torn fragment is dropped, the next record survives');
});

// F2.6 / L8. The step caps, approval expiry and retry budget were hard-wired; an
// unattended run hit them with no way to tune. These pin the configurable path.
test('run limits bound a turn: the step cap stops the loop, names itself, and is clamped', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const alwaysTool = () => toolReply('tu_cap', 'bash', { command: 'true' });
  const { calls, fetchImpl } = anthropicStub([alwaysTool, alwaysTool, alwaysTool, alwaysTool, alwaysTool]);
  const { instance, events } = host(fetchImpl, store);
  const clamped = instance.setLimits({ maxSteps: 2, maxSubagentSteps: 3, approvalTtlMs: 45_000, retryElapsedMs: 0 });
  assert.deepEqual(clamped.limits, { maxSteps: 2, maxSubagentSteps: 3, approvalTtlMs: 45_000, retryElapsedMs: 0 });
  const widened = instance.setLimits({ maxSteps: 10_000, approvalTtlMs: 1, retryElapsedMs: 999_999_999 });
  assert.deepEqual(widened.limits, { maxSteps: 400, maxSubagentSteps: 3, approvalTtlMs: 30_000, retryElapsedMs: 600_000 }, 'values are clamped to the supported bounds, never widened');
  instance.setLimits({ maxSteps: 2 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'loop' });
  await until(events, ({ event }) => event === 'turnCompleted', 12_000);
  assert.equal(calls.length, 2, 'the model gets the configured number of steps, not the default');
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && /stopped after 2 steps/.test(payload.message ?? '')), 'the notice names the configured cap');
});

test('D5.1: per-session model notice collections stay bounded', async () => {
  const root = await workspace();
  const { instance } = host(anthropicStub([]).fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const live = instance.sessions.get(sessionId);
  const rejected = new Set();
  for (let index = 0; index < 300; index += 1) {
    instance.rememberModelId(rejected, `model-${index}`);
    instance.modelCalls.noteCapabilities(live, `model-${index}`, `model-${index}`, 'custom', null);
    instance.modelCalls.noteOutputCap(live, `model-${index}`, 10_000, 8_000, false);
  }
  assert.ok(rejected.size <= 256, `effort-rejected set bounded: ${rejected.size} <= 256`);
  assert.ok(live.capabilityNoted.size <= 256, `capability-noted set bounded: ${live.capabilityNoted.size} <= 256`);
  assert.ok(live.outputCapsNoted.size <= 256, `output-caps map bounded: ${live.outputCapsNoted.size} <= 256`);
  assert.ok(rejected.has('model-299') && !rejected.has('model-0'), 'newest kept, oldest evicted');
  assert.ok(live.outputCapsNoted.has('model-299'));
  await instance.stop();
});

test('resumeSession with inlineHistory returns transcript items without per-item events', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(anthropicStub([() => textReply('Hello back.')]).fetchImpl, store);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'Hello' });
  await until(events, ({ event }) => event === 'turnCompleted');
  await instance.closeSession({ sessionId });

  const resumedEvents = [];
  const second = new HarnessHost((event, payload) => resumedEvents.push({ event, payload }), new SessionStore(store.root), anthropicStub([]).fetchImpl);
  t.after(() => second.stop());
  second.setCredentials({ anthropic: { key: 'sk-ant-test-key' } });
  const resumed = await second.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'guarded', historyLimit: 100, inlineHistory: true });
  assert.equal(resumedEvents.filter((e) => e.event === 'item').length, 0, 'inlineHistory emits no per-item events');
  assert.ok(Array.isArray(resumed.history?.items) && resumed.history.items.length >= 2, 'inlineHistory returns transcript items directly');
  assert.equal(second.sessions.get(sessionId)?.approvalMode, 'guarded', 'approvalMode applies on resume');
});

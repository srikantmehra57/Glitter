// Harness tests: Questions to the user, Plan mode and plan review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SessionStore,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  settled,
  until,
  seededStore,
  databaseQuestion,
  indexOf,
  plan,
  toolNames,
} from './helpers/harness.mjs';

test("a pending question's batch is not repaired on resume", async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  await store.create({ sessionId: 'h-ask-pending', workspaceRoot: root, title: null, createdAt: now, updatedAt: now });
  const question = {
    userInputId: 'q-1', turnId: 't1', callId: 'c1', toolName: 'ask_user', itemId: 'i1',
    item: { itemId: 'i1', kind: 'userInput', status: 'inProgress', turnId: 't1' },
    questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }],
    results: [{ id: 'c1', name: 'ask_user', output: '' }, { id: 'c2', name: 'read_file', output: 'file text' }],
  };
  await store.append('h-ask-pending', [
    { type: 'message', message: { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'ask_user', input: {} }, { id: 'c2', name: 'read_file', input: { path: 'hello.txt' } }] } },
    { type: 'item', item: question.item },
    { type: 'question', question },
  ]);
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    throw new Error('resume must not call the model');
  };
  const { instance, events } = host(fetchImpl, store);
  const resumed = await instance.resumeSession({ sessionId: 'h-ask-pending', workspaceRoot: root });
  assert.equal(resumed.userInputs.length, 1, 'the question is still pending');
  assert.equal(events.filter(({ event }) => event === 'agentNotice').length, 0);
  const { messages, question: still } = await store.read('h-ask-pending');
  assert.equal(messages.at(-1).role, 'assistant', 'no filler was appended');
  assert.ok(still, 'the question record survives');
  const declined = await instance.respondUserInput({ sessionId: 'h-ask-pending', userInputId: resumed.userInputs[0].userInputId, response: { action: 'cancel' } });
  await instance.stop();
  assert.equal(declined.turnId, undefined, 'declining an older Build question also stops the task');
});

test('Plan mode does not write an output artifact for a large file listing', async () => {
  const root = await workspace();
  await Promise.all(Array.from({ length: 350 }, (_, index) => writeFile(join(root, `${String(index).padStart(4, '0')}-${'x'.repeat(100)}.txt`), '')));
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('list-1', 'list_files', { path: '.' }),
    () => textReply('Listed.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'plan' });
  await instance.sendTurn({ sessionId, text: 'inspect files' });
  await settled(events, 1);
  assert.match(JSON.stringify(calls[1].body.messages.at(-1)), /0000-x/);
  assert.equal(await stat(join(root, '.glitter')).catch(() => null), null, 'a read in Plan mode does not spill into the workspace');
});

test('ask_user ends the turn with a question, and the answer continues in a new turn', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([() => toolReply('a1', 'ask_user', databaseQuestion), () => textReply('Using Postgres.')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'set up the data layer' });
  const [first] = await settled(events, 1);
  assert.equal(first.payload.outcome.params.terminal, 'completed', 'a question is not a failure');
  assert.equal(calls.length, 1, 'no model call waits on the user');
  const asked = indexOf(events, ({ event, payload }) => event === 'userInputs' && payload.requests.length);
  assert.ok(asked > indexOf(events, ({ event }) => event === 'turnCompleted'), 'the question comes after turnCompleted, which clears questions in the app');
  const request = events[asked].payload;
  assert.equal(request.turnEnded, true);
  assert.deepEqual(request.requests[0].questions, [{ id: 'q1', header: 'Database', question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite', description: 'One file, no server.' }], selection: { mode: 'single' } }]);
  const { userInputId } = request.requests[0];
  await assert.rejects(instance.respondUserInput({ sessionId, userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'MySQL' }] } }), /Choose an option listed/);
  await instance.respondUserInput({ sessionId, userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Postgres', note: 'version 16' }] } });
  const started = events.find(({ event }) => event === 'turnStarted');
  assert.equal(started.payload.cause, 'userInput');
  await settled(events, 2);
  const result = calls[1].body.messages.at(-1).content[0];
  assert.equal(result.tool_use_id, 'a1');
  assert.equal(result.content, 'The user answered:\n- Which database?\n  Postgres (note: version 16)');
  const card = events.filter(({ event, payload }) => event === 'item' && payload.item.tool === 'ask_user').at(-1).payload.item;
  assert.equal(card.status, 'completed');
  assert.equal(card.visibleOutput, 'Postgres (note: version 16)');
  assert.deepEqual(events.filter(({ event }) => event === 'userInputs').at(-1).payload.requests, [], 'the card leaves once settled');
  await assert.rejects(instance.respondUserInput({ sessionId, userInputId, response: { action: 'cancel' } }), /no longer pending/);
});

test('answering a question carries the paused task\'s open checklist into the new turn', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([
    () => toolReply('p1', 'todo_write', { todos: [{ content: 'Read', status: 'completed' }, { content: 'Pick a database', status: 'in_progress' }, { content: 'Wire it up', status: 'pending' }] }),
    () => toolReply('a1', 'ask_user', databaseQuestion),
    () => toolReply('p2', 'todo_write', { todos: [{ content: 'Read', status: 'completed' }, { content: 'Pick a database', status: 'completed' }, { content: 'Wire it up', status: 'completed' }] }),
    () => textReply('Using Postgres.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'set up the data layer' });
  await settled(events, 1);
  const { userInputId } = events.filter(({ event, payload }) => event === 'userInputs' && payload.requests.length).at(-1).payload.requests[0];
  await instance.respondUserInput({ sessionId, userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Postgres' }] } });
  const { turnId } = events.find(({ event }) => event === 'turnStarted').payload;
  const started = indexOf(events, ({ event }) => event === 'turnStarted');
  const carried = events.find(({ event, payload }, index) => index > started && event === 'item' && payload.item.kind === 'taskChecklist' && payload.item.turnId === turnId);
  assert.ok(carried, 'the new turn owns the checklist, so the app keeps it docked');
  assert.equal(carried.payload.item.status, 'inProgress');
  assert.deepEqual(carried.payload.item.plan.map((row) => [row.text, row.status]), [['Read', 'completed'], ['Pick a database', 'inProgress'], ['Wire it up', 'pending']]);
  await settled(events, 2);
});

test('Build streams progress and waits for an approach decision before tools or queued work', async () => {
  const root = await workspace();
  const replyReady = Promise.withResolvers();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('inspect', 'read_file', { path: 'hello.txt' }),
    async () => {
      await replyReady.promise;
      const toolFrames = (index, id, name, input) => toolReply(id, name, input).slice(4, -1).map((frame) => ({ ...frame, index }));
      return [
        ...textReply('The data layer could use SQLite locally or Postgres on a server.').slice(0, -1),
        ...toolFrames(1, 'early-write', 'write_file', { path: 'db.txt', content: 'SQLite' }),
        ...toolFrames(2, 'choice', 'ask_user', databaseQuestion),
        ...toolFrames(3, 'late-write', 'write_file', { path: 'backup.txt', content: 'SQLite' }),
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      ];
    },
    () => toolReply('chosen-write', 'write_file', { path: 'db.txt', content: 'Postgres' }),
    () => textReply('Using Postgres.'),
    () => textReply('Handled the follow-up.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'build', approvalMode: 'onRequest' });
  await instance.sendTurn({ sessionId, text: 'Set up a data layer.' });
  const queued = await instance.sendTurn({ sessionId, text: 'Summarize the README.', ifBusy: 'queue' });
  assert.equal(queued.disposition, 'queued');
  replyReady.resolve();

  const asked = await until(events, ({ event, payload }) => event === 'userInputs' && payload.requests.length);
  const update = indexOf(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'agentMessage' && payload.item.status === 'inProgress');
  assert.ok(update >= 0 && update < events.indexOf(asked), 'assistant progress reaches the client before the question');
  await assert.rejects(stat(join(root, 'db.txt')), { code: 'ENOENT' });
  await assert.rejects(stat(join(root, 'backup.txt')), { code: 'ENOENT' });
  assert.equal(calls.length, 2, 'queued work stays behind the pending question');
  assert.equal(events.some(({ event, payload }) => event === 'turnStarted' && payload.turnId === queued.turnId), false);
  const system = calls[0].body.system.map((block) => block.text).join('\n');
  assert.match(system, /progress update.*first tool call/);
  assert.match(system, /materially different approaches[\s\S]*ask_user before choosing or making changes/);

  await instance.respondUserInput({ sessionId, userInputId: asked.payload.requests[0].userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Postgres' }] } });
  await settled(events, 3);
  const toolResults = calls[2].body.messages.at(-1).content.filter((block) => block.type === 'tool_result');
  assert.deepEqual(toolResults.map((block) => block.tool_use_id), ['early-write', 'choice', 'late-write']);
  assert.match(toolResults[1].content, /Postgres/);
  assert.equal(toolResults[0].is_error, true);
  assert.equal(toolResults[2].is_error, true);
  assert.equal(await readFile(join(root, 'db.txt'), 'utf8'), 'Postgres');
  await assert.rejects(stat(join(root, 'backup.txt')), { code: 'ENOENT' });
  assert.equal(events.filter(({ event }) => event === 'turnStarted').at(-1).payload.turnId, queued.turnId);
});

test('declining a required Build question leaves the proposed work stopped after reopening', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const first = host(anthropicStub([() => toolReply('choice', 'ask_user', databaseQuestion)]).fetchImpl, store);
  const { sessionId } = await first.instance.startSession({ workspaceRoot: root, mode: 'build' });
  await first.instance.sendTurn({ sessionId, text: 'Set up a data layer.' });
  await until(first.events, ({ event, payload }) => event === 'userInputs' && payload.requests.length);
  await first.instance.stop();

  const { calls, fetchImpl } = anthropicStub([() => textReply('I picked SQLite.')]);
  const second = host(fetchImpl, store);
  const reopened = await second.instance.resumeSession({ sessionId, workspaceRoot: root });
  const response = await second.instance.respondUserInput({ sessionId, userInputId: reopened.userInputs[0].userInputId, response: { action: 'cancel' } });
  assert.equal(response.turnId, undefined);
  assert.equal(calls.length, 0);
  assert.equal(second.events.some(({ event }) => event === 'turnStarted'), false);
});

test('Build asks in the reply when its client cannot display structured questions', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([() => textReply('Should the data layer use SQLite or Postgres?')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { questionChannel: false });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'build' });
  await instance.sendTurn({ sessionId, text: 'Set up a data layer.' });
  await settled(events, 1);
  assert.ok(!toolNames(calls[0].body).includes('ask_user'));
  assert.match(calls[0].body.system.map((block) => block.text).join('\n'), /present the viable approaches and their trade-offs in your reply. End the turn and wait/);
});

test('a pending question survives a restart, and a new message settles one left unanswered', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const first = anthropicStub([() => toolReply('a1', 'ask_user', databaseQuestion)]);
  const before = host(first.fetchImpl, store);
  const { sessionId } = await before.instance.startSession({ workspaceRoot: root });
  await before.instance.sendTurn({ sessionId, text: 'set up the data layer' });
  await settled(before.events, 1);
  await assert.rejects(before.instance.compactSession({ sessionId }), /pending question or plan/i);
  await before.instance.stop();
  const { calls, fetchImpl } = anthropicStub([() => textReply('Explained, thanks.'), () => toolReply('a2', 'ask_user', databaseQuestion), () => textReply('Moving on.')]);
  const after = host(fetchImpl, store);
  const opened = await after.instance.resumeSession({ sessionId, workspaceRoot: root });
  assert.equal(opened.userInputs.length, 1, 'the open question comes back with the thread');
  const replayed = after.events.find(({ event, payload }) => event === 'item' && payload.item.tool === 'ask_user');
  assert.equal(replayed.payload.item.status, 'inProgress', 'its call is still open, not cancelled');
  await after.instance.respondUserInput({ sessionId, userInputId: opened.userInputs[0].userInputId, response: { action: 'clarify', text: 'Whatever the hosting supports.' } });
  await settled(after.events, 1);
  assert.match(calls[0].body.messages.at(-1).content[0].content, /did not choose an answer\. They wrote instead:\nWhatever the hosting supports\./);
  // Asked again; this time the user types a new message instead of answering.
  await after.instance.sendTurn({ sessionId, text: 'ask me later' });
  await settled(after.events, 2);
  await after.instance.sendTurn({ sessionId, text: 'just pick one' });
  await settled(after.events, 3);
  const last = calls[2].body.messages.at(-1).content;
  assert.equal(last[0].tool_use_id, 'a2');
  assert.match(last[0].content, /did not answer and sent a new message instead/);
  assert.equal(last.at(-1).text, 'just pick one', 'the result sits ahead of the new message');
  const reopened = await host(fetchImpl, store).instance.resumeSession({ sessionId, workspaceRoot: root });
  assert.deepEqual(reopened.userInputs, [], 'a settled question does not come back');
});

test('ask_user retries a decision with a malformed options key before showing the card', async () => {
  const root = await workspace();
  const decision = databaseQuestion.questions[0];
  const malformed = { question: decision.question, header: decision.header, 'options perspektywa': decision.options };
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('malformed', 'ask_user', { questions: [malformed] }),
    () => toolReply('corrected', 'ask_user', {
      questions: [decision, { question: 'Who should own it?', options: [] }],
    }),
    () => textReply('Using Postgres.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'Ask me to choose a database and name its owner.' });
  await settled(events, 1);

  const requests = events.flatMap(({ event, payload }) => event === 'userInputs' ? payload.requests : []);
  assert.deepEqual(requests.map(({ toolCallId }) => toolCallId), ['corrected']);
  const error = calls[1].body.messages.at(-1).content[0];
  assert.equal(error.is_error, true);
  assert.match(error.content, /provide an "options" array/i);
  const [choice, openEnded] = requests[0].questions;
  assert.deepEqual(choice.options, decision.options);
  assert.deepEqual(openEnded.options, []);

  await instance.respondUserInput({
    sessionId,
    userInputId: requests[0].userInputId,
    response: { action: 'answer', answers: [
      { questionId: choice.id, selectedLabel: 'Postgres' },
      { questionId: openEnded.id, freeText: 'The platform team' },
    ] },
  });
  await settled(events, 2);
  assert.match(calls[2].body.messages.at(-1).content[0].content, /Postgres[\s\S]*The platform team/);
});

test('ask_user refuses malformed questions and a second ask in one reply, and is absent with no one to answer', async () => {
  const root = await workspace();
  const twoAsks = () => [
    { type: 'message_start', message: { usage: { input_tokens: 10 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'x1', name: 'ask_user' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(databaseQuestion) } },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'x2', name: 'ask_user' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(databaseQuestion) } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } },
  ];
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('bad', 'ask_user', { questions: [{ question: 'Which?', options: [{ label: 'Only one' }] }] }),
    twoAsks,
    () => textReply('ok'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'ask' });
  await settled(events, 1);
  assert.match(calls[1].body.messages.at(-1).content[0].content, /needs no options \(a free answer\) or 2 to 6 options/);
  const request = events.find(({ event, payload }) => event === 'userInputs' && payload.requests.length).payload.requests[0];
  assert.equal(request.toolCallId, 'x1');
  await instance.respondUserInput({ sessionId, userInputId: request.userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Postgres' }] } });
  await settled(events, 2);
  const results = calls[2].body.messages.at(-1).content;
  assert.match(results[0].content, /Postgres/);
  assert.match(results[1].content, /Only one set of questions can wait at a time/);
  const headless = host(anthropicStub([() => textReply('hi')]).fetchImpl, new SessionStore(await seededStore()), { approvalChannel: false });
  const opened = await headless.instance.startSession({ workspaceRoot: root });
  assert.equal(headless.instance.registry.snapshot({ sessionId: opened.sessionId, turnId: 't', workspaceRoot: root, mode: 'build' }).tools.has('ask_user'), false);
});

test('Plan mode ends with a plan review, and approval turns it off before the next turn', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'exit_plan_mode', { plan }),
    () => toolReply('w1', 'write_file', { path: 'db.ts', content: 'export {};\n' }),
    () => textReply('Built.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'plan', approvalMode: 'onRequest' });
  await instance.sendTurn({ sessionId, text: 'plan the data layer' });
  await settled(events, 1);
  assert.ok(toolNames(calls[0].body).includes('exit_plan_mode'), 'offered in Plan mode');
  assert.match(calls[0].body.system.map((block) => block.text).join('\n'), /present it with exit_plan_mode/);
  const request = events.find(({ event, payload }) => event === 'userInputs' && payload.requests.length).payload.requests[0];
  assert.deepEqual(request.intent, { kind: 'planReview', plan });
  assert.deepEqual(request.questions[0].options.map((option) => option.label), ['Approve', 'Keep planning'], 'a client without the review card still gets a named choice');
  assert.equal(request.questions[0].options[0].preview.content, plan);
  await instance.respondUserInput({ sessionId, userInputId: request.userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Approve' }] } });
  await settled(events, 2);
  assert.equal(events.filter(({ event }) => event === 'agentConfig').at(-1).payload.config.mode, 'build', 'the app sees Build mode');
  assert.equal(calls[1].body.messages.at(-1).content[0].content, 'The user approved the plan. Plan mode is now off: carry the plan out.');
  assert.equal(toolNames(calls[1].body).includes('exit_plan_mode'), false, 'Build mode has no plan review to leave by');
  assert.doesNotMatch(calls[1].body.system.map((block) => block.text).join('\n'), /PLAN MODE/);
  assert.equal(await readFile(join(root, 'db.ts'), 'utf8'), 'export {};\n', 'the edit Plan mode would refuse now runs');
});

test('plan feedback is the user\'s own message, and keeping the plan costs no model call', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'exit_plan_mode', { plan }),
    () => toolReply('p2', 'exit_plan_mode', { plan: `${plan}\n3. Add tests.` }),
    () => textReply('Noted.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'plan' });
  await instance.sendTurn({ sessionId, text: 'plan it' });
  await settled(events, 1);
  const pending = () => events.filter(({ event, payload }) => event === 'userInputs' && payload.requests.length).at(-1).payload.requests[0];
  await assert.rejects(instance.respondUserInput({ sessionId, userInputId: pending().userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Ship it' }] } }), /Choose Approve or Keep planning/);
  await instance.respondUserInput({ sessionId, userInputId: pending().userInputId, response: { action: 'clarify', text: 'Add tests first.' } });
  await settled(events, 2);
  const sent = calls[1].body.messages.at(-1).content;
  assert.match(sent[0].content, /did not approve the plan\. Their feedback follows/);
  assert.equal(sent.at(-1).text, 'Add tests first.', 'the feedback reaches the model as the user\'s message');
  assert.ok(events.some(({ event, payload }) => event === 'item' && payload.item.kind === 'userMessage' && payload.item.text === 'Add tests first.'), 'and the transcript shows it');
  assert.ok(toolNames(calls[1].body).includes('exit_plan_mode'), 'still in Plan mode');
  const before = calls.length;
  await instance.respondUserInput({ sessionId, userInputId: pending().userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Keep planning' }] } });
  assert.equal(calls.length, before, 'keeping the plan starts no turn');
  assert.equal(events.filter(({ event }) => event === 'turnStarted').length, 1);
  await instance.sendTurn({ sessionId, text: 'ok, later' });
  await settled(events, 3);
  assert.match(calls.at(-1).body.messages.at(-1).content[0].content, /is staying in Plan mode/, 'the kept review stays in the history ahead of the next message');
});

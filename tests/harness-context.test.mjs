// Harness tests: Context fitting, output caps, overflow recovery, compaction, pins and cache health.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  cacheHistory,
  HarnessHost,
  SessionStore,
  resolveProvider,
  UNKNOWN_CONTEXT_WINDOW,
  UNKNOWN_OUTPUT_TOKENS,
  CARRIED_PINS_MARKER,
  SPAN_COMPACTION_MARKER,
  budgetWindow,
  clipRecency,
  contextBudget,
  estimateRequestTokens,
  fitHistory,
  fitRequest,
  headTail,
  outputReserve,
  requestOutputTokens,
  skeleton,
  applyEvictions,
  analyzeCacheHealth,
  fingerprintRequestPrefix,
  inspectContextRequest,
  capPinsForCompaction,
  transcriptOf,
  summaryRequest,
  SUMMARY_SYSTEM,
  summaryCharLimit,
  validateSpanBounds,
  COMPACTION_RECORD_VERSION,
  diagnostics,
  TEST_PNG,
  sse,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  trusted,
  settled,
  until,
  seededStore,
  runReadBigWindow,
  windowWithHistoryBudget,
  compactAfterTurns,
  withoutMarks,
} from './helpers/harness.mjs';

test('Continue restores the last unfinished checklist after reopening compacted history', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const checklist = (id, status) => toolReply(id, 'todo_write', { todos: [
    { content: 'Read the file', status: 'completed' },
    { content: 'Verify the change', status },
  ] });
  const { calls, fetchImpl } = anthropicStub([
    () => checklist('p1', 'pending'),
    () => textReply('Verification remains.'),
    () => textReply('Pausing here.'),
    () => textReply('What should I verify?'),
    () => checklist('p2', 'completed'),
    () => textReply('Verified.'),
    () => textReply('Unrelated reply.'),
  ]);
  const first = host(fetchImpl, store);
  const { sessionId } = await first.instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await first.instance.sendTurn({ sessionId, text: 'Check the change.' });
  assert.equal((await settled(first.events, 1)).length, 1);
  await first.instance.closeSession({ sessionId });
  await store.append(sessionId, [
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'old-continue', state: 'open' } },
    { type: 'item', item: { itemId: 'old-continue:user', kind: 'userMessage', turnId: 'old-continue', text: 'Continue from the last interruption. Finish remaining work.', status: 'completed' } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'old-continue', state: 'cancelled' } },
    { type: 'compaction', version: COMPACTION_RECORD_VERSION, messages: [
      { role: 'user', content: [{ type: 'text', text: 'Previous conversation summary.' }] },
    ] },
  ]);

  const reopened = host(fetchImpl, store);
  await reopened.instance.resumeSession({ sessionId, workspaceRoot: root, historyLimit: 1 });
  assert.ok(reopened.events.some(({ event, payload }) => event === 'item' && payload.item.kind === 'taskChecklist'), 'the unfinished plan can be continued without paging back');
  const turn = await reopened.instance.sendTurn({ sessionId, text: 'Continue', continueTask: true });
  assert.equal((await settled(reopened.events, 1)).length, 1);
  const cards = reopened.events.filter(({ event, payload }) => event === 'item' && payload.item.turnId === turn.turnId && payload.item.kind === 'taskChecklist').map(({ payload }) => payload.item);
  assert.deepEqual(cards[0]?.plan.map((row) => [row.text, row.status]), [['Read the file', 'completed'], ['Verify the change', 'pending']]);
  assert.deepEqual(cards.at(-1)?.plan.map((row) => row.status), ['completed', 'completed']);
  assert.match(JSON.stringify(calls[3].body.system), /Verify the change/);
  assert.match(JSON.stringify(calls[4].body.messages.at(-1)), /1 unfinished step/);
  await reopened.instance.sendTurn({ sessionId, text: 'Unrelated question' });
  assert.equal((await settled(reopened.events, 2)).length, 2);
  assert.doesNotMatch(JSON.stringify(calls[6].body.system), /Verify the change/);
});

test('fork cut after a compaction keeps the compacted history', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance } = host(async () => sse(textReply('ok')), store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await store.append(sessionId, [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'old request' }] } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 't1', state: 'open' } },
    { type: 'item', item: { itemId: 't1:user', kind: 'userMessage', status: 'completed', turnId: 't1', text: 'old request' } },
    { type: 'message', message: { role: 'assistant', text: 'old reply' } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 't1', state: 'completed' } },
  ]);
  await store.append(sessionId, [{ type: 'compaction', version: COMPACTION_RECORD_VERSION, messages: [{ role: 'user', content: [{ type: 'text', text: 'SUMMARY of old work' }] }] }]);
  await store.append(sessionId, [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'new request' }] } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 't2', state: 'open' } },
    { type: 'item', item: { itemId: 't2:user', kind: 'userMessage', status: 'completed', turnId: 't2', text: 'new request' } },
    { type: 'message', message: { role: 'assistant', text: 'new reply' } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 't2', state: 'completed' } },
  ]);
  const forked = await instance.forkSession({ sessionId, workspaceRoot: root, cutTurnId: 't2' });
  const cut = await store.read(forked.sessionId);
  assert.match(JSON.stringify(cut.messages), /SUMMARY of old work/, 'the compaction before the cut is kept');
  assert.doesNotMatch(JSON.stringify(cut.messages), /new request/);
  assert.doesNotMatch(JSON.stringify(cut.messages), /old request/, 'pre-compaction messages stay compacted');
  await instance.stop();
});

test('an unknown context window is named without switching the model', async () => {
  const root = await workspace();
  let model = '';
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    model = JSON.parse(init.body).model;
    return sse([{ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.setCredentials({ ollama: {} });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 8000);
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  const notices = events.filter(({ event, payload }) => event === 'agentNotice' && /unknown context window/.test(payload.message ?? ''));
  assert.equal(notices.length, 1);
  assert.match(notices[0].payload.message, /ollama\/local-writer/);
  assert.match(notices[0].payload.message, /provisional 32,768-token budget.*set the model's context window/i);
  assert.equal(model, 'local-writer');
  const before = events.length;
  await instance.sendTurn({ sessionId, text: 'again' });
  await until(events, () => events.filter(({ event }) => event === 'turnCompleted').length > 1, 8000);
  assert.equal(events.slice(before).filter(({ event, payload }) => event === 'agentNotice' && /unknown context window/.test(payload.message ?? '')).length, 0);
});

test('the provisional window stops oversized input and accepts it after the user sets the real window', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    calls.push(JSON.parse(init.body));
    return sse([{ choices: [{ delta: { content: 'continued' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), store, fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'ollama/local-writer' });
  const original = `ORIGINAL-REQUEST ${'漢'.repeat(30_000)}`;
  await instance.sendTurn({ sessionId, text: original });
  const failed = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(failed.payload.outcome.params.terminal, 'failed');
  assert.match(failed.payload.outcome.params.error.message, /provisional 32,768-token budget.*context window is unknown/i);
  assert.match(failed.payload.outcome.params.error.message, /Settings → Models/);
  assert.equal(calls.length, 0, 'a request above the fallback is not sent');
  assert.equal(events.some(({ event, payload }) => event === 'sessionFacts' && payload.context?.windowTokens === UNKNOWN_CONTEXT_WINDOW), false, 'the fallback is never presented as the provider window');
  assert.match(JSON.stringify((await store.read(sessionId)).messages), /ORIGINAL-REQUEST/);

  await instance.modelLibraryPut({ providerId: 'ollama', model: 'local-writer', contextWindow: 100_000 });
  await instance.sendTurn({ sessionId, text: 'continue' });
  const completed = await settled(events, 2);
  assert.equal(completed[1].payload.outcome.params.terminal, 'completed');
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls[0].messages), /ORIGINAL-REQUEST/, 'the original request survives and reaches the model');
  assert.equal(calls[0].max_tokens, 10_000, 'the explicit window replaces the provisional reserve');
});

test('a large output maximum is reduced and identified as provisional when the window is unknown', async (t) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    calls.push(JSON.parse(init.body));
    return sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  await instance.modelLibraryPut({ providerId: 'ollama', model: 'local-writer', maxOutputTokens: 64_000 });
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: 'hello' });
  assert.equal((await until(events, ({ event }) => event === 'turnCompleted')).payload.outcome.params.terminal, 'completed');
  assert.equal(calls[0].max_tokens, 16_384);
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && /16,384 output tokens.*provisional context budget/.test(payload.message ?? '')));
});

test('a listed context window is not announced as unknown', async () => {
  const root = await workspace();
  const window = await windowWithHistoryBudget(2_000);
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models')) {
      // A family-unknown model, but the listing states the window: catalog evidence.
      return Response.json({ data: [{ id: 'local-writer', context_length: window }] });
    }
    return sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(events.some(({ event, payload }) => event === 'agentNotice' && /unknown context window/.test(String(payload.message ?? ''))), false, 'the gap notice reflects the resolved window');
});

test('cached input counts in the context window, and the session keeps the counters apart', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([
    () => [
      { type: 'message_start', message: { usage: { input_tokens: 20, cache_read_input_tokens: 100000, cache_creation_input_tokens: 500 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
    ],
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const context = events.filter(({ event, payload }) => event === 'sessionFacts' && payload.context).at(-1).payload.context;
  assert.equal(context.usedTokens, 100520);
  assert.equal(context.cacheReadTokens, 100000);
  assert.equal(context.cacheWriteTokens, 500);
  const usage = events.filter(({ event, payload }) => event === 'sessionFacts' && payload.usage).at(-1).payload.usage;
  assert.equal(usage.promptTokens, 20);
  assert.equal(usage.cacheReadTokens, 100000);
  assert.equal(usage.cacheWriteTokens, 500);
  assert.equal(usage.outputTokens, 4);
  assert.equal(usage.totalTokens, 100524);
});

test('a cached call counts its cache in the input, and a retry says which attempt landed', async () => {
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    if (attempts === 1) return sse(textReply('half a repl').slice(0, 3));
    return sse([
      { type: 'message_start', message: { usage: { input_tokens: 20, cache_read_input_tokens: 100000, cache_creation_input_tokens: 500 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'whole reply' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
    ]);
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'hi' });
  await until(events, ({ event }) => event === 'turnCompleted', 8000);
  const calls = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.equal(calls.length, 2, 'the failed attempt and successful retry are both accounted for');
  assert.equal(calls[0].stopReason, 'error');
  assert.equal(calls[0].inputTokens, 1200);
  assert.equal(calls[1].attempt, 2);
  assert.equal(calls[1].inputTokens, 100520, 'cached tokens are input');
  assert.equal(calls[1].cachedTokens, 100500);
  assert.equal(calls[1].cacheReadTokens, 100000);
  assert.equal(calls[1].cacheWriteTokens, 500);
  const usage = events.filter(({ event, payload }) => event === 'sessionFacts' && payload.usage).at(-1).payload.usage;
  assert.equal(usage.promptTokens, 1220, 'the failed attempt contributes to the session total');
  assert.equal(usage.cacheReadTokens, 100000);
  assert.equal(usage.cacheWriteTokens, 500);
});

test('an Anthropic context-window cutoff never runs a valid-looking tool call', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => {
      const frames = toolReply('tu_cut', 'write_file', { path: 'cutoff.txt', content: 'must not be written' });
      frames.at(-1).delta.stop_reason = 'model_context_window_exceeded';
      return frames;
    },
    () => textReply('The incomplete call was not run.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'write a file' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(await stat(join(root, 'cutoff.txt')).catch(() => null), null);
  assert.match(JSON.stringify(calls[1].body.messages), /not executed/i);
});

test('compaction budgets the shortened first request and keeps the latest work', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: `START ${'x'.repeat(40_000)} END` }] },
    { role: 'assistant', text: 'Initial analysis.' },
    { role: 'user', content: [{ type: 'text', text: 'Keep this correction.' }] },
    { role: 'assistant', text: 'Latest progress.' },
    { role: 'tool', results: [{ id: 'test', name: 'bash', output: 'LATEST TEST FAILED' }] },
    { role: 'assistant', text: 'LATEST CONCLUSION' },
  ];
  const transcript = transcriptOf(messages, 8000);
  assert.ok(transcript.length <= 8000);
  assert.match(transcript, /START/);
  assert.match(transcript, /LATEST TEST FAILED/);
  assert.match(transcript, /LATEST CONCLUSION/);
  assert.match(transcript, /Keep this correction/);
});

test('the compaction request fits multilingual text without splitting characters', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: `FIRST-GOAL ${'漢'.repeat(20_000)}` }] },
    { role: 'assistant', text: `old work ${'😀'.repeat(3_000)}` },
    { role: 'user', content: [{ type: 'text', text: `correction ${'漢'.repeat(20_000)}` }] },
    { role: 'assistant', text: `LATEST-STATE ${'😀'.repeat(3_000)}` },
  ];
  const before = JSON.stringify(messages);
  const system = { stable: 'summarize carefully', volatile: 'serving model' };
  const request = summaryRequest(messages, { system, inputBudget: 4_000 });
  const text = request[0].content[0].text;
  assert.ok(estimateRequestTokens({ system, messages: request, tools: [] }) <= 4_000);
  assert.match(text, /FIRST-GOAL/);
  assert.match(text, /LATEST-STATE/);
  assert.match(text, /omitted/);
  assert.doesNotMatch(text, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u, 'truncation never leaves an unmatched surrogate');
  assert.equal(JSON.stringify(messages), before, 'the input history is unchanged');
});

test('the summary keeps approvals, open questions and artifact references', () => {
  // The prompt must direct the summarizer to keep these, not only the goal and work.
  assert.match(SUMMARY_SYSTEM, /approv/i, 'the summary keeps what the user approved');
  assert.match(SUMMARY_SYSTEM, /denied|deny/i, 'a denied action must not be re-attempted');
  assert.match(SUMMARY_SYSTEM, /question/i, 'an open question stays visible');
  assert.match(SUMMARY_SYSTEM, /artifact|tool-output/i, 'saved artifact paths survive');
  // And the transcript it summarizes must actually carry them.
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'Deploy the change.' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'bash', input: { command: 'rm -rf build' } }] },
    { role: 'tool', results: [{ id: 'c1', name: 'bash', output: 'The tool call was not approved, and it did not run. Do not retry it unless the user asks.', isError: true }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'c2', name: 'bash', input: { command: 'npm test' } }] },
    { role: 'tool', results: [{ id: 'c2', name: 'bash', output: '[Tool output externalized\nTool: bash\nSource: npm test\nArtifact: /ws/.glitter/tool-output/out-1.txt\nRecover the needed facts from this artifact now, before answering.\nDo not treat this receipt as evidence.]' }] },
    { role: 'user', content: [{ type: 'text', text: 'Should I also bump the version?' }] },
  ];
  const request = summaryRequest(messages, { system: { stable: SUMMARY_SYSTEM, volatile: '' }, inputBudget: 8_000 });
  const text = request[0].content[0].text;
  assert.match(text, /not approved, and it did not run/);
  assert.match(text, /\.glitter\/tool-output\/out-1\.txt/);
  assert.match(text, /Should I also bump the version/);
});

test('the summary character limit scales with the requested output', () => {
  assert.equal(summaryCharLimit(1_000), 8_000);
  assert.ok(summaryCharLimit(8_192) > 8_192 * 4, 'headroom over the estimator ASCII rate');
  assert.equal(summaryCharLimit(0), 8, 'a zero reserve still yields a positive bound');
});

test('an unknown summary window has a bounded token estimate and tiny budgets fail clearly', () => {
  const messages = [{ role: 'user', content: [{ type: 'text', text: `FIRST ${'漢'.repeat(450_000)} LAST` }] }];
  const system = { stable: 'summary', volatile: '' };
  const request = summaryRequest(messages, { system, inputBudget: null });
  assert.ok(estimateRequestTokens({ system, messages: request, tools: [] }) <= contextBudget(UNKNOWN_CONTEXT_WINDOW, UNKNOWN_OUTPUT_TOKENS).input);
  assert.ok(request[0].content[0].text.length < 400_000);
  assert.match(request[0].content[0].text, /FIRST/);
  assert.match(request[0].content[0].text, /LAST/);
  assert.throws(() => summaryRequest(messages, { system, inputBudget: 32 }), /not enough context.*full transcript is preserved/i);
});

test('the estimator counts system, tools and history conservatively', () => {
  const system = { stable: 's'.repeat(400), volatile: 'v'.repeat(400) };
  const tools = [{ name: 'read_file', description: 'Read a file.', parameters: { type: 'object' } }];
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'm'.repeat(400) }] }];
  const fixed = estimateRequestTokens({ system, messages: [], tools: [] });
  const withMessage = estimateRequestTokens({ system, messages, tools: [] });
  assert.ok(fixed > 200, 'the request envelope counts in addition to the text');
  assert.ok(withMessage > fixed + 100, 'message and content structure count');
  assert.ok(estimateRequestTokens({ system, messages, tools }) > withMessage, 'tool schemas count');
  assert.ok(estimateRequestTokens({ system, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/png', data: 'x' }] }], tools: [] }) >= 1100, 'an image costs a flat estimate, not its bytes');
});

test('the estimator budgets multilingual text, dense code, and repaired tool results', () => {
  const estimate = (text) => estimateRequestTokens({ system: { stable: '', volatile: '' }, messages: [{ role: 'user', content: [{ type: 'text', text }] }], tools: [] });
  assert.ok(estimate('漢'.repeat(1_000)) >= 1_000, 'CJK is not treated as four characters per token');
  assert.ok(estimate('😀'.repeat(500)) >= 1_000, 'supplementary characters count as two UTF-16 units');
  assert.ok(estimate('{}();'.repeat(200)) > estimate('abcde'.repeat(200)), 'punctuation-heavy code costs more than ASCII prose');
  const call = { role: 'assistant', text: '', toolCalls: [{ id: 'pending', name: 'bash', input: { command: 'true' } }] };
  const missing = estimateRequestTokens({ system: { stable: '', volatile: '' }, messages: [call], tools: [] });
  const completed = estimateRequestTokens({ system: { stable: '', volatile: '' }, messages: [call, { role: 'tool', results: [{ id: 'pending', name: 'bash', output: 'ok' }] }], tools: [] });
  assert.ok(missing > completed, 'the filler inserted for an interrupted call is budgeted before the wire repairs it');
});

test('fitting recalculates the token savings of multilingual output', () => {
  const messages = [
    { role: 'assistant', text: '', toolCalls: [{ id: 'result', name: 'read_file', input: {} }] },
    { role: 'tool', results: [{ id: 'result', name: 'read_file', output: '漢'.repeat(12_000) }] },
  ];
  const fitted = fitHistory({ messages, budget: 2_000 });
  assert.equal(fitted.outcome, 'fitted');
  assert.match(fitted.messages[1].results[0].output, /shortened to fit/);
  const request = estimateRequestTokens({ system: { stable: '', volatile: '' }, messages: fitted.messages, tools: [] });
  const envelope = estimateRequestTokens({ system: { stable: '', volatile: '' }, messages: [], tools: [] });
  assert.equal(fitted.tokens, request - envelope, 'the reported fitted size matches a fresh estimate');
  assert.equal(messages[1].results[0].output.length, 12_000, 'the saved history remains unchanged');
});

test('the shared request fitter includes fixed instructions and tool schemas', () => {
  const system = { stable: 'policy '.repeat(100), volatile: 'identity' };
  const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object' } }];
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'inspect the project' }] }];
  const fixed = estimateRequestTokens({ system, messages: [], tools });
  const total = estimateRequestTokens({ system, messages, tools });
  const fitted = fitRequest({ system, messages, tools, inputBudget: total });
  assert.equal(fitted.outcome, 'fitted');
  assert.equal(fitted.tokens, total);
  assert.equal(fitRequest({ system, messages, tools, inputBudget: fixed }).outcome, 'unfittable');
  const unknown = fitRequest({ system, messages, tools, inputBudget: null });
  assert.equal(unknown.outcome, 'unknown_window');
  assert.equal(unknown.messages, messages);
});

test('signed reasoning and tool-call metadata count against the context window', () => {
  const messages = [
    { role: 'assistant', text: '', thinking: [{ text: 'thinking', signature: 's'.repeat(4_000), redacted: 'r'.repeat(4_000), id: 'i'.repeat(400) }], toolCalls: [{ id: 'c'.repeat(400), name: 'read_file', input: {}, signature: 't'.repeat(4_000) }] },
    { role: 'tool', results: [{ id: 'c'.repeat(400), name: 'read_file', output: 'ok' }] },
  ];
  const estimate = estimateRequestTokens({ system: { stable: '', volatile: '' }, messages, tools: [] });
  assert.ok(estimate >= 3_000, 'opaque data replayed to the provider consumes budget');
  const fitted = fitHistory({ messages, budget: 500 });
  assert.equal(fitted.outcome, 'unfittable', 'the fit cannot ignore opaque data it must preserve');
  const envelope = estimateRequestTokens({ system: { stable: '', volatile: '' }, messages: [], tools: [] });
  assert.equal(fitted.tokens, estimate - envelope, 'request estimation and fitting count the same history');
});

test('the budget keeps an output reserve, and a small window keeps a positive input', () => {
  assert.deepEqual(contextBudget(200_000), { input: 180_000, output: 20_000 });
  assert.deepEqual(outputReserve(200_000), 20_000);
  assert.deepEqual(contextBudget(2_000), { input: 1_800, output: 200 });
  assert.deepEqual(contextBudget(200_000, 64_000), { input: 136_000, output: 64_000 });
  assert.equal(budgetWindow(null), 32_768);
  assert.equal(budgetWindow(100_000), 100_000);
  assert.deepEqual(contextBudget(budgetWindow(null), UNKNOWN_OUTPUT_TOKENS), { input: 24_576, output: 8_192 });
});

test('output caps use model metadata, leave input room, and have a bounded unknown fallback', () => {
  const model = { providerId: 'openai', model: 'gpt-5.4', wire: 'openai' };
  assert.equal(requestOutputTokens({ ...model, window: 200_000, listedOutput: 64_000 }), 64_000);
  assert.equal(requestOutputTokens({ ...model, window: 20_000, listedOutput: 64_000 }), 10_000, 'an oversized maximum leaves half the window for input');
  assert.equal(requestOutputTokens({ ...model, window: 20_000 }), 2_000, 'a known window has a proportional reserve');
  assert.equal(requestOutputTokens({ ...model }), 8_192, 'an unknown output limit has an explicit fallback');
  assert.equal(requestOutputTokens({ ...model, listedOutput: 100_000 }), 16_384, 'an unlisted window bounds a larger configured output cap');
  assert.equal(requestOutputTokens({ providerId: 'anthropic', model: 'claude-3-5-haiku', wire: 'anthropic', window: 200_000 }), 8_192, 'a smaller family maximum is respected');
});

test('fitHistory distinguishes fitted, unfittable and unknown-window outcomes', () => {
  const original = 'x'.repeat(12_000);
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'do it' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'a', name: 'bash', input: { command: 'one' } }] },
    { role: 'tool', results: [{ id: 'a', name: 'bash', output: original }] },
  ];
  const empty = estimateRequestTokens({ system: { stable: '', volatile: '' }, messages: [], tools: [] });
  const tokens = estimateRequestTokens({ system: { stable: '', volatile: '' }, messages, tools: [] }) - empty;
  const exact = fitHistory({ messages, budget: tokens });
  assert.equal(exact.outcome, 'fitted');
  assert.equal(exact.tokens, tokens);
  assert.equal(exact.messages, messages, 'an unchanged request keeps its identity for caching');
  const impossible = fitHistory({ messages, budget: 1 });
  assert.equal(impossible.outcome, 'unfittable');
  assert.equal(impossible.trimmed, true);
  assert.ok(impossible.tokens > 1);
  assert.equal(messages[2].results[0].output, original, 'even a failed request view leaves the transcript untouched');
  const unknown = fitHistory({ messages, budget: null, force: true });
  assert.equal(unknown.outcome, 'unknown_window');
  assert.equal(unknown.trimmed, false);
  assert.equal(unknown.messages, messages, 'an unknown window preserves the request and its identity');
  assert.equal(unknown.messages[2].results[0].output, original);
});

test('fitHistory shortens the oldest results first, newest intact, and the ladder marks what it dropped', () => {
  const big = 'x'.repeat(12_000);
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'do it' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'a', name: 'bash', input: { command: 'one' } }] },
    { role: 'tool', results: [{ id: 'a', name: 'bash', output: big }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'b', name: 'bash', input: { command: 'two' } }] },
    { role: 'tool', results: [{ id: 'b', name: 'bash', output: big }] },
  ];
  // 6,000 tokens of results + ~30 of the rest. A budget that one head/tail satisfies trims only the oldest.
  const one = fitHistory({ messages, budget: 4_200 });
  assert.equal(one.trimmed, true);
  assert.match(one.messages[2].results[0].output, /chars elided/, 'the oldest result is head+tail');
  assert.equal(one.messages[4].results[0].output, big, 'the newest result stays verbatim');
  assert.ok(one.tokens <= 4_200, `fits (${one.tokens})`);
  // A budget head/tail cannot satisfy reaches the skeleton rung, which names the tool
  // and the *original* size. The oldest result descends completely before the next is touched.
  const none = fitHistory({ messages, budget: 1_500 });
  assert.match(none.messages[2].results[0].output, /shortened to fit the context window/);
  assert.match(none.messages[2].results[0].output, /Tool: bash/);
  assert.match(none.messages[2].results[0].output, /Size: 12,000 chars/, 'the skeleton reports the original size');
  assert.match(none.messages[4].results[0].output, /chars elided/, 'the newest result stays one rung up');
  assert.ok(none.tokens <= 1_500, `fits (${none.tokens})`);
  // Enough pressure skeletons everything.
  const all = fitHistory({ messages, budget: 300 });
  assert.match(all.messages[2].results[0].output, /shortened to fit/);
  assert.match(all.messages[4].results[0].output, /shortened to fit/, 'extreme pressure reaches every result');
  // A result that fits is returned as-is, and the input array is never mutated.
  const roomy = fitHistory({ messages, budget: 100_000 });
  assert.equal(roomy.trimmed, false);
  assert.equal(messages[2].results[0].output, big, 'the canonical history is untouched');
});

test('cache breakpoints mark the last message and the one that ended the previous call', () => {
  const marked = cacheHistory([
    { role: 'user', content: [{ type: 'text', text: 'a' }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'tool_use', id: '1', name: 'grep', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: 'x' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'b' }, { type: 'thinking', thinking: 't', signature: 's' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: '2', content: 'y' }, { type: 'text', text: 'steer' }] },
  ]);
  assert.equal(marked[4].content[1].cache_control.type, 'ephemeral', 'the newest block writes the cache');
  assert.equal(marked[2].content[0].cache_control.type, 'ephemeral', 'the previous call’s last block is read back');
  assert.equal(marked[0].content[0].cache_control, undefined);
  assert.equal(marked[3].content[1].cache_control, undefined, 'a thinking block never carries a breakpoint');
});

test('the recency clip moves in steps, so the shortened prefix stays stable between calls', () => {
  const messages = [];
  for (let i = 0; i < 11; i += 1) {
    messages.push({ role: 'user', content: [{ type: 'text', text: `msg ${i}` }] });
    messages.push({ role: 'tool', results: [{ id: `r${i}`, name: 'bash', output: 'y'.repeat(9_000) }] });
  }
  const first = clipRecency(messages.slice(0, 18));
  const second = clipRecency(messages.slice(0, 20));
  assert.deepEqual(second.slice(0, 18).map((message) => JSON.stringify(message)), first.map((message) => JSON.stringify(message)), 'two more messages do not rewrite the earlier ones');
});

test('clipRecency keeps the last 8 messages verbatim and shortens older output', () => {
  const messages = [];
  for (let i = 0; i < 10; i += 1) {
    messages.push({ role: 'user', content: [{ type: 'text', text: `msg ${i}` }] });
    messages.push({ role: 'tool', results: [{ id: `r${i}`, name: 'bash', output: 'y'.repeat(9_000) }] });
  }
  const clipped = clipRecency(messages);
  assert.equal(clipped.length, messages.length);
  // Messages 0..11 are outside the last-8 window; their tool results (odd indices) are clipped.
  assert.match(clipped[1].results[0].output, /older output shortened/, 'the oldest tool result is clipped');
  assert.ok(clipped[1].results[0].output.length < 9_000);
  assert.equal(clipped[13].results[0].output.length, 9_000, 'a tool result inside the recency window is verbatim');
  assert.equal(clipped[19].results[0].output.length, 9_000, 'the newest tool result is verbatim');
});

test('a recent file read keeps recency priority over an older command result', () => {
  const big = 'x'.repeat(12_000);
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'work' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'cmd', name: 'bash', input: { command: 'make test' } }] },
    { role: 'tool', results: [{ id: 'cmd', name: 'bash', output: big }] },
    ...Array.from({ length: 4 }, (_, index) => ({ role: 'user', content: [{ type: 'text', text: `keep ${index}` }] })),
    { role: 'assistant', text: '', toolCalls: [{ id: 'read', name: 'read_file', input: { path: 'src/a.ts' } }] },
    { role: 'tool', results: [{ id: 'read', name: 'read_file', output: big }] },
  ];
  const fitted = fitHistory({ messages, budget: 4_500 });
  assert.equal(fitted.messages.at(-1).results[0].output, big, 'a page inside the recent window stays verbatim');
  assert.match(fitted.messages[2].results[0].output, /chars elided/, 'the older command result gives up bytes instead');
});

test('the recency clip names the file a shortened read came from', () => {
  const messages = [];
  for (let index = 0; index < 10; index += 1) {
    messages.push({ role: 'user', content: [{ type: 'text', text: `msg ${index}` }] });
    messages.push({ role: 'assistant', text: '', toolCalls: [{ id: `r${index}`, name: 'read_file', input: { path: `src/f${index}.ts` } }] });
    messages.push({ role: 'tool', results: [{ id: `r${index}`, name: 'read_file', output: 'y'.repeat(9_000) }] });
  }
  const clipped = clipRecency(messages);
  assert.match(clipped[2].results[0].output, /older output shortened; re-read src\/f0\.ts with read_file/, 'the clip keeps the reference');
  assert.match(clipped[5].results[0].output, /older output shortened; re-read src\/f1\.ts with read_file/);
  assert.equal(clipped.at(-1).results[0].output.length, 9_000, 'the newest read stays verbatim');
});

test('tool-output fitting never splits supplementary Unicode characters', () => {
  const output = `a${'😀'.repeat(7_000)}z`;
  const messages = [
    { role: 'tool', results: [{ id: 'old', name: 'read_file', output }] },
    ...Array.from({ length: 16 }, () => ({ role: 'user', content: [{ type: 'text', text: 'next' }] })),
  ];
  const views = [headTail(output), skeleton('read_file', output), clipRecency(messages)[0].results[0].output];
  for (const view of views) {
    assert.doesNotMatch(view, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
  }
  assert.equal(messages[0].results[0].output, output, 'request views never alter the original output');
});

test('a request is not sent when the system prompt and tools exhaust the window', async () => {
  const { chatAttempts, done } = await runReadBigWindow(100, 'a');
  assert.equal(done.payload.outcome.params.terminal, 'failed');
  assert.match(done.payload.outcome.params.error.message, /cannot fit the model's context window/i);
  assert.equal(chatAttempts, 0, 'even a one-token user message cannot fit behind an oversized system prompt');
});

test('a genuinely fitted window trims the request, notices once, and keeps the full transcript', async () => {
  const { chatAttempts, bodies, events, store, sessionId, done } = await runReadBigWindow(await windowWithHistoryBudget(200));
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(chatAttempts, 2);
  assert.ok(!bodies[1].includes('TAIL-MARKER-'), 'the request view is shortened');
  assert.ok(/chars elided|shortened to fit the context window/.test(bodies[1]), 'the request says what was dropped');
  const notices = events.filter(({ event, payload }) => event === 'agentNotice' && /shortened/.test(String(payload.message)));
  assert.equal(notices.length, 1);
  assert.equal(notices[0].payload.level, 'info');
  const { items } = await store.read(sessionId);
  const persisted = JSON.stringify(items);
  assert.ok(persisted.includes('TAIL-MARKER-'), 'the transcript keeps the full tool output');
  assert.ok(persisted.includes('line of output'), 'the transcript keeps the head too');
});

test('an unfittable tool-result view fails before the next provider call with recovery and the transcript intact', async () => {
  // Tuned to the built-in tool schemas: the first request fits and the request carrying the result cannot.
  const { chatAttempts, events, store, sessionId, done } = await runReadBigWindow(await windowWithHistoryBudget(24));
  assert.equal(done.payload.outcome.params.terminal, 'failed');
  assert.equal(chatAttempts, 1, 'the follow-up request known not to fit is not sent');
  const error = done.payload.outcome.params.error.message;
  assert.match(error, /cannot fit the model's context window/i);
  assert.match(error, /full transcript is preserved/i);
  assert.match(error, /new thread|larger context window/i);
  assert.equal(events.some(({ event, payload }) => event === 'agentNotice' && /shortened to fit/i.test(String(payload.message))), false);
  const { items } = await store.read(sessionId);
  const persisted = JSON.stringify(items);
  assert.ok(persisted.includes('TAIL-MARKER-'), 'the failed request view never truncates the durable tool output');
  assert.ok(persisted.includes('line of output'), 'the durable tool output keeps its head too');
});

test('a configured output maximum and CJK input both count before sending a turn', async (t) => {
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([() => textReply('This should not be sent.')]);
  const { instance, events } = host(fetchImpl, store);
  t.after(() => instance.stop());
  const root = await workspace();
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 70_000, maxOutputTokens: 30_000 });
  const reserved = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId: reserved.sessionId, text: 'a'.repeat(160_000) });
  const reservedDone = await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.sessionId === reserved.sessionId);
  assert.equal(reservedDone.payload.outcome.params.terminal, 'failed');
  assert.match(reservedDone.payload.outcome.params.error.message, /cannot fit the model's context window/i);
  assert.equal(calls.length, 0, 'the explicit output maximum leaves too little room for this prompt');

  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-haiku-9', contextWindow: 70_000 });
  const multilingual = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-haiku-9' });
  await instance.sendTurn({ sessionId: multilingual.sessionId, text: '漢'.repeat(65_000) });
  const multilingualDone = await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.sessionId === multilingual.sessionId);
  assert.equal(multilingualDone.payload.outcome.params.terminal, 'failed');
  assert.match(multilingualDone.payload.outcome.params.error.message, /cannot fit the model's context window/i);
  assert.equal(calls.length, 0, 'CJK cannot be underestimated to a quarter of its size');
});

test('an overflow is recovered by a tighter trim, and a second overflow fails the turn', async () => {
  const root = await workspace();
  const window = await windowWithHistoryBudget(1_500);
  const big = `out\n`.repeat(6_000); // ~24k chars; read_file returns it numbered, ~30k
  await writeFile(join(root, 'big.txt'), big);
  let chatAttempts = 0;
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) {
      // The natural trim fits this window; only the provider-reported path goes deeper.
      // The full ~30k-char result does not fit, while a shortened result does.
      return Response.json({ data: [{ id: 'claude-sonnet-9', context_length: window }] });
    }
    chatAttempts += 1;
    bodies.push(String(init.body));
    if (chatAttempts === 1) {
      // Ask for the read; the tool runs for real, and its result enters the history.
      return sse([
        { type: 'message_start', message: { usage: { input_tokens: 100 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_big', name: 'read_file' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"big.txt"}' } },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
      ]);
    }
    if (chatAttempts === 2) {
      // The request carrying the result was already trimmed to the window, but the
      // provider (whose real tokenizer disagrees with our estimate) still rejects it.
      return new Response(JSON.stringify({ error: { message: 'prompt is too long for the context window' } }), { status: 400 });
    }
    return sse([
      { type: 'message_start', message: { usage: { input_tokens: 100 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'recovered' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    ]);
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'read big.txt' });
  // Chat call 2: naturally trimmed, then rejected. Chat call 3: the tighter trim, which lands.
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(chatAttempts, 3);
  assert.match(bodies[1], /chars elided/, 'the request carrying the result was trimmed to fit');
  assert.match(bodies[2], /shortened to fit the context window/, 'the retry skeletons the oldest results');
  assert.ok(bodies[2].length < bodies[1].length, 'the retry is strictly smaller');
  // And a provider that keeps overflowing fails after the one tighter trim, with its words.
  let again = 0;
  const alwaysOverflow = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9', context_length: window }] });
    again += 1;
    if (again === 1) {
      return sse([
        { type: 'message_start', message: { usage: { input_tokens: 100 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_big', name: 'read_file' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"big.txt"}' } },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
      ]);
    }
    return new Response(JSON.stringify({ error: { message: 'prompt is too long for the context window' } }), { status: 400 });
  };
  const second = host(alwaysOverflow, new SessionStore(await seededStore()));
  const started = await second.instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await second.instance.sendTurn({ sessionId: started.sessionId, text: 'read big.txt' });
  const failed = await until(second.events, ({ event }) => event === 'turnCompleted', 4000);
  assert.equal(failed.payload.outcome.params.terminal, 'failed');
  assert.equal(again, 3, 'the tool request, the natural trim, the tighter trim, then the failure stands');
  assert.match(failed.payload.outcome.params.error.message, /context window/);
});

test('an overflow teaches the harness the window, and the turn recovers', async () => {
  const root = await workspace();
  const big = `out\n`.repeat(6_000); // ~30k chars numbered; far over the stated window below
  await writeFile(join(root, 'big.txt'), big);
  // The window the provider will state, sized so the request can genuinely fit after a trim.
  const window = await windowWithHistoryBudget(1_500);
  let chatAttempts = 0;
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) {
      // A family-unknown model whose listing states no window: the window starts unknown.
      return Response.json({ data: [{ id: 'local-writer' }] });
    }
    chatAttempts += 1;
    bodies.push(String(init.body));
    if (chatAttempts === 1) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"path":"big.txt"}' } }] }, finish_reason: 'tool_calls' }] },
        { usage: { prompt_tokens: 100, completion_tokens: 5 }, choices: [] },
        '[DONE]',
      ]);
    }
    if (chatAttempts === 2) {
      // The provider rejects the request and states the limit that enforces it.
      return new Response(JSON.stringify({ error: { message: `This model's maximum context length is ${window} tokens. However, your messages resulted in ${window * 3} tokens. Please reduce the length of the messages.` } }), { status: 400 });
    }
    return sse([
      { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] },
      { usage: { prompt_tokens: 100, completion_tokens: 2 }, choices: [] },
      '[DONE]',
    ]);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: 'read big.txt' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(chatAttempts, 3, 'the tool request, the rejected request, the refit against the stated window');
  assert.doesNotMatch(bodies[1], /chars elided/, 'the rejected request fit the provisional budget without trimming');
  assert.match(bodies[2], /shortened to fit the context window/, 'the retry is fitted to the window the provider stated');
  assert.equal(JSON.parse(bodies[1]).max_tokens, 8_192, 'an unknown window still has an explicit output cap');
  assert.equal(JSON.parse(bodies[2]).max_tokens, outputReserve(window), 'the retry reserves exactly the output it requests for the learned window');
  const fact = events.find(({ event, payload }) => event === 'sessionFacts' && payload.context?.windowTokens != null);
  assert.equal(fact.payload.context.windowTokens, window, 'the learned window is reported to the UI');
  const notices = events.filter(({ event, payload }) => event === 'agentNotice' && /unknown context window/.test(String(payload.message ?? '')));
  assert.equal(notices.length, 1, 'the unknown window is named once, before it is learned');
  assert.match(notices[0].payload.message, /ollama\/local-writer/);
  const before = events.length;
  await instance.sendTurn({ sessionId, text: 'again' });
  await settled(events, 2);
  assert.match(bodies[3], /chars elided/, 'the next turn fits the learned window without another rejection');
  assert.equal(events.slice(before).filter(({ event, payload }) => event === 'agentNotice' && /unknown context window/.test(String(payload.message ?? ''))).length, 0, 'a learned window is no longer named as unknown');
});

test('a larger provider-reported window never increases the output cap on the rejected retry', async (t) => {
  const root = await workspace();
  await writeFile(join(root, 'big.txt'), 'out\n'.repeat(6_000));
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) return sse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"path":"big.txt"}' } }] }, finish_reason: 'tool_calls' }] },
      '[DONE]',
    ]);
    if (bodies.length === 2) return new Response(JSON.stringify({ error: { message: 'The maximum context length is 120000 tokens.' } }), { status: 400 });
    return sse([{ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: 'read big.txt' });
  const completed = await settled(events, 1);
  assert.equal(completed[0].payload.outcome.params.terminal, 'completed');
  assert.equal(bodies.length, 3);
  assert.equal(bodies[1].max_tokens, UNKNOWN_OUTPUT_TOKENS);
  assert.equal(bodies[2].max_tokens, UNKNOWN_OUTPUT_TOKENS, 'the retry cannot request more output than the rejected call');
  assert.ok(JSON.stringify(bodies[2]).length < JSON.stringify(bodies[1]).length);
  await instance.sendTurn({ sessionId, text: 'again' });
  await settled(events, 2);
  assert.equal(bodies[3].max_tokens, 12_000, 'the next turn can use the provider-reported window');
});

test('a provider-reported window can make an output-only retry smaller', async (t) => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) return new Response(JSON.stringify({ error: { message: 'The maximum context length is 20000 tokens.' } }), { status: 400 });
    return sse([{ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: 'hello' });
  const completed = await settled(events, 1);
  assert.equal(completed[0].payload.outcome.params.terminal, 'completed');
  assert.deepEqual(bodies.map((body) => body.max_tokens), [8_192, 2_000]);
  assert.deepEqual(bodies[1].messages, bodies[0].messages, 'the unchanged input needs no tool-output trimming');
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && /Reducing the output limit and retrying/.test(payload.message)));
});

test('an overflow without a stated limit retries once against half the estimate, then stands', async () => {
  const root = await workspace();
  const big = `out\n`.repeat(6_000);
  await writeFile(join(root, 'big.txt'), big);
  let chatAttempts = 0;
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    chatAttempts += 1;
    bodies.push(String(init.body));
    if (chatAttempts === 1) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"path":"big.txt"}' } }] }, finish_reason: 'tool_calls' }] },
        { usage: { prompt_tokens: 100, completion_tokens: 5 }, choices: [] },
        '[DONE]',
      ]);
    }
    // No number in the prose: the rejection alone is the evidence, so one speculative refit.
    return new Response(JSON.stringify({ error: { message: 'prompt is too long for the context window' } }), { status: 400 });
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: 'read big.txt' });
  const failed = await until(events, ({ event }) => event === 'turnCompleted', 4000);
  assert.equal(failed.payload.outcome.params.terminal, 'failed');
  assert.equal(chatAttempts, 3, 'the tool request, the rejected request, the speculative refit, then the failure stands');
  assert.doesNotMatch(bodies[1], /chars elided/, 'the first rejected request went out unfitted');
  assert.match(bodies[2], /shortened to fit the context window/, 'the speculative refit halves the estimated request');
  assert.match(failed.payload.outcome.params.error.message, /context window/);
});

test('a request well within its budget keeps tool output intact', async () => {
  const root = await workspace();
  // Under read_file's 2,000-line cap, so the whole file reaches the request verbatim.
  const big = `line\n`.repeat(1_500);
  await writeFile(join(root, 'big.txt'), big);
  let chatAttempts = 0;
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) {
      // A catalog row with no context_length falls back to the known Anthropic family window.
      return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    }
    chatAttempts += 1;
    sent.push(String(init.body));
    if (chatAttempts === 1) {
      return sse([
        { type: 'message_start', message: { usage: { input_tokens: 100 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_1', name: 'read_file' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"big.txt"}' } },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
      ]);
    }
    return sse([
      { type: 'message_start', message: { usage: { input_tokens: 100 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    ]);
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'read big.txt' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(chatAttempts, 2);
  assert.equal(events.some(({ event, payload }) => event === 'agentNotice' && /shortened/.test(String(payload.message))), false, 'a request inside its budget does not need a trim notice');
  // The full output reached the provider verbatim: nothing was fitted. read_file numbers its lines.
  const numbered = sent[1].match(/line/g) ?? [];
  assert.ok(numbered.length >= 1_500, 'the raw tool result is in the request');
  assert.equal(sent[1].includes('chars elided'), false, 'no ladder marker');
});

test('/compact replaces the model history with a summary, and a resumed thread starts from it', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const replies = ['first', 'second', 'third'];
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 8 }, () => (body) => (/compacting a coding agent/.test(body.system[0].text) ? textReply('## Goal\nSUMMARY-TEXT') : textReply(replies.shift() ?? 'later'))));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['one', 'two', 'three']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  events.length = 0;
  assert.deepEqual(await instance.compactSession({ sessionId }), { status: 'compacting' });
  const done = await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'completed');
  assert.match(done.payload.item.reason, /6 messages became a summary/);
  const summaryCall = calls.at(-1);
  assert.equal(summaryCall.body.tools, undefined, 'the summarizer gets no tools');
  assert.match(summaryCall.body.messages[0].content[0].text, /USER:\none/);
  events.length = 0;
  await instance.sendTurn({ sessionId, text: 'four' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const next = calls.at(-1).body.messages;
  assert.equal(next.length, 1, 'the summary and the new prompt are the whole history');
  assert.match(JSON.stringify(next[0]), /SUMMARY-TEXT/);
  assert.match(JSON.stringify(next[0]), /four/);
  const { messages, items } = await store.read(sessionId);
  assert.match(JSON.stringify(messages[0]), /SUMMARY-TEXT/, 'resume reads the compacted history');
  assert.ok(items.some((item) => item.kind === 'userMessage' && /one/.test(JSON.stringify(item))), 'the transcript keeps every item');
  assert.deepEqual(await instance.compactSession({ sessionId }), { status: 'noop', reason: 'no_compactable_history' }, 'a fresh summary is not compacted again');
});

test('manual compaction fits a multilingual history to the configured output reserve', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 4 }, () => (body) => (/compacting a coding agent/.test(body.system[0].text) ? textReply('## Goal\nSUMMARY') : textReply('reply'))));
  const { instance, events } = host(fetchImpl, store);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of [`FIRST-GOAL ${'漢'.repeat(12_000)}`, `MIDDLE ${'漢'.repeat(12_000)}`, 'LATEST-REQUEST']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 6_000, maxOutputTokens: 1_000 });
  events.length = 0;
  await instance.compactSession({ sessionId });
  const done = await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status !== 'inProgress');
  assert.equal(done.payload.item.status, 'completed', done.payload.item.reason);
  const body = calls.at(-1).body;
  assert.equal(body.max_tokens, 1_000);
  const summary = body.messages[0].content[0].text;
  assert.match(summary, /FIRST-GOAL/);
  assert.match(summary, /LATEST-REQUEST/);
  assert.match(summary, /omitted/);
  const system = { stable: body.system[0].text, volatile: body.system[1]?.text ?? '' };
  const messages = [{ role: 'user', content: [{ type: 'text', text: summary }] }];
  assert.ok(estimateRequestTokens({ system, messages, tools: [] }) + body.max_tokens <= 6_000, 'the full summary request and its output cap fit the same window');
  const saved = await store.read(sessionId);
  assert.match(JSON.stringify(saved.messages), /SUMMARY/);
  assert.ok(saved.items.some((item) => item.kind === 'userMessage' && item.text?.startsWith('FIRST-GOAL')), 'the original transcript is retained');
});

test('compaction that cannot fit its instructions leaves history intact and makes no model call', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 3 }, () => () => textReply('reply')));
  const { instance, events } = host(fetchImpl, store);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['first', 'second', 'third']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  const before = (await store.read(sessionId)).messages;
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 100, maxOutputTokens: 10 });
  events.length = 0;
  await instance.compactSession({ sessionId });
  const failed = await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'failed');
  assert.match(failed.payload.item.reason, /not enough context.*full transcript is preserved/i);
  assert.equal(calls.length, 3);
  assert.deepEqual((await store.read(sessionId)).messages, before);
});

for (const retrySucceeds of [true, false]) {
  test(`compaction retries once after learning a smaller window${retrySucceeds ? '' : ' and preserves history if it is rejected again'}`, async (t) => {
    const root = await workspace();
    const store = new SessionStore(await seededStore());
    const summaries = [];
    const fetchImpl = async (url, init) => {
      if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
      const body = JSON.parse(init.body);
      const isSummary = body.messages.some((message) => message.role === 'system' && /compacting a coding agent/.test(message.content));
      if (isSummary) {
        summaries.push(body);
        if (summaries.length === 1 || !retrySucceeds) return new Response(JSON.stringify({ error: { message: 'This model\'s maximum context length is 6000 tokens.' } }), { status: 400 });
      }
      return sse([{ choices: [{ delta: { content: isSummary ? 'COMPACTED-SUMMARY' : 'reply' }, finish_reason: 'stop' }] }, '[DONE]']);
    };
    const events = [];
    const instance = new HarnessHost((event, payload) => events.push({ event, payload }), store, fetchImpl);
    instance.setCredentials({ ollama: {} });
    t.after(() => instance.stop());
    const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'ollama/local-writer' });
    for (const text of [`FIRST-GOAL ${'漢'.repeat(7_000)}`, `MIDDLE ${'漢'.repeat(7_000)}`, 'LATEST-REQUEST']) {
      events.length = 0;
      await instance.sendTurn({ sessionId, text });
      await until(events, ({ event }) => event === 'turnCompleted');
    }
    const before = (await store.read(sessionId)).messages;
    events.length = 0;
    await instance.compactSession({ sessionId });
    const done = await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status !== 'inProgress');
    assert.equal(done.payload.item.status, retrySucceeds ? 'completed' : 'failed');
    assert.equal(summaries.length, 2, 'the rejected summary is retried no more than once');
    assert.equal(summaries[0].max_tokens, 8_192);
    assert.equal(summaries[1].max_tokens, 600, 'the retry uses the learned window for its output reserve');
    const firstText = summaries[0].messages.find((message) => message.role === 'user').content;
    const retryText = summaries[1].messages.find((message) => message.role === 'user').content;
    assert.ok(retryText.length < firstText.length);
    assert.match(retryText, /FIRST-GOAL/);
    assert.match(retryText, /LATEST-REQUEST/);
    const saved = await store.read(sessionId);
    if (retrySucceeds) assert.match(JSON.stringify(saved.messages), /COMPACTED-SUMMARY/);
    else assert.deepEqual(saved.messages, before, 'two provider rejections never replace the history');
    assert.ok(saved.items.some((item) => item.kind === 'userMessage' && item.text?.startsWith('FIRST-GOAL')));
  });
}

test('failed compaction persistence leaves live and saved model history unchanged', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 8 }, () => (body) => (/compacting a coding agent/.test(body.system[0].text) ? textReply('FAILED-SUMMARY') : textReply('reply'))));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['first request', 'second request', 'third request']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  const append = store.append.bind(store);
  store.append = (id, records) => records.some((record) => record.type === 'compaction')
    ? Promise.reject(new Error('disk full')) : append(id, records);
  events.length = 0;
  await instance.compactSession({ sessionId });
  const failed = await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'failed');
  assert.match(failed.payload.item.reason, /disk full/);
  assert.match(JSON.stringify((await store.read(sessionId)).messages), /first request/);
  events.length = 0;
  await instance.sendTurn({ sessionId, text: 'after failure' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const next = JSON.stringify(calls.at(-1).body.messages);
  assert.match(next, /first request/);
  assert.match(next, /third request/);
  assert.doesNotMatch(next, /FAILED-SUMMARY/);
});

test('a truncated summary is never substituted for a thread history', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 8 }, () => (body) => {
    const frames = textReply(/compacting a coding agent/.test(body.system[0].text) ? 'PARTIAL-SUMMARY' : 'reply');
    if (/compacting a coding agent/.test(body.system[0].text)) frames.at(-1).delta.stop_reason = 'max_tokens';
    return frames;
  }));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['first request', 'second request', 'third request']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  events.length = 0;
  await instance.compactSession({ sessionId });
  const failed = await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'failed');
  assert.match(failed.payload.item.reason, /summary was cut off/i);
  events.length = 0;
  await instance.sendTurn({ sessionId, text: 'after failure' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.match(JSON.stringify(calls.at(-1).body.messages), /first request/);
  assert.doesNotMatch(JSON.stringify((await store.read(sessionId)).messages), /PARTIAL-SUMMARY/);
});

test('an oversized summary is refused and leaves the history intact', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 8 }, () => (body) => (/compacting a coding agent/.test(body.system[0].text) ? textReply('S'.repeat(9_000)) : textReply('reply'))));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['first request', 'second request', 'third request']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 6_000, maxOutputTokens: 1_000 });
  events.length = 0;
  await instance.compactSession({ sessionId });
  const failed = await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'failed');
  assert.match(failed.payload.item.reason, /exceeded its output limit/);
  assert.match(JSON.stringify((await store.read(sessionId)).messages), /first request/);
  events.length = 0;
  await instance.sendTurn({ sessionId, text: 'after failure' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const next = JSON.stringify(calls.at(-1).body.messages);
  assert.match(next, /first request/);
  assert.doesNotMatch(next, /SSSSS/);
  await instance.stop();
});

test('a completed compaction writes a versioned record', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub(Array.from({ length: 8 }, () => (body) => (/compacting a coding agent/.test(body.system[0].text) ? textReply('## Goal\nSUMMARY') : textReply('reply'))));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['one', 'two', 'three']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  events.length = 0;
  await instance.compactSession({ sessionId });
  await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'completed');
  const log = await readFile(join(store.root, 'sessions', `${sessionId}.jsonl`), 'utf8');
  const record = log.trim().split('\n').map((line) => JSON.parse(line)).find((entry) => entry.type === 'compaction');
  assert.equal(record.version, COMPACTION_RECORD_VERSION);
  await instance.stop();
});

test('an unknown compaction version is reported and does not reset history', async () => {
  const store = new SessionStore(await seededStore());
  const { instance } = host(async () => sse(textReply('ok')), store);
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace() });
  await store.append(sessionId, [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'original request' }] } }]);
  await store.append(sessionId, [{ type: 'compaction', version: COMPACTION_RECORD_VERSION, messages: [{ role: 'user', content: [{ type: 'text', text: 'CURRENT-SUMMARY' }] }] }]);
  let saved = await store.read(sessionId);
  assert.equal(saved.messages.length, 1);
  assert.match(JSON.stringify(saved.messages), /CURRENT-SUMMARY/);
  assert.ok(!saved.damaged, 'a current-version record reads cleanly');
  await store.append(sessionId, [{ type: 'compaction', version: COMPACTION_RECORD_VERSION + 1, messages: [{ role: 'user', content: [{ type: 'text', text: 'FUTURE-SUMMARY' }] }] }]);
  saved = await store.read(sessionId);
  assert.match(JSON.stringify(saved.messages), /CURRENT-SUMMARY/, 'the unknown version did not reset history');
  assert.doesNotMatch(JSON.stringify(saved.messages), /FUTURE-SUMMARY/);
  assert.ok(saved.damaged?.lines >= 1, 'the skipped record is reported, not silent');
  await instance.stop();
});

test('a thread near the window is summarized before the call instead of failing', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 6 }, () => (body) => (/compacting a coding agent/.test(body.system[0].text) ? textReply('AUTO-SUMMARY') : textReply('ok'))));
  const stub = fetchImpl;
  const windowed = async (url, init) => String(url).endsWith('/models?limit=1000') ? Response.json({ data: [{ id: 'claude-sonnet-9', context_length: 20_000 }] }) : stub(url, init);
  const { instance, events } = host(windowed, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (let turn = 0; turn < 4; turn += 1) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text: `${turn}:${'w'.repeat(12_000)}` });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  const summaries = calls.filter((call) => /compacting a coding agent/.test(call.body.system[0].text));
  assert.equal(summaries.length, 1, 'one compaction, just before the request would pass the threshold');
  const after = calls.at(-1).body.messages;
  assert.equal(after.length, 1);
  assert.match(JSON.stringify(after[0]), /AUTO-SUMMARY/);
  assert.match(JSON.stringify(after[0]), /3:w/, 'the latest request is carried verbatim');
});

test('a compaction while the thread prefix is cached is asked inside the thread', async () => {
  const { calls, store, sessionId, asksInThread, cold } = await compactAfterTurns({ inThread: () => textReply('## Goal\nIN-THREAD-SUMMARY') });
  const index = calls.findIndex((call) => asksInThread(call.body));
  assert.ok(index > 0, 'the summary is asked inside the thread');
  assert.equal(cold.length, 0, 'no transcript is sent to a fresh summarizer');
  const [previous, summary] = [calls[index - 1].body, calls[index].body];
  assert.deepEqual(summary.system, previous.system, 'the same system prompt, so its cached prefix is read');
  assert.ok(summary.tools.length > 0);
  assert.deepEqual(summary.tools, previous.tools, 'the same tools, with their breakpoint');
  assert.deepEqual(withoutMarks(summary.messages.slice(0, previous.messages.length)), withoutMarks(previous.messages), 'the earlier history is sent byte for byte');
  assert.match(JSON.stringify(summary.messages.at(-2)), /third/, 'the last reply stays ahead of the summary request');
  const after = calls.at(-1).body.messages;
  assert.equal(after.length, 1, 'the summary and the new prompt are the whole history');
  assert.match(JSON.stringify(after[0]), /IN-THREAD-SUMMARY/);
  assert.match(JSON.stringify(after[0]), /four/);
  const { messages } = await store.read(sessionId);
  assert.doesNotMatch(JSON.stringify(messages), /Pause the task/, 'the summary request is never stored in the history');
});

test('an in-thread summary that calls a tool is not used, and the transcript summarizer runs instead', async () => {
  const { calls, store, sessionId, asksInThread, cold } = await compactAfterTurns({ inThread: () => toolReply('tu_summary', 'read_file', { path: 'hello.txt' }) });
  assert.equal(calls.filter((call) => asksInThread(call.body)).length, 1);
  assert.equal(cold.length, 1, 'the cold summarizer answers instead');
  assert.match(JSON.stringify(calls.at(-1).body.messages[0]), /COLD-SUMMARY/);
  const { messages } = await store.read(sessionId);
  assert.doesNotMatch(JSON.stringify(messages), /tu_summary/, 'the summary call never runs or records a tool');
});

test('a provider that reports no cache reads is summarized from a transcript', async () => {
  const { calls, asksInThread, cold } = await compactAfterTurns({ cached: false, inThread: () => textReply('unused') });
  assert.equal(calls.filter((call) => asksInThread(call.body)).length, 0, 'an unreported cache is treated as cold');
  assert.equal(cold.length, 1);
  assert.equal(cold[0].body.tools, undefined, 'the summarizer gets no tools');
});

test('an unknown window compacts against the provisional budget without inventing a model limit', async (t) => {
  const store = new SessionStore(await seededStore());
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    const body = JSON.parse(init.body);
    calls.push(body);
    const isSummary = body.messages.some((message) => message.role === 'system' && /compacting a coding agent/.test(message.content));
    return sse([{ choices: [{ delta: { content: isSummary ? 'AUTO-SUMMARY' : 'ok' }, finish_reason: 'stop' }] }, { usage: { prompt_tokens: 100, completion_tokens: 2 }, choices: [] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), store, fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: '0:seed' });
  assert.equal((await until(events, ({ event }) => event === 'turnCompleted')).payload.outcome.params.terminal, 'completed');
  const firstSystems = calls[0].messages.filter((message) => message.role === 'system');
  const firstSystem = { stable: firstSystems[0].content, volatile: firstSystems[1]?.content ?? '' };
  const tools = (calls[0].tools ?? []).map(({ function: tool }) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }));
  const fixed = estimateRequestTokens({ system: firstSystem, messages: [], tools });
  const available = contextBudget(UNKNOWN_CONTEXT_WINDOW, UNKNOWN_OUTPUT_TOKENS).input - fixed;
  const length = Math.floor((available - 400) / 3);
  assert.ok(length > 1_000, 'the fixture leaves room for several turns');
  for (let turn = 1; turn < 4; turn += 1) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text: `${turn}:${'漢'.repeat(length)}` });
    const done = await until(events, ({ event }) => event === 'turnCompleted');
    assert.equal(done.payload.outcome.params.terminal, 'completed', `turn ${turn}: ${done.payload.outcome.params.error?.message ?? ''}`);
  }
  const summary = calls.find((body) => body.messages.some((message) => message.role === 'system' && /compacting a coding agent/.test(message.content)));
  assert.ok(summary, 'compaction starts before the provisional budget is exhausted');
  assert.equal(summary.max_tokens, UNKNOWN_OUTPUT_TOKENS);
  const systems = summary.messages.filter((message) => message.role === 'system');
  const system = { stable: systems[0].content, volatile: systems[1]?.content ?? '' };
  const text = summary.messages.find((message) => message.role === 'user').content;
  const messages = [{ role: 'user', content: [{ type: 'text', text }] }];
  assert.ok(estimateRequestTokens({ system, messages, tools: [] }) + summary.max_tokens <= UNKNOWN_CONTEXT_WINDOW);
  assert.match(JSON.stringify(calls.at(-1).messages), /AUTO-SUMMARY/);
  assert.match(JSON.stringify(calls.at(-1).messages), /3:漢/, 'the latest request is retained');
  assert.ok(events.some(({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && /provisional context budget/.test(payload.item.reason ?? '')));
  assert.equal(events.some(({ event, payload }) => event === 'sessionFacts' && payload.context?.windowTokens === UNKNOWN_CONTEXT_WINDOW), false);
  assert.ok((await store.read(sessionId)).items.some((item) => item.kind === 'userMessage' && item.text?.startsWith('0:seed')));
});

test('a window learned during automatic compaction is used by the following request', async (t) => {
  const calls = [];
  let summaries = 0;
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    const body = JSON.parse(init.body);
    calls.push(body);
    const isSummary = body.messages.some((message) => message.role === 'system' && /compacting a coding agent/.test(message.content));
    if (isSummary && ++summaries === 1) return new Response(JSON.stringify({ error: { message: 'The maximum context length is 28000 tokens.' } }), { status: 400 });
    return sse([{ choices: [{ delta: { content: isSummary ? 'AUTO-SUMMARY' : 'ok' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: 'seed' });
  assert.equal((await until(events, ({ event }) => event === 'turnCompleted')).payload.outcome.params.terminal, 'completed');
  const systems = calls[0].messages.filter((message) => message.role === 'system');
  const system = { stable: systems[0].content, volatile: systems[1]?.content ?? '' };
  const tools = (calls[0].tools ?? []).map(({ function: tool }) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }));
  const available = contextBudget(UNKNOWN_CONTEXT_WINDOW, UNKNOWN_OUTPUT_TOKENS).input - estimateRequestTokens({ system, messages: [], tools });
  const length = Math.floor((available - 400) / 3);
  for (let turn = 1; turn < 4; turn += 1) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text: `${turn}:${'漢'.repeat(length)}` });
    assert.equal((await until(events, ({ event }) => event === 'turnCompleted')).payload.outcome.params.terminal, 'completed');
  }
  assert.equal(summaries, 2, 'the summary retries using the learned window');
  assert.match(JSON.stringify(calls.at(-1).messages), /AUTO-SUMMARY/);
  assert.equal(calls.at(-1).max_tokens, 2_800, 'the very next turn request uses the learned output reserve');
});

test('failed provisional compaction keeps the history and does not send an over-budget turn', async (t) => {
  const store = new SessionStore(await seededStore());
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'local-writer' }] });
    const body = JSON.parse(init.body);
    calls.push(body);
    const isSummary = body.messages.some((message) => message.role === 'system' && /compacting a coding agent/.test(message.content));
    return sse([{ choices: [{ delta: { content: isSummary ? 'partial' : 'ok' }, finish_reason: isSummary ? 'length' : 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), store, fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'ollama/local-writer' });
  await instance.sendTurn({ sessionId, text: '0:seed' });
  assert.equal((await until(events, ({ event }) => event === 'turnCompleted')).payload.outcome.params.terminal, 'completed');
  const systems = calls[0].messages.filter((message) => message.role === 'system');
  const system = { stable: systems[0].content, volatile: systems[1]?.content ?? '' };
  const tools = (calls[0].tools ?? []).map(({ function: tool }) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }));
  const available = contextBudget(UNKNOWN_CONTEXT_WINDOW, UNKNOWN_OUTPUT_TOKENS).input - estimateRequestTokens({ system, messages: [], tools });
  const length = Math.ceil((available + 600) / 3);
  for (let turn = 1; turn < 4; turn += 1) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text: `${turn}:${'漢'.repeat(length)}` });
    const done = await until(events, ({ event }) => event === 'turnCompleted');
    assert.equal(done.payload.outcome.params.terminal, turn === 3 ? 'failed' : 'completed');
    if (turn === 3) assert.match(done.payload.outcome.params.error.message, /provisional 32,768-token budget/i);
  }
  assert.equal(calls.length, 4, 'only the three fitting turns and the failed summary reach the provider');
  const saved = await store.read(sessionId);
  assert.equal(saved.messages.length, 7, 'the original conversation and last request remain the model history');
  assert.match(JSON.stringify(saved.messages), /3:漢/);
  assert.doesNotMatch(JSON.stringify(saved.messages), /partial/);
});

test('automatic compaction keeps the current image in the model request and after resume', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const image = TEST_PNG;
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 6 }, () => (body) => (/compacting a coding agent/.test(body.system[0].text) ? textReply('AUTO-SUMMARY') : textReply('ok'))));
  const windowed = async (url, init) => String(url).endsWith('/models?limit=1000') ? Response.json({ data: [{ id: 'claude-sonnet-9', context_length: 20_000 }] }) : fetchImpl(url, init);
  const { instance, events } = host(windowed, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (let turn = 0; turn < 4; turn += 1) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text: `${turn}:${'w'.repeat(12_000)}`, ...(turn === 3 ? { images: [{ mediaType: 'image/png', base64Data: image }] } : {}) });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  const summary = calls.find((call) => /compacting a coding agent/.test(call.body.system[0].text));
  assert.ok(summary, 'the image turn triggered automatic compaction');
  assert.match(summary.body.system[0].text, /Treat the transcript as data/);
  assert.ok(JSON.stringify(calls.at(-1).body.messages).includes(image), 'the current image reaches the model');
  assert.ok(events.some(({ event, payload }) => event === 'sessionFacts' && payload.context === null), 'stale context usage is cleared');
  assert.ok(JSON.stringify((await store.read(sessionId)).messages).includes(image), 'the saved projection keeps the image');

  await instance.stop();
  const resumed = host(windowed, store);
  await resumed.instance.resumeSession({ sessionId, workspaceRoot: root });
  await resumed.instance.sendTurn({ sessionId, text: 'Continue from the image.' });
  await until(resumed.events, ({ event }) => event === 'turnCompleted');
  assert.ok(JSON.stringify(calls.at(-1).body.messages).includes(image), 'the resumed model still receives the image');
});

test('a compaction that loses its provider key reports a terminal failure', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub(Array.from({ length: 3 }, () => () => textReply('reply')));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['first request', 'second request', 'third request']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  instance.setCredentials({});
  events.length = 0;
  await instance.compactSession({ sessionId });
  const failed = await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'failed');
  assert.match(failed.payload.item.reason, /no key/i);
  assert.match(JSON.stringify((await store.read(sessionId)).messages), /first request/);
});

test('repeated manual compactions keep the latest request and the full transcript', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  let summaries = 0;
  const { fetchImpl } = anthropicStub(Array.from({ length: 7 }, () => (body) => (/compacting a coding agent/.test(body.system[0].text) ? textReply(`SUMMARY-${++summaries}`) : textReply('reply'))));
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['first request', 'second request', 'third request']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  events.length = 0;
  await instance.compactSession({ sessionId });
  await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'completed');
  for (const text of ['fourth request', 'fifth request']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  events.length = 0;
  await instance.compactSession({ sessionId });
  await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'completed');
  const { messages, items } = await store.read(sessionId);
  assert.equal(summaries, 2);
  assert.match(JSON.stringify(messages[0]), /SUMMARY-2/);
  assert.deepEqual(messages[1], { role: 'user', content: [{ type: 'text', text: 'fifth request' }] });
  assert.ok(items.some((item) => item.kind === 'userMessage' && /first request/.test(JSON.stringify(item))));
});

test('closing a thread cancels manual compaction without replacing its history', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const stub = anthropicStub(Array.from({ length: 3 }, () => () => textReply('reply')));
  let summaryStarted;
  const started = new Promise((resolve) => { summaryStarted = resolve; });
  let aborted = false;
  const fetchImpl = async (url, init) => {
    if (init.body && /compacting a coding agent/.test(init.body)) {
      summaryStarted();
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => { aborted = true; reject(new Error('cancelled')); }, { once: true });
      });
    }
    return stub.fetchImpl(url, init);
  };
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['first request', 'second request', 'third request']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  events.length = 0;
  await instance.compactSession({ sessionId });
  await started;
  await assert.rejects(instance.sendTurn({ sessionId, text: 'not yet' }), /still being compacted/i);
  await instance.closeSession({ sessionId });
  assert.equal(aborted, true);
  await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'failed');
  const saved = await store.read(sessionId);
  assert.match(JSON.stringify(saved.messages), /first request/);
  assert.match(JSON.stringify(saved.messages), /third request/);
});

test('an unknown-window auxiliary request is bounded before contacting the provider', async (t) => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('should not be sent'); };
  const instance = new HarnessHost(() => {}, new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const root = await workspace();
  await assert.rejects(() => instance.suggest({ workspaceRoot: root, modelId: 'ollama/local-writer', prompt: '漢'.repeat(30_000) }),
    (error) => error.code === 'CONTEXT_WINDOW_EXCEEDED' && /provisional 32,768-token budget.*context window is unknown/i.test(error.message));
  assert.equal(calls, 0);
});

test('an unknown-window auxiliary request trims tool output before sending', async (t) => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push(JSON.parse(init.body));
    return sse([{ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const instance = new HarnessHost(() => {}, new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const output = '漢'.repeat(30_000);
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'inspect' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'read', name: 'read_file', input: { path: 'a.txt' } }] },
    { role: 'tool', results: [{ id: 'read', name: 'read_file', output }] },
  ];
  const stream = instance.modelCalls.streamAuxiliaryChat({
    provider: resolveProvider('ollama', { ollama: {} }), modelId: 'ollama/local-writer',
    system: { stable: 'Inspect the output.', volatile: '' }, messages, tools: [], fetchImpl,
  });
  const events = [];
  for await (const event of stream) events.push(event);
  assert.equal(events.at(-1).message.text, 'done');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].max_tokens, UNKNOWN_OUTPUT_TOKENS);
  const shortened = requests[0].messages.find((message) => message.role === 'tool').content;
  assert.match(shortened, /chars elided|shortened to fit the context window/);
  assert.match(shortened, /not included in this request/i);
  assert.equal(messages[2].results[0].output, output, 'the original tool result stays intact');
});

test('an auxiliary call learns an unknown window and retries with a smaller output cap', async (t) => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length === 1) return new Response(JSON.stringify({ error: { message: 'The maximum context length is 6000 tokens.' } }), { status: 400 });
    return sse([{ choices: [{ delta: { content: 'ready' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const instance = new HarnessHost(() => {}, new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const modelId = 'ollama/local-writer';
  assert.equal((await instance.testModel({ modelId })).reply, 'ready');
  assert.equal((await instance.testModel({ modelId })).reply, 'ready');
  assert.deepEqual(requests.map((body) => body.max_tokens), [8_192, 600, 600], 'later checks reuse the learned window');
});

test('an auxiliary overflow after streaming is learned but never replayed', async (t) => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length === 1) return sse([
      { choices: [{ delta: { content: 'partial' } }] },
      { error: { code: 'context_length_exceeded', message: 'The maximum context length is 6000 tokens.' } },
    ]);
    return sse([{ choices: [{ delta: { content: 'ready' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const instance = new HarnessHost(() => {}, new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const options = { workspaceRoot: await workspace(), modelId: 'ollama/local-writer', prompt: 'suggest a title' };
  await assert.rejects(() => instance.suggest(options), (error) => error.code === 'CONTEXT_WINDOW_EXCEEDED');
  assert.equal(requests.length, 1, 'a partially streamed response is not replayed');
  assert.equal((await instance.suggest(options)).text, 'ready');
  assert.equal(requests[1].max_tokens, 600, 'the next request uses the learned window');
});

test('an auxiliary overflow without a stated limit retries only with a smaller tool-output view', async (t) => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length === 1) return new Response(JSON.stringify({ error: { message: 'The prompt is too long for the context window.' } }), { status: 400 });
    return sse([{ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const instance = new HarnessHost(() => {}, new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ ollama: {} });
  t.after(() => instance.stop());
  const output = 'x'.repeat(12_000);
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'inspect' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'read', name: 'read_file', input: { path: 'a.txt' } }] },
    { role: 'tool', results: [{ id: 'read', name: 'read_file', output }] },
  ];
  const stream = instance.modelCalls.streamAuxiliaryChat({
    provider: resolveProvider('ollama', { ollama: {} }), modelId: 'ollama/local-writer',
    system: { stable: 'Inspect the output.', volatile: '' }, messages, tools: [], fetchImpl,
  });
  const events = [];
  for await (const event of stream) events.push(event);
  assert.equal(events.at(-1).message.text, 'done');
  assert.equal(requests.length, 2);
  const shortened = requests[1].messages.find((message) => message.role === 'tool').content;
  assert.match(shortened, /chars elided|shortened to fit the context window/);
  assert.match(shortened, /not included in this request/i);
  assert.doesNotMatch(shortened, /transcript|saved tool output/i, 'a temporary probe never claims the full output is saved');
  assert.ok(JSON.stringify(requests[1]).length < JSON.stringify(requests[0]).length);
  assert.equal(messages[2].results[0].output, output, 'the original tool result stays intact');
});

test('model and role checks refuse requests that cannot fit before contacting the provider', async (t) => {
  const { calls, fetchImpl } = anthropicStub([]);
  const { instance } = host(fetchImpl, new SessionStore(await seededStore()));
  t.after(() => instance.stop());
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 25, maxOutputTokens: 10 });
  const modelId = 'anthropic/claude-sonnet-9';
  await assert.rejects(() => instance.testModel({ modelId }), (error) => error.code === 'CONTEXT_WINDOW_EXCEEDED');
  const read = await instance.orchestratorReadProbe({ modelId });
  assert.equal(read.ok, false);
  assert.match(read.detail, /context window cannot fit/i);
  const role = await instance.orchestratorProbe({ role: 'lead', providerId: 'anthropic', modelId });
  assert.equal(role.status, 'failed');
  assert.match(role.detail, /context window cannot fit/i);
  assert.equal(calls.length, 0);
});

test('a user-set output cap reaches the Anthropic wire and the model row', async () => {
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([() => textReply('Done.')]);
  const { instance, events } = host(fetchImpl, store);
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', maxOutputTokens: 64_000 });
  const { models } = await instance.listModels();
  assert.equal(models.find((model) => model.modelId === 'anthropic/claude-sonnet-9').outputLimit, 64_000, 'the row carries the cap');
  const started = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId: started.sessionId, text: 'hello' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(calls[0].body.max_tokens, 64_000, 'the user cap is requested instead of the family default');
});

test('an output maximum larger than the context allowance is reduced with one notice', async (t) => {
  const { calls, fetchImpl } = anthropicStub([() => textReply('Done.'), () => textReply('Done again.')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  t.after(() => instance.stop());
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 24_000, maxOutputTokens: 50_000 });
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'hello' });
  await until(events, ({ event }) => event === 'turnCompleted');
  await instance.sendTurn({ sessionId, text: 'again' });
  await settled(events, 2);
  assert.deepEqual(calls.map(({ body }) => body.max_tokens), [12_000, 12_000]);
  const notices = events.filter(({ event, payload }) => event === 'agentNotice' && /12,000 output tokens/.test(payload.message ?? ''));
  assert.equal(notices.length, 1, 'the adjusted cap is explained without repeating on each call');
});

test('a user-set output cap uses max_output_tokens on OpenAI and max_tokens on gateways', async () => {
  const root = await workspace();
  const bodies = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    if (target.endsWith('/models')) {
      return Response.json({ data: target.includes('openai.com') ? [{ id: 'gpt-5.4' }] : [{ id: 'glm-5.3' }] });
    }
    const body = JSON.parse(init.body);
    bodies.push({ url: target, body });
    if (target.endsWith('/responses')) {
      return sse([{ type: 'response.output_text.delta', delta: 'Done.' }, { type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 5 } } }]);
    }
    return sse([{ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 5 } }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ openai: { key: 'sk-openai-test' }, 'custom-1': { key: 'sk-gw-test', name: 'Gateway', baseUrl: 'https://gw.example/v1' } });
  await instance.modelLibraryPut({ providerId: 'openai', model: 'gpt-5.4', maxOutputTokens: 8_000 });
  await instance.modelLibraryPut({ providerId: 'custom-1', model: 'glm-5.3', maxOutputTokens: 4_000 });
  const openai = await instance.startSession({ workspaceRoot: root, modelId: 'openai/gpt-5.4' });
  await instance.sendTurn({ sessionId: openai.sessionId, text: 'hello' });
  await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.sessionId === openai.sessionId);
  assert.equal(bodies[0].body.max_output_tokens, 8_000, 'OpenAI takes the Responses API field');
  const gateway = await instance.startSession({ workspaceRoot: root, modelId: 'custom-1/glm-5.3' });
  await instance.sendTurn({ sessionId: gateway.sessionId, text: 'hello' });
  await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.sessionId === gateway.sessionId);
  assert.equal(bodies[1].body.max_tokens, 4_000, 'a gateway takes the classic Chat Completions field');
  assert.equal(bodies[1].body.max_completion_tokens, undefined);
});

test('Context X-Ray: applyEvictions and inspectContextRequest attribute categories, redact labels, and preserve canonical messages', () => {
  const bigRead = 'line\n'.repeat(600);
  const canonical = [
    { role: 'user', content: [{ type: 'text', text: 'Inspect the config and image.' }, { type: 'image', mediaType: 'image/png', data: TEST_PNG }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'src/app.ts?token=secret123' } }, { id: 'c2', name: 'bash', input: { command: 'npm test' } }] },
    { role: 'tool', results: [{ id: 'c1', name: 'read_file', output: bigRead }, { id: 'c2', name: 'bash', output: 'ok' }] },
  ];
  const evicted = applyEvictions(canonical, new Set(['c1']));
  assert.notEqual(evicted, canonical);
  assert.equal(canonical[2].results[0].output, bigRead, 'canonical message is never mutated');
  assert.match(evicted[2].results[0].output, /shortened to fit the context window/);
  assert.match(evicted[2].results[0].output, /re-read src\/app\.ts\?token=secret123 with read_file/i);
  assert.equal(evicted[2].results[1].output, 'ok', 'non-evicted tool results stay untouched');

  const inspection = inspectContextRequest({
    sessionId: 'h-xray-unit',
    modelId: 'anthropic/claude-sonnet-9',
    providerWire: 'anthropic',
    windowTokens: 200_000,
    provisional: false,
    outputReserve: 20_000,
    system: {
      stable: 'You are Harness.\n\nMemory block\n\nSkills catalog\n\nMCP catalog',
      volatile: 'Date: 2026-12-15.',
    },
    extensionSections: [
      { extensionId: 'memory', placement: 'stable', text: 'Memory block' },
      { extensionId: 'skills', placement: 'stable', text: 'Skills catalog' },
      { extensionId: 'mcp', placement: 'stable', text: 'MCP catalog' },
    ],
    tools: [
      { name: 'read_file', description: 'Read a file', parameters: { type: 'object' } },
      { name: 'mcp__docs__search', description: 'Search docs', parameters: { type: 'object' } },
    ],
    canonicalMessages: canonical,
    evictedToolIds: new Set(['c1']),
    cacheTrace: [{
      at: 1000,
      modelId: 'anthropic/claude-sonnet-9',
      ...fingerprintRequestPrefix({
        system: { stable: 'You are Harness.\n\nMemory block\n\nSkills catalog\n\nMCP catalog', volatile: 'Date: 2026-12-15.' },
        tools: [
          { name: 'read_file', description: 'Read a file', parameters: { type: 'object' } },
          { name: 'mcp__docs__search', description: 'Search docs', parameters: { type: 'object' } },
        ],
        messages: canonical,
        providerWire: 'anthropic',
      }),
      inputTokens: 4000,
      cacheReadTokens: 3200,
      cacheWriteTokens: 800,
    }],
    labelRedactor: (value) => diagnostics.text(value),
  });

  const sumCategories = inspection.categories.reduce((sum, entry) => sum + entry.tokens, 0);
  assert.equal(sumCategories, inspection.estimatedTotal, 'category sum matches exact estimatedTotal');
  const ids = new Set(inspection.categories.map((entry) => entry.id));
  for (const expected of ['system_core', 'memory', 'skills', 'mcp_catalog', 'tools_builtin', 'tools_mcp', 'system_volatile', 'conversation', 'tool_outputs', 'images']) {
    assert.ok(ids.has(expected), `category ${expected} is attributed`);
  }
  assert.equal(inspection.evictedCount, 1);
  assert.ok(inspection.savedTokens > 400);
  assert.equal(inspection.heavyItems.length, 1);
  assert.equal(inspection.heavyItems[0].callId, 'c1');
  assert.equal(inspection.heavyItems[0].evicted, true);
  assert.equal(inspection.heavyItems[0].recoverable, true);
  assert.equal(inspection.heavyItems[0].inCachedPrefix, true);
  assert.doesNotMatch(inspection.heavyItems[0].label, /secret123/, 'sensitive labels are redacted');
  assert.match(inspection.cache.projectedShift ?? '', /Next turn will rewrite the cached prefix once/);
});

test('Context X-Ray: analyzeCacheHealth diagnoses prefix shifts, model changes, and idle expiration', () => {
  const basePrefix = {
    modelId: 'anthropic/claude-sonnet-9',
    stableSystemHash: 'sys-1',
    toolsHash: 'tools-1',
    messageHashes: ['m0', 'm1', 'm2'],
    clipBoundary: 0,
  };
  assert.equal(analyzeCacheHealth([], basePrefix).status, 'unknown');

  const warm = analyzeCacheHealth([
    { at: 1000, ...basePrefix, inputTokens: 1000, cacheReadTokens: 800, cacheWriteTokens: 0 },
  ], basePrefix);
  assert.equal(warm.status, 'warm');
  assert.equal(warm.hitRate, 0.8);
  assert.deepEqual(warm.shifts, []);
  assert.equal(warm.projectedShift, undefined);

  const toolActivated = analyzeCacheHealth([
    { at: 1000, ...basePrefix, inputTokens: 1000, cacheReadTokens: 800, cacheWriteTokens: 0 },
    { at: 2000, ...basePrefix, toolsHash: 'tools-2', inputTokens: 1200, cacheReadTokens: 200, cacheWriteTokens: 1000 },
  ], { ...basePrefix, toolsHash: 'tools-2' });
  assert.equal(toolActivated.status, 'shifted');
  assert.ok(toolActivated.shifts.some((line) => line.includes('Tool definitions changed')));

  const modelSwitched = analyzeCacheHealth([
    { at: 1000, ...basePrefix, inputTokens: 1000, cacheReadTokens: 800, cacheWriteTokens: 0 },
    { at: 2000, ...basePrefix, modelId: 'openai/gpt-5', stableSystemHash: 'sys-2', clipBoundary: 8, messageHashes: ['m0', 'm1-clipped', 'm2'], inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 },
  ], { ...basePrefix, modelId: 'openai/gpt-5', stableSystemHash: 'sys-2', clipBoundary: 8, messageHashes: ['m0', 'm1-clipped', 'm2'] });
  assert.equal(modelSwitched.status, 'shifted');
  assert.ok(modelSwitched.shifts.some((line) => line.includes('Model switched')));
  assert.ok(modelSwitched.shifts.some((line) => line.includes('Stable system prompt changed')));
  assert.ok(modelSwitched.shifts.some((line) => line.includes('Recency clip boundary shifted')));
  assert.ok(modelSwitched.shifts.some((line) => line.includes('Earlier conversation prefix changed')));

  const expired = analyzeCacheHealth([
    { at: 1000, ...basePrefix, inputTokens: 1000, cacheReadTokens: 800, cacheWriteTokens: 0 },
    { at: 1000 + 6 * 60_000, ...basePrefix, inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 1000 },
  ], basePrefix);
  assert.equal(expired.status, 'shifted');
  assert.ok(expired.shifts.some((line) => line.includes('>5 min idle')));
});

test('Context X-Ray: HarnessHost persists evictions, shrinks outgoing requests without mutating transcript, forks, clears on compaction, and refuses while running', async (t) => {
  const root = await workspace();
  const largeText = Array.from({ length: 120 }, (_, i) => `row-${i}: ${'alpha-beta-gamma '.repeat(4)}`).join('\n');
  await writeFile(join(root, 'big.txt'), largeText);
  const store = new SessionStore(await seededStore());
  const seenBodies = [];
  let releaseRunning;
  let notifyRunning;
  const enteredRunning = new Promise((resolve) => { notifyRunning = resolve; });
  const runningGate = new Promise((resolve) => { releaseRunning = resolve; });
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9', display_name: 'Claude Sonnet 9' }] });
    const body = JSON.parse(init.body);
    seenBodies.push(body);
    const callNum = seenBodies.length;
    if (callNum === 1) return sse(toolReply('call-big-1', 'read_file', { path: 'big.txt' }));
    if (callNum === 2) {
      return sse([
        { type: 'message_start', message: { usage: { input_tokens: 200, cache_read_input_tokens: 1800, cache_creation_input_tokens: 200 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Read big.txt.' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } },
      ]);
    }
    if (callNum === 3) return sse(textReply('Continued with eviction.'));
    if (callNum === 4) {
      notifyRunning();
      await runningGate;
      return sse(textReply('Finished gated turn.'));
    }
    return sse(textReply('Compacted summary.'));
  };

  const { instance, events } = host(fetchImpl, store, {}, trusted);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });

  const initial = await instance.inspectContext({ sessionId });
  assert.equal(initial.cache.status, 'unknown');
  assert.equal(initial.heavyItems.length, 0);

  await instance.sendTurn({ sessionId, text: 'Read big.txt' });
  await until(events, ({ event }) => event === 'turnCompleted');

  const afterTurn = await instance.inspectContext({ sessionId });
  assert.equal(afterTurn.cache.status, 'warm');
  assert.equal(afterTurn.cache.hitRate, 1800 / 2200);
  const bigItem = afterTurn.heavyItems.find((item) => item.callId === 'call-big-1');
  assert.ok(bigItem, 'big read_file output appears in heavyItems');
  assert.equal(bigItem.evicted, false);
  assert.equal(bigItem.recoverable, true);

  // Evict call-big-1 (and verify unknown ids are ignored safely).
  const afterEvict = await instance.setContextEvictions({ sessionId, callIds: ['call-big-1', 'missing-call'] });
  assert.equal(afterEvict.evictedCount, 1);
  assert.ok(afterEvict.savedTokens > 500);
  assert.equal(afterEvict.heavyItems.find((item) => item.callId === 'call-big-1')?.evicted, true);
  assert.match(afterEvict.cache.projectedShift ?? '', /rewrite the cached prefix/);

  // Saved transcript keeps full canonical output; next model request receives the shortened view.
  const savedBeforeSend = await store.read(sessionId);
  assert.equal(savedBeforeSend.messages[2].results[0].output.includes('row-119:'), true);
  assert.deepEqual(savedBeforeSend.evictedToolIds, ['call-big-1']);

  await instance.sendTurn({ sessionId, text: 'Summarize briefly' });
  await settled(events, 2);
  const thirdBodyText = JSON.stringify(seenBodies[2].messages);
  assert.doesNotMatch(thirdBodyText, /row-119:/, 'outgoing provider request uses the evicted skeleton');
  assert.match(thirdBodyText, /re-read big\.txt with read_file/i, 'recovery hint remains in request');

  // Reopen restores persisted eviction; fork keeps it; running turn refuses edits; compaction clears it.
  await instance.closeSession({ sessionId });
  await instance.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  const afterResume = await instance.inspectContext({ sessionId });
  assert.equal(afterResume.evictedCount, 1);

  const { sessionId: forkedId } = await instance.forkSession({ sessionId, workspaceRoot: root });
  const forkedRead = await store.read(forkedId);
  assert.deepEqual(forkedRead.evictedToolIds, ['call-big-1']);

  await instance.sendTurn({ sessionId, text: 'Hold turn open' });
  await enteredRunning;
  await assert.rejects(instance.setContextEvictions({ sessionId, callIds: [] }), /Wait for the current turn/);
  releaseRunning();
  await settled(events, 3);

  await instance.compactSession({ sessionId });
  await until(events, ({ event, payload }) => event === 'item' && payload.item?.kind === 'compaction' && payload.item?.status === 'completed');
  const afterCompact = await instance.inspectContext({ sessionId });
  assert.equal(afterCompact.evictedCount, 0);
});

test('Context Pins: clipRecency and fitRequest keep pinned outputs verbatim until explicit overflow override', () => {
  const bigPinned = 'PINNED_KEEP_START\n' + 'important line '.repeat(420) + '\nPINNED_KEEP_END';
  const bigUnpinned = 'UNPINNED_DROP_START\n' + 'disposable line '.repeat(420) + '\nUNPINNED_DROP_END';
  const oldMessages = [
    { role: 'user', content: [{ type: 'text', text: 'Inspect two commands' }] },
    {
      role: 'assistant',
      text: '',
      toolCalls: [
        { id: 'call-pin-older', name: 'bash', input: { command: 'echo pin' } },
        { id: 'call-unpin-older', name: 'bash', input: { command: 'echo drop' } },
      ],
    },
    {
      role: 'tool',
      results: [
        { id: 'call-pin-older', name: 'bash', output: bigPinned },
        { id: 'call-unpin-older', name: 'bash', output: bigUnpinned },
      ],
    },
  ];
  const padded = [...oldMessages];
  for (let i = 0; i < 7; i += 1) {
    padded.push({ role: 'user', content: [{ type: 'text', text: `msg-${i}` }] });
    padded.push({ role: 'assistant', text: `reply-${i}` });
  }
  const clipped = clipRecency(padded, new Set(['call-pin-older']));
  assert.equal(clipped[2].results[0].output, bigPinned);
  assert.match(clipped[2].results[1].output, /older output shortened/);

  const fitMsgs = oldMessages;
  const system = { stable: 'You are Helpful.', volatile: '' };
  const fixed = estimateRequestTokens({ system, messages: [], tools: [] });
  const totalTokens = estimateRequestTokens({ system, messages: fitMsgs, tools: [] });
  const partialBudget = fixed + Math.floor((totalTokens - fixed) * 0.65);
  const partialFit = fitRequest({
    system,
    messages: fitMsgs,
    tools: [],
    inputBudget: partialBudget,
    pinnedToolIds: new Set(['call-pin-older']),
  });
  assert.equal(partialFit.outcome, 'fitted');
  assert.equal(partialFit.messages[2].results[0].output, bigPinned);
  assert.notEqual(partialFit.messages[2].results[1].output, bigUnpinned);

  const tightBudget = fixed + 350;
  const blocked = fitRequest({
    system,
    messages: fitMsgs,
    tools: [],
    inputBudget: tightBudget,
    pinnedToolIds: new Set(['call-pin-older']),
  });
  assert.equal(blocked.outcome, 'unfittable');
  assert.equal(blocked.messages[2].results[0].output, bigPinned);

  const overridden = fitRequest({
    system,
    messages: fitMsgs,
    tools: [],
    inputBudget: tightBudget,
    pinnedToolIds: new Set(['call-pin-older']),
    allowPinOverride: true,
  });
  assert.equal(overridden.outcome, 'fitted');
  assert.equal(overridden.pinsOverridden, true);
  assert.notEqual(overridden.messages[2].results[0].output, bigPinned);

  const { kept, droppedCount } = capPinsForCompaction([
    { id: 'tool:p1', kind: 'tool', label: 'old', content: 'x', tokens: 400 },
    { id: 'tool:p2', kind: 'tool', label: 'new', content: 'y', tokens: 400 },
  ], 1_600);
  assert.equal(droppedCount, 1);
  assert.deepEqual(kept.map((entry) => entry.id), ['tool:p2']);
});

test('Context Pins: HarnessHost persists pins across reload, fork, and compaction, enforces eviction mutual exclusion, and drops on unpin', async (t) => {
  const root = await workspace();
  const largeText = Array.from({ length: 120 }, (_, i) => `row-${i}: ${'pinned-evidence '.repeat(4)}`).join('\n');
  await writeFile(join(root, 'big.txt'), largeText);
  const store = new SessionStore(await seededStore());
  const seenBodies = [];
  let replyNum = 0;
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9', display_name: 'Claude Sonnet 9' }] });
    const body = JSON.parse(init.body);
    seenBodies.push(body);
    replyNum += 1;
    if (replyNum === 1) return sse(toolReply('call-pin-1', 'read_file', { path: 'big.txt' }));
    if (replyNum === 2) return sse(textReply('Analysis complete with key finding XYZ.'));
    if (replyNum === 3) return sse(textReply('Second turn answer.'));
    if (replyNum === 4) return sse(textReply('Compacted summary without pin-1 verbatim text.'));
    return sse(textReply(`Followup-${replyNum}`));
  };

  const { instance, events } = host(fetchImpl, store, {}, trusted);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });

  await instance.sendTurn({ sessionId, text: 'Read big.txt' });
  await settled(events, 1);
  await instance.sendTurn({ sessionId, text: 'Another turn' });
  await settled(events, 2);

  const inspected = await instance.inspectContext({ sessionId });
  const assistantEntry = inspected.messages.find((entry) => entry.pinId && entry.label.includes('Analysis complete'));
  assert.ok(assistantEntry?.pinId, 'assistant message has a pinId');

  // Mutual exclusion between evictions and pins.
  const evictedFirst = await instance.setContextEvictions({ sessionId, callIds: ['call-pin-1'] });
  assert.equal(evictedFirst.evictedCount, 1);
  const pinnedBoth = await instance.setContextPins({ sessionId, pinIds: ['tool:call-pin-1', assistantEntry.pinId] });
  assert.equal(pinnedBoth.evictedCount, 0);
  assert.equal(pinnedBoth.pinnedCount, 2);

  const evictedClearsToolPin = await instance.setContextEvictions({ sessionId, callIds: ['call-pin-1'] });
  assert.equal(evictedClearsToolPin.evictedCount, 1);
  assert.equal(evictedClearsToolPin.pinnedCount, 1);

  await instance.setContextPins({ sessionId, pinIds: ['tool:call-pin-1', assistantEntry.pinId] });

  // Reload and fork keep pins.
  await instance.closeSession({ sessionId });
  await instance.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  const afterResume = await instance.inspectContext({ sessionId });
  assert.equal(afterResume.pinnedCount, 2);
  assert.equal(afterResume.pinnedItems.every((entry) => entry.carriedOver === false), true);

  const { sessionId: forkedId } = await instance.forkSession({ sessionId, workspaceRoot: root });
  const forkedRead = await store.read(forkedId);
  assert.equal(forkedRead.pinnedContext?.length, 2);

  // Compact: pins stay verbatim as carriedOver context in outgoing provider requests and survive reload.
  await instance.compactSession({ sessionId });
  await until(events, ({ event, payload }) => event === 'item' && payload.item?.kind === 'compaction' && payload.item?.status === 'completed');
  const afterCompact = await instance.inspectContext({ sessionId });
  assert.equal(afterCompact.pinnedCount, 2);
  assert.equal(afterCompact.pinnedItems.every((entry) => entry.carriedOver === true), true);

  await instance.sendTurn({ sessionId, text: 'Use the pinned facts' });
  await settled(events, 3);
  const carriedText = JSON.stringify(seenBodies.at(-1).messages);
  assert.ok(carriedText.includes(CARRIED_PINS_MARKER));
  assert.match(carriedText, /row-119:/);
  assert.match(carriedText, /Analysis complete with key finding XYZ/);

  await instance.closeSession({ sessionId });
  await instance.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  const reloadedCompacted = await instance.inspectContext({ sessionId });
  assert.equal(reloadedCompacted.pinnedCount, 2);
  assert.equal(reloadedCompacted.pinnedItems.every((entry) => entry.carriedOver === true), true);

  // Unpin removes carried-over pins immediately.
  const cleared = await instance.setContextPins({ sessionId, pinIds: [] });
  assert.equal(cleared.pinnedCount, 0);
  await instance.sendTurn({ sessionId, text: 'Now unpinned' });
  await settled(events, 4);
  assert.equal(JSON.stringify(seenBodies.at(-1).messages).includes(CARRIED_PINS_MARKER), false);
});

test('Span Compaction: validateSpanBounds and HarnessHost.compactSpan compact only the chosen span while preserving newer turns, pins, and out-of-span evictions', async (t) => {
  const sampleMsgs = [
    { role: 'user', content: [{ type: 'text', text: 'u0' }] },
    { role: 'assistant', text: 'a1', toolCalls: [{ id: 'c1', name: 'bash', input: {} }] },
    { role: 'tool', results: [{ id: 'c1', name: 'bash', output: 'ok' }] },
    { role: 'assistant', text: 'a3' },
    { role: 'user', content: [{ type: 'text', text: 'u4' }] },
    { role: 'assistant', text: 'a5' },
  ];
  assert.throws(() => validateSpanBounds(sampleMsgs, 2, 3), /tool result/);
  assert.throws(() => validateSpanBounds(sampleMsgs, 0, 1), /separate an assistant tool call/);
  assert.throws(() => validateSpanBounds(sampleMsgs, 0, 5), /keep at least one newer message verbatim/);
  assert.throws(() => validateSpanBounds(sampleMsgs, 2, 2), /at least two messages/);
  validateSpanBounds(sampleMsgs, 0, 3);

  const root = await workspace();
  const earlyText = Array.from({ length: 120 }, (_, i) => `early-row-${i}: ${'early-data '.repeat(4)}`).join('\n');
  const lateText = Array.from({ length: 120 }, (_, i) => `late-row-${i}: ${'late-data '.repeat(4)}`).join('\n');
  await writeFile(join(root, 'early.txt'), earlyText);
  await writeFile(join(root, 'late.txt'), lateText);

  const store = new SessionStore(await seededStore());
  const seenBodies = [];
  let replyNum = 0;
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9', display_name: 'Claude Sonnet 9' }] });
    const body = JSON.parse(init.body);
    seenBodies.push(body);
    replyNum += 1;
    if (replyNum === 1) return sse(toolReply('call-early-1', 'read_file', { path: 'early.txt' }));
    if (replyNum === 2) return sse(textReply('Early pass complete.'));
    if (replyNum === 3) return sse(toolReply('call-late-1', 'read_file', { path: 'late.txt' }));
    if (replyNum === 4) return sse(textReply('Late pass complete.'));
    if (replyNum === 5) return sse(textReply('Span summary: early.txt had 120 rows.'));
    return sse(textReply('Continued after span compaction.'));
  };

  const { instance, events } = host(fetchImpl, store, {}, trusted);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });

  await instance.sendTurn({ sessionId, text: 'Inspect early.txt' });
  await settled(events, 1);
  await instance.sendTurn({ sessionId, text: 'Keep going on late.txt' });
  await settled(events, 2);

  await instance.setContextPins({ sessionId, pinIds: ['tool:call-early-1'] });
  await instance.setContextEvictions({ sessionId, callIds: ['call-late-1'] });

  await instance.compactSpan({ sessionId, startIndex: 0, endIndex: 3, instructions: 'Focus on early.txt outcome' });
  await until(events, ({ event, payload }) => event === 'item' && payload.item?.kind === 'compaction' && payload.item?.status === 'completed');

  const afterSpan = await instance.inspectContext({ sessionId });
  assert.equal(afterSpan.messages[0]?.isCompactionSummary, true);
  assert.ok(afterSpan.messages.some((entry) => entry.label.includes('Late pass complete')));
  assert.equal(afterSpan.pinnedItems.find((entry) => entry.id === 'tool:call-early-1')?.carriedOver, true);
  assert.equal(afterSpan.evictedCount, 1);

  // Persistence across session reload: inline summary, carried-over pin, and out-of-span eviction all survive.
  await instance.closeSession({ sessionId });
  await instance.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  const afterReload = await instance.inspectContext({ sessionId });
  assert.equal(afterReload.messages[0]?.isCompactionSummary, true);
  assert.equal(afterReload.pinnedItems[0]?.carriedOver, true);
  assert.equal(afterReload.evictedCount, 1);

  await instance.sendTurn({ sessionId, text: 'Final check' });
  await settled(events, 3);
  const outgoing = JSON.stringify(seenBodies.at(-1).messages);
  assert.ok(outgoing.includes(SPAN_COMPACTION_MARKER));
  assert.ok(outgoing.includes(CARRIED_PINS_MARKER));
  assert.match(outgoing, /early-row-119:/);
  assert.match(outgoing, /Keep going on late\.txt/);
  assert.match(outgoing, /re-read late\.txt with read_file/i);
  assert.doesNotMatch(outgoing, /late-row-119:/);
});

// Differentiation 5.2: files the model saw that changed outside its tool calls.
const deltaHost = async (replies) => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub(replies);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });
  const turn = async (text) => {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  };
  const lastUser = (index) => JSON.stringify(calls[index].body.messages.at(-1));
  return { root, calls, instance, turn, lastUser };
};

test('5.2: a file the model read and the user then edited reaches the next turn once, as a diff', async () => {
  const { root, turn, lastUser } = await deltaHost([
    () => toolReply('r1', 'read_file', { path: 'notes.txt' }),
    () => textReply('Read it.'),
    () => textReply('Second turn.'),
    () => textReply('Third turn.'),
  ]);
  await writeFile(join(root, 'notes.txt'), 'one\ntwo\nthree\n');
  await turn('Read notes.txt');
  await writeFile(join(root, 'notes.txt'), 'one\nTWO\nthree\n');
  await turn('Carry on');
  const second = lastUser(2);
  assert.match(second, /changed outside your tool calls/);
  assert.match(second, /notes\.txt/);
  assert.match(second, /-two/);
  assert.match(second, /\+TWO/);
  assert.match(second, /User request:\\nCarry on/);
  await turn('And again');
  assert.doesNotMatch(lastUser(3), /changed outside/, 'each change is reported once');
});

test('5.2: the model\'s own edits are not reported, and a deleted file is', async () => {
  const { root, turn, lastUser } = await deltaHost([
    () => toolReply('w1', 'write_file', { path: 'made.txt', content: 'mine\n' }),
    () => textReply('Wrote it.'),
    () => textReply('Second turn.'),
    () => textReply('Third turn.'),
  ]);
  await turn('Write made.txt');
  await turn('Carry on');
  assert.doesNotMatch(lastUser(2), /changed outside/, 'a file as the model left it is not news');
  await unlink(join(root, 'made.txt'));
  await turn('Anything new?');
  const third = lastUser(3);
  assert.match(third, /made\.txt\W{0,3}: was deleted\./);
});

test('5.2: a file a Read rule denies never reaches the notice, even after the model edited it', async () => {
  const { root, instance, turn, lastUser } = await deltaHost([
    () => toolReply('w1', 'write_file', { path: 'secret.txt', content: 'old-value\n' }),
    () => textReply('Wrote it.'),
    () => textReply('Second turn.'),
  ]);
  instance.setPermissionRules([{ effect: 'deny', rule: 'Read(secret.txt)' }]);
  await turn('Write secret.txt');
  assert.equal(await readFile(join(root, 'secret.txt'), 'utf8'), 'old-value\n', 'the model wrote the file, so it was tracked');
  await writeFile(join(root, 'secret.txt'), 'CANARY-new-value\n');
  await turn('Carry on');
  const second = lastUser(2);
  assert.doesNotMatch(second, /CANARY-new-value|old-value|secret\.txt/);
});

test('5.2: a large change is shortened, and the notice stays bounded', async () => {
  const { root, turn, lastUser } = await deltaHost([
    () => toolReply('r1', 'read_file', { path: 'long.txt' }),
    () => textReply('Read it.'),
    () => textReply('Second turn.'),
  ]);
  await writeFile(join(root, 'long.txt'), Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n'));
  await turn('Read long.txt');
  await writeFile(join(root, 'long.txt'), Array.from({ length: 200 }, (_, index) => `changed ${index}`).join('\n'));
  await turn('Carry on');
  const second = lastUser(2);
  assert.match(second, /more changed lines \(diff shortened\)/);
  assert.ok(second.length < 12_000, `notice stays bounded (${second.length} chars)`);
});

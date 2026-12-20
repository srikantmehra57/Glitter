// Harness tests: Orchestrator: routing, staged Lead/Builder turns, consults, scout and role probes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  temporary,
  SessionStore,
  repairHistory,
  TEST_PNG,
  sse,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  passedProbe,
  orchestratorRoles,
  seedProbes,
  trivialAssessment,
  stagedPlan,
  reviewPass,
  settled,
  until,
  seededStore,
  probeAssessment,
  probePlan,
  readStageRun,
} from './helpers/harness.mjs';

test('D3.4: an Orchestrator thread forks with its settings and role sessions', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { instance } = host(async () => sse(textReply('ok')), store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await store.update(sessionId, { title: 'Routed' });
  await store.append(sessionId, [
    { type: 'leadMessage', message: { role: 'user', content: [{ type: 'text', text: 'Plan it.' }] } },
    { type: 'leadMessage', message: { role: 'assistant', content: [{ type: 'text', text: 'Plan ready.' }] } },
    { type: 'builderStart', planId: 'plan-1', plan: stagedPlan },
    { type: 'builderMessage', planId: 'plan-1', message: { role: 'user', content: [{ type: 'text', text: 'Build it.' }] } },
    { type: 'builderEnd', planId: 'plan-1' },
    { type: 'item', item: { itemId: 'i-1', kind: 'agentMessage', status: 'completed', text: 'Done.', turnId: 't1' } },
  ]);
  const forked = await instance.forkSession({ sessionId, workspaceRoot: root });
  const sourceMeta = await store.meta(sessionId);
  const forkMeta = await store.meta(forked.sessionId);
  assert.deepEqual(forkMeta.orchestrator, sourceMeta.orchestrator, 'role models and the goal carry over');
  assert.equal(forkMeta.title, 'Routed (fork)');
  const forkedRead = await store.read(forked.sessionId);
  assert.deepEqual(forkedRead.leadMessages.map((message) => message.content[0].text), ['Plan it.', 'Plan ready.'], 'the Lead session is cloned');
  assert.equal(forkedRead.builder, undefined, 'a finished Builder session is not left open');
  assert.deepEqual(forkedRead.items.map((item) => item.itemId), ['i-1']);
  // The fork resumes as an Orchestrator thread; its lead session comes back.
  await instance.closeSession({ sessionId });
  const fresh = host(async () => sse(textReply('ok')), new SessionStore(store.root));
  await fresh.instance.resumeSession({ sessionId: forked.sessionId, workspaceRoot: root });
  assert.equal((await store.read(forked.sessionId)).leadMessages.length, 2);
  await fresh.instance.stop();
});

test('a routed turn classifies once, records the decision, and runs the chosen role', async () => {
  const root = await workspace();
  const storeRoot = await seededStore();
  const { calls, fetchImpl } = anthropicStub([() => textReply(JSON.stringify(trivialAssessment)), () => textReply('Hello.')]);
  const { instance, events } = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  const { turnId } = await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  const routeEvent = events.find(({ event }) => event === 'route');
  assert.ok(routeEvent, 'the route is announced');
  assert.equal(routeEvent.payload.turnId, turnId);
  const route = routeEvent.payload.route;
  assert.equal(route.shape, 'direct-small');
  assert.equal(route.executedShape, 'direct-small');
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['router', 'small']);
  assert.equal(route.roles.lead.modelId, 'anthropic/claude-sonnet-9');
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.routeId === route.routeId, call.role, call.stage]), [
    [true, 'router', 'router'],
    [true, 'small', 'small'],
  ]);
  assert.equal(calls.length, 2, 'seeded checks made no extra provider calls');
  assert.match(JSON.stringify(calls[0].body.system), /You classify one coding-agent request/);
  assert.equal(JSON.parse(calls[0].body.messages[0].content[0].text).prompt, 'hi', 'the Router sees the request as a bounded envelope');
  assert.equal(calls[0].body.tools, undefined, 'the Router call offers no tools');
  assert.deepEqual(calls[1].body.tools.map((tool) => tool.name).includes('write_file'), true, 'the Small call keeps the turn tools');
  const stored = await readFile(join(storeRoot, 'sessions', `${sessionId}.jsonl`), 'utf8');
  assert.match(stored, /"type":"route","turnId":"[^"]+"/);
  assert.match(stored, new RegExp(route.routeId));
});

test('an invalid Router reply falls back to a staged Lead-guided turn and records the fallback', async () => {
  const root = await workspace();
  const storeRoot = await seededStore();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply('not json'),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Builder did it.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.shape, 'lead-guided');
  assert.equal(route.executedShape, 'lead-guided', 'the Router failed but the staged pipeline still ran');
  assert.equal(route.executionFallback, undefined);
  assert.ok(route.reasonCodes.includes('router-invalid-json-fallback'));
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['router', 'lead-plan', 'builder']);
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.role, call.stage]), [
    ['router', 'router'],
    ['lead', 'lead-plan'],
    ['builder', 'builder'],
  ]);
  assert.equal(calls[1].body.tools, undefined, 'the Lead plan call offers no tools');
  assert.match(JSON.stringify(calls[2].body.system), /ORCHESTRATOR BUILDER MODE/);
  assert.match(JSON.stringify(calls[2].body.system), /Make the requested change/);
  assert.match(calls[1].body.system.at(-1).text, /Serving model: claude-sonnet-9/, 'the Lead call names the Lead model');
  assert.match(calls[2].body.system.at(-1).text, /Serving model: claude-haiku-9/, 'the Builder call names the Builder model');
});

test('an unfittable Router request is not sent and uses the existing safe fallback', async (t) => {
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Builder finished.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  t.after(() => instance.stop());
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'router-small', contextWindow: 100, maxOutputTokens: 10 });
  seedProbes(instance);
  const models = { ...orchestratorRoles, router: { providerId: 'anthropic', modelId: 'anthropic/router-small' } };
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), orchestrator: { goal: 'balanced', models } });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  const route = events.find(({ event }) => event === 'route').payload.route;
  assert.equal(route.executedShape, 'lead-guided');
  assert.ok(route.reasonCodes.includes('router-unavailable-fallback'));
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ body }) => body.model !== 'router-small'), 'the oversized Router request never reaches the provider');
  assert.deepEqual(events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call.role), ['lead', 'builder']);
});

test('a failed Router stream bills its reported usage before falling back', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([
    () => [
      { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 30, cache_creation_input_tokens: 20 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } },
      { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    ],
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Builder finished.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'Investigate this request' });
  assert.equal((await settled(events, 1))[0]?.payload.outcome.params.terminal, 'completed');
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map(({ role, stopReason, inputTokens }) => [role, stopReason, inputTokens]), [
    ['router', 'error', 150],
    ['lead', 'end_turn', 1200],
    ['builder', 'end_turn', 1200],
  ]);
  const usage = events.filter(({ event, payload }) => event === 'sessionFacts' && payload.usage).at(-1).payload.usage;
  assert.equal(reports[0].cacheReadTokens, 30);
  assert.equal(reports[0].cacheWriteTokens, 20);
  assert.equal(usage.promptTokens, 2500);
  assert.equal(usage.cacheReadTokens, 30);
  assert.equal(usage.cacheWriteTokens, 20);
  assert.equal(usage.outputTokens, 18);
});

test('a Router overflow after reported usage is billed once and never replayed', async (t) => {
  const { calls, fetchImpl } = anthropicStub([
    () => [
      { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 30, cache_creation_input_tokens: 20 } } },
      { type: 'error', error: { type: 'invalid_request_error', message: 'The maximum context length is 6000 tokens.' } },
    ],
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Builder finished.'),
    () => textReply('ready'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  t.after(() => instance.stop());
  seedProbes(instance);
  const models = { ...orchestratorRoles, router: { providerId: 'anthropic', modelId: 'anthropic/router-probe' } };
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), orchestrator: { goal: 'balanced', models } });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(calls.length, 3, 'the partially accounted Router call is not repeated');
  const routerCalls = events.filter(({ event, payload }) => event === 'modelCall' && payload.call.role === 'router');
  assert.equal(routerCalls.length, 1);
  assert.equal(routerCalls[0].payload.call.inputTokens, 150);
  assert.equal(routerCalls[0].payload.call.stopReason, 'error');
  assert.equal((await instance.testModel({ modelId: 'anthropic/router-probe' })).reply, 'ready');
  assert.equal(calls[3].body.max_tokens, 600, 'later calls use the window learned from the failed stream');
});

test('a truncated Router reply is billed once before fallback', async () => {
  const root = await workspace();
  const truncated = textReply('partial');
  truncated.at(-1).delta.stop_reason = 'max_tokens';
  const { fetchImpl } = anthropicStub([
    () => truncated,
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Builder finished.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'Investigate this request' });
  assert.equal((await settled(events, 1))[0]?.payload.outcome.params.terminal, 'completed');
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.equal(reports.filter(({ role }) => role === 'router').length, 1);
  assert.equal(reports[0].stopReason, 'max_tokens');
  const usage = events.filter(({ event, payload }) => event === 'sessionFacts' && payload.usage).at(-1).payload.usage;
  assert.equal(usage.promptTokens, 3600);
  assert.equal(usage.outputTokens, 27);
});

test('a staged Lead plan sees the request image while the Builder works from the plan', async () => {
  const root = await workspace();
  const image = TEST_PNG;
  const visionAssessment = { taskKind: 'minor_edit', difficulty: 'complex', designChoices: true, separable: true, causeKnown: true, risk: 'low', confidence: 'high', continuity: 'new', requiredCapabilities: [], reasonCodes: ['fixture'] };
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(visionAssessment)),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built from the plan.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.checks.probes = {
    version: 1,
    results: [
      passedProbe('lead', 'anthropic/claude-sonnet-9', ['vision', 'tools']),
      passedProbe('builder', 'anthropic/claude-haiku-9', ['tools']),
    ],
  };
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'Match the colour in the attached swatch.', images: [{ mediaType: 'image/png', base64Data: image }] });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.shape, 'lead-guided');
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['router', 'lead-plan', 'builder']);
  assert.equal(calls.length, 3);
  const router = JSON.stringify(calls[0].body);
  assert.match(router, /image-1/, 'the Router only learns the attachment name');
  assert.ok(!router.includes(image), 'image bytes never reach the Router');
  const leadPlan = JSON.stringify(calls[1].body);
  assert.match(leadPlan, /"type":"image"/, 'the Lead plan call carries the image part');
  assert.ok(leadPlan.includes(image));
  const builder = JSON.stringify(calls[2].body);
  assert.ok(!builder.includes(image), 'the Builder works from the plan, not the image');
  assert.match(builder, /1 image attachment/);
});

test('the Lead read-and-plan stage sees the request image', async () => {
  const root = await workspace();
  const image = TEST_PNG;
  const visionAssessment = { taskKind: 'minor_edit', difficulty: 'complex', designChoices: true, separable: true, causeKnown: true, risk: 'low', confidence: 'high', continuity: 'new', requiredCapabilities: [], reasonCodes: ['fixture'] };
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(visionAssessment)),
    () => toolReply('probe-read', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built after the Lead read.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { leadReads: { balanced: { calls: 3, chars: 20_000 } } } });
  instance.checks.probes = {
    version: 1,
    results: [
      passedProbe('lead', 'anthropic/claude-sonnet-9', ['vision', 'tools']),
      passedProbe('builder', 'anthropic/claude-haiku-9', ['tools']),
    ],
  };
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'Match the colour in the attached swatch.', images: [{ mediaType: 'image/png', base64Data: image }] });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['router', 'lead-plan', 'builder']);
  assert.equal(calls.length, 5);
  const leadRead = JSON.stringify(calls[3].body);
  assert.match(leadRead, /"type":"image"/, 'the read-and-plan stage carries the image part');
  assert.ok(leadRead.includes(image));
  assert.ok(!JSON.stringify(calls[4].body).includes(image), 'the Builder works from the plan');
});

test('a large request image does not consume the Lead read budget', async () => {
  const root = await workspace();
  const image = (await readFile(resolve('apps/desktop/public/brand/pixel-field.png'))).toString('base64');
  assert.ok(image.length > 30_000, 'the image exceeds the text read budget');
  const visionAssessment = { taskKind: 'minor_edit', difficulty: 'complex', designChoices: true, separable: true, causeKnown: true, risk: 'low', confidence: 'high', continuity: 'new', requiredCapabilities: [], reasonCodes: ['fixture'] };
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(visionAssessment)),
    () => toolReply('probe-read', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
    () => toolReply('lead-read', 'read_file', { path: 'hello.txt' }),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built after the Lead read.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { leadReads: { balanced: { calls: 3, chars: 20_000 } } } });
  instance.checks.probes = {
    version: 1,
    results: [
      passedProbe('lead', 'anthropic/claude-sonnet-9', ['vision', 'tools']),
      passedProbe('builder', 'anthropic/claude-haiku-9', ['tools']),
    ],
  };
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'Inspect the attached image and change hello.txt.', images: [{ mediaType: 'image/png', base64Data: image }] });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(calls.length, 6);
  assert.doesNotMatch(JSON.stringify(calls[4].body), /read budget is exhausted/, 'the image is not counted as read text');
});

test('the Lead review keeps the request image in its session', async () => {
  const root = await workspace();
  const image = TEST_PNG;
  const visionAssessment = { taskKind: 'minor_edit', difficulty: 'complex', designChoices: true, separable: true, causeKnown: true, risk: 'low', confidence: 'high', continuity: 'new', requiredCapabilities: [], reasonCodes: ['fixture'] };
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(visionAssessment)),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built from the plan.'),
    () => textReply(JSON.stringify(reviewPass)),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.checks.probes = {
    version: 1,
    results: [
      passedProbe('lead', 'anthropic/claude-sonnet-9', ['vision', 'tools']),
      passedProbe('builder', 'anthropic/claude-haiku-9', ['tools']),
    ],
  };
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'output', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'Match the colour in the attached swatch.', images: [{ mediaType: 'image/png', base64Data: image }] });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['router', 'lead-plan', 'builder', 'review']);
  assert.equal(calls.length, 4);
  assert.ok(JSON.stringify(calls[3].body).includes(image), 'the review still sees the request image');
});

test('a direct image turn carries the image into the selected role', async () => {
  const root = await workspace();
  const image = TEST_PNG;
  const trivial = { ...trivialAssessment, taskKind: 'minor_edit', difficulty: 'trivial', designChoices: false, requiredCapabilities: [] };
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(trivial)),
    () => textReply('Changed it.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'Change the accent.', images: [{ mediaType: 'image/png', base64Data: image }] });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.shape, 'direct-small');
  assert.equal(calls.length, 2);
  assert.ok(JSON.stringify(calls[1].body).includes(image), 'the Small role receives the image from the thread');
});

test('an image turn stops when the selected Lead cannot see it', async () => {
  const root = await workspace();
  const visionAssessment = { taskKind: 'minor_edit', difficulty: 'complex', designChoices: true, separable: true, causeKnown: true, risk: 'low', confidence: 'high', continuity: 'new', requiredCapabilities: [], reasonCodes: ['fixture'] };
  const { calls, fetchImpl } = anthropicStub([() => textReply(JSON.stringify(visionAssessment))]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.setCredentials({ anthropic: { key: 'sk-ant-test-key' }, deepseek: { key: 'sk-deepseek-test-key' } });
  instance.checks.probes = {
    version: 1,
    results: [
      { ...passedProbe('lead', 'deepseek/lead', ['tools']), providerId: 'deepseek' },
      { ...passedProbe('builder', 'deepseek/build', ['tools']), providerId: 'deepseek' },
    ],
  };
  const roles = {
    lead: { modelId: 'deepseek/lead', providerId: 'deepseek' },
    builder: { modelId: 'deepseek/build', providerId: 'deepseek' },
    small: { modelId: 'deepseek/build', providerId: 'deepseek' },
    router: { modelId: 'anthropic/claude-haiku-9', providerId: 'anthropic' },
  };
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: roles } });
  await instance.sendTurn({ sessionId, text: 'Match the colour in the attached swatch.', images: [{ mediaType: 'image/png', base64Data: TEST_PNG }] });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'failed');
  assert.match(JSON.stringify(done.payload.outcome), /cannot cover vision/);
  assert.equal(calls.length, 1, 'only the Router ran; no stage received an image it cannot see');
});

test('a reopened thread replays each route so its turns keep their label', async () => {
  const root = await workspace();
  const storeRoot = await seededStore();
  const { fetchImpl } = anthropicStub([() => textReply(JSON.stringify(trivialAssessment)), () => textReply('Hello.')]);
  const { instance, events } = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  const { turnId } = await instance.sendTurn({ sessionId, text: 'hi' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const opened = events.find(({ event }) => event === 'route').payload.route;
  await instance.closeSession({ sessionId });
  const reopened = host(fetchImpl, new SessionStore(storeRoot));
  await reopened.instance.resumeSession({ sessionId, workspaceRoot: root });
  const replayed = reopened.events.filter(({ event }) => event === 'route').map(({ payload }) => payload);
  assert.deepEqual(replayed.map(({ turnId: own, route }) => [own, route.routeId]), [[turnId, opened.routeId]]);
  assert.equal(reopened.events.some(({ event }) => event === 'modelCall'), false, 'replaying a route runs nothing');
});

test('an Orchestrator thread refuses a manual model or effort change', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([]);
  const { instance } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'cost', models: orchestratorRoles } });
  await assert.rejects(() => instance.setModel({ sessionId, modelId: 'anthropic/claude-haiku-9' }), /role models/);
  await assert.rejects(() => instance.setEffort(sessionId, 'low'), /role's effort/);
});

test('switching a live thread to Orchestrator stashes the manual pick and restores it', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([]);
  const { instance } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-haiku-9', effort: 'low' });
  const enabled = await instance.setOrchestrator({ sessionId, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  assert.equal(enabled.status, 'accepted');
  assert.equal(enabled.agentConfig.orchestrator.goal, 'balanced', 'the goal is reported back');
  assert.equal(enabled.agentConfig.modelId, 'anthropic/claude-sonnet-9', 'the Lead becomes the session model');
  assert.equal(enabled.agentConfig.effort, undefined, 'the manual effort clears');
  const disabled = await instance.setOrchestrator({ sessionId });
  assert.equal(disabled.agentConfig.orchestrator, null);
  assert.equal(disabled.agentConfig.modelId, 'anthropic/claude-haiku-9', 'the manual model comes back');
  assert.equal(disabled.agentConfig.effort, 'low', 'and its effort');
  await instance.setOrchestrator({ sessionId, orchestrator: { goal: 'cost', models: orchestratorRoles } });
  const again = await instance.setOrchestrator({ sessionId });
  assert.equal(again.agentConfig.modelId, 'anthropic/claude-haiku-9', 'a second switch restores the same pick, not the Lead');
  assert.equal(again.agentConfig.effort, 'low');
});

test('a forced shape skips the Router and records what was asked for', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([() => textReply('Small did it.')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  const { turnId } = await instance.sendTurn({ sessionId, text: 'rename the helper', forcedShape: 'direct-small' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.find(({ event }) => event === 'route').payload.route;
  assert.equal(route.shape, 'direct-small');
  assert.equal(route.requestedShape, 'direct-small');
  assert.equal(route.preRouteRule, 'pre-route:forced-shape');
  assert.ok(route.reasonCodes.includes('forced-shape'));
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['small'], 'no Router call was made');
  assert.equal(calls.length, 1);
  assert.equal(events.find(({ event }) => event === 'route').payload.turnId, turnId);
});

test('a forced shape a floor raises records both shapes and who ran it', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Builder handled the risky change.'),
    () => textReply(JSON.stringify(reviewPass)),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.checks.probes = { version: 1, results: [passedProbe('lead', 'anthropic/claude-sonnet-9', ['tools']), passedProbe('builder', 'anthropic/claude-haiku-9', ['tools'])] };
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'drop the users table', forcedShape: 'direct-small' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.requestedShape, 'direct-small', 'the record keeps what the message asked for');
  assert.equal(route.shape, 'lead-guided', 'the high-risk floor wins');
  assert.equal(route.executedShape, 'lead-guided', 'the staged pipeline runs the Lead plan and Builder build');
  assert.equal(route.executionFallback, undefined);
  assert.ok(route.reasonCodes.includes('forced-shape'));
  assert.ok(route.reasonCodes.includes('floor:high-risk'));
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder', 'review'], 'high-risk work is reviewed even in Balanced');
  assert.equal(route.reviewCount, 1);
});

test('two rejected plans hand the turn to the Lead and record the fallback', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply('not json'),
    () => textReply('still not json'),
    () => textReply('I did it myself.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'build the thing', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.shape, 'lead-guided');
  assert.equal(route.executedShape, 'lead-only');
  assert.equal(route.executionFallback, 'plan-invalid');
  assert.ok(route.reasonCodes.includes('plan:retry'), 'the first rejection is measured');
  assert.ok(route.reasonCodes.includes('execution:plan-invalid'));
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'lead-plan', 'lead'], 'the Lead gets one retry, then does the work');
  assert.match(JSON.stringify(calls[1].body.messages), /could not be completed|rejected/i);
  assert.match(JSON.stringify(calls[2].body.system), /ORCHESTRATOR LEAD MODE/);
  assert.equal(events.some(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorPlan'), false, 'a rejected plan is not shown as a handoff');
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.role, call.stage]), [
    ['lead', 'lead-plan'],
    ['lead', 'lead-plan'],
    ['lead', 'lead'],
  ]);
});

test('Output reviews the build, runs one repair, and reviews again', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('Changed one to ONE.'),
    () => textReply(JSON.stringify({ kind: 'review-notes', version: 1, outcome: 'changes-required', fixes: ['Also change two.'] })),
    () => textReply('Fixed two as well.'),
    () => textReply(JSON.stringify(reviewPass)),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'output', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.executedShape, 'lead-guided');
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder', 'review', 'repair', 'review']);
  assert.equal(route.reviewCount, 2);
  assert.equal(calls.length, 6);
  assert.ok(route.reasonCodes.includes("review:changes-required"), 'the review outcome is decision-grade metadata');
  assert.ok(route.reasonCodes.includes("review:pass"));
  assert.match(JSON.stringify(calls[3].body.messages), /1 file changed, \+1\/-1/, 'the review sees the Builder’s diff stat');
  assert.match(JSON.stringify(calls[3].body.messages), /--- a\/hello\.txt/, 'the review sees the patch header');
  assert.match(JSON.stringify(calls[3].body.messages), /@@ -1,1 \+1,1 @@/);
  assert.match(JSON.stringify(calls[3].body.messages), /\+ONE/);
  assert.match(JSON.stringify(calls[3].body.messages), /Changed one to ONE/, 'the review sees the Builder’s summary');
  assert.match(JSON.stringify(calls[4].body.system), /Also change two/, 'the repair receives the review notes');
  const handoffs = events.filter(({ event, payload }) => event === 'item' && payload.item?.kind?.startsWith('orchestrator')).map(({ payload }) => payload.item);
  assert.deepEqual(handoffs.map((handoff) => handoff.kind), [
    'orchestratorPlan',
    'orchestratorBuildReport',
    'orchestratorReview',
    'orchestratorBuildReport',
    'orchestratorReview',
  ]);
  assert.equal(route.references.plan, handoffs[0].itemId, 'the route points at the plan item');
  assert.equal(route.references.buildReport, handoffs[3].itemId, 'the route points at the latest build report');
  assert.equal(route.references.reviewNotes, handoffs[4].itemId, 'the route points at the latest review');
  assert.match(handoffs[0].text, /Goal: Make the requested change/);
  assert.match(handoffs[1].text, /1 file changed, \+1\/-1/);
  assert.match(handoffs[2].text, /Review: changes-required/);
  assert.match(handoffs[3].text, /Build report after repair/);
  assert.match(handoffs[4].text, /Review: pass/);
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.role, call.stage]), [
    ['lead', 'lead-plan'],
    ['builder', 'builder'],
    ['builder', 'builder'],
    ['lead', 'review'],
    ['builder', 'repair'],
    ['lead', 'review'],
  ]);
});

test('a Builder can ask the Lead and continue with the answer', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_ask', 'ask_lead', { question: 'Which file should change?', excerpt: 'hello.txt has three lines.' }),
    () => textReply('Change hello.txt, then verify it.'),
    () => textReply('Changed hello.txt.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.consultCount, 1);
  assert.ok(route.reasonCodes.includes('consult:explicit'), 'the explicit consult is recorded');
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder', 'consult'], 'the consult is recorded inside the build stage');
  assert.equal(calls.length, 4);
  assert.ok(calls[1].body.tools.some((tool) => tool.name === 'ask_lead'), 'the Builder is offered the Lead tool');
  assert.equal(calls[2].body.tools, undefined, 'the consult call is tool-less');
  assert.match(JSON.stringify(calls[2].body.messages), /Which file should change\?/);
  assert.match(JSON.stringify(calls[2].body.messages), /hello\.txt has three lines/);
  assert.match(JSON.stringify(calls[3].body.messages), /Change hello\.txt, then verify it\./, 'the Builder sees the answer as a tool result');
  const ask = events.filter(({ event, payload }) => event === 'item' && payload.item?.tool === 'ask_lead').at(-1);
  assert.equal(ask.payload.item.status, 'completed');
  assert.match(ask.payload.item.visibleOutput, /Change hello\.txt/);
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.role, call.stage]), [
    ['lead', 'lead-plan'],
    ['builder', 'builder'],
    ['lead', 'consult'],
    ['builder', 'builder'],
  ]);
});

test('the consult budget stops a second ask_lead without another Lead call', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_ask1', 'ask_lead', { question: 'First question.' }),
    () => textReply('First answer.'),
    () => toolReply('tu_ask2', 'ask_lead', { question: 'Second question.' }),
    () => textReply('Finished without a second answer.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'cost', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.consultCount, 1, 'the cost goal allows one consult');
  assert.ok(route.reasonCodes.includes('consult:budget-exhausted'), 'the refusal is recorded');
  assert.equal(calls.length, 5, 'the refused ask_lead made no provider call');
  const asks = events.filter(({ event, payload }) => event === 'item' && payload.item?.tool === 'ask_lead');
  assert.equal(asks.at(-1).payload.item.status, 'failed');
  assert.match(asks.at(-1).payload.item.failureReason, /No Lead consults remain/);
  assert.match(JSON.stringify(calls[4].body.messages), /No Lead consults remain/, 'the Builder is told the budget is spent');
});

test('a repeated failing check triggers one automatic Lead consult', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => toolReply('tu_fail1', 'bash', { command: 'false' }),
    () => toolReply('tu_fail2', 'bash', { command: 'false' }),
    () => textReply('Stop re-running the check and inspect the second line.'),
    () => textReply('Inspected and finished.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.consultCount, 1, 'the stuck check spent one consult');
  assert.ok(route.reasonCodes.includes('stuck:check-failed-twice'), 'the stuck signal is recorded');
  assert.ok(route.reasonCodes.includes('consult:auto:check-failed-twice'), 'the automatic consult is recorded');
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder', 'consult']);
  assert.equal(calls.length, 6);
  assert.match(JSON.stringify(calls[4].body.messages), /failed 2 times after edits/, 'the Lead sees why it was consulted');
  assert.match(JSON.stringify(calls[5].body.messages), /Lead guidance \(automatic consult · check-failed-twice\)/, 'the Builder sees the guidance');
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && payload.message?.includes('looks stuck')), 'the consult is announced');
  const consultItem = events.find(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorConsult')?.payload.item;
  assert.ok(consultItem, 'the automatic consult is in the trajectory');
  assert.match(consultItem.text, /Automatic consult · check-failed-twice/);
  assert.match(consultItem.text, /Stop re-running the check/);
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'ONE\ntwo\nthree\n');
});

test('a stuck check can consult again after guidance and a new attempt', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit1', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => toolReply('tu_fail1', 'bash', { command: 'false' }),
    () => toolReply('tu_fail2', 'bash', { command: 'false' }),
    () => textReply('Inspect the second line before trying again.'),
    () => toolReply('tu_edit2', 'edit_file', { path: 'hello.txt', old_string: 'three', new_string: 'THREE' }),
    () => toolReply('tu_fail3', 'bash', { command: 'false' }),
    () => textReply('Stop changing the file; report the blocked check.'),
    () => textReply('Reported the blocked check.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 9);
  assert.equal(route.consultCount, 2, 'each stuck signal spent one consult');
  assert.equal(route.stages.filter((stage) => stage.stage === 'consult').length, 2, 'the re-armed signal consulted again');
  assert.ok(route.reasonCodes.includes('consult:auto:check-failed-twice'));
  assert.match(JSON.stringify(calls[4].body.messages), /failed 2 times after edits/, 'the first consult sees the first streak');
  assert.match(JSON.stringify(calls[7].body.messages), /failed 3 times after edits/, 'the second consult sees the repeated failure');
  const consults = events.filter(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorConsult');
  assert.equal(consults.length, 2, 'both consults are in the trajectory');
  assert.match(JSON.stringify(calls[8].body.messages), /Stop changing the file/, 'the Builder sees the second guidance');
});

test('a host tuning override raises the consult budget', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_ask1', 'ask_lead', { question: 'First question.' }),
    () => textReply('First answer.'),
    () => toolReply('tu_ask2', 'ask_lead', { question: 'Second question.' }),
    () => textReply('Second answer.'),
    () => textReply('Finished both consults.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { consultBudgets: { cost: 2 } } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'cost', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.consultBudget, 2);
  assert.equal(route.consultCount, 2);
  assert.equal(calls.length, 6);
  const asks = events.filter(({ event, payload }) => event === 'item' && payload.item?.tool === 'ask_lead' && payload.item.status === 'completed');
  assert.equal(asks.length, 2, 'both consults are answered');
});

test('tuning can enable Balanced review for all complex work', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built.'),
    () => textReply(JSON.stringify(reviewPass)),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { reviewAllComplex: true } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 3);
  assert.equal(route.reviewCount, 1);
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder', 'review']);
  assert.ok(route.reasonCodes.includes('review:pass'));
});

test('tuning raises the stuck-check threshold', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => toolReply('tu_fail1', 'bash', { command: 'false' }),
    () => toolReply('tu_fail2', 'bash', { command: 'false' }),
    () => toolReply('tu_fail3', 'bash', { command: 'false' }),
    () => textReply('Stop and inspect the test.'),
    () => textReply('Inspected and finished.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { stuck: { checkFailures: 3 } } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 7);
  assert.equal(route.consultCount, 1);
  assert.ok(route.reasonCodes.includes('stuck:check-failed-twice'));
});

test('an enabled scout gathers a context pack before the Lead plans', async () => {
  const root = await workspace();
  const pack = { kind: 'context-pack', version: 1, excerpts: [{ path: 'hello.txt', startLine: 1, endLine: 2, text: 'one\ntwo' }], notes: ['hello has three lines'] };
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('probe-read', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
    () => toolReply('scout-read', 'read_file', { path: 'hello.txt' }),
    () => textReply(JSON.stringify(pack)),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { scout: { enabled: true } } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 6);
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['scout', 'lead-plan', 'builder']);
  assert.ok(route.reasonCodes.includes('scout:used'));
  const packItem = events.find(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorContextPack')?.payload.item;
  assert.ok(packItem, 'the context pack is a durable trajectory item');
  assert.match(packItem.text, /hello\.txt/);
  assert.equal(route.references.contextPack, packItem.itemId);
  assert.match(JSON.stringify(calls[2].body.tools.map((tool) => tool.name).sort()), /grep/);
  assert.match(JSON.stringify(calls[4].body.messages), /Scout context pack/);
  assert.match(JSON.stringify(calls[4].body.messages), /hello\.txt/);
  assert.equal(events.some(({ event, payload }) => event === 'item' && payload.item.kind === 'agentMessage' && payload.item.text?.includes('context-pack')), false, 'the scout JSON is not a thread answer');
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.role, call.stage]), [['small', 'scout'], ['small', 'scout'], ['lead', 'lead-plan'], ['builder', 'builder']]);
});

test('an invalid scout pack falls back to planning without it', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('probe-read', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
    () => textReply('not json'),
    () => textReply('still not json'),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built without a pack.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { scout: { enabled: true } } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 6);
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['scout', 'scout', 'lead-plan', 'builder']);
  assert.ok(route.reasonCodes.includes('scout:invalid'));
  assert.equal(route.references.contextPack, undefined);
  assert.equal(events.some(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorContextPack'), false);
  assert.doesNotMatch(JSON.stringify(calls[4].body.messages), /Scout context pack/);
  assert.match(JSON.stringify(calls[4].body.messages), /make the change/);
});

test('a scout without read-tool support is skipped and the Lead still plans', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply('probe-ok'),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built without a scout.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { scout: { enabled: true } } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 3);
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder']);
  assert.ok(route.reasonCodes.includes('scout:unavailable'));
  assert.equal(events.some(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorContextPack'), false);
});

test('enabled Lead reads run through the read-only stage before planning', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('probe-read', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
    () => toolReply('lead-read', 'read_file', { path: 'hello.txt' }),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built after Lead reads.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { leadReads: { balanced: { calls: 4, chars: 20_000 } } } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 5);
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder']);
  assert.ok(events.some(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorPlan'));
  assert.deepEqual(calls[2].body.tools.map((tool) => tool.name).sort(), ['codebase_search', 'grep', 'list_files', 'read_file']);
  assert.equal(events.some(({ event, payload }) => event === 'item' && payload.item.kind === 'agentMessage' && payload.item.text?.includes('orchestrator-plan')), false, 'the plan JSON is not a thread answer');
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.role, call.stage]), [['lead', 'lead-plan'], ['lead', 'lead-plan'], ['builder', 'builder']]);
});

test('a Lead without read-tool support falls back to a tool-less plan', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply('probe-ok'),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built without Lead reads.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { leadReads: { balanced: { calls: 4, chars: 20_000 } } } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 3);
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder']);
  assert.ok(route.reasonCodes.includes('lead-read:unavailable'));
  assert.equal(calls[1].body.tools, undefined, 'the fallback plan is tool-less');
  assert.ok(events.some(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorPlan'));
});

test('a rejected Lead-read plan gets one read-stage retry', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('probe-read', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
    () => toolReply('lead-read', 'read_file', { path: 'hello.txt' }),
    () => textReply('not json'),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Built after the retry.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { tuning: { leadReads: { balanced: { calls: 4, chars: 20_000 } } } });
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(calls.length, 6);
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'lead-plan', 'builder']);
  assert.ok(route.reasonCodes.includes('plan:retry'), 'the read-stage rejection is measured');
  assert.match(JSON.stringify(calls[4].body.messages), /rejected for these reasons/, 'the retry carries the validation errors');
  assert.ok(events.some(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorPlan'));
});

test('a question routed to the Lead-guided shape skips planning', async () => {
  const root = await workspace();
  const complexQuestion = { ...trivialAssessment, difficulty: 'complex', designChoices: true };
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(complexQuestion)),
    () => textReply('Because the shared fixture is not reset.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'Why does the test fail in parallel?' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.shape, 'lead-guided');
  assert.equal(route.executedShape, 'lead-only');
  assert.ok(route.reasonCodes.includes('execution:lead-question'));
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['router', 'lead']);
  assert.match(JSON.stringify(calls[1].body.system), /ORCHESTRATOR LEAD MODE/);
  assert.equal(calls[1].body.tools.length > 0, true, 'the Lead answers with tools');
});

test('a Builder provider error hands the turn to the Lead and records the takeover', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => new Response('bad request', { status: 400 }),
    () => textReply('The Lead finished it.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.executedShape, 'lead-guided');
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder', 'takeover']);
  assert.equal(route.takeovers.length, 1);
  assert.match(route.takeovers[0], /^builder:/);
  assert.ok(route.reasonCodes.includes('execution:takeover'));
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.role, call.stage]), [
    ['lead', 'lead-plan'],
    ['lead', 'takeover'],
  ], 'the failed Builder call produced no completed call report');
});

test('a Builder that spends the step budget stops the turn with its work and no review', async () => {
  const root = await workspace();
  await writeFile(join(root, 'hello.txt'), 'hi\n');
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('r1', 'read_file', { path: 'hello.txt' }),
    () => toolReply('r2', 'read_file', { path: 'hello.txt' }),
    () => textReply('never reached'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  instance.setLimits({ maxSteps: 1 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'output', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  const doneAt = events.indexOf(await until(events, ({ event }) => event === 'turnCompleted'));
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.executedShape, 'lead-guided');
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan', 'builder'], 'no review or repair once the budget is spent');
  const notices = events.slice(0, doneAt).filter(({ event }) => event === 'agentNotice').map(({ payload }) => payload.message);
  assert.ok(notices.some((message) => /Builder hit the turn's step limit before finishing/.test(message)), notices.join(' | '));
  assert.ok(calls.length < 4, 'the Builder stopped at the limit');
});

test('the started and safe-replay markers cover Lead and Builder histories too', async () => {
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  await store.create({ sessionId: 'h-role-history', workspaceRoot: '/tmp/ws', title: null, createdAt: now, updatedAt: now });
  await store.append('h-role-history', [
    { type: 'leadMessage', message: { role: 'assistant', text: '', toolCalls: [{ id: 'lc1', name: 'read_file', input: { path: 'a' } }] } },
    { type: 'builderStart', planId: 'p1', plan: {} },
    { type: 'builderMessage', planId: 'p1', message: { role: 'assistant', text: '', toolCalls: [{ id: 'bc1', name: 'bash', input: { command: 'rm x' } }] } },
    { type: 'toolStarted', id: 'lc1', replay: 'safe' },
    { type: 'toolStarted', id: 'bc1' },
  ]);
  const { leadMessages, builder } = await store.read('h-role-history');
  assert.equal(leadMessages[0].toolCalls[0].started, true);
  assert.equal(leadMessages[0].toolCalls[0].replaySafe, true);
  assert.equal(builder.messages[0].toolCalls[0].started, true);
  assert.equal(builder.messages[0].toolCalls[0].replaySafe, undefined);
  assert.match(repairHistory(builder.messages)[1].results[0].output, /outcome is unknown/, 'a started Builder shell call is not told it never ran');
});

test('a staged Plan-mode turn presents the Lead plan and builds only after approval', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('Changed hello.txt.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'plan', approvalMode: 'allowAll', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await settled(events, 1);
  assert.equal(calls.length, 1, 'only the Lead plan call ran');
  assert.equal(calls[0].body.tools, undefined, 'the plan call is tool-less');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.equal(route.executedShape, 'lead-guided');
  assert.deepEqual(route.stages.map((stage) => stage.stage), ['lead-plan']);
  assert.ok(route.reasonCodes.includes('execution:plan-review'));
  const request = events.find(({ event, payload }) => event === 'userInputs' && payload.requests.length).payload.requests[0];
  assert.equal(request.intent.kind, 'planReview');
  assert.match(request.intent.plan, /Make the requested change/);
  assert.deepEqual(request.questions[0].options.map((option) => option.label), ['Approve', 'Keep planning']);
  const planItem = events.find(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorPlan').payload.item;
  assert.equal(route.references.plan, planItem.itemId, 'the reviewed plan is the recorded plan');
  await instance.respondUserInput({ sessionId, userInputId: request.userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Approve' }] } });
  await settled(events, 2);
  assert.equal(calls.length, 3);
  assert.ok(calls[1].body.tools.some((tool) => tool.name === 'edit_file'), 'the next turn is the Builder');
  assert.match(JSON.stringify(calls[1].body.system), /ORCHESTRATOR BUILDER MODE/);
  assert.match(JSON.stringify(calls[1].body.system), /Make the requested change/);
  assert.match(JSON.stringify(calls[1].body.messages), /Execute the Lead's plan/);
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages), /exit_plan_mode/, 'the Builder session is fresh and does not inherit the Lead review call');
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'ONE\ntwo\nthree\n');
  const built = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.deepEqual(built.stages.map((stage) => stage.stage), ['builder'], 'the approved plan is not planned again');
  assert.ok(built.reasonCodes.includes('execution:approved-plan'));
  assert.equal(built.references.plan, planItem.itemId, 'the build turn points at the reviewed plan');
});

test('staged plan feedback revises the plan in Plan mode without a build', async () => {
  const root = await workspace();
  const revised = { ...stagedPlan, goal: 'Make the requested change with tests.', steps: [{ intent: 'Add the test.', files: ['hello.txt'] }] };
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply(JSON.stringify(revised)),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'plan', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await settled(events, 1);
  const pending = () => events.filter(({ event, payload }) => event === 'userInputs' && payload.requests.length).at(-1).payload.requests[0];
  await instance.respondUserInput({ sessionId, userInputId: pending().userInputId, response: { action: 'clarify', text: 'Add tests first.' } });
  await settled(events, 2);
  assert.equal(calls.length, 2, 'the feedback triggers a new plan, not a build');
  assert.equal(calls[1].body.tools, undefined, 'still only the Lead plan call');
  assert.match(JSON.stringify(calls[1].body.messages), /Add tests first/, 'the feedback is in the Lead brief');
  assert.match(pending().intent.plan, /with tests/);
  assert.equal(events.some(({ event, payload }) => event === 'modelCall' && payload.call.role === 'builder'), false, 'no Builder call ran');
});

test('a pending staged plan survives a restart and still builds after approval', async () => {
  const root = await workspace();
  const storeRoot = await seededStore();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('Changed after restart.'),
  ]);
  const first = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(first.instance);
  const { sessionId } = await first.instance.startSession({ workspaceRoot: root, mode: 'plan', approvalMode: 'allowAll', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await first.instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await settled(first.events, 1);
  await first.instance.closeSession({ sessionId });

  const second = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(second.instance);
  const resumed = await second.instance.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  const request = resumed.userInputs[0];
  assert.equal(request.intent.kind, 'planReview', 'the plan review survives the restart');
  await second.instance.respondUserInput({ sessionId, userInputId: request.userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Approve' }] } });
  await settled(second.events, 1);
  assert.equal(calls.length, 3, 'the restarted approval builds without a second plan call');
  assert.ok(calls[1].body.tools.some((tool) => tool.name === 'edit_file'));
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'ONE\ntwo\nthree\n');
  const built = second.events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.ok(built.reasonCodes.includes('execution:approved-plan'));
});

test('a restart keeps the Lead session and neutral thread but starts a fresh Builder', async () => {
  const root = await workspace();
  const storeRoot = await seededStore();
  const extendedPlan = { ...stagedPlan, goal: 'Extend the change to the second file.' };
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('First change done.'),
    () => textReply(JSON.stringify(extendedPlan)),
    () => textReply('Second change done.'),
  ]);
  const first = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(first.instance);
  const { sessionId } = await first.instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await first.instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await settled(first.events, 1);
  await first.instance.closeSession({ sessionId });

  const second = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(second.instance);
  await second.instance.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  await second.instance.sendTurn({ sessionId, text: 'extend the change', forcedShape: 'lead-guided' });
  await settled(second.events, 1);
  assert.equal(calls.length, 5);
  const leadMessages = JSON.stringify(calls[3].body.messages);
  assert.match(leadMessages, /Make the requested change/, 'the Lead session remembers its first plan');
  assert.match(leadMessages, /First change done/, 'the Lead brief carries the neutral answer');
  const builderMessages = JSON.stringify(calls[4].body.messages);
  assert.match(builderMessages, /Execute the Lead's plan/);
  assert.match(builderMessages, /First change done/, 'the fresh Builder gets the neutral transcript');
  assert.equal(builderMessages.includes('tu_edit'), false, 'the fresh Builder does not inherit the first build tool history');
  assert.match(JSON.stringify(calls[4].body.system), /Extend the change/);
});

test('a Builder question resumes its own session without another Lead plan', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => toolReply('tu_ask', 'ask_user', { questions: [{ question: 'Proceed?', header: 'Scope', options: [{ label: 'Yes' }, { label: 'No' }] }] }),
    () => textReply('Finished after the answer.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await settled(events, 1);
  const request = (await until(events, ({ event, payload }) => event === 'userInputs' && payload.requests?.length)).payload.requests[0];
  assert.equal(request.toolName, 'ask_user');
  await instance.respondUserInput({ sessionId, userInputId: request.userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Yes' }] } });
  await settled(events, 2);
  assert.equal(calls.length, 4, 'the answer resumes the Builder; no second Lead plan call');
  assert.match(JSON.stringify(calls[3].body.messages), /tu_edit/, 'the Builder resumes with its own edit history');
  const built = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.deepEqual(built.stages.map((stage) => stage.stage), ['builder']);
  assert.ok(built.reasonCodes.includes('execution:resumed-builder'));
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'ONE\ntwo\nthree\n');
});

test('a pending Builder question and session survive a restart', async () => {
  const root = await workspace();
  const storeRoot = await seededStore();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => toolReply('tu_ask', 'ask_user', { questions: [{ question: 'Proceed?', header: 'Scope', options: [{ label: 'Yes' }, { label: 'No' }] }] }),
    () => textReply('Finished after the restart.'),
  ]);
  const first = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(first.instance);
  const { sessionId } = await first.instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await first.instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await settled(first.events, 1);
  await until(first.events, ({ event, payload }) => event === 'userInputs' && payload.requests?.length);
  await first.instance.closeSession({ sessionId });

  const second = host(fetchImpl, new SessionStore(storeRoot));
  seedProbes(second.instance);
  const resumed = await second.instance.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  const request = resumed.userInputs[0];
  assert.equal(request.toolName, 'ask_user', 'the Builder question survives the restart');
  await second.instance.respondUserInput({ sessionId, userInputId: request.userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Yes' }] } });
  await settled(second.events, 1);
  assert.equal(calls.length, 4);
  assert.match(JSON.stringify(calls[3].body.messages), /tu_edit/, 'the restored Builder keeps its own history');
  const built = second.events.filter(({ event }) => event === 'route').at(-1).payload.route;
  assert.deepEqual(built.stages.map((stage) => stage.stage), ['builder']);
  assert.ok(built.reasonCodes.includes('execution:resumed-builder'));
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'ONE\ntwo\nthree\n');
});

test('changing the Lead model resets its session but keeps the neutral thread', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('First change done.'),
    () => textReply(JSON.stringify(stagedPlan)),
    () => textReply('Second change done.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  seedProbes(instance);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, orchestrator: { goal: 'balanced', models: orchestratorRoles } });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await settled(events, 1);
  assert.equal(calls.length, 2);
  await instance.setOrchestrator({
    sessionId,
    orchestrator: {
      goal: 'balanced',
      models: { ...orchestratorRoles, lead: { modelId: 'anthropic/claude-haiku-9', providerId: 'anthropic' } },
    },
  });
  instance.checks.probes = { version: 1, results: [passedProbe('lead', 'anthropic/claude-haiku-9'), passedProbe('builder', 'anthropic/claude-haiku-9', ['tools'])] };
  await instance.sendTurn({ sessionId, text: 'start the next task', forcedShape: 'lead-guided' });
  await settled(events, 2);
  assert.equal(calls.length, 4);
  const messages = JSON.stringify(calls[2].body.messages);
  assert.doesNotMatch(messages, /Make the requested change/, 'the reset Lead does not see its old plan');
  assert.match(messages, /First change done|make the change/, 'the neutral thread still gives it the prior answer');
});

test('orchestrator builder probes run a real tool loop in a scratch directory and cache the result', async () => {
  const store = new SessionStore(await seededStore());
  const probeTurn = () => [
    () => toolReply('probe-write', 'write_file', { path: './orchestrator-probe.txt', content: 'orchestrator-probe-ok' }),
    () => toolReply('probe-read', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
  ];
  const { calls, fetchImpl } = anthropicStub([...probeTurn(), ...probeTurn()]);
  const { instance, events } = host(fetchImpl, store);
  const target = { role: 'builder', providerId: 'anthropic', modelId: 'anthropic/claude-sonnet-9' };

  const passed = await instance.orchestratorProbe(target);
  assert.equal(passed.status, 'passed', passed.detail);
  assert.deepEqual(passed.capabilities, ['tools']);
  assert.match(passed.detail, /Builder tool use and edit verified/);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].body.tools.map((tool) => tool.name).sort(), ['read_file', 'write_file'], 'the builder probe offers only the two edit tools');
  assert.match(JSON.stringify(calls[1].body.messages), /orchestrator-probe-ok/, 'the write result is sent back before the read');
  assert.match(JSON.stringify(calls[2].body.messages), /orchestrator-probe-ok/, 'the read result is sent back before the final reply');
  assert.equal(events.length, 0, 'a probe emits nothing a thread would show');
  assert.deepEqual(await store.list(), [], 'and opens no session');

  const cached = await instance.orchestratorProbe(target);
  assert.equal(cached.checkedAt, passed.checkedAt);
  assert.equal(calls.length, 3, 'the second read comes from the cache');

  const refreshed = await instance.orchestratorProbe({ ...target, refresh: true });
  assert.equal(refreshed.status, 'passed');
  assert.ok(refreshed.checkedAt >= passed.checkedAt);
  assert.equal(calls.length, 6, 'a refresh runs the check again');
});

test('the read probe verifies actual read-tool use and caches the result', async () => {
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('read-probe', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
  ]);
  const { instance } = host(fetchImpl, new SessionStore(await seededStore()));
  const first = await instance.orchestratorReadProbe({ modelId: 'anthropic/claude-sonnet-9' });
  assert.equal(first.ok, true);
  assert.match(first.detail, /Read tool use verified/);
  const second = await instance.orchestratorReadProbe({ modelId: 'anthropic/claude-sonnet-9' });
  assert.equal(second.ok, true);
  assert.equal(calls.length, 2, 'the read check is cached per model');
});

test('D5.1: read-probe and learned-window caches stay bounded', async () => {
  const { instance } = host(anthropicStub([]).fetchImpl, new SessionStore(await seededStore()));
  // Distinct model ids evict oldest-first; the newest entries survive.
  for (let index = 0; index < 300; index += 1) instance.models.rememberWindow(`custom/model-${index}`, 4096 + index);
  assert.ok(instance.models.learnedWindows.size <= 256, `learned windows bounded: ${instance.models.learnedWindows.size} <= 256`);
  assert.equal(instance.models.learnedWindows.get('custom/model-299'), 4395);
  assert.equal(instance.models.learnedWindows.has('custom/model-0'), false);
  for (let index = 0; index < 300; index += 1) {
    instance.checks.rememberReadProbe(`anthropic/model-${index}`, Promise.resolve({ ok: true, detail: 'ok' }));
  }
  assert.ok(instance.checks.readProbes.size <= 256, `read probes bounded: ${instance.checks.readProbes.size} <= 256`);
  assert.ok(instance.checks.readProbes.has('anthropic/model-299'));
  assert.ok(!instance.checks.readProbes.has('anthropic/model-0'));
  await instance.stop();
});

test('a read probe refits the growing tool history before every model call', async (t) => {
  const { calls, fetchImpl } = anthropicStub([() => {
    const frames = toolReply('read-probe', 'read_file', { path: 'orchestrator-probe.txt' });
    frames.splice(frames.length - 1, 0,
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '漢'.repeat(6_000) } },
    );
    return frames;
  }]);
  const { instance } = host(fetchImpl, new SessionStore(await seededStore()));
  t.after(() => instance.stop());
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 6_000, maxOutputTokens: 1_000 });
  const result = await instance.orchestratorReadProbe({ modelId: 'anthropic/claude-sonnet-9' });
  assert.equal(result.ok, false);
  assert.match(result.detail, /context window cannot fit/i);
  assert.equal(calls.length, 1, 'the overfull second request never reaches the provider');
  assert.equal(calls[0].body.max_tokens, 1_000);
});

test('the read probe rejects a text-only model and a non-read tool call', async () => {
  const textOnly = host(anthropicStub([() => textReply('probe-ok')]).fetchImpl, new SessionStore(await seededStore()));
  const noTool = await textOnly.instance.orchestratorReadProbe({ modelId: 'anthropic/claude-sonnet-9' });
  assert.equal(noTool.ok, false);
  assert.match(noTool.detail, /must read the probe file/);

  const wrongPath = host(anthropicStub([
    () => toolReply('wrong-path', 'read_file', { path: 'wrong.txt' }),
    () => textReply('probe-ok'),
  ]).fetchImpl, new SessionStore(await seededStore()));
  const failedPath = await wrongPath.instance.orchestratorReadProbe({ modelId: 'anthropic/claude-sonnet-9' });
  assert.equal(failedPath.ok, false, 'a failed read does not prove the model can read');

  const { fetchImpl } = anthropicStub([
    () => toolReply('bad-read', 'bash', { command: 'echo nope' }),
    () => textReply('probe-ok'),
  ]);
  const nonRead = host(fetchImpl, new SessionStore(await seededStore()));
  const refused = await nonRead.instance.orchestratorReadProbe({ modelId: 'anthropic/claude-sonnet-9' });
  assert.equal(refused.ok, false);
});

test('the read-only stage offers only read tools and keeps its text out of the transcript', async () => {
  const { result, record, calls, events } = await readStageRun([
    () => toolReply('read-1', 'read_file', { path: 'hello.txt' }),
    () => textReply('PLAN'),
  ]);
  assert.equal(result.text, 'PLAN');
  assert.deepEqual(result.toolsUsed, ['read_file']);
  assert.equal(record.stages[0]?.stage, 'lead-plan');
  assert.deepEqual(calls[0].body.tools.map((tool) => tool.name).sort(), ['codebase_search', 'grep', 'list_files', 'read_file']);
  assert.equal(events.some(({ event, payload }) => event === 'item' && payload.item.kind === 'agentMessage'), false, 'the read stage text is not a thread answer');
  assert.ok(events.some(({ event, payload }) => event === 'item' && payload.item.tool === 'read_file'));
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.map((call) => [call.role, call.stage]), [['lead', 'lead-plan'], ['lead', 'lead-plan']]);
});

test('the read-only stage refuses a non-read tool instead of running it', async () => {
  const { root, result, events } = await readStageRun([
    () => toolReply('bad-read', 'bash', { command: 'touch escaped.txt' }),
    () => textReply('PLAN'),
  ]);
  assert.equal(result.text, 'PLAN');
  assert.deepEqual(result.toolsUsed, []);
  const failed = events.find(({ event, payload }) => event === 'item' && payload.item.tool === 'bash');
  assert.equal(failed.payload.item.status, 'failed');
  assert.match(failed.payload.item.failureReason, /not available in this stage/);
  await assert.rejects(() => stat(join(root, 'escaped.txt')), 'the shell never ran');
});

test('the read-only stage closes the tools and asks for a final answer at its character budget', async () => {
  const { calls, result } = await readStageRun([
    () => toolReply('read-1', 'read_file', { path: 'hello.txt' }),
    () => textReply('PLAN'),
  ], { maxChars: 50 });
  assert.equal(result.text, 'PLAN');
  assert.deepEqual(result.toolsUsed, ['read_file']);
  assert.match(JSON.stringify(calls[1].body.messages), /read budget is exhausted/i);
  assert.equal(calls[1].body.tools, undefined, 'the final call offers no tools');
});

test('router and lead probes check their formats with no tools at all', async () => {
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => textReply(probeAssessment()),
    () => textReply(probePlan()),
  ]);
  const { instance, events } = host(fetchImpl, store);

  const router = await instance.orchestratorProbe({ role: 'router', providerId: 'anthropic', modelId: 'anthropic/claude-haiku-9' });
  assert.equal(router.status, 'passed');
  assert.match(router.detail, /Strict router JSON verified/);
  assert.deepEqual(router.capabilities, []);

  const lead = await instance.orchestratorProbe({ role: 'lead', providerId: 'anthropic', modelId: 'anthropic/claude-haiku-9' });
  assert.equal(lead.status, 'passed');
  assert.match(lead.detail, /Plan format verified/);

  assert.equal(calls.length, 2, 'each role has its own cache entry');
  for (const call of calls) assert.deepEqual(call.body.tools ?? [], [], 'format probes offer no tools');
  assert.equal(events.length, 0);
});

test('a failed probe cannot take a role, stays in its scratch directory, and reports config errors', async () => {
  const store = new SessionStore(await seededStore());
  const outside = join(temporary, 'escaped-by-probe.txt');
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('probe-write', 'write_file', { path: outside, content: 'orchestrator-probe-ok' }),
    () => toolReply('probe-read', 'read_file', { path: 'orchestrator-probe.txt' }),
    () => textReply('probe-ok'),
  ]);
  const { instance } = host(fetchImpl, store);
  const target = { role: 'small', providerId: 'anthropic', modelId: 'anthropic/claude-sonnet-9' };

  const failed = await instance.orchestratorProbe(target);
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.capabilities, []);
  assert.match(failed.detail, /write_file must target orchestrator-probe\.txt/);
  assert.match(JSON.stringify(calls[2].body.messages), /outside the workspace/, 'the write itself was refused');
  await assert.rejects(() => stat(outside), 'nothing was written outside the scratch directory');

  const cached = await instance.orchestratorProbe(target);
  assert.equal(cached.checkedAt, failed.checkedAt);
  assert.equal(calls.length, 3, 'a failure is cached until a refresh');

  await assert.rejects(() => instance.orchestratorProbe({ role: 'builder', providerId: 'openai', modelId: 'openai/gpt-5' }), (error) => error.code === 'MISSING_CREDENTIAL' && /OpenAI has no key/.test(error.message));
  await assert.rejects(() => instance.orchestratorProbe({ role: 'judge', providerId: 'anthropic', modelId: 'anthropic/claude-sonnet-9' }), /Unknown orchestrator role/);
});

test('D1.5: a resumed Builder replays earlier file and check observations into the build report', async () => {
  const root = await workspace();
  await writeFile(join(root, 'first.txt'), 'before\n');
  await writeFile(join(root, 'second.txt'), 'two\n');
  const storePath = await seededStore();
  const { calls, fetchImpl } = anthropicStub([
    // Turn 1: Lead plans, Builder edits first.txt, then asks a question.
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('e1', 'edit_file', { path: 'first.txt', old_string: 'before', new_string: 'after' }),
    () => toolReply('q1', 'ask_user', {
      questions: [{ question: 'Update second.txt too?', header: 'Confirm', options: [{ label: 'Yes' }, { label: 'No' }] }],
    }),
    // Turn 2 (after session close + resume from disk): Builder edits second.txt, finishes, Lead reviews.
    () => toolReply('e2', 'edit_file', { path: 'second.txt', old_string: 'two', new_string: 'TWO' }),
    () => textReply('Updated both files.'),
    () => textReply(JSON.stringify(reviewPass)),
  ]);

  const firstHost = host(fetchImpl, new SessionStore(storePath));
  seedProbes(firstHost.instance);
  let sessionId;
  try {
    ({ sessionId } = await firstHost.instance.startSession({
      workspaceRoot: root,
      approvalMode: 'allowAll',
      orchestrator: { goal: 'output', models: orchestratorRoles },
    }));
    await firstHost.instance.sendTurn({ sessionId, text: 'update the files', forcedShape: 'lead-guided' });
    await settled(firstHost.events, 1);
    await until(firstHost.events, ({ event, payload }) => event === 'userInputs' && payload.requests?.length);
    await firstHost.instance.closeSession({ sessionId });
  } finally {
    await firstHost.instance.stop();
  }

  // Reopen the session in a fresh host so observations must come from the persisted log.
  const secondHost = host(fetchImpl, new SessionStore(storePath));
  seedProbes(secondHost.instance);
  try {
    const resumed = await secondHost.instance.resumeSession({ sessionId, workspaceRoot: root, approvalMode: 'allowAll' });
    const request = resumed.userInputs[0];
    await secondHost.instance.respondUserInput({
      sessionId,
      userInputId: request.userInputId,
      response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Yes' }] },
    });
    await settled(secondHost.events, 1);
    const reportItem = secondHost.events
      .filter(({ event, payload }) => event === 'item' && payload.item?.kind === 'orchestratorBuildReport')
      .at(-1)?.payload.item;
    assert.ok(reportItem, 'build report handoff was emitted');
    assert.match(reportItem.text, /2 files changed, \+2\/-2/, 'earlier and resumed file edits are combined');
    const reviewRequest = JSON.stringify(calls[5].body.messages);
    assert.match(reviewRequest, /--- a\/first\.txt/, 'Lead review receives the earlier patch');
    assert.match(reviewRequest, /--- a\/second\.txt/, 'Lead review receives the resumed patch');
  } finally {
    await secondHost.instance.stop();
  }
});

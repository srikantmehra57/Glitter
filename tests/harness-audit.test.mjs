// Harness tests: the Blind reviewer's audit (Differentiation 4.1) in a staged Lead-guided turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  temporary,
  SessionStore,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  passedProbe,
  orchestratorRoles,
  stagedPlan,
  until,
} from './helpers/harness.mjs';

// The auditor is a gateway on the Anthropic wire serving a model named gpt-5,
// so its family reads as OpenAI while the one stub serves every call.
const GATEWAY = 'https://gw.example/v1';
const auditor = { modelId: 'custom-1/gpt-5', providerId: 'custom-1' };
const roles = { ...orchestratorRoles, auditor };
const CRITERION = stagedPlan.acceptanceCriteria[0];

async function auditStore() {
  const root = await mkdtemp(join(temporary, 'store-'));
  await writeFile(join(root, 'models.json'), JSON.stringify([
    { providerId: 'anthropic', model: 'claude-sonnet-9', source: 'user', addedAt: '2026-01-01T00:00:00.000Z' },
    { providerId: 'custom-1', model: 'gpt-5', source: 'user', addedAt: '2026-01-01T00:00:00.000Z' },
  ]));
  return root;
}

async function auditedHost(script, { probed = true } = {}) {
  const stub = anthropicStub(script);
  const { instance, events } = host(stub.fetchImpl, new SessionStore(await auditStore()));
  instance.setCredentials({ anthropic: { key: 'sk-ant-test-key' }, 'custom-1': { key: 'sk-gw-test', name: 'Gateway', baseUrl: GATEWAY, wire: 'anthropic' } });
  instance.checks.probes = {
    version: 1,
    results: [
      passedProbe('lead', 'anthropic/claude-sonnet-9'),
      passedProbe('builder', 'anthropic/claude-haiku-9', ['tools']),
      ...(probed ? [{ ...passedProbe('auditor', auditor.modelId), providerId: 'custom-1' }] : []),
    ],
  };
  const root = await workspace();
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'output', models: roles } });
  return { ...stub, instance, events, sessionId, root };
}

const audit = (outcome, criteria, fixes = []) => JSON.stringify({ kind: 'audit-notes', version: 1, outcome, criteria, fixes });
const auditCalls = (calls) => calls.filter((call) => call.url.startsWith(GATEWAY));
const finalRoute = (events) => events.filter(({ event }) => event === 'route').at(-1).payload.route;
const handoffs = (events) => events.filter(({ event, payload }) => event === 'item' && payload.item?.kind?.startsWith('orchestrator')).map(({ payload }) => payload.item);
const notices = (events) => events.filter(({ event }) => event === 'agentNotice').map(({ payload }) => payload.message);

test('the Blind reviewer audits the build on recorded evidence only, and its fixes drive the repair', async () => {
  const { calls, events, instance, sessionId } = await auditedHost([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_ask', 'ask_lead', { question: 'CONSULT-QUESTION: which file?', excerpt: 'hello.txt has three lines.' }),
    () => textReply('CONSULT-ANSWER: change hello.txt.'),
    () => toolReply('tu_cat', 'bash', { command: 'cat hello.txt' }),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('BUILDER-CLAIM: everything is done and every test passes.'),
    () => textReply(audit('changes-required', [{ index: 0, verdict: 'unmet', evidence: 'hello.txt still has a lowercase two.' }], ['Also change two in hello.txt.'])),
    () => textReply('REPAIR-CLAIM: fixed two as well.'),
    () => textReply(audit('pass', [{ index: 0, verdict: 'met', evidence: 'hello.txt shows ONE.' }])),
  ]);
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');

  const route = finalRoute(events);
  assert.ok(route.reasonCodes.includes('review:blind'));
  assert.ok(route.reasonCodes.includes('audit:changes-required'));
  assert.ok(route.reasonCodes.includes('audit:pass'));
  assert.equal(route.stages.filter((stage) => stage.stage === 'review').length, 0, 'the Lead does not review its own plan');
  assert.deepEqual(route.stages.filter((stage) => stage.stage === 'audit').map((stage) => stage.modelId), [auditor.modelId, auditor.modelId]);
  assert.equal(route.reviewCount, 2);
  assert.deepEqual(route.roles.auditor, auditor);
  assert.deepEqual(route.audits.map(({ reference: _reference, ...entry }) => entry), [
    { ...auditor, round: 1, family: 'openai', builderFamily: 'anthropic', outcome: 'changes-required', met: 0, unmet: 1, unverified: 0 },
    { ...auditor, round: 2, family: 'openai', builderFamily: 'anthropic', outcome: 'pass', met: 1, unmet: 0, unverified: 0 },
  ]);

  const [first, second] = auditCalls(calls);
  assert.ok(first && second, 'two audits went to the Blind reviewer');
  assert.equal(auditCalls(calls).length, 2);
  for (const call of [first, second]) {
    const seen = JSON.stringify(call.body.messages);
    const system = JSON.stringify(call.body.system);
    assert.equal(call.body.tools, undefined, 'the auditor gets no tools');
    assert.equal(call.body.messages.length, 1, 'a fresh call, outside every session');
    assert.match(system, /BLIND REVIEW MODE/);
    assert.doesNotMatch(system, /Date: \d{4}-/, 'no volatile thread state');
    assert.match(seen, /make the change/, 'the user\'s request');
    assert.match(seen, new RegExp(`0\\. ${CRITERION}`), 'the numbered acceptance criteria');
    assert.match(seen, /hello\.txt \(\+1\/-1\)/, 'the files the edit tools changed');
    assert.match(seen, /\+ONE/, 'the diff');
    assert.match(seen, /\$ cat hello\.txt\\nexit 0\\none\\ntwo\\nthree/, 'each command, its exit code and its output tail');
    assert.match(seen, /no page was watched/);
    for (const hidden of ['BUILDER-CLAIM', 'REPAIR-CLAIM', 'CONSULT-QUESTION', 'CONSULT-ANSWER', stagedPlan.steps[0].intent]) {
      assert.equal(seen.includes(hidden) || system.includes(hidden), false, `the auditor never sees ${hidden}`);
    }
  }
  const repair = calls[7];
  assert.match(JSON.stringify(repair.body.system), /Also change two in hello\.txt/, 'the repair receives the audit\'s fixes');

  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.deepEqual(reports.filter((call) => call.stage === 'audit').map((call) => call.role), ['auditor', 'auditor']);
  const reviews = handoffs(events).filter((item) => item.kind === 'orchestratorReview');
  assert.equal(reviews.length, 2);
  assert.match(reviews[0].text, /^Blind review · custom-1\/gpt-5: changes-required/);
  assert.deepEqual(reviews.map((item) => item.reviewer), ['blind', 'blind'], 'the app can tell a blind review from the Lead\'s');
  assert.match(reviews[0].text, new RegExp(`✗ 1\\. ${CRITERION} — unmet: hello\\.txt still has a lowercase two\\.`));
  assert.match(reviews[1].text, /✓ 1\./);
  assert.deepEqual(route.audits.map((entry) => entry.reference), reviews.map((item) => item.itemId));
  assert.equal(route.references.reviewNotes, reviews[1].itemId);
  await instance.stop();
});

test('an audit that fails validation gets one retry, then the build stands with a warning', async () => {
  const uncited = audit('pass', [{ index: 0, verdict: 'met', evidence: 'Looks right to me.' }]);
  const { calls, events, instance, sessionId } = await auditedHost([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('Changed one to ONE.'),
    () => textReply(uncited),
    () => textReply(uncited),
  ]);
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed', 'the build stands');
  const [first, retry] = auditCalls(calls);
  assert.equal(auditCalls(calls).length, 2);
  assert.equal(retry.body.messages.length, 3, 'the retry carries the first reply and the errors');
  assert.match(JSON.stringify(retry.body.messages.at(-1)), /must name a file or command from the evidence/);
  assert.equal(first.body.messages.length, 1);
  const route = finalRoute(events);
  assert.ok(route.reasonCodes.includes('audit:invalid'));
  assert.ok(route.fallbacks.includes('audit:invalid'));
  assert.equal(route.reviewCount, 0);
  assert.deepEqual(route.audits.map((entry) => entry.outcome), ['invalid']);
  assert.equal(route.stages.filter((stage) => stage.stage === 'review').length, 0, 'no fallback to the Lead\'s own review');
  assert.ok(notices(events).some((message) => /Blind reviewer's audit could not be read/.test(message)));
  await instance.stop();
});

test('an unavailable Blind reviewer leaves the build standing with a warning', async () => {
  const { events, instance, sessionId } = await auditedHost([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('Changed one to ONE.'),
    () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'gateway rejected the request' } }, { status: 400 }),
  ]);
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  const route = finalRoute(events);
  assert.ok(route.reasonCodes.includes('audit:unavailable'));
  assert.deepEqual(route.audits.map((entry) => entry.outcome), ['unavailable']);
  assert.ok(notices(events).some((message) => /Blind reviewer could not audit the build: .*gateway rejected/.test(message)));
  await instance.stop();
});

test('a Blind reviewer that fails its check blocks a turn it would audit, before any stage runs', async () => {
  const { calls, events, instance, sessionId } = await auditedHost([
    () => textReply('not the audit JSON'),
  ], { probed: false });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.notEqual(done.payload.outcome.params.terminal, 'completed');
  assert.equal(calls.length, 1, 'only the probe ran');
  assert.match(JSON.stringify(calls[0].body.messages), /audit-notes/, 'the probe asks for audit notes');
  assert.match(JSON.stringify(done.payload), /Blind reviewer \(custom-1\/gpt-5\) has not passed its check/);
  const probe = instance.checks.probes.results.find((result) => result.role === 'auditor');
  assert.equal(probe.status, 'failed');
  await instance.stop();
});

test('a gated turn\'s Done receipt lists the Blind reviewer\'s verdicts as its judgment, not a gate', async () => {
  const { events, instance, sessionId, root } = await auditedHost([
    () => textReply(JSON.stringify(stagedPlan)),
    () => toolReply('tu_edit', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('Changed one to ONE.'),
    () => textReply(audit('pass', [{ index: 0, verdict: 'met', evidence: 'hello.txt shows ONE.' }])),
  ]);
  instance.setDoneContract(root, { enabled: true, maxChangedFiles: 5 });
  await instance.sendTurn({ sessionId, text: 'make the change', forcedShape: 'lead-guided' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const item = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'doneReceipt').at(-1)?.payload.item;
  assert.ok(item, 'the turn was gated');
  assert.deepEqual(item.receipt.audit, { modelId: auditor.modelId, criteria: [{ criterion: CRITERION, verdict: 'met', evidence: 'hello.txt shows ONE.' }] });
  assert.equal(item.receipt.gates.some((gate) => /criteria|review/i.test(gate.label)), false, 'the audit never becomes a gate');
  assert.match(item.receipt.markdown, /### Acceptance criteria\nJudged by the Blind reviewer, custom-1\/gpt-5, from the recorded evidence\. This is the model's judgment, not a gate\.\n\n- ✅ The change is present and checked\. — met: hello\.txt shows ONE\./);
  await instance.stop();
});

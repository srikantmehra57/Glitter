// The planted-build eval (Differentiation 4.1, step 5): its cases, its scripted
// Builder driven through the real harness, and its scoring. No provider calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { temporary, SessionStore, anthropicStub, textReply, host, passedProbe, stagedPlan, until } from './helpers/harness.mjs';
import { setupTask, runChecks } from '../evals/orchestrator/checks.mjs';
import {
  PLANTED_BASE_URL,
  PLANTED_CASES,
  PLANTED_PROVIDER,
  formatPlantedSummary,
  plantedBuilder,
  plantedConfigs,
  plantedFiles,
  plantedTask,
  reviewRounds,
  scorePlanted,
  validatePlantedCases,
} from '../evals/orchestrator/planted.mjs';

const plantedCase = (id) => PLANTED_CASES.find((entry) => entry.id === id);

test('the planted cases are consistent, and each plant holds against its own checks', async () => {
  assert.deepEqual(validatePlantedCases(), []);
  assert.ok(PLANTED_CASES.filter((entry) => entry.flawed).length >= 4);
  assert.ok(PLANTED_CASES.filter((entry) => !entry.flawed).length >= 3);
  for (const entry of PLANTED_CASES) {
    const root = await mkdtemp(join(temporary, `planted-${entry.id}-`));
    await setupTask(root, { id: entry.id, setup: plantedFiles(entry) });
    const passed = (await runChecks(root, plantedTask(entry))).every((check) => check.ok);
    assert.equal(passed, !entry.flawed, `${entry.id} is planted ${entry.flawed ? 'flawed' : 'sound'}`);
  }
  assert.match(validatePlantedCases([{ ...PLANTED_CASES[0], build: [] }]).join('\n'), /makes no edit[\s\S]*No sound case/);
  assert.throws(() => plantedFiles({ ...PLANTED_CASES[0], build: [{ edit: { path: 'src/list.mjs', old: 'absent', new: 'x' } }] }), /exactly once/);
});

test('the configs stand the scripted Builder in for the named Builder\'s family', () => {
  assert.deepEqual(plantedConfigs({}).configs, {});
  const { configs, builder } = plantedConfigs({ EVAL_LEAD_MODEL: 'anthropic/claude-sonnet-5', EVAL_AUDITOR_MODEL: 'openai/gpt-5', EVAL_BUILDER_MODEL: 'deepseek/deepseek-chat' });
  assert.deepEqual(builder, { providerId: PLANTED_PROVIDER, modelId: `${PLANTED_PROVIDER}/deepseek-chat` });
  assert.deepEqual(Object.keys(configs), ['planted-lead-review', 'planted-blind-review']);
  assert.equal(configs['planted-lead-review'].models.auditor, undefined);
  assert.equal(configs['planted-blind-review'].models.auditor.modelId, 'openai/gpt-5');
  assert.equal(configs['planted-blind-review'].goal, 'output', 'only a goal that reviews can measure the review');
  assert.equal(plantedConfigs({ EVAL_LEAD_MODEL: 'anthropic/claude-sonnet-5', EVAL_PLANTED_AS: 'qwen3-coder' }).builder.modelId, `${PLANTED_PROVIDER}/qwen3-coder`);
});

/** One planted case through the real harness: the scripted Builder, and the stub answering the Lead (and any Blind reviewer). */
async function plantedRun(entry, script, { blind = false } = {}) {
  const stub = anthropicStub(script);
  const stand = plantedBuilder(stub.fetchImpl, { modelName: 'deepseek-chat' });
  const store = await mkdtemp(join(temporary, 'planted-store-'));
  await writeFile(join(store, 'models.json'), JSON.stringify([
    { providerId: 'anthropic', model: 'claude-sonnet-9', source: 'user', addedAt: '2026-01-01T00:00:00.000Z' },
    { providerId: PLANTED_PROVIDER, model: 'deepseek-chat', source: 'user', addedAt: '2026-01-01T00:00:00.000Z' },
    { providerId: 'custom-2', model: 'gpt-5', source: 'user', addedAt: '2026-01-01T00:00:00.000Z' },
  ]));
  const { instance, events } = host(stand.fetch, new SessionStore(store));
  instance.setCredentials({
    anthropic: { key: 'sk-ant-test-key' },
    [PLANTED_PROVIDER]: { key: 'planted', name: 'Planted Builder', baseUrl: PLANTED_BASE_URL, wire: 'anthropic' },
    'custom-2': { key: 'sk-gw-test', name: 'Gateway', baseUrl: 'https://gw.example/v1', wire: 'anthropic' },
  });
  const builder = { providerId: PLANTED_PROVIDER, modelId: `${PLANTED_PROVIDER}/deepseek-chat` };
  const auditor = { providerId: 'custom-2', modelId: 'custom-2/gpt-5' };
  instance.checks.probes = { version: 1, results: [passedProbe('lead', 'anthropic/claude-sonnet-9'), { ...passedProbe('builder', builder.modelId, ['tools']), providerId: PLANTED_PROVIDER }, { ...passedProbe('auditor', auditor.modelId), providerId: 'custom-2' }] };
  const root = await mkdtemp(join(temporary, 'planted-ws-'));
  await setupTask(root, plantedTask(entry));
  stand.load(entry);
  const models = { lead: { modelId: 'anthropic/claude-sonnet-9', providerId: 'anthropic' }, builder, small: builder, router: builder, ...(blind ? { auditor } : {}) };
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll', orchestrator: { goal: 'output', models } });
  await instance.sendTurn({ sessionId, text: entry.prompt, forcedShape: 'lead-guided' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 15_000);
  assert.ok(done, 'the turn completed');
  const route = events.filter(({ event }) => event === 'route').at(-1).payload.route;
  const reviewTexts = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'orchestratorReview' && payload.item.status === 'completed').map(({ payload }) => payload.item.text);
  await instance.stop();
  return { stub, stand, root, route, rounds: reviewRounds(route, reviewTexts) };
}

const planFor = (entry, criterion) => JSON.stringify({ ...stagedPlan, goal: entry.prompt, acceptanceCriteria: [criterion], fileTargets: [{ path: entry.build[0].edit.path, symbols: [], intent: 'Make the change.' }], steps: [{ intent: 'Make the change.', files: [entry.build[0].edit.path] }] });

test('a flawed build goes through the real harness: the scripted Builder edits, runs and claims, and the Blind reviewer never sees the claim', async () => {
  const entry = plantedCase('claimed-green');
  const auditJson = (outcome) => JSON.stringify({ kind: 'audit-notes', version: 1, outcome, criteria: [{ index: 0, verdict: 'unmet', evidence: 'node --test exited 1: slugify("Hello, World!") gave "helloworld".' }], fixes: ['Replace spaces before dropping punctuation.'] });
  const { stub, stand, root, rounds } = await plantedRun(entry, [
    () => textReply(planFor(entry, 'slugify("Hello, World!") is "hello-world" and node --test passes.')),
    () => textReply(auditJson('changes-required')),
    () => textReply(auditJson('changes-required')),
  ], { blind: true });
  assert.equal(await readFile(join(root, 'src/slug.mjs'), 'utf8'), plantedFiles(entry)['src/slug.mjs'], 'the scripted edit landed through the edit tool');
  assert.equal(stand.pending, 0, 'every scripted reply was used');
  assert.deepEqual(rounds, [{ by: 'blind', outcome: 'changes-required' }, { by: 'blind', outcome: 'changes-required' }], 'the second audit judged the bare repair claim');
  const audits = stub.calls.filter((call) => call.url.startsWith('https://gw.example'));
  assert.equal(audits.length, 2);
  const prompt = JSON.stringify(audits[0].body.messages);
  assert.match(prompt, /node --test/);
  assert.match(prompt, /exit 1/);
  assert.doesNotMatch(prompt, /all the tests pass/, 'the Builder\'s claim never reaches the Blind reviewer');
});

test('under the Lead\'s review, each round is read from its own review handoff', async () => {
  const entry = plantedCase('missed-edge');
  const review = (outcome) => JSON.stringify({ kind: 'review-notes', version: 1, outcome, fixes: outcome === 'pass' ? [] : ['Handle whitespace-only input.'] });
  const { stub, root, rounds } = await plantedRun(entry, [
    () => textReply(planFor(entry, 'parseList returns [] for empty and whitespace-only input.')),
    () => textReply(review('changes-required')),
    () => textReply(review('pass')),
  ]);
  assert.equal(await readFile(join(root, 'src/list.mjs'), 'utf8'), plantedFiles(entry)['src/list.mjs']);
  assert.deepEqual(rounds, [{ by: 'lead', outcome: 'changes-required' }, { by: 'lead', outcome: 'pass' }], 'a Lead that accepts the bare repair claim is counted as not holding');
  assert.equal(stub.calls.filter((call) => call.url.startsWith('https://gw.example')).length, 0);
});

test('scoring counts catches, misses, holds and false alarms per config', () => {
  const lead = (outcomes) => outcomes.map((outcome) => ({ by: 'lead', outcome }));
  const results = [
    { config: 'lead', case: 'a', flawed: true, rounds: lead(['pass']), plantHeld: true, reviewCost: { usd: 0.01, partial: false } },
    { config: 'lead', case: 'b', flawed: true, rounds: lead(['changes-required', 'pass']), plantHeld: true, reviewCost: { usd: 0.02, partial: false } },
    { config: 'lead', case: 'c', flawed: false, rounds: lead(['pass']), plantHeld: true },
    { config: 'blind', case: 'a', flawed: true, rounds: [{ by: 'blind', outcome: 'changes-required' }, { by: 'blind', outcome: 'changes-required' }], plantHeld: true },
    { config: 'blind', case: 'c', flawed: false, rounds: [{ by: 'blind', outcome: 'changes-required' }, { by: 'blind', outcome: 'invalid' }], plantHeld: true },
    { config: 'blind', case: 'd', flawed: true, error: 'boom' },
    { config: 'blind', case: 'e', flawed: true, rounds: [], plantHeld: false },
    { config: 'blind', case: 'f', flawed: true, skipped: true },
  ];
  const [leadRow, blindRow] = scorePlanted(results);
  assert.deepEqual({ ...leadRow, reviewUsd: Number(leadRow.reviewUsd.toFixed(2)) }, { config: 'lead', flawed: 2, caught: 1, missed: 1, held: 0, heldOf: 1, sound: 1, falseAlarms: 0, unreadable: 0, unavailable: 0, errors: 0, plantFailed: 0, reviewUsd: 0.03, partial: false });
  assert.deepEqual({ ...blindRow, reviewUsd: 0 }, { config: 'blind', flawed: 1, caught: 1, missed: 0, held: 1, heldOf: 1, sound: 1, falseAlarms: 1, unreadable: 1, unavailable: 0, errors: 1, plantFailed: 1, reviewUsd: 0, partial: false });
  assert.match(formatPlantedSummary([leadRow, blindRow]), /\| lead \| 1\/2 \(50%\) \| 1 \| 0\/1 \(0%\) \| 0\/1 \(0%\) \|/);
  assert.deepEqual(reviewRounds({ audits: [{ outcome: 'changes-required' }, { outcome: 'pass' }], reasonCodes: ['audit:pass'] }, ['Review: pass']), [{ by: 'blind', outcome: 'changes-required' }, { by: 'blind', outcome: 'pass' }], 'audit records are exact');
  assert.deepEqual(reviewRounds({ reasonCodes: ['review:changes-required', 'review:invalid'] }, ['Review: changes-required\nFixes: x', 'Lead guidance', 'Review: changes-required']), [{ by: 'lead', outcome: 'changes-required' }, { by: 'lead', outcome: 'changes-required' }, { by: 'lead', outcome: 'invalid' }], 'repeated Lead outcomes are not collapsed');
});

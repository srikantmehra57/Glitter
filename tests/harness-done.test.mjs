// Harness tests: Done contracts and proof-of-work receipts (Differentiation 4.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SessionStore,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  until,
  seededStore,
} from './helpers/harness.mjs';

const gated = async (replies, contract, limits) => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub(replies);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), limits);
  if (contract) instance.setDoneContract(root, { enabled: true, ...contract });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });
  const turn = async (text) => {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    return (await until(events, ({ event }) => event === 'turnCompleted')).payload.outcome;
  };
  const receipt = () => events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'doneReceipt').at(-1)?.payload.item;
  return { root, calls, instance, events, turn, receipt };
};

test('4.2: a turn that changed files and passes its checks ends Done with a receipt', async () => {
  const { turn, receipt } = await gated([
    () => toolReply('w1', 'write_file', { path: 'made.txt', content: 'one\ntwo\n' }),
    () => textReply('Made it.'),
  ], { checks: ['test -f made.txt'] });
  const outcome = await turn('Make made.txt');
  assert.equal(outcome.params.terminal, 'completed');
  assert.deepEqual(outcome.params.done, { ok: true, rounds: 0 });
  const item = receipt();
  assert.equal(item.status, 'completed');
  assert.deepEqual(item.receipt.files, [{ path: 'made.txt', added: 2, removed: 0 }]);
  assert.deepEqual(item.receipt.gates.map((gate) => [gate.gate, gate.ok]), [['protectedUntouched', true], ['check', true]]);
  assert.match(item.receipt.markdown, /^## Done: Make made\.txt/);
  assert.match(item.receipt.markdown, /✅ `test -f made\.txt` — Exited 0\./);
});

test('4.2: a failing check sends the model back with the result, and a fix ends the turn Done', async () => {
  const { calls, turn, receipt } = await gated([
    () => toolReply('w1', 'write_file', { path: 'made.txt', content: 'one\n' }),
    () => textReply('Done, I think.'),
    () => toolReply('w2', 'write_file', { path: 'fixed.txt', content: 'ok\n' }),
    () => textReply('Now it passes.'),
  ], { checks: ['test -f fixed.txt'] });
  const outcome = await turn('Make it pass');
  assert.deepEqual(outcome.params.done, { ok: true, rounds: 1 });
  const feedback = JSON.stringify(calls[2].body.messages.at(-1));
  assert.match(feedback, /Done contract for this workspace is not met yet/);
  assert.match(feedback, /Failed: test -f fixed\.txt — Exited 1\./);
  assert.equal(calls.length, 4, 'one extra round, then the gates passed');
  assert.deepEqual(receipt().receipt.files.map((file) => file.path).sort(), ['fixed.txt', 'made.txt']);
  assert.match(receipt().receipt.markdown, /Took 1 extra round after a failing gate\./);
});

test('4.2: a check that keeps failing ends the turn Not done after two extra rounds', async () => {
  const { calls, turn, receipt } = await gated([
    () => toolReply('w1', 'write_file', { path: 'made.txt', content: 'one\n' }),
    () => textReply('Finished.'),
    () => textReply('Still finished.'),
    () => textReply('Really finished.'),
    () => textReply('never reached'),
  ], { checks: ['false'] });
  const outcome = await turn('Try');
  assert.equal(outcome.params.terminal, 'completed', 'the turn ended normally; done says it is not done');
  assert.deepEqual(outcome.params.done, { ok: false, rounds: 2 });
  assert.equal(calls.length, 4, 'the first finish and two extra rounds');
  assert.equal(receipt().status, 'failed');
  assert.match(receipt().receipt.markdown, /^## Not done: Try/);
});

test('4.2: the changed-files limit counts the turn\'s edits', async () => {
  const { turn, receipt } = await gated([
    () => toolReply('w1', 'write_file', { path: 'a.txt', content: 'a\n' }),
    () => toolReply('w2', 'write_file', { path: 'b.txt', content: 'b\n' }),
    () => textReply('Two files.'),
    () => textReply('Still two.'),
    () => textReply('Still two.'),
  ], { maxChangedFiles: 1 });
  const outcome = await turn('Write two files');
  assert.equal(outcome.params.done.ok, false);
  const limit = receipt().receipt.gates.find((gate) => gate.gate === 'maxChangedFiles');
  assert.equal(limit.ok, false);
  assert.equal(limit.detail, '2 files changed through the edit tools.');
});

test('4.2: no receipt when nothing changed, or without a contract', async () => {
  const reading = await gated([
    () => toolReply('r1', 'list_files', { path: '.' }),
    () => textReply('Looked around.'),
  ], { checks: ['false'] });
  const outcome = await reading.turn('Look around');
  assert.equal(outcome.params.done, undefined, 'a turn that only read is not gated');
  assert.equal(reading.receipt(), undefined);

  const open = await gated([
    () => toolReply('w1', 'write_file', { path: 'made.txt', content: 'one\n' }),
    () => textReply('Made it.'),
  ]);
  const ungated = await open.turn('Make made.txt');
  assert.equal(ungated.params.done, undefined);
  assert.equal(open.receipt(), undefined);
});

test('4.2: the contract is per workspace and a disabled contract is removed', async () => {
  const { root, instance } = await gated([], { checks: ['npm test'] });
  const other = await workspace();
  await writeFile(join(other, 'x.txt'), 'x');
  assert.deepEqual(instance.setDoneContract(root, { enabled: false, checks: ['npm test'] }), { enabled: false, checks: ['npm test'], maxChangedFiles: null, protectedUntouched: true, noNewBrowserErrors: false });
  assert.deepEqual(instance.setDoneContract(other, { enabled: true, checks: ['npm test', 'npm test', 'bad\ncommand', 7], maxChangedFiles: 0 }), { enabled: true, checks: ['npm test'], maxChangedFiles: null, protectedUntouched: true, noNewBrowserErrors: false }, 'duplicates, multi-line commands and a zero limit are dropped');
});

test('4.2: new browser errors fail the turn, and a retry is judged on what it logged', async () => {
  const asked = [];
  const limits = {
    browserErrors: (info) => {
      asked.push(info.since ?? null);
      return info.since
        ? { consoleErrors: [], networkErrors: [], mark: { logSeq: 3, networkSeq: 1 } }
        : { consoleErrors: [{ level: 'error', text: 'TypeError: x is undefined', location: 'app.js:3' }], networkErrors: [{ method: 'GET', url: 'http://localhost/api', status: 500, detail: '' }], mark: { logSeq: 2, networkSeq: 1 } };
    },
  };
  const { calls, turn, receipt } = await gated([
    () => toolReply('w1', 'write_file', { path: 'app.js', content: 'broken\n' }),
    () => textReply('Done.'),
    () => textReply('Fixed and reloaded.'),
  ], { protectedUntouched: false, noNewBrowserErrors: true }, limits);
  const outcome = await turn('Fix the page');
  assert.deepEqual(outcome.params.done, { ok: true, rounds: 1 });
  const feedback = JSON.stringify(calls[2].body.messages.at(-1));
  assert.match(feedback, /Failed: No new browser errors — 2 new console or network errors in the browser\./);
  assert.match(feedback, /TypeError: x is undefined \(app\.js:3\)/);
  assert.match(feedback, /GET http:\/\/localhost\/api → 500/);
  assert.deepEqual(asked, [null, { logSeq: 2, networkSeq: 1 }], 'the retry counts from the first check');
  assert.equal(receipt().receipt.gates[0].detail, 'No new console or network errors.');
});

test('4.2: without a watched browser page the browser gate passes and says why', async () => {
  const { turn, receipt } = await gated([
    () => toolReply('w1', 'write_file', { path: 'a.txt', content: 'a\n' }),
    () => textReply('Done.'),
  ], { protectedUntouched: false, noNewBrowserErrors: true });
  const outcome = await turn('Write a.txt');
  assert.equal(outcome.params.done.ok, true);
  assert.equal(receipt().receipt.gates[0].detail, 'No browser page was watched in this turn.');
});

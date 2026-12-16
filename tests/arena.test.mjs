import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = await mkdtemp(join(tmpdir(), 'glitter-arena-'));
let sequence = 0;
async function bundle(entry) {
  const outfile = join(temporary, `${sequence++}.mjs`);
  await build({ entryPoints: [resolve(entry)], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
  return import(pathToFileURL(outfile).href);
}

const {
  ARENA_MAX_CANDIDATES,
  ARENA_MAX_VERIFY_COMMAND_BYTES,
  ARENA_MIN_CANDIDATES,
  arenaPickKey,
  buildArenaCandidatePrompt,
  computeArenaTotalSpend,
  defaultArenaCandidates,
  diffStatFromSnapshot,
  isArenaHunkPicked,
  rankArenaCandidates,
  shouldTripSpendCap,
  validateArenaLaunch,
} = await bundle('apps/desktop/src/lib/arena.ts');

function candidate(patch = {}) {
  return {
    id: 'c-1',
    label: 'Sonnet',
    modelId: 'anthropic/claude-sonnet-5',
    planNote: '',
    worktree: { path: '/tmp/wt-1', branch: 'glitter/a', base: 'main', grantId: 'wg-1' },
    sessionId: 'h-1',
    status: 'completed',
    startedAt: 1000,
    ...patch,
  };
}

test('buildArenaCandidatePrompt combines prompt, source plan, and per-candidate constraint', () => {
  assert.equal(buildArenaCandidatePrompt('  Fix bug  '), 'Fix bug');
  assert.equal(
    buildArenaCandidatePrompt('Implement cache', '  1. Add Map  ', '  Keep diff tiny  '),
    'Implement cache\n\nApproved plan:\n1. Add Map\n\nApproach constraint for this candidate:\nKeep diff tiny',
  );
});

test('diffStatFromSnapshot sums added and removed counts safely', () => {
  assert.deepEqual(diffStatFromSnapshot(null), { files: 0, added: 0, removed: 0 });
  assert.deepEqual(
    diffStatFromSnapshot({
      files: [
        { path: 'a.ts', status: 'M', staged: false, unstaged: true, added: 12, removed: 3 },
        { path: 'b.ts', status: 'A', staged: false, unstaged: true, added: 20, removed: Number.NaN },
      ],
    }),
    { files: 2, added: 32, removed: 3 },
  );
});

test('computeArenaTotalSpend and shouldTripSpendCap enforce shared USD ceiling while active candidates run', () => {
  const running = [
    candidate({ id: 'a', status: 'completed', estimatedSpendUsd: 0.42 }),
    candidate({ id: 'b', status: 'running', estimatedSpendUsd: 0.65 }),
  ];
  assert.deepEqual(computeArenaTotalSpend(running), { totalUsd: 1.07, hasUnpriced: false });
  assert.equal(shouldTripSpendCap({ spendCapUsd: 1.0, candidates: running }), true);
  assert.equal(shouldTripSpendCap({ spendCapUsd: 1.5, candidates: running }), false);
  assert.equal(shouldTripSpendCap({ spendCapUsd: null, candidates: running }), false);

  const settled = [
    candidate({ id: 'a', status: 'completed', estimatedSpendUsd: 0.7 }),
    candidate({ id: 'b', status: 'completed', estimatedSpendUsd: 0.6, spendPartial: true }),
    candidate({ id: 'c', status: 'verifying' }),
  ];
  const settledSum = computeArenaTotalSpend(settled);
  assert.ok(Math.abs(settledSum.totalUsd - 1.3) < 1e-12);
  assert.equal(settledSum.hasUnpriced, true);
  assert.equal(shouldTripSpendCap({ spendCapUsd: 1.0, candidates: settled }), false, 'settled races do not re-trip');
});

test('rankArenaCandidates sorts verified pass > unverified > failed verification > active > stopped/failed > discarded', () => {
  const ranked = rankArenaCandidates([
    candidate({ id: 'discarded', status: 'discarded', verification: { ok: true, exitCode: 0, timedOut: false, durationMs: 5, output: '' } }),
    candidate({ id: 'stopped', status: 'stopped' }),
    candidate({ id: 'running', status: 'running' }),
    candidate({ id: 'failed-verify', status: 'completed', verification: { ok: false, exitCode: 1, timedOut: false, durationMs: 10, output: 'fail' } }),
    candidate({ id: 'unverified', status: 'completed', estimatedSpendUsd: 0.05 }),
    candidate({ id: 'pass-expensive', status: 'completed', estimatedSpendUsd: 0.4, verification: { ok: true, exitCode: 0, timedOut: false, durationMs: 20, output: 'ok' } }),
    candidate({ id: 'pass-cheap', status: 'completed', estimatedSpendUsd: 0.1, verification: { ok: true, exitCode: 0, timedOut: false, durationMs: 50, output: 'ok' } }),
  ]);
  assert.deepEqual(
    ranked.map((item) => item.id),
    ['pass-cheap', 'pass-expensive', 'unverified', 'failed-verify', 'running', 'stopped', 'discarded'],
  );
});

test('validateArenaLaunch validates workspace, repo, prompt, candidates, verify command, and spend cap', () => {
  const valid = {
    hasWorkspace: true,
    isRepository: true,
    prompt: 'Refactor parser',
    candidates: [{ modelId: 'a' }, { modelId: 'b' }],
    verifyCommand: 'npm test',
    spendCapUsd: 2.5,
  };
  assert.equal(validateArenaLaunch(valid), null);
  assert.match(validateArenaLaunch({ ...valid, hasWorkspace: false }), /workspace/i);
  assert.match(validateArenaLaunch({ ...valid, isRepository: false }), /Git repository/);
  assert.match(validateArenaLaunch({ ...valid, prompt: '   ' }), /prompt/i);
  assert.match(validateArenaLaunch({ ...valid, candidates: [{ modelId: 'a' }] }), new RegExp(`${ARENA_MIN_CANDIDATES}.*${ARENA_MAX_CANDIDATES}`));
  assert.match(validateArenaLaunch({ ...valid, candidates: [{ modelId: 'a' }, { modelId: '' }] }), /model/i);
  assert.match(validateArenaLaunch({ ...valid, verifyCommand: 'x'.repeat(ARENA_MAX_VERIFY_COMMAND_BYTES + 1) }), /512/);
  assert.match(validateArenaLaunch({ ...valid, verifyCommand: 'echo a\necho b' }), /single line/i);
  assert.match(validateArenaLaunch({ ...valid, spendCapUsd: 0 }), /positive USD/i);
  assert.equal(validateArenaLaunch({ ...valid, spendCapUsd: null }), null);
});

test('defaultArenaCandidates prefers distinct providers or falls back to competing plans on a single model', () => {
  const mixed = defaultArenaCandidates([
    { modelId: 'anthropic/claude-sonnet-5', providerId: 'anthropic', displayLabel: 'Claude Sonnet 5', isActive: true },
    { modelId: 'anthropic/claude-opus-5', providerId: 'anthropic', displayLabel: 'Claude Opus 5' },
    { modelId: 'openai/gpt-5', providerId: 'openai', displayLabel: 'GPT-5' },
  ]);
  assert.deepEqual(mixed.map((c) => c.modelId), ['anthropic/claude-sonnet-5', 'openai/gpt-5']);

  const single = defaultArenaCandidates([
    { modelId: 'anthropic/claude-sonnet-5', providerId: 'anthropic', displayLabel: 'Sonnet 5' },
  ]);
  assert.equal(single.length, 2);
  assert.equal(single[0].modelId, 'anthropic/claude-sonnet-5');
  assert.notEqual(single[0].planNote, single[1].planNote);
});

test('arenaPickKey and isArenaHunkPicked track individual hunks and whole-file picks', () => {
  const key0 = arenaPickKey('wg-1', 'src/app.ts', 0);
  const keyFile = arenaPickKey('wg-1', 'src/other.ts', null);
  assert.equal(key0, 'wg-1:src/app.ts:0');
  assert.equal(keyFile, 'wg-1:src/other.ts:file');

  const picked = {
    [key0]: { key: key0, grantId: 'wg-1', path: 'src/app.ts', hunk: 0, appliedAt: 10 },
    [keyFile]: { key: keyFile, grantId: 'wg-1', path: 'src/other.ts', hunk: null, appliedAt: 20 },
  };
  assert.equal(isArenaHunkPicked(picked, 'wg-1', 'src/app.ts', 0), true);
  assert.equal(isArenaHunkPicked(picked, 'wg-1', 'src/app.ts', 1), false);
  assert.equal(isArenaHunkPicked(picked, 'wg-1', 'src/other.ts', null), true);
  assert.equal(isArenaHunkPicked(picked, 'wg-1', 'src/other.ts', 2), true, 'whole-file pick covers its hunks');
  assert.equal(isArenaHunkPicked(picked, 'wg-2', 'src/app.ts', 0), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { compareHarnessReports } from "../evals/harness/compare.mjs";

const exec = promisify(execFile);

function report() {
  return {
    version: 1, model: "example/model", provider: "example", effort: "high",
    runtime: { platform: "darwin", arch: "arm64", node: "v26.8.2" },
    limits: { maxCalls: 24, maxTokens: 1000000, maxUsd: 1, outputTokens: 2048, timeoutMs: 60000, totalMs: 600000, price: { input: 1, output: 2 } },
    source: { revision: "abc", dirty: false, sourceSha256: "a".repeat(64), corpusSha256: "b".repeat(64), evaluatorSha256: "d".repeat(64) },
    personalConfiguration: "empty", toolPolicy: "confined-file-tools-only",
    results: [
      { task: "bug", run: 1, status: "pass" }, { task: "bug", run: 2, status: "fail" },
      { task: "feature", run: 1, status: "pass" }, { task: "feature", run: 2, status: "pass" },
    ],
  };
}

test("comparison accepts matched repeated samples without inventing a ranking", () => {
  const left = report();
  const right = report();
  right.source = { ...right.source, revision: "def", sourceSha256: "c".repeat(64) };
  right.results[1].status = "pass";
  assert.deepEqual(compareHarnessReports(left, right), {
    comparable: true,
    samplesPerTask: 2,
    tasks: 2,
    left: { passed: 3, total: 4 },
    right: { passed: 4, total: 4 },
    perTask: [
      { task: "bug", left: { passed: 1, total: 2 }, right: { passed: 2, total: 2 } },
      { task: "feature", left: { passed: 2, total: 2 }, right: { passed: 2, total: 2 } },
    ],
  });
});

test("equal aggregate counts do not hide task-level regressions and output is order independent", () => {
  const left = report();
  const right = report();
  right.results[1].status = "pass";
  right.results[2].status = "fail";
  right.results.reverse();
  const result = compareHarnessReports(left, right);
  assert.deepEqual(result.left, result.right);
  assert.deepEqual(result.perTask, [
    { task: "bug", left: { passed: 1, total: 2 }, right: { passed: 2, total: 2 } },
    { task: "feature", left: { passed: 2, total: 2 }, right: { passed: 1, total: 2 } },
  ]);
});

test("a Lean Loop A/B reports each side's working style and the work its runs took", () => {
  const left = report();
  const right = report();
  left.workingStyle = { leanLoop: true };
  right.workingStyle = { leanLoop: false };
  const run = (calls, tools, input, output, ms) => ({ usage: { inputTokens: input, outputTokens: output, incomplete: false }, observed: { usageCalls: calls }, toolCalls: tools, durationMs: ms });
  left.results = left.results.map((result) => ({ ...result, ...run(3, 2, 1000, 200, 10_000) }));
  right.results = right.results.map((result) => ({ ...result, ...run(5, 4, 1600, 500, 20_000) }));
  const result = compareHarnessReports(left, right);
  assert.equal(result.comparable, true);
  assert.deepEqual(result.workingStyle, { left: { leanLoop: true }, right: { leanLoop: false } });
  assert.deepEqual(result.work, {
    left: { modelCallsPerRun: 3, toolCallsPerRun: 2, inputTokensPerRun: 1000, outputTokensPerRun: 200, secondsPerRun: 10 },
    right: { modelCallsPerRun: 5, toolCallsPerRun: 4, inputTokensPerRun: 1600, outputTokensPerRun: 500, secondsPerRun: 20 },
  });
  right.results[0].usage.incomplete = true;
  assert.equal(compareHarnessReports(left, right).work, undefined, "a run without complete usage leaves the work out rather than understating it");
});

test("a Lean Loop A/B refuses different harness source", () => {
  const left = report();
  const right = report();
  left.workingStyle = { leanLoop: true };
  right.workingStyle = { leanLoop: false };
  right.source.sourceSha256 = "c".repeat(64);
  assert.deepEqual(compareHarnessReports(left, right), {
    comparable: false,
    reason: "Lean Loop A/B requires matching harness source.",
  });
});

test("comparison refuses different settings and missing identity", () => {
  for (const change of [
    (r) => { r.model = "another/model"; },
    (r) => { r.effort = "low"; },
    (r) => { r.limits.timeoutMs++; },
    (r) => { r.limits.price.output++; },
    (r) => { r.runtime.arch = "x64"; },
    (r) => { r.source.corpusSha256 = "c".repeat(64); },
    (r) => { r.source.evaluatorSha256 = "e".repeat(64); },
    (r) => { r.toolPolicy = "unrestricted"; },
    (r) => { delete r.source.sourceSha256; },
  ]) {
    const right = report();
    change(right);
    assert.equal(compareHarnessReports(report(), right).comparable, false);
  }
});

test("comparison refuses unsafe task ids even when both inputs contain them", () => {
  const left = report();
  const right = report();
  for (const item of left.results) if (item.task === "bug") item.task = "secret\ncanary";
  for (const item of right.results) if (item.task === "bug") item.task = "secret\ncanary";
  const result = compareHarnessReports(left, right);
  assert.equal(result.comparable, false);
  assert.doesNotMatch(JSON.stringify(result), /secret|canary/);
});

test("the offline comparison command reports counts and refuses incompatible reports", async () => {
  const root = await mkdtemp(join(tmpdir(), "glitter-eval-compare-"));
  try {
    const left = join(root, "left.json");
    const right = join(root, "right.json");
    await writeFile(left, JSON.stringify(report()));
    await writeFile(right, JSON.stringify(report()));
    const script = resolve("evals/harness/compare.mjs");
    const result = await exec(process.execPath, [script, left, right]);
    const compared = JSON.parse(result.stdout);
    assert.equal(compared.comparable, true);
    assert.equal(compared.perTask.length, 2);
    const changed = report();
    changed.model = "different/model";
    await writeFile(right, JSON.stringify(changed));
    await assert.rejects(exec(process.execPath, [script, left, right]), (error) => {
      assert.equal(error.code, 1);
      assert.equal(JSON.parse(error.stdout).comparable, false);
      return true;
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("comparison refuses missing, duplicate, incomplete or unpaired samples", () => {
  for (const change of [
    (r) => { r.results.pop(); },
    (r) => { r.results[1].run = 1; },
    (r) => { r.results[0].status = "manual"; },
    (r) => { r.results[0].status = "blocked"; },
    (r) => { r.results = r.results.filter((entry) => entry.run === 1); },
    (r) => { r.results[0].task = "different"; },
    (r) => { r.results[0].task = "not a valid task\n"; },
    (r) => { r.results = []; },
  ]) {
    const right = report();
    change(right);
    assert.equal(compareHarnessReports(report(), right).comparable, false);
  }
});

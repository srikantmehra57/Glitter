#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const HASH = /^[0-9a-f]{64}$/;
const LIMITS = ["maxCalls", "maxTokens", "maxUsd", "outputTokens", "timeoutMs", "totalMs"];
const RUNTIME = ["platform", "arch", "node"];
const mismatch = (reason) => ({ comparable: false, reason });
const nonempty = (value) => typeof value === "string" && value.length > 0;

function samples(report) {
  if (!Array.isArray(report.results) || !report.results.length || report.results.length > 10000) return null;
  const tasks = new Map();
  for (const result of report.results) {
    if (typeof result?.task !== "string" || !/^[a-z0-9-]+$/.test(result.task) || !Number.isSafeInteger(result.run) || result.run < 1 || !["pass", "fail"].includes(result.status)) return null;
    if (!tasks.has(result.task)) tasks.set(result.task, new Map());
    const runs = tasks.get(result.task);
    if (runs.has(result.run)) return null;
    runs.set(result.run, result.status);
  }
  const count = tasks.values().next().value.size;
  if (count < 2 || [...tasks.values()].some((runs) => runs.size !== count || [...runs.keys()].some((run) => run > count))) return null;
  return { tasks, count };
}

/**
 * How much work the passing and failing runs took, so an A/B of a prompt
 * change (Lean Loop on and off) shows its cost as well as its pass count.
 * Absent when any run lacks complete usage.
 */
function work(report) {
  const runs = report.results;
  if (!runs.every((result) => result?.usage && result.usage.incomplete === false && Number.isFinite(result.usage.inputTokens) && Number.isFinite(result.usage.outputTokens)
    && Number.isSafeInteger(result.observed?.usageCalls) && Number.isSafeInteger(result.toolCalls) && Number.isFinite(result.durationMs))) return null;
  const sum = (pick) => runs.reduce((total, result) => total + pick(result), 0);
  const per = (value) => Math.round((value / runs.length) * 10) / 10;
  return {
    modelCallsPerRun: per(sum((result) => result.observed.usageCalls)),
    toolCallsPerRun: per(sum((result) => result.toolCalls)),
    inputTokensPerRun: per(sum((result) => result.usage.inputTokens)),
    outputTokensPerRun: per(sum((result) => result.usage.outputTokens)),
    secondsPerRun: per(sum((result) => result.durationMs) / 1000),
  };
}

const styleOf = (report) => typeof report.workingStyle?.leanLoop === "boolean" ? { leanLoop: report.workingStyle.leanLoop } : null;

/** Refuse incomplete or unlike runs instead of presenting a misleading ranking. */
export function compareHarnessReports(left, right) {
  for (const report of [left, right]) {
    if (!report || report.version !== 1 || !nonempty(report.model) || !nonempty(report.provider) || !nonempty(report.effort)
      || report.personalConfiguration !== "empty" || report.toolPolicy !== "confined-file-tools-only"
      || !report.source || !HASH.test(report.source.sourceSha256 ?? "") || !HASH.test(report.source.corpusSha256 ?? "")
      || !HASH.test(report.source.evaluatorSha256 ?? "") || !nonempty(report.source.revision) || typeof report.source.dirty !== "boolean"
      || RUNTIME.some((key) => !nonempty(report.runtime?.[key]))
      || LIMITS.some((key) => !Number.isFinite(report.limits?.[key]) || report.limits[key] < 0)
      || !["input", "output"].every((key) => Number.isFinite(report.limits?.price?.[key]) && report.limits.price[key] >= 0)) {
      return mismatch("Missing or unsupported comparison metadata.");
    }
  }
  if (["model", "provider", "effort", "personalConfiguration", "toolPolicy"].some((key) => left[key] !== right[key])
    || RUNTIME.some((key) => left.runtime[key] !== right.runtime[key])
    || LIMITS.some((key) => left.limits[key] !== right.limits[key])
    || ["input", "output"].some((key) => left.limits.price[key] !== right.limits.price[key])
    || left.source.corpusSha256 !== right.source.corpusSha256
    || left.source.evaluatorSha256 !== right.source.evaluatorSha256) {
    return mismatch("Model, runtime, corpus, evaluator, policy or budget differs.");
  }
  const [leftStyle, rightStyle] = [styleOf(left), styleOf(right)];
  if (leftStyle && rightStyle && leftStyle.leanLoop !== rightStyle.leanLoop
    && left.source.sourceSha256 !== right.source.sourceSha256) {
    return mismatch("Lean Loop A/B requires matching harness source.");
  }
  const a = samples(left);
  const b = samples(right);
  if (!a || !b || a.count !== b.count || a.tasks.size !== b.tasks.size || [...a.tasks.keys()].some((id) => !b.tasks.has(id))) {
    return mismatch("Samples must have the same tasks and at least two complete, numbered runs each; manual, blocked and skipped cases cannot be compared.");
  }
  const totals = (sample) => ({
    passed: [...sample.tasks.values()].reduce((sum, runs) => sum + [...runs.values()].filter((status) => status === "pass").length, 0),
    total: sample.tasks.size * sample.count,
  });
  const countRuns = (runs) => ({ passed: [...runs.values()].filter((status) => status === "pass").length, total: runs.size });
  const perTask = [...a.tasks.keys()].sort().map((task) => ({ task, left: countRuns(a.tasks.get(task)), right: countRuns(b.tasks.get(task)) }));
  const result = { comparable: true, samplesPerTask: a.count, tasks: a.tasks.size, left: totals(a), right: totals(b), perTask };
  const [leftWork, rightWork] = [work(left), work(right)];
  if (leftWork && rightWork) result.work = { left: leftWork, right: rightWork };
  if (leftStyle || rightStyle) result.workingStyle = { left: leftStyle, right: rightStyle };
  return result;
}

async function readReport(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error("Invalid report.");
  return JSON.parse(await readFile(path, "utf8"));
}

async function main() {
  if (process.argv.length !== 4) throw new Error("Expected two report files.");
  const result = compareHarnessReports(await readReport(process.argv[2]), await readReport(process.argv[3]));
  console.log(JSON.stringify(result, null, 2));
  if (!result.comparable) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error("Could not compare reports. Supply two valid report.json files under 4 MiB.");
    process.exitCode = 1;
  });
}

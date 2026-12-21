import { ARENA_MAX_VERIFY_COMMAND_BYTES } from "./arena";
import type { DoneContract } from "./doneContract";
import type { Model, OrchestratorGoal, TranscriptItem } from "./types";

export const REPO_EVAL_MAX_CASES = 50;
export const REPO_EVAL_MAX_VARIANTS = 4;
export const REPO_EVAL_TITLE_LIMIT = 120;
export const REPO_EVAL_PROMPT_LIMIT = 8_000;
export const REPO_EVAL_BASE_LIMIT = 128;

export type RepoEvalCase = {
  id: string;
  workspacePath: string;
  title: string;
  prompt: string;
  /** Branch, tag, or commit hash checked out for each disposable replay worktree. Empty means HEAD. */
  baseCommit: string;
  /** Single-line offline verification command executed inside the workspace Seatbelt sandbox. */
  verifyCommand: string;
  sourceSessionId?: string;
  sourceTurnId?: string;
  createdAt: number;
};

export type RepoEvalOrchestratorGoal = "off" | OrchestratorGoal;

export type RepoEvalVariant = {
  id: string;
  label: string;
  modelId: string;
  providerId?: string;
  outputStyleId?: string;
  orchestratorGoal?: RepoEvalOrchestratorGoal;
  /** Optional git ref overriding each case's base commit (e.g. an AGENTS.md revision branch or commit). */
  baseRef?: string;
};

export type RepoEvalCellStatus = "pending" | "running" | "verifying" | "passed" | "failed" | "error" | "stopped" | "skipped";

export type RepoEvalCell = {
  caseId: string;
  variantId: string;
  status: RepoEvalCellStatus;
  sessionId?: string;
  worktreeGrantId?: string;
  exitCode?: number;
  timedOut?: boolean;
  output?: string;
  durationMs?: number;
  spendUsd?: number;
  spendPartial?: boolean;
  error?: string;
  startedAt?: number;
};

export type RepoEvalRun = {
  id: string;
  workspacePath: string;
  workspaceGrantId: string;
  caseIds: string[];
  cases: RepoEvalCase[];
  variants: RepoEvalVariant[];
  cells: RepoEvalCell[];
  spendCapUsd: number | null;
  spendCapTripped: boolean;
  status: "running" | "completed" | "stopped";
  createdAt: number;
};

export type VariantSummary = {
  variantId: string;
  label: string;
  passed: number;
  scored: number;
  errors: number;
  avgDurationMs: number | null;
  totalSpendUsd: number;
  partialSpend: boolean;
};

function validSingleLine(value: string, maxBytes: number): boolean {
  return value.length <= maxBytes && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

/** Validate and bound persisted local eval cases. Invalid entries are dropped. */
export function normalizeRepoEvals(value: unknown): RepoEvalCase[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: RepoEvalCase[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const workspacePath = typeof item.workspacePath === "string" ? item.workspacePath.trim() : "";
    const title = typeof item.title === "string" ? item.title.replace(/\s+/g, " ").trim().slice(0, REPO_EVAL_TITLE_LIMIT) : "";
    const prompt = typeof item.prompt === "string" ? item.prompt.trim().slice(0, REPO_EVAL_PROMPT_LIMIT) : "";
    const baseCommit = typeof item.baseCommit === "string" ? item.baseCommit.trim().slice(0, REPO_EVAL_BASE_LIMIT) : "";
    const verifyCommand = typeof item.verifyCommand === "string" ? item.verifyCommand.trim() : "";
    const createdAt = typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : 0;
    if (!id || seen.has(id) || !workspacePath || !workspacePath.startsWith("/") || !title || !prompt) continue;
    if (baseCommit && (baseCommit.startsWith("-") || !validSingleLine(baseCommit, REPO_EVAL_BASE_LIMIT))) continue;
    if (!verifyCommand || !validSingleLine(verifyCommand, ARENA_MAX_VERIFY_COMMAND_BYTES)) continue;
    seen.add(id);
    out.push({
      id,
      workspacePath,
      title,
      prompt,
      baseCommit,
      verifyCommand,
      ...(typeof item.sourceSessionId === "string" && item.sourceSessionId.trim() ? { sourceSessionId: item.sourceSessionId.trim() } : {}),
      ...(typeof item.sourceTurnId === "string" && item.sourceTurnId.trim() ? { sourceTurnId: item.sourceTurnId.trim() } : {}),
      createdAt,
    });
    if (out.length >= REPO_EVAL_MAX_CASES) break;
  }
  return out;
}

/** Validate a draft before saving to the local suite. Returns an error message or null. */
export function validateRepoEvalCase(input: { title: string; prompt: string; baseCommit: string; verifyCommand: string }): string | null {
  if (!input.title.trim()) return "Give this eval a short title.";
  if (input.title.trim().length > REPO_EVAL_TITLE_LIMIT) return `Title must be at most ${REPO_EVAL_TITLE_LIMIT} characters.`;
  if (!input.prompt.trim()) return "Enter the prompt to replay.";
  if (input.prompt.trim().length > REPO_EVAL_PROMPT_LIMIT) return `Prompt must be at most ${REPO_EVAL_PROMPT_LIMIT} characters.`;
  const base = input.baseCommit.trim();
  if (base && (base.startsWith("-") || !validSingleLine(base, REPO_EVAL_BASE_LIMIT))) {
    return "Base branch or commit must be a single valid Git reference.";
  }
  const verify = input.verifyCommand.trim();
  if (!verify) return "Enter an offline verification command (for example `npm test`).";
  if (!validSingleLine(verify, ARENA_MAX_VERIFY_COMMAND_BYTES)) {
    return `Verification command must be a single line up to ${ARENA_MAX_VERIFY_COMMAND_BYTES} characters.`;
  }
  return null;
}

/** Pre-fill an eval draft from a completed turn's user message, workspace commit, and check command. */
export function draftEvalFromTurn(input: {
  workspacePath: string;
  sessionId: string;
  turnId: string;
  items: readonly TranscriptItem[];
  headCommit?: string;
  doneContract?: DoneContract;
}): Partial<RepoEvalCase> {
  const userMessage = input.items.find((item) => item.turnId === input.turnId && item.kind === "userMessage" && item.text?.trim());
  const prompt = (userMessage?.text ?? "").trim().slice(0, REPO_EVAL_PROMPT_LIMIT);
  const firstLine = prompt.split("\n").map((line) => line.trim()).find(Boolean) ?? "Saved turn eval";
  const title = firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine;
  const commandItem = [...input.items]
    .reverse()
    .find((item) => item.turnId === input.turnId && item.kind === "command" && item.commandText?.trim() && validSingleLine(item.commandText.trim(), ARENA_MAX_VERIFY_COMMAND_BYTES));
  const contractCheck = input.doneContract?.checks?.find((check) => check.trim())?.trim();
  const verifyCommand = contractCheck || commandItem?.commandText?.trim() || "";
  return {
    workspacePath: input.workspacePath,
    title,
    prompt,
    baseCommit: (input.headCommit ?? "").trim().slice(0, REPO_EVAL_BASE_LIMIT),
    verifyCommand,
    sourceSessionId: input.sessionId,
    sourceTurnId: input.turnId,
  };
}

/** Seed 1–2 default variants from the available model catalog. */
export function defaultReplayVariants(models: readonly Model[], preferredModelId?: string): RepoEvalVariant[] {
  const usable = models.filter((model) => !model.unavailable && Boolean(model.modelId));
  const primary = usable.find((model) => model.modelId === preferredModelId) ?? usable[0];
  if (!primary) return [];
  const labelOf = (model: Model) => model.displayLabel || model.modelId.split("/").pop() || model.modelId;
  const list: RepoEvalVariant[] = [{
    id: "v-1",
    label: labelOf(primary),
    modelId: primary.modelId,
    ...(primary.providerId ? { providerId: primary.providerId } : {}),
    orchestratorGoal: "off",
  }];
  const other = usable.find((model) => model.modelId !== primary.modelId && model.providerId !== primary.providerId)
    ?? usable.find((model) => model.modelId !== primary.modelId);
  if (other) {
    list.push({
      id: "v-2",
      label: labelOf(other),
      modelId: other.modelId,
      ...(other.providerId ? { providerId: other.providerId } : {}),
      orchestratorGoal: "off",
    });
  }
  return list;
}

/** Validate a Replay Lab matrix run before creating any worktrees. */
export function validateReplayLaunch(input: {
  hasWorkspace: boolean;
  isRepository: boolean;
  cases: readonly RepoEvalCase[];
  variants: readonly RepoEvalVariant[];
  spendCapUsd: number | null;
}): string | null {
  if (!input.hasWorkspace) return "Open a workspace to run Replay Lab.";
  if (!input.isRepository) return "Replay Lab needs a Git repository with at least one commit.";
  if (!input.cases.length) return "Select at least one saved eval case to run.";
  if (!input.variants.length || input.variants.length > REPO_EVAL_MAX_VARIANTS) {
    return `Choose between 1 and ${REPO_EVAL_MAX_VARIANTS} variants.`;
  }
  if (input.variants.some((variant) => !variant.modelId.trim())) {
    return "Every variant needs a model selected.";
  }
  if (input.variants.some((variant) => variant.baseRef?.trim() && (variant.baseRef.trim().startsWith("-") || !validSingleLine(variant.baseRef.trim(), REPO_EVAL_BASE_LIMIT)))) {
    return "Variant base ref must be a single valid Git branch, tag, or commit.";
  }
  if (input.spendCapUsd === null || !Number.isFinite(input.spendCapUsd) || input.spendCapUsd <= 0) {
    return "Enter a positive USD spend cap before running Replay Lab.";
  }
  return null;
}

export function totalReplaySpend(cells: readonly RepoEvalCell[]): { totalUsd: number; partialSpend: boolean } {
  let totalUsd = 0;
  let partialSpend = false;
  for (const cell of cells) {
    if (typeof cell.spendUsd === "number" && Number.isFinite(cell.spendUsd)) {
      totalUsd += cell.spendUsd;
    } else if (cell.status === "passed" || cell.status === "failed" || cell.status === "verifying") {
      partialSpend = true;
    }
    if (cell.spendPartial) partialSpend = true;
  }
  return { totalUsd, partialSpend };
}

export function shouldTripReplaySpendCap(run: Pick<RepoEvalRun, "spendCapUsd" | "cells"> | null | undefined): boolean {
  if (!run || run.spendCapUsd == null || !Number.isFinite(run.spendCapUsd) || run.spendCapUsd <= 0) return false;
  return totalReplaySpend(run.cells).totalUsd >= run.spendCapUsd;
}

/** Empirical pass rate, latency, and spend rollup per variant. */
export function summarizeVariantMatrix(run: Pick<RepoEvalRun, "variants" | "cells">): VariantSummary[] {
  return run.variants.map((variant) => {
    const cells = run.cells.filter((cell) => cell.variantId === variant.id);
    const passed = cells.filter((cell) => cell.status === "passed").length;
    const scored = cells.filter((cell) => cell.status === "passed" || cell.status === "failed").length;
    const errors = cells.filter((cell) => cell.status === "error").length;
    const durations = cells.map((cell) => cell.durationMs).filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms));
    const avgDurationMs = durations.length ? Math.round(durations.reduce((sum, ms) => sum + ms, 0) / durations.length) : null;
    const { totalUsd, partialSpend } = totalReplaySpend(cells);
    return {
      variantId: variant.id,
      label: variant.label,
      passed,
      scored,
      errors,
      avgDurationMs,
      totalSpendUsd: totalUsd,
      partialSpend,
    };
  });
}

import type {
  ArenaCandidate,
  ArenaDiffStat,
  ArenaDraftCandidate,
  ArenaPickedHunk,
  ArenaRace,
  GitSnapshot,
  Model,
} from "./types";

/** Bounds and pure helpers for Parallel Worktree Arena races and scorecard ranking. */
export const ARENA_MIN_CANDIDATES = 2;
export const ARENA_MAX_CANDIDATES = 3;
export const ARENA_MAX_VERIFY_COMMAND_BYTES = 512;

/** Compose the turn prompt sent to one worktree candidate. */
export function buildArenaCandidatePrompt(basePrompt: string, sourcePlan?: string, planNote?: string): string {
  const parts: string[] = [basePrompt.trim()];
  if (sourcePlan?.trim()) {
    parts.push(`Approved plan:\n${sourcePlan.trim()}`);
  }
  if (planNote?.trim()) {
    parts.push(`Approach constraint for this candidate:\n${planNote.trim()}`);
  }
  return parts.filter(Boolean).join("\n\n");
}

/** Summarize files and line churn from a git snapshot of a candidate's worktree. */
export function diffStatFromSnapshot(snapshot: Pick<GitSnapshot, "files"> | null | undefined): ArenaDiffStat {
  const files = snapshot?.files ?? [];
  let added = 0;
  let removed = 0;
  for (const file of files) {
    added += Number.isFinite(file.added) ? file.added : 0;
    removed += Number.isFinite(file.removed) ? file.removed : 0;
  }
  return { files: files.length, added, removed };
}

/** Sum estimated USD spend across non-discarded candidates and note if any finished candidate lacks pricing. */
export function computeArenaTotalSpend(candidates: readonly ArenaCandidate[]): { totalUsd: number; hasUnpriced: boolean } {
  let totalUsd = 0;
  let hasUnpriced = false;
  for (const candidate of candidates) {
    if (typeof candidate.estimatedSpendUsd === "number" && Number.isFinite(candidate.estimatedSpendUsd)) {
      totalUsd += candidate.estimatedSpendUsd;
    } else if (candidate.status === "completed" || candidate.status === "verifying") {
      hasUnpriced = true;
    }
    if (candidate.spendPartial) hasUnpriced = true;
  }
  return { totalUsd, hasUnpriced };
}

/** Whether total race spend has reached or exceeded the user's shared USD ceiling. */
export function shouldTripSpendCap(race: Pick<ArenaRace, "spendCapUsd" | "candidates"> | null | undefined): boolean {
  if (!race || race.spendCapUsd == null || !Number.isFinite(race.spendCapUsd) || race.spendCapUsd <= 0) {
    return false;
  }
  const hasRunning = race.candidates.some((candidate) => candidate.status === "pending" || candidate.status === "running");
  if (!hasRunning) return false;
  return computeArenaTotalSpend(race.candidates).totalUsd >= race.spendCapUsd;
}

function rankTier(candidate: ArenaCandidate): number {
  if (candidate.status === "discarded") return 6;
  if (candidate.status === "stopped" || candidate.status === "failed") return 5;
  if (candidate.status === "pending" || candidate.status === "running" || candidate.status === "verifying") return 4;
  if (candidate.verification) {
    return candidate.verification.ok ? 0 : 2;
  }
  return 1;
}

/** Sort candidates from strongest to weakest: verified pass > unverified completed > failed verification > active > stopped/failed > discarded. */
export function rankArenaCandidates(candidates: readonly ArenaCandidate[]): ArenaCandidate[] {
  return [...candidates].sort((a, b) => {
    const tierDiff = rankTier(a) - rankTier(b);
    if (tierDiff !== 0) return tierDiff;
    const spendA = typeof a.estimatedSpendUsd === "number" ? a.estimatedSpendUsd : Number.POSITIVE_INFINITY;
    const spendB = typeof b.estimatedSpendUsd === "number" ? b.estimatedSpendUsd : Number.POSITIVE_INFINITY;
    if (spendA !== spendB) return spendA - spendB;
    const churnA = a.diffStat ? a.diffStat.added + a.diffStat.removed : Number.POSITIVE_INFINITY;
    const churnB = b.diffStat ? b.diffStat.added + b.diffStat.removed : Number.POSITIVE_INFINITY;
    if (churnA !== churnB) return churnA - churnB;
    const durA = typeof a.durationMs === "number" ? a.durationMs : Number.POSITIVE_INFINITY;
    const durB = typeof b.durationMs === "number" ? b.durationMs : Number.POSITIVE_INFINITY;
    return durA - durB;
  });
}

/** Validate Arena launch inputs before minting worktrees or sessions. Returns null when valid. */
export function validateArenaLaunch(input: {
  hasWorkspace: boolean;
  isRepository: boolean;
  prompt: string;
  candidates: readonly { modelId: string }[];
  verifyCommand: string;
  spendCapUsd: number | null;
}): string | null {
  if (!input.hasWorkspace) return "Open a workspace to launch a worktree race.";
  if (!input.isRepository) return "Worktree races need a Git repository with at least one commit.";
  if (!input.prompt.trim()) return "Enter a task prompt to race across models.";
  if (input.candidates.length < ARENA_MIN_CANDIDATES || input.candidates.length > ARENA_MAX_CANDIDATES) {
    return `Choose between ${ARENA_MIN_CANDIDATES} and ${ARENA_MAX_CANDIDATES} candidates.`;
  }
  if (input.candidates.some((candidate) => !candidate.modelId.trim())) {
    return "Every candidate needs a model selected.";
  }
  const verify = input.verifyCommand.trim();
  if (verify) {
    if (verify.length > ARENA_MAX_VERIFY_COMMAND_BYTES) {
      return `Verification command must be at most ${ARENA_MAX_VERIFY_COMMAND_BYTES} characters.`;
    }
    if (/[\u0000-\u001f\u007f-\u009f]/.test(verify)) {
      return "Verification command must be a single line without control characters.";
    }
  }
  if (input.spendCapUsd !== null && (!Number.isFinite(input.spendCapUsd) || input.spendCapUsd <= 0)) {
    return "Spend cap must be a positive USD amount or left blank.";
  }
  return null;
}

function modelLabel(model: Model): string {
  const short = model.displayLabel?.trim() || model.modelId.split("/").pop() || model.modelId;
  return short.slice(0, 40);
}

/** Pick 2 initial candidates, preferring distinct providers when multiple models exist. */
export function defaultArenaCandidates(models: readonly Model[], currentModelId?: string): ArenaDraftCandidate[] {
  const usable = models.filter((model) => !model.unavailable && Boolean(model.modelId));
  if (!usable.length) {
    return [
      { label: "Candidate A", modelId: currentModelId ?? "", planNote: "" },
      { label: "Candidate B", modelId: currentModelId ?? "", planNote: "" },
    ];
  }
  const first = (currentModelId ? usable.find((m) => m.modelId === currentModelId) : undefined)
    ?? usable.find((m) => m.isActive || m.isDefault)
    ?? usable[0];
  const distinctProvider = usable.find((m) => m.modelId !== first.modelId && m.providerId && m.providerId !== first.providerId);
  const distinctModel = distinctProvider ?? usable.find((m) => m.modelId !== first.modelId);
  if (distinctModel) {
    return [
      { label: modelLabel(first), modelId: first.modelId, ...(first.providerId ? { providerId: first.providerId } : {}), planNote: "" },
      { label: modelLabel(distinctModel), modelId: distinctModel.modelId, ...(distinctModel.providerId ? { providerId: distinctModel.providerId } : {}), planNote: "" },
    ];
  }
  return [
    { label: `${modelLabel(first)} · Plan A`, modelId: first.modelId, ...(first.providerId ? { providerId: first.providerId } : {}), planNote: "Minimal, localized change." },
    { label: `${modelLabel(first)} · Plan B`, modelId: first.modelId, ...(first.providerId ? { providerId: first.providerId } : {}), planNote: "Focus on clean decomposition and edge cases." },
  ];
}

/** Stable identifier for one cherry-picked file or hunk from a worktree grant. */
export function arenaPickKey(grantId: string, path: string, hunk: number | null): string {
  return `${grantId}:${path}:${hunk == null ? "file" : hunk}`;
}

/** Whether a candidate hunk (or its entire parent file) has already been cherry-picked. */
export function isArenaHunkPicked(
  picked: Readonly<Record<string, ArenaPickedHunk>>,
  grantId: string,
  path: string,
  hunk: number | null,
): boolean {
  if (Object.prototype.hasOwnProperty.call(picked, arenaPickKey(grantId, path, hunk))) return true;
  if (hunk != null && Object.prototype.hasOwnProperty.call(picked, arenaPickKey(grantId, path, null))) return true;
  return false;
}

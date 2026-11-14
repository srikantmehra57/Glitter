import { DEFAULT_HARNESS_LIMITS, HARNESS_LIMITS_BOUNDS, type HarnessLimits } from "./types";

const clamp = (value: unknown, key: keyof HarnessLimits): number => {
  const { min, max } = HARNESS_LIMITS_BOUNDS[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_HARNESS_LIMITS[key];
  return Math.min(max, Math.max(min, Math.floor(value)));
};

/**
 * Clamp a persisted or typed run-limits document to the bounds the desktop
 * DTO, the bridge and Settings all enforce. Unknown or invalid values fall
 * back to the default, so a corrupt `glitter.json` still opens the app.
 */
export function normalizeHarnessLimits(value: unknown): HarnessLimits {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    maxSteps: clamp(source.maxSteps, "maxSteps"),
    maxSubagentSteps: clamp(source.maxSubagentSteps, "maxSubagentSteps"),
    approvalTtlMs: clamp(source.approvalTtlMs, "approvalTtlMs"),
    retryElapsedMs: clamp(source.retryElapsedMs, "retryElapsedMs"),
  };
}

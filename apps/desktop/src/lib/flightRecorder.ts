import { stepFromItem } from "./agent";
import { humanizeToolName, summarizeArgs } from "./format";
import { stuckCodes, stuckLesson } from "./lessons";
import type { ModelCall, OrchestratorRoute, ToolStepSnapshot, TranscriptItem, TurnSnapshot } from "./types";

export type FlightStep = {
  index: number;
  itemId: string;
  state: ToolStepSnapshot["state"];
  createdAt: number;
  label: string;
  detail: string;
  toolName: string;
  path?: string;
  command?: string;
  output?: string;
  error?: string;
  exitCode?: number;
  durationMs?: number;
};

/** Ordered step checkpoints for a turn, enriched with transcript item details. */
export function buildFlightSteps(
  snapshot: TurnSnapshot | undefined,
  items: readonly TranscriptItem[],
): FlightStep[] {
  const recorded = [...(snapshot?.steps ?? [])].sort((a, b) => (a.createdAt - b.createdAt) || a.itemId.localeCompare(b.itemId));
  if (!recorded.length) return [];
  const byId = new Map<string, TranscriptItem>();
  for (const item of items) byId.set(item.itemId, item);
  return recorded.map((entry, index) => {
    const item = byId.get(entry.itemId);
    const derived = item ? stepFromItem(item) : undefined;
    const toolName = item ? humanizeToolName(item.tool ?? "", item.kind) : "Tool call";
    const path = derived?.path;
    const command = derived?.command ?? item?.commandText;
    const detail = path || command || (item ? summarizeArgs(item.tool ?? "", item.args) : "");
    return {
      index,
      itemId: entry.itemId,
      state: entry.state,
      createdAt: entry.createdAt,
      label: toolName,
      detail,
      toolName,
      ...(path ? { path } : {}),
      ...(command ? { command } : {}),
      ...(item?.visibleOutput ? { output: item.visibleOutput } : {}),
      ...(item?.failureReason ? { error: item.failureReason } : {}),
      ...(item?.exitCode != null ? { exitCode: item.exitCode } : {}),
      ...(item?.durationMs != null ? { durationMs: item.durationMs } : {}),
    };
  });
}

/** Human-readable stuck-detector signals recorded on the turn's route, if any. */
export function flightStuckSignals(route: OrchestratorRoute | undefined): Array<{ code: string; label: string }> {
  return stuckCodes(route?.reasonCodes).map((code) => ({
    code,
    label: stuckLesson([code])?.title ?? code.replace(/-/g, " "),
  }));
}

/**
 * Total model tokens and call count attributed to the turn's route (when
 * available). Tool checkpoints share a round-trip with sibling calls, so
 * individual tool rows never fabricate per-tool token splits.
 */
export function flightTurnUsage(
  turnCalls: readonly ModelCall[] | undefined,
  route: OrchestratorRoute | undefined,
): { calls: number; inputTokens: number; outputTokens: number; cachedTokens: number; durationMs: number } | null {
  if (!turnCalls?.length || !route?.routeId) return null;
  const matched = turnCalls.filter((call) => call.routeId === route.routeId);
  if (!matched.length) return null;
  return {
    calls: matched.length,
    inputTokens: matched.reduce((sum, call) => sum + (call.inputTokens ?? 0), 0),
    outputTokens: matched.reduce((sum, call) => sum + (call.outputTokens ?? 0), 0),
    cachedTokens: matched.reduce((sum, call) => sum + (call.cachedTokens ?? 0), 0),
    durationMs: matched.reduce((sum, call) => sum + (call.durationMs ?? 0), 0),
  };
}

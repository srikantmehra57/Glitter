import { describe, expect, it } from "vitest";
import { buildFlightSteps, flightStuckSignals, flightTurnUsage } from "./flightRecorder";
import type { ModelCall, OrchestratorRoute, TranscriptItem, TurnSnapshot } from "./types";

describe("flightRecorder", () => {
  it("joins ordered step snapshots with transcript items", () => {
    const snapshot: TurnSnapshot = {
      snapshotId: "snap-1",
      sessionId: "s1",
      turnId: "t1",
      state: "ready",
      files: ["a.ts", "b.ts"],
      reason: null,
      createdAt: 10,
      steps: [
        { itemId: "s1:t1:tool:c2", state: "ready", createdAt: 20 },
        { itemId: "s1:t1:tool:c1", state: "ready", createdAt: 10 },
      ],
    };
    const items: TranscriptItem[] = [
      { itemId: "s1:t1:tool:c1", kind: "fileEdit", status: "completed", tool: "edit_file", args: JSON.stringify({ path: "a.ts" }), durationMs: 42 },
      { itemId: "s1:t1:tool:c2", kind: "command", status: "completed", tool: "bash", commandText: "npm test", exitCode: 0, visibleOutput: "ok\n" },
    ];
    const steps = buildFlightSteps(snapshot, items);
    expect(steps.map((step) => [step.index, step.itemId, step.detail, step.exitCode])).toEqual([
      [0, "s1:t1:tool:c1", "a.ts", undefined],
      [1, "s1:t1:tool:c2", "npm test", 0],
    ]);
    expect(steps[1].output).toBe("ok\n");
  });

  it("extracts deduplicated stuck signals and route-level turn usage", () => {
    const route = {
      routeId: "r1",
      reasonCodes: ["stuck:repeat-call", "review:pass", "stuck:repeat-call", "stuck:check-fail"],
    } as unknown as OrchestratorRoute;
    expect(flightStuckSignals(route).map((entry) => entry.code)).toEqual(["repeat-call", "check-fail"]);
    const calls: ModelCall[] = [
      { at: 1, providerId: "anthropic", routeId: "r1", modelId: "m", inputTokens: 100, cachedTokens: 20, outputTokens: 30, durationMs: 500, toolCalls: 1 },
      { at: 2, providerId: "anthropic", routeId: "r1", modelId: "m", inputTokens: 50, cachedTokens: 0, outputTokens: 10, durationMs: 250, toolCalls: 0 },
      { at: 3, providerId: "anthropic", routeId: "r2", modelId: "m", inputTokens: 999, cachedTokens: 0, outputTokens: 999, durationMs: 999, toolCalls: 0 },
    ];
    expect(flightTurnUsage(calls, route)).toEqual({ calls: 2, inputTokens: 150, outputTokens: 40, cachedTokens: 20, durationMs: 750 });
    expect(flightTurnUsage(calls, undefined)).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  draftEvalFromTurn,
  normalizeRepoEvals,
  shouldTripReplaySpendCap,
  summarizeVariantMatrix,
  validateReplayLaunch,
  validateRepoEvalCase,
} from "./repoEvals";
import type { TranscriptItem } from "./types";

describe("repoEvals", () => {
  it("normalizes bounded eval cases and rejects malformed or multi-line commands", () => {
    const valid = {
      id: "e1",
      workspacePath: "/repo",
      title: "  Fix empty input  ",
      prompt: "Handle empty input.",
      baseCommit: "main",
      verifyCommand: "npm test",
      createdAt: 100,
    };
    const bad = [
      { ...valid, id: "e2", verifyCommand: "npm test\nrm -rf /" },
      { ...valid, id: "e3", workspacePath: "relative/path" },
      { ...valid, id: "e4", baseCommit: "--bad" },
      { ...valid, id: "e1" },
    ];
    expect(normalizeRepoEvals([valid, ...bad])).toEqual([{
      id: "e1",
      workspacePath: "/repo",
      title: "Fix empty input",
      prompt: "Handle empty input.",
      baseCommit: "main",
      verifyCommand: "npm test",
      createdAt: 100,
    }]);
    expect(validateRepoEvalCase({ title: "", prompt: "p", baseCommit: "", verifyCommand: "npm test" })).toMatch(/title/i);
    expect(validateRepoEvalCase({ title: "t", prompt: "p", baseCommit: "", verifyCommand: "a\nb" })).toMatch(/single line/i);
  });

  it("drafts a case from a turn using Done contract check first, else last shell command", () => {
    const items: TranscriptItem[] = [
      { itemId: "u1", turnId: "t1", kind: "userMessage", status: "completed", text: "Fix parseList\nKeep other behavior." },
      { itemId: "c1", turnId: "t1", kind: "command", status: "completed", commandText: "node --test" },
    ];
    const fromCmd = draftEvalFromTurn({ workspacePath: "/repo", sessionId: "s1", turnId: "t1", items, headCommit: "main" });
    expect(fromCmd.title).toBe("Fix parseList");
    expect(fromCmd.prompt).toContain("Keep other behavior.");
    expect(fromCmd.baseCommit).toBe("main");
    expect(fromCmd.verifyCommand).toBe("node --test");

    const fromContract = draftEvalFromTurn({
      workspacePath: "/repo",
      sessionId: "s1",
      turnId: "t1",
      items,
      doneContract: { enabled: true, checks: ["npm run verify"], protectedUntouched: true, maxChangedFiles: null, noNewBrowserErrors: false },
    });
    expect(fromContract.verifyCommand).toBe("npm run verify");
  });

  it("validates launch spend caps and summarizes variant pass rates, latency, and spend", () => {
    const evalCase = { id: "e1", workspacePath: "/repo", title: "T", prompt: "P", baseCommit: "", verifyCommand: "npm test", createdAt: 1 };
    const variants = [
      { id: "v1", label: "A", modelId: "m1" },
      { id: "v2", label: "B", modelId: "m2" },
    ];
    expect(validateReplayLaunch({ hasWorkspace: true, isRepository: true, cases: [evalCase], variants, spendCapUsd: null })).toMatch(/spend cap/i);
    expect(validateReplayLaunch({ hasWorkspace: true, isRepository: false, cases: [evalCase], variants, spendCapUsd: 1 })).toMatch(/Git repository/i);
    expect(validateReplayLaunch({ hasWorkspace: true, isRepository: true, cases: [evalCase], variants, spendCapUsd: 1 })).toBeNull();

    const cells = [
      { caseId: "e1", variantId: "v1", status: "passed" as const, durationMs: 100, spendUsd: 0.4 },
      { caseId: "e1", variantId: "v2", status: "failed" as const, durationMs: 300, spendUsd: 0.7, spendPartial: true },
    ];
    expect(shouldTripReplaySpendCap({ spendCapUsd: 1, cells })).toBe(true);
    expect(summarizeVariantMatrix({ variants, cells })).toEqual([
      { variantId: "v1", label: "A", passed: 1, scored: 1, errors: 0, avgDurationMs: 100, totalSpendUsd: 0.4, partialSpend: false },
      { variantId: "v2", label: "B", passed: 0, scored: 1, errors: 0, avgDurationMs: 300, totalSpendUsd: 0.7, partialSpend: true },
    ]);
  });
});

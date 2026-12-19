import { describe, expect, it } from "vitest";
import { HARNESS_HOOK_LIMIT, harnessHookProblem, normalizeHarnessHooks } from "./harnessHooks";

describe("normalizeHarnessHooks", () => {
  it("keeps valid hooks in order, drops invalid and duplicates, and caps the count", () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ tool: "bash", command: `echo ${index}` }));
    const result = normalizeHarnessHooks([
      { tool: "edit_file", command: "npm run format" },
      { tool: "", command: "x" },
      { tool: "bash", command: "   " },
      { tool: "edit_file", command: "npm run format" },
      ...many,
    ]);
    expect(result[0]).toEqual({ tool: "edit_file", command: "npm run format" });
    expect(result.length).toBe(HARNESS_HOOK_LIMIT);
  });

  it("allows newlines and tabs in a command but refuses other control characters", () => {
    expect(harnessHookProblem({ tool: "bash", command: "echo a\necho b\t" })).toBeNull();
    expect(harnessHookProblem({ tool: "bash", command: "echo\u0000" })).toMatch(/control characters/);
    expect(harnessHookProblem({ tool: "ba\u0000sh", command: "x" })).toMatch(/control characters/);
  });

  it("requires a tool and a command", () => {
    expect(harnessHookProblem({ tool: "", command: "x" })).toMatch(/Name the tool/);
    expect(harnessHookProblem({ tool: "bash", command: "" })).toMatch(/Write the command/);
  });

  it("returns empty for non-arrays", () => {
    expect(normalizeHarnessHooks(undefined)).toEqual([]);
    expect(normalizeHarnessHooks("x")).toEqual([]);
  });
});
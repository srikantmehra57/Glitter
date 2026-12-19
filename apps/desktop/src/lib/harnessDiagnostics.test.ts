import { describe, expect, it } from "vitest";
import {
  HARNESS_DIAGNOSTIC_RULES_LIMIT,
  harnessDiagnosticProblem,
  normalizeHarnessDiagnostics,
} from "./harnessDiagnostics";

describe("normalizeHarnessDiagnostics", () => {
  it("stays disabled unless explicitly enabled", () => {
    expect(normalizeHarnessDiagnostics(undefined)).toEqual({ enabled: false, rules: [] });
    expect(normalizeHarnessDiagnostics("x")).toEqual({ enabled: false, rules: [] });
    expect(normalizeHarnessDiagnostics({ rules: [{ extensions: [".ts"], command: "tsc" }] })).toEqual({ enabled: false, rules: [] });
    const rules = [{ extensions: [".ts"], command: "tsc" }];
    expect(normalizeHarnessDiagnostics({ enabled: false, rules })).toEqual({ enabled: false, rules });
  });

  it("keeps valid rules in order, lowercases extensions, drops invalid and duplicates, and caps the count", () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ extensions: [".ts"], command: `echo ${index}` }));
    const result = normalizeHarnessDiagnostics({ enabled: true, rules: [
      { extensions: [".TS", ".tsx"], command: "  npm run typecheck  " },
      { extensions: [], command: "x" },
      { extensions: [".ts"], command: "   " },
      { extensions: [".ts"], command: "npm run typecheck" },
      ...many,
    ] });
    expect(result.enabled).toBe(true);
    expect(result.rules[0]).toEqual({ extensions: [".ts", ".tsx"], command: "npm run typecheck" });
    expect(result.rules.length).toBe(HARNESS_DIAGNOSTIC_RULES_LIMIT);
  });

  it("allows newlines and tabs in a command but refuses other control characters", () => {
    expect(harnessDiagnosticProblem({ extensions: [".ts"], command: "echo a\necho b\t" })).toBeNull();
    expect(harnessDiagnosticProblem({ extensions: [".ts"], command: "echo\u0000" })).toMatch(/control characters/);
    expect(harnessDiagnosticProblem({ extensions: [".t\u0000s"], command: "x" })).toMatch(/control characters/);
  });

  it("requires dot-prefixed extensions and a command", () => {
    expect(harnessDiagnosticProblem({ extensions: [], command: "x" })).toMatch(/at least one file extension/);
    expect(harnessDiagnosticProblem({ extensions: ["ts"], command: "x" })).toMatch(/starts with a dot/);
    expect(harnessDiagnosticProblem({ extensions: [".ts"], command: "" })).toMatch(/Write the command/);
  });
});

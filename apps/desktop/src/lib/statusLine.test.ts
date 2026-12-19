import { describe, expect, it } from "vitest";
import {
  STATUS_LINE_COMMAND_LENGTH,
  STATUS_LINE_OUTPUT_MAX,
  formatStatusLine,
  normalizeStatusLineCommand,
  normalizeStatusLineFields,
  sanitizeStatusLineOutput,
  statusLineCommandProblem,
} from "./statusLine";

describe("statusLine", () => {
  it("joins the enabled fields in display order", () => {
    expect(formatStatusLine(["cost", "model"], { model: "Sonnet 5", cost: "$0.42" })).toBe("Sonnet 5 · $0.42");
    expect(formatStatusLine(["context", "branch"], { contextPercent: 37.4, branch: "main" })).toBe("37% context · main");
  });

  it("shows a placeholder for a field with no known value, never an error", () => {
    expect(formatStatusLine(["model", "branch", "cost"], { model: "Sonnet 5" })).toBe("Sonnet 5 · — · —");
    expect(formatStatusLine(["context"], {})).toBe("—");
    expect(formatStatusLine(["limits"], { limits: "" })).toBe("—");
  });

  it("renders nothing when no field is enabled", () => {
    expect(formatStatusLine([], { model: "Sonnet 5" })).toBe("");
    expect(formatStatusLine(["bogus" as never], { model: "Sonnet 5" })).toBe("");
  });

  it("normalizes: known fields only, in order, each once", () => {
    expect(normalizeStatusLineFields(["branch", "model", "branch", "nope", 7])).toEqual(["model", "branch"]);
    expect(normalizeStatusLineFields(undefined)).toEqual([]);
    expect(normalizeStatusLineFields("model")).toEqual([]);
  });

  it("validates and normalizes status-line commands", () => {
    expect(statusLineCommandProblem("")).toBeNull();
    expect(statusLineCommandProblem("   ")).toBeNull();
    expect(statusLineCommandProblem("git rev-parse --short HEAD")).toBeNull();
    expect(statusLineCommandProblem("echo a\necho b")).toMatch(/single line/i);
    expect(statusLineCommandProblem("x".repeat(STATUS_LINE_COMMAND_LENGTH + 1))).toMatch(/512 bytes/);
    expect(normalizeStatusLineCommand("  git status --short  ")).toBe("git status --short");
    expect(normalizeStatusLineCommand("   ")).toBeUndefined();
    expect(normalizeStatusLineCommand("echo a\necho b")).toBeUndefined();
  });

  it("sanitizes command output to one clean line capped at 120 chars", () => {
    expect(sanitizeStatusLineOutput("\u001b[32m\n  ok   123 \u001b[0m\nsecond line")).toBe("ok 123");
    const long = sanitizeStatusLineOutput("a".repeat(STATUS_LINE_OUTPUT_MAX + 20));
    expect(long.length).toBe(STATUS_LINE_OUTPUT_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it("appends sanitized command output or a placeholder when a command is configured", () => {
    expect(formatStatusLine([], { commandText: "v1.2.0" }, { hasCommand: true })).toBe("v1.2.0");
    expect(formatStatusLine([], { commandText: null }, { hasCommand: true })).toBe("—");
    expect(formatStatusLine(["model"], { model: "Sonnet 5", commandText: "clean" }, { hasCommand: true })).toBe("Sonnet 5 · clean");
    expect(formatStatusLine(["model"], { model: "Sonnet 5", commandText: "" }, { hasCommand: true })).toBe("Sonnet 5 · —");
  });
});

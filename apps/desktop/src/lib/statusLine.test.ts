import { describe, expect, it } from "vitest";
import { formatStatusLine, normalizeStatusLineFields } from "./statusLine";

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
});

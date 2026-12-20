import { describe, expect, it } from "vitest";
import { extensionOf, lessonTrend, lineCommentLesson, normalizeLessonLedger, recordLesson, recordStuck, resendLesson, ruleDraft, stuckCodes, stuckLesson } from "./lessons";

const comment = (path: string, text: string) => ({ id: path, path, line: 1, removed: false, context: "@@", text });

describe("lesson drafts", () => {
  it("drafts from line comments in the user's own words", () => {
    const draft = lineCommentLesson([comment("src/a.ts", "  Use the shared logger here.\nNot console.log."), comment("src/b.ts", "Same here")]);
    expect(draft).toEqual({
      source: "lineComments",
      title: "Use the shared logger here.",
      content: "In src/a.ts: Use the shared logger here.\nNot console.log.\nIn src/b.ts: Same here",
      kind: "preference",
      path: "src/a.ts",
    });
    expect(lineCommentLesson([comment("x", "   ")])).toBeUndefined();
  });

  it("drafts from a resent message and from stuck codes", () => {
    expect(resendLesson("\n Use pnpm, not npm.\nAlways.")).toMatchObject({ source: "resend", title: "Use pnpm, not npm.", content: "Use pnpm, not npm.\nAlways." });
    expect(resendLesson("   ")).toBeUndefined();
    expect(stuckCodes(["plan", "stuck:check-failed-twice", "consult:auto:check-failed-twice", "stuck:check-failed-twice", "stuck:no-progress"])).toEqual(["check-failed-twice", "no-progress"]);
    const stuck = stuckLesson(["check-failed-twice"]);
    expect(stuck).toMatchObject({ source: "stuck", kind: "pitfall", title: "The agent had a check fail twice after edits" });
    expect(stuck?.content).toMatch(/What got it unstuck: $/);
  });

  it("drafts a rule and an extension from a path, and refuses odd ones", () => {
    expect(ruleDraft("src/generated/api.ts")).toBe("Edit(src/generated/api.ts)");
    expect(ruleDraft("a(b).ts")).toBeUndefined();
    expect(extensionOf("src/App.TSX")).toBe(".tsx");
    expect(extensionOf("Makefile")).toBeUndefined();
  });
});

describe("the lesson ledger", () => {
  const day = 24 * 60 * 60 * 1000;
  it("compares stuck signals before the first lesson with those since", () => {
    let ledger = recordStuck({}, "/repo", 1 * day, 2);
    ledger = recordStuck(ledger, "/repo", 5 * day, 3);
    expect(lessonTrend(ledger, "/repo", 6 * day)).toBeUndefined();
    ledger = recordLesson(ledger, "/repo", 10 * day);
    ledger = recordStuck(ledger, "/repo", 12 * day, 1);
    ledger = recordStuck(ledger, "/repo", 13 * day, 0);
    expect(lessonTrend(ledger, "/repo", 14 * day)).toEqual({ before: 5, since: 1, days: 4, lessons: 1 });
  });

  it("drops malformed entries when loaded", () => {
    expect(normalizeLessonLedger({ "/repo": { lessons: [1, "x"], stuck: [[2, 1], [3, -1], "bad"] }, relative: { lessons: [1] } })).toEqual({ "/repo": { lessons: [1], stuck: [[2, 1]] } });
  });
});

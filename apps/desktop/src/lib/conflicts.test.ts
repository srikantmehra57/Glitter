import { describe, expect, it } from "vitest";
import { parseConflictHunks } from "./conflicts";

const SAMPLE = [
  "before",
  "<<<<<<< HEAD",
  "ours one",
  "ours two",
  "=======",
  "theirs one",
  ">>>>>>> side",
  "middle",
  "<<<<<<< HEAD",
  "ours a",
  "||||||| base",
  "base a",
  "=======",
  "theirs a",
  ">>>>>>> side",
  "after",
].join("\n");

describe("parseConflictHunks", () => {
  it("lists both hunks with their sides and line numbers", () => {
    const hunks = parseConflictHunks(SAMPLE);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({ index: 0, line: 2, ours: ["ours one", "ours two"], theirs: ["theirs one"] });
    expect(hunks[0].base).toBeUndefined();
    expect(hunks[1]).toMatchObject({ index: 1, line: 9, ours: ["ours a"], base: ["base a"], theirs: ["theirs a"] });
  });

  it("returns nothing for a clean file", () => {
    expect(parseConflictHunks("a\nb\n=======\n")).toEqual([]);
    expect(parseConflictHunks("")).toEqual([]);
  });

  it("still lists an unterminated hunk rather than hiding it", () => {
    const hunks = parseConflictHunks("<<<<<<< HEAD\nours\n");
    expect(hunks).toHaveLength(1);
    expect(hunks[0].ours).toEqual(["ours"]);
  });
});

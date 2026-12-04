import { describe, expect, it } from "vitest";
import { FINISH_MS, FRESH_MS, freshFrom, MIN_CPS, revealStep, stableMarkdown } from "./streamText";

/** Run the reveal frame by frame until it stops moving or the time runs out. */
function play(text: string, done: boolean, ms: number, frame = 16) {
  let shown = 0;
  const lengths: number[] = [];
  for (let at = 0; at < ms; at += frame) {
    shown = revealStep(text, shown, frame, done);
    lengths.push(shown);
  }
  return { shown, lengths };
}

describe("revealStep", () => {
  const text = "The quick brown fox jumps over the lazy dog and keeps on running far away.";

  it("never goes backwards and never passes the text", () => {
    const { lengths } = play(text, false, 3000);
    for (let index = 1; index < lengths.length; index += 1) expect(lengths[index]).toBeGreaterThanOrEqual(lengths[index - 1]);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(text.length);
  });

  it("stops on word boundaries, so a word appears whole", () => {
    const { lengths } = play(text, true, 2000);
    for (const length of new Set(lengths)) {
      if (length === text.length) continue;
      expect(/\s/.test(text[length]) || /\s/.test(text[length - 1])).toBe(true);
    }
  });

  it("moves at least at the reading pace and drains a backlog quickly", () => {
    const short = revealStep("a b c d e f g h i j k l m n o p", 0, 100, false);
    expect(short).toBeGreaterThanOrEqual(Math.floor((MIN_CPS * 100) / 1000) - 1);
    const long = "word ".repeat(400);
    // Two thousand characters at once are caught up in about two seconds, not at the reading pace.
    expect(play(long, false, 2200).shown).toBe(long.length);
    expect(play(long, false, 400).shown).toBeGreaterThan(long.length / 2);
  });

  it("finishes what is left soon after the stream ends", () => {
    const long = "word ".repeat(200).trim();
    expect(play(long, true, 800).shown).toBe(long.length);
    expect(play(long, true, FINISH_MS).shown).toBeGreaterThan(long.length / 2);
  });

  it("holds back a word that may still be arriving", () => {
    expect(revealStep("Hello wor", 6, 1000, false)).toBe(6);
    expect(revealStep("Hello wor", 6, 1000, true)).toBe(9);
  });
});

describe("stableMarkdown", () => {
  it("closes an open code fence so code renders as code from its first line", () => {
    expect(stableMarkdown("Look:\n\n```ts\nconst a = 1")).toBe("Look:\n\n```ts\nconst a = 1\n```");
    expect(stableMarkdown("Look:\n\n```ts")).toBe("Look:\n\n```ts\n```");
  });

  it("holds back a half-typed closing fence", () => {
    expect(stableMarkdown("```\ncode\n``")).toBe("```\ncode\n\n```");
  });

  it("leaves a finished fence alone", () => {
    expect(stableMarkdown("```\ncode\n```\n\nAfter")).toBe("```\ncode\n```\n\nAfter");
  });

  it("holds back a line that is only a block marker", () => {
    expect(stableMarkdown("Intro\n\n## ")).toBe("Intro\n\n");
    expect(stableMarkdown("Intro\n\n- ")).toBe("Intro\n\n");
    expect(stableMarkdown("Intro\n\n2.")).toBe("Intro\n\n");
  });

  it("shows a table only once its rule is in, and only complete rows", () => {
    expect(stableMarkdown("Intro\n\n| a | b |\n| --")).toBe("Intro\n\n");
    expect(stableMarkdown("Intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 |")).toBe("Intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n");
  });

  it("holds back a second table's header even after an earlier table is complete", () => {
    expect(stableMarkdown("| a | b |\n| --- | --- |\n| 1 | 2 |\n\nIntro\n\n| c | d |\n| --")).toBe("| a | b |\n| --- | --- |\n| 1 | 2 |\n\nIntro\n\n");
  });

  it("closes bold and inline code left open in the last paragraph", () => {
    expect(stableMarkdown("This is **bold")).toBe("This is **bold**");
    expect(stableMarkdown("Run `npm")).toBe("Run `npm`");
    expect(stableMarkdown("Done **here** and `x`")).toBe("Done **here** and `x`");
  });

  it("only changes the tail", () => {
    const text = "One **two** three\n\nFour `five`\n\n- six\n- sev";
    expect(stableMarkdown(text).startsWith(text.slice(0, text.lastIndexOf("\n")))).toBe(true);
  });
});

describe("freshFrom", () => {
  it("is the length revealed a fade ago", () => {
    const history = [{ at: 0, length: 10 }, { at: 200, length: 20 }, { at: 400, length: 30 }];
    expect(freshFrom(history, 100, 5)).toBe(5);
    expect(freshFrom(history, FRESH_MS + 10, 5)).toBe(10);
    expect(freshFrom(history, FRESH_MS + 410, 5)).toBe(30);
  });
});

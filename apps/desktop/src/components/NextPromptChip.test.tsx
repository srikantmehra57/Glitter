import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";
import { NextPromptChip, nextPromptFor } from "./NextPromptChip";

describe("nextPromptFor", () => {
  it("only follows a completed turn", () => {
    expect(nextPromptFor(undefined)).toBe("");
    expect(nextPromptFor({ lastOutcome: "failed", lastReplyText: "tests" })).toBe("");
    expect(nextPromptFor({ lastOutcome: "completed" })).toBe("Continue");
  });

  it("picks the natural follow-up from what the turn mentioned", () => {
    expect(nextPromptFor({ lastOutcome: "completed", lastReplyText: "I added the tests." })).toBe("Run the tests and fix anything that fails.");
    expect(nextPromptFor({ lastOutcome: "completed", lastReplyText: "Committed the fix." })).toBe("Show me the diff and check nothing unintended is included.");
  });
});

describe("NextPromptChip", () => {
  it("fills the draft on click and never sends", () => {
    resetStore();
    seedStore({ composer: "" });
    render(<NextPromptChip turnId="t1" prompt="Run the tests." />);
    fireEvent.click(screen.getByRole("button", { name: /Run the tests/ }));
    expect(useAppStore.getState().composer).toBe("Run the tests.");
  });

  it("dismisses for that turn only", () => {
    resetStore();
    seedStore({ composer: "" });
    const { rerender } = render(<NextPromptChip turnId="t1" prompt="Continue" />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss suggested next prompt" }));
    expect(screen.queryByRole("group", { name: "Suggested next prompt" })).not.toBeInTheDocument();
    rerender(<NextPromptChip turnId="t2" prompt="Continue" />);
    expect(screen.getByRole("group", { name: "Suggested next prompt" })).toBeInTheDocument();
  });
});

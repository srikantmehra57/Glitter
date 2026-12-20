import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DoneReceiptCard } from "./DoneReceiptCard";
import { doneReceiptOf } from "../lib/doneReceipt";
import type { TranscriptItem } from "../lib/types";

const item = (receipt: unknown, status = "failed") => ({ itemId: "t1:done", kind: "doneReceipt", status, turnId: "t1", receipt }) as unknown as TranscriptItem;
const notDone = {
  ok: false,
  rounds: 2,
  gates: [
    { gate: "protectedUntouched", label: "Protected files untouched", ok: true, detail: "No protected file was edited." },
    { gate: "check", label: "npm test", ok: false, detail: "Exited 1.", durationMs: 1200, output: "1 failing" },
  ],
  files: [{ path: "src/a.ts", added: 3, removed: 1 }],
  markdown: "## Not done: Fix it",
};

describe("doneReceiptOf", () => {
  it("reads a receipt and drops what is malformed", () => {
    const receipt = doneReceiptOf(item({ ...notDone, gates: [...notDone.gates, { gate: "unknown", label: "x", ok: true }, "junk"], files: [...notDone.files, { path: 7 }] }));
    expect(receipt?.gates.map((gate) => gate.label)).toEqual(["Protected files untouched", "npm test"]);
    expect(receipt?.files).toEqual([{ path: "src/a.ts", added: 3, removed: 1 }]);
    expect(doneReceiptOf(item({ ok: "yes", markdown: "" }))).toBeUndefined();
    expect(doneReceiptOf({ itemId: "x", kind: "agentMessage" } as TranscriptItem)).toBeUndefined();
  });
});

describe("DoneReceiptCard", () => {
  it("opens a Not done receipt with its failing output and copies the summary", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<DoneReceiptCard receipt={doneReceiptOf(item(notDone))!} />);
    expect(screen.getByRole("heading", { name: "Not done: 1 of 2 checks failed" })).toBeInTheDocument();
    expect(screen.getByText("1 failing")).toBeInTheDocument();
    expect(screen.getByText(/2 extra rounds/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy as Markdown" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("## Not done: Fix it"));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("lists the Blind reviewer's verdicts as its judgment, apart from the checks", () => {
    const audit = { modelId: "openai/gpt-5", criteria: [
      { criterion: "Empty input returns []", verdict: "met", evidence: "src/parse.ts adds the guard." },
      { criterion: "npm test passes", verdict: "unmet", evidence: "npm test exited 1." },
      { criterion: "Docs mention it", verdict: "unverified", evidence: "No file covers it." },
      { criterion: "Bad", verdict: "probably", evidence: "x" },
    ] };
    const receipt = doneReceiptOf(item({ ...notDone, audit }))!;
    expect(receipt.audit?.criteria.map((entry) => entry.verdict)).toEqual(["met", "unmet", "unverified"]);
    expect(doneReceiptOf(item({ ...notDone, audit: { modelId: "openai/gpt-5", criteria: [] } }))?.audit).toBeUndefined();
    render(<DoneReceiptCard receipt={receipt} />);
    expect(screen.getByText(/Acceptance criteria · judged by .*, not a check/)).toBeInTheDocument();
    const criteria = screen.getByRole("list", { name: "Acceptance criteria" });
    expect(criteria.querySelectorAll("li")).toHaveLength(3);
    expect(screen.getByLabelText("Not met")).toBeInTheDocument();
    expect(screen.getByLabelText("Not verified")).toBeInTheDocument();
    expect(screen.getByText(/Not met · npm test exited 1\./)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Gates" }).querySelectorAll("li")).toHaveLength(2);
  });

  it("keeps a Done receipt folded until asked", () => {
    render(<DoneReceiptCard receipt={doneReceiptOf(item({ ...notDone, ok: true, rounds: 0, gates: [notDone.gates[0]] }, "completed"))!} />);
    expect(screen.getByRole("heading", { name: "Done contract met" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show details" })).toHaveAttribute("aria-expanded", "false");
  });
});

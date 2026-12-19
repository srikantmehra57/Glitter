import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "./Composer";
import { HandoffDialog } from "./HandoffDialog";
import { ThreadSuggestionCard } from "./ThreadSuggestionCard";
import { AgentTimeline } from "./AgentTimeline";
import { useAppStore } from "../lib/store";
import { openHandoff, usePromptCraft } from "../lib/handoff";
import { resetStore, seedStore } from "../test/store";
import type { Thread, TranscriptItem } from "../lib/types";

// The model is reached through the bridge's `suggest` verb; everything else passes through.
const suggest = vi.hoisted(() => vi.fn());
vi.mock("../lib/bridge", async (original) => {
  const actual = await original<typeof import("../lib/bridge")>();
  const passThrough = actual.bridge as (...args: unknown[]) => unknown;
  return { ...actual, bridge: ((command: string, ...rest: unknown[]) => (command === "suggest" ? suggest(rest[0]) : passThrough(command, ...rest))) as typeof actual.bridge };
});
vi.mock("./Orb", () => ({ Orb: () => <span data-testid="orb" /> }));

const thread = (partial: Partial<Thread> = {}): Thread => ({
  sessionId: "s1",
  workspacePath: "/repo",
  title: "Upload fixes",
  updatedAt: new Date().toISOString(),
  status: "idle",
  unread: false,
  items: [],
  opened: true,
  ...partial,
});

const said = (turnId: string, kind: "userMessage" | "agentMessage", text: string): TranscriptItem => ({ itemId: `${turnId}:${kind}`, turnId, kind, text, status: "completed" });

function seed(partial: Partial<Thread> = {}, preview = false) {
  seedStore({
    workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
    selectedWorkspaceId: "w",
    threads: [thread(partial)],
    selectedSessionId: "s1",
    preview,
  });
}

const BRIEF = "Fix the flaky upload test in tests/upload.test.ts. It times out under load.\n\nDone when: it passes ten runs in a row.";

beforeEach(() => {
  resetStore();
  suggest.mockReset();
  usePromptCraft.setState({ enhance: null, handoff: null });
});
afterEach(() => usePromptCraft.setState({ enhance: null, handoff: null }));

describe("Enhance prompt", () => {
  it("waits for a draft, then rewrites it in place with the thread as context", async () => {
    const user = userEvent.setup();
    seed({ items: [said("t1", "userMessage", "Uploads fail on large files"), said("t1", "agentMessage", "The chunk size overflowed.")] });
    useAppStore.setState({ composer: "" });
    render(<Composer />);
    expect(screen.getByRole("button", { name: "Enhance prompt" })).toBeDisabled();

    act(() => useAppStore.getState().setComposer("add a test for it"));
    let answer: (value: { text: string }) => void = () => {};
    suggest.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await user.click(screen.getByRole("button", { name: "Enhance prompt" }));

    const box = screen.getByRole("combobox") as HTMLTextAreaElement;
    expect(screen.getByText("Writing a detailed prompt from your draft…")).toBeInTheDocument();
    expect(box).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(suggest).toHaveBeenCalledWith(expect.objectContaining({ agentId: "harness", grantId: "g" }));
    const prompt = suggest.mock.calls[0][0].prompt as string;
    expect(prompt).toContain("<draft>\nadd a test for it\n</draft>");
    expect(prompt).toContain("User: Uploads fail on large files");
    expect(prompt).toContain("Agent: The chunk size overflowed.");

    await act(async () => answer({ text: "```\nAdd a regression test for large uploads in tests/upload.test.ts.\n\nDone when: it fails before the chunk fix and passes after.\n```" }));
    expect(await screen.findByText("Enhanced — read it over, then send.")).toBeInTheDocument();
    expect(box.value).toBe("Add a regression test for large uploads in tests/upload.test.ts.\n\nDone when: it fails before the chunk fix and passes after.");
    expect(box).not.toHaveAttribute("readonly");

    await user.click(screen.getByRole("button", { name: "Restore original" }));
    expect(box.value).toBe("add a test for it");
    expect(screen.queryByText("Enhanced — read it over, then send.")).toBeNull();
  });

  it("keeps the draft and offers Retry when the model fails", async () => {
    const user = userEvent.setup();
    seed();
    useAppStore.setState({ composer: "fix the cart" });
    suggest.mockRejectedValue(new Error("The provider is unavailable."));
    render(<Composer />);
    await user.click(screen.getByRole("button", { name: "Enhance prompt" }));
    expect(await screen.findByText(/Your draft is unchanged\./)).toBeInTheDocument();
    expect((screen.getByRole("combobox") as HTMLTextAreaElement).value).toBe("fix the cart");

    suggest.mockResolvedValue({ text: "Fix the cart total in src/cart.ts." });
    await user.click(screen.getByRole("button", { name: "Retry enhancing" }));
    expect(await screen.findByText("Enhanced — read it over, then send.")).toBeInTheDocument();
    expect((screen.getByRole("combobox") as HTMLTextAreaElement).value).toBe("Fix the cart total in src/cart.ts.");
  });

  it("Stop drops a late answer and leaves the draft as it was", async () => {
    const user = userEvent.setup();
    seed();
    useAppStore.setState({ composer: "rename the helper" });
    let answer: (value: { text: string }) => void = () => {};
    suggest.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(<Composer />);
    await user.click(screen.getByRole("button", { name: "Enhance prompt" }));
    await user.click(screen.getByRole("button", { name: "Stop enhancing" }));
    await act(async () => answer({ text: "Something else entirely." }));
    expect((screen.getByRole("combobox") as HTMLTextAreaElement).value).toBe("rename the helper");
    expect(screen.queryByText(/Enhanced/)).toBeNull();
  });
});

describe("Hand off", () => {
  it("writes a brief from the thread and what the user asks for", async () => {
    const user = userEvent.setup();
    seed({ items: [said("t1", "userMessage", "Uploads fail on large files"), said("t1", "agentMessage", "Fixed the chunk size.")] });
    suggest.mockResolvedValue({ text: "Title: Add an upload regression test\n\n## Goal\nAdd a test for large uploads." });
    render(<HandoffDialog />);
    await act(() => openHandoff());

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("From Upload fixes");
    expect(within(dialog).getByRole("button", { name: /Start thread/ })).toBeDisabled();
    await user.type(within(dialog).getByRole("textbox", { name: "What should the new thread do?" }), "add a regression test");
    await user.click(within(dialog).getByRole("button", { name: "Write brief" }));

    expect(await within(dialog).findByDisplayValue("Add an upload regression test")).toBeInTheDocument();
    expect((within(dialog).getByRole("textbox", { name: "Brief" }) as HTMLTextAreaElement).value).toBe("## Goal\nAdd a test for large uploads.");
    const prompt = suggest.mock.calls[0][0].prompt as string;
    expect(prompt).toContain("The developer wants the new thread to: add a regression test");
    expect(prompt).toContain("User: Uploads fail on large files");
    expect(within(dialog).getByRole("button", { name: "Rewrite brief" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: /Start thread/ })).toBeEnabled();
    expect(within(dialog).getByRole("radio", { name: "Worktree" })).toBeEnabled();
  });

  it("starts a named thread that links back and sends the brief", async () => {
    const user = userEvent.setup();
    seed({}, true);
    render(<HandoffDialog />);
    await act(() => openHandoff({ seed: { title: "Fix the flaky upload test", brief: BRIEF, suggestionId: "s1:suggest" } }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Start thread/ }));

    await waitFor(() => expect(useAppStore.getState().threads).toHaveLength(2));
    const state = useAppStore.getState();
    const created = state.threads.find((item) => item.sessionId !== "s1")!;
    expect(created.title).toBe("Fix the flaky upload test");
    expect(created.handoffFrom).toEqual({ sessionId: "s1", title: "Upload fixes" });
    expect(state.selectedSessionId).toBe(created.sessionId);
    await waitFor(() => expect(useAppStore.getState().threads.find((item) => item.sessionId === created.sessionId)!.items.some((item) => item.kind === "userMessage" && item.text === BRIEF)).toBe(true));
    expect(state.threads.find((item) => item.sessionId === "s1")!.suggestionStates).toEqual({ "s1:suggest": { state: "started", sessionId: created.sessionId } });
    expect(usePromptCraft.getState().handoff).toBeNull();
    // The workspace's own new-thread draft is not left holding the brief.
    expect(useAppStore.getState().drafts["project:w"]?.text ?? "").toBe("");
  });
});

describe("Hand off from a draft", () => {
  it("clears the source's draft once it has been handed off, unless it was changed", async () => {
    const user = userEvent.setup();
    seed({}, true);
    useAppStore.setState({ composer: "add a regression test" });
    render(<HandoffDialog />);
    await act(() => openHandoff());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("textbox", { name: "What should the new thread do?" })).toHaveValue("add a regression test");
    await user.type(within(dialog).getByRole("textbox", { name: "Brief" }), "Add a regression test for large uploads in tests/upload.test.ts.");
    await user.click(within(dialog).getByRole("button", { name: /Start thread/ }));

    await waitFor(() => expect(usePromptCraft.getState().handoff).toBeNull());
    // The source's draft was saved when the new thread opened, then emptied.
    expect(useAppStore.getState().drafts["thread:s1"]).toMatchObject({ text: "" });
  });
});

describe("Suggested thread", () => {
  const suggestion = { itemId: "s1:suggest", title: "Fix the flaky upload test", brief: BRIEF, reason: "It is unrelated to the cart fix." };

  it("shows the offer with its brief folded, and Dismiss folds it to a line", async () => {
    const user = userEvent.setup();
    seed();
    render(<ThreadSuggestionCard suggestion={suggestion} />);
    const card = screen.getByRole("region", { name: "Suggested thread: Fix the flaky upload test" });
    expect(within(card).getByRole("heading", { name: "Fix the flaky upload test" })).toBeInTheDocument();
    expect(card).toHaveTextContent("It is unrelated to the cart fix.");
    expect(card).not.toHaveTextContent("ten runs in a row");
    await user.click(within(card).getByRole("button", { name: "Show brief" }));
    expect(card).toHaveTextContent("ten runs in a row");

    await user.click(within(card).getByRole("button", { name: "Dismiss Fix the flaky upload test" }));
    expect(useAppStore.getState().threads[0].suggestionStates).toEqual({ "s1:suggest": { state: "dismissed" } });
    expect(screen.queryByRole("region")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(useAppStore.getState().threads[0].suggestionStates).toBeUndefined();
    expect(screen.getByRole("region", { name: "Suggested thread: Fix the flaky upload test" })).toBeInTheDocument();
  });

  it("a started suggestion offers to open its thread", () => {
    seed({ suggestionStates: { "s1:suggest": { state: "started", sessionId: "s2" } } });
    useAppStore.setState({ threads: [...useAppStore.getState().threads, thread({ sessionId: "s2", title: "Fix the flaky upload test" })] });
    render(<ThreadSuggestionCard suggestion={suggestion} />);
    expect(screen.getByText("Started thread")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open thread" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start thread/ })).toBeNull();
  });

  it("the timeline draws an agent's suggest_thread call as a card, not a step", () => {
    const call: TranscriptItem = { itemId: "t1:suggest", turnId: "t1", kind: "toolCall", tool: "suggest_thread", status: "completed", args: JSON.stringify({ title: "Fix the flaky upload test", brief: BRIEF }) };
    const t = thread({ items: [said("t1", "userMessage", "Fix the cart"), call, said("t1", "agentMessage", "Fixed the cart total.")] });
    seedStore({ threads: [t], selectedSessionId: "s1" });
    render(<AgentTimeline thread={t} />);
    expect(screen.getByRole("region", { name: "Suggested thread: Fix the flaky upload test" })).toBeInTheDocument();
    expect(screen.queryByText("suggest_thread")).toBeNull();
  });
});

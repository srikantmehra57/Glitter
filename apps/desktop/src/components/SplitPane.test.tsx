import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SplitPane } from "./SplitPane";
import { useAppStore } from "../lib/store";
import { resetStore, seedStore } from "../test/store";
import type { ApprovalRequest, Thread } from "../lib/types";

const native = vi.hoisted(() => ({ bridge: vi.fn(async () => ({})) }));
vi.mock("../lib/bridge", async (original) => ({ ...(await original<typeof import("../lib/bridge")>()), bridge: native.bridge }));

const thread = (sessionId: string, partial: Partial<Thread> = {}): Thread => ({
  sessionId,
  agentId: "harness",
  workspacePath: "/repo",
  title: `Thread ${sessionId}`,
  updatedAt: new Date().toISOString(),
  status: "idle",
  unread: false,
  opened: true,
  items: [
    { itemId: `${sessionId}-u`, kind: "userMessage", turnId: "t1", status: "completed", text: `Question for ${sessionId}` },
    { itemId: `${sessionId}-a`, kind: "agentMessage", turnId: "t1", status: "completed", text: `Answer from ${sessionId}` },
  ],
  ...partial,
});

const approval: ApprovalRequest = {
  approvalId: "ap-b",
  sessionId: "b",
  turnId: "t2",
  toolName: "bash",
  rawArgs: JSON.stringify({ command: "rm -rf build" }),
  availableChoices: [
    { choiceId: "allow-once", label: "Allow once", decision: "approved", scope: "once" },
    { choiceId: "deny", label: "Deny", decision: "denied", scope: "once" },
  ],
};

const state = () => useAppStore.getState();

beforeEach(() => {
  resetStore();
  native.bridge.mockClear();
  seedStore({
    preview: true,
    workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
    selectedWorkspaceId: "w",
    selectedSessionId: "a",
    threads: [thread("a"), thread("b"), thread("c")],
  });
});

describe("split view (D4.18)", () => {
  it("opens a thread beside the one in view, focused, and keeps each pane's side as focus moves", async () => {
    await act(() => state().openBeside("b"));
    expect(state().selectedSessionId).toBe("b");
    expect(state().split).toEqual({ sessionId: "a", side: "left" });

    await act(() => state().focusSplit());
    expect(state().selectedSessionId).toBe("a");
    expect(state().split).toEqual({ sessionId: "b", side: "right" });

    // Choosing the other pane's thread in the sidebar is the same move.
    await act(() => state().selectThread("b"));
    expect(state().selectedSessionId).toBe("b");
    expect(state().split).toEqual({ sessionId: "a", side: "left" });

    // Any other thread replaces the focused pane only.
    await act(() => state().selectThread("c"));
    expect(state().selectedSessionId).toBe("c");
    expect(state().split).toEqual({ sessionId: "a", side: "left" });
  });

  it("does nothing without a thread in view or for the thread already in view", async () => {
    await act(() => state().openBeside("a"));
    expect(state().split).toBeNull();
    seedStore({ selectedSessionId: null });
    await act(() => state().openBeside("b"));
    expect(state().split).toBeNull();
  });

  it("deleting either thread closes the split, and the other pane takes the whole view", async () => {
    await act(() => state().openBeside("b"));
    await act(() => state().deleteThread("a"));
    expect(state().split).toBeNull();
    expect(state().selectedSessionId).toBe("b");

    await act(() => state().openBeside("c"));
    expect(state().split).toEqual({ sessionId: "b", side: "left" });
    await act(() => state().deleteThread("c"));
    expect(state().split).toBeNull();
    expect(state().selectedSessionId).toBe("b");
  });

  it("shows the other thread live but inert, flags a waiting approval, and focuses on click", async () => {
    seedStore({ selectedSessionId: "a", split: { sessionId: "b", side: "right" }, threads: [thread("a"), thread("b", { status: "running", pendingApproval: approval })] });
    render(<SplitPane split={state().split!} />);
    const pane = screen.getByRole("region", { name: "Thread b, other pane" });
    expect(screen.getByText("Answer from b")).toBeInTheDocument();
    expect(screen.queryByText("Answer from a")).not.toBeInTheDocument();
    expect(pane.querySelector(".conversation-inner")).toHaveAttribute("inert");
    expect(screen.getByText("Needs approval")).toBeInTheDocument();
    // The decision buttons belong to the focused pane only: none render here.
    expect(screen.queryByRole("button", { name: /Allow once/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Focus Thread b to reply" })).toHaveTextContent("Needs approval — click to answer");

    fireEvent.pointerDown(screen.getByText("Answer from b"), { button: 0 });
    await act(async () => {});
    expect(state().selectedSessionId).toBe("b");
    expect(state().split).toEqual({ sessionId: "a", side: "left" });
  });

  it("closing leaves the focused thread in view and does not move focus", async () => {
    seedStore({ split: { sessionId: "b", side: "right" } });
    render(<SplitPane split={state().split!} />);
    const close = screen.getByRole("button", { name: "Close split view" });
    fireEvent.pointerDown(close, { button: 0 });
    fireEvent.click(close);
    await act(async () => {});
    expect(state().split).toBeNull();
    expect(state().selectedSessionId).toBe("a");
  });

  it("shows the other thread's saved draft in its composer stand-in", () => {
    seedStore({ split: { sessionId: "b", side: "right" }, drafts: { "thread:b": { text: "half-written reply" } } as never });
    render(<SplitPane split={state().split!} />);
    expect(screen.getByRole("button", { name: "Focus Thread b to reply" })).toHaveTextContent("half-written reply");
  });
});

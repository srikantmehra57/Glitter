import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ThreadView } from "./ThreadView";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";
import type { OrchestratorRoute } from "../lib/types";

vi.mock("./Orb", () => ({ Orb: () => <span /> }));

describe("thread layout", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w", selectedSessionId: "s1", threads: [{
      sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "running", unread: false, opened: true,
      activeTurnId: "t", items: [{ itemId: "u", kind: "userMessage", status: "completed", text: "Do the work", turnId: "t" },
        { itemId: "t:checklist", turnId: "t", kind: "taskChecklist", status: "inProgress", plan: [{ id: "p", text: "Inspect the code", status: "inProgress" }] }],
    }] });
  });
  it("floats the ongoing task's checklist as a pill above the composer and restores it inline when complete", async () => {
    render(<ThreadView />);
    const trigger = screen.getByRole("button", { name: "Plan: 0 of 1 completed" });
    const dock = screen.getByRole("region", { name: "Task checklist" });
    expect(dock.closest(".composer-wrap")).not.toBeNull();
    expect(dock.closest(".conversation")).toBeNull();
    // Closed, the pill names the step being worked on and the count.
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(within(trigger).getByText("Inspect the code")).toBeInTheDocument();
    expect(within(trigger).getByText("0 of 1")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Plan" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Plan" })).toBeNull();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByRole("dialog", { name: "Plan" });
    expect(trigger).toHaveAttribute("aria-controls", panel.id);
    expect(within(panel).getByText("Inspect the code").closest("li")).toHaveClass("inProgress");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    act(() => useAppStore.setState((s) => ({ threads: s.threads.map((t) => ({ ...t, status: "idle", items: t.items.map((item) => item.plan ? { ...item, status: "completed", plan: [{ id: "p", text: "Inspect the code", status: "completed" }] } : item) })) })));
    expect(screen.queryByRole("button", { name: /^Plan:/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Task checklist" })).toBeNull();
    expect(screen.getByRole("region", { name: "Plan" }).closest(".conversation")).not.toBeNull();
  });

  it("consolidates running turn activity into one working indicator without a second Activity row", () => {
    const [thread] = useAppStore.getState().threads;
    seedStore({ threads: [{ ...thread, config: { mode: "build" }, items: [...thread.items,
      { itemId: "older", kind: "agentMessage", turnId: "t", status: "completed", text: "I’ll trace how the cache is populated." },
      { itemId: "read", kind: "toolCall", turnId: "t", status: "completed", tool: "read_file", args: JSON.stringify({ path: "src/cache.ts" }) },
      { itemId: "progress", kind: "agentMessage", turnId: "t", status: "completed", text: "I found a stale cache entry.\n\nI’ll check how it is invalidated." },
      { itemId: "test", kind: "toolCall", turnId: "t", status: "inProgress", tool: "read_file", args: JSON.stringify({ path: "src/invalidate.ts" }) },
    ] }] });
    const { container } = render(<ThreadView />);
    // Only one live indicator is shown while working — never a stacked Activity spinner row above it.
    expect(container.querySelector(".trace-head")).toBeNull();
    const working = container.querySelector(".working") as HTMLButtonElement;
    expect(working).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".working-label")).toHaveTextContent("I found a stale cache entry.");
    expect(screen.queryByText("I’ll check how it is invalidated.")).toBeNull();
    // Opening the single working row reveals both prior work and the live step.
    fireEvent.click(working);
    expect(working).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("src/cache.ts")).toBeInTheDocument();
    expect(screen.getByText("src/invalidate.ts")).toBeInTheDocument();
    fireEvent.click(within(container.querySelector(".working-detail") as HTMLElement).getByRole("button", { name: /I found a stale cache entry/ }));
    expect(screen.getByText("I’ll check how it is invalidated.")).toBeInTheDocument();
    // Once a visible answer streams, Activity returns with a static icon (no spinner) above the reply.
    act(() => useAppStore.setState((state) => ({
      threads: state.threads.map((item) => ({
        ...item,
        items: [...item.items, { itemId: "reply", kind: "agentMessage", turnId: "t", status: "inProgress", text: "Here is the fix." }],
      })),
    })));
    const traceHead = container.querySelector(".trace-head");
    expect(traceHead).not.toBeNull();
    expect(traceHead?.querySelector(".spin")).toBeNull();
  });

  it("keeps a stopped checklist through a quick follow-up, then drops it once a second planned task writes its own", () => {
    const first = useAppStore.getState().threads[0];
    const history = first.items.map((item) => item.plan ? { ...item, status: "cancelled", plan: [
      { id: "a", text: "Inspect", status: "completed" as const },
      { id: "b", text: "Change", status: "inProgress" as const },
      { id: "c", text: "Verify", status: "pending" as const },
    ] } : item);
    const quick = { itemId: "quick-user", turnId: "quick", kind: "userMessage", status: "completed", text: "Quick question" };
    seedStore({ threads: [{ ...first, activeTurnId: "quick", items: [...history, quick] }] });
    render(<ThreadView />);
    expect(screen.queryByRole("region", { name: "Task checklist" })).toBeNull();
    const original = screen.getByRole("region", { name: "Plan" });
    expect(original.closest("[data-run]")).toHaveAttribute("data-run", "t");
    expect(within(original).getByText("1 of 3")).toBeInTheDocument();
    expect(within(original).getByText("Change").closest("li")).toHaveClass("cancelled");

    act(() => useAppStore.setState({ threads: [{ ...first, activeTurnId: "second", items: [...history, quick,
      { ...quick, itemId: "second-user", turnId: "second", text: "Next task" },
      { itemId: "second:checklist", turnId: "second", kind: "taskChecklist", status: "inProgress", plan: [{ id: "x", text: "Document", status: "inProgress" }] },
    ] }] }));
    expect(screen.queryByRole("region", { name: "Plan" })).toBeNull();
    expect(within(screen.getByRole("region", { name: "Task checklist" })).getByText("Document")).toBeInTheDocument();
    expect(original.isConnected).toBe(false);
  });

  it("shows a read-only side chat banner with a close action", () => {
    const closeSideChat = vi.fn(async () => {});
    seedStore({
      closeSideChat,
      threads: [{
        sessionId: "s1", workspacePath: "/repo", title: "Side chat · Work", updatedAt: new Date().toISOString(), status: "idle", unread: false, opened: true,
        items: [], sideChat: true, sideChatOf: { sessionId: "s0", title: "Work" }, config: { mode: "plan" },
      }],
    });
    render(<ThreadView />);
    expect(screen.getByText(/Side chat — a temporary, read-only copy/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close side chat" }));
    expect(closeSideChat).toHaveBeenCalledWith("s1");
  });

  it("closes the checklist panel on Escape and outside clicks without stopping the turn", () => {
    const stopTurn = vi.fn(async () => {});
    seedStore({ stopTurn });
    render(<ThreadView />);
    const trigger = screen.getByRole("button", { name: "Plan: 0 of 1 completed" });
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => { document.body.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(stopTurn).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Task checklist" })).toBeInTheDocument();
  });
  it("places Jump to latest above the composer and jumps to the end", () => {
    render(<ThreadView />);
    const scroller = screen.getByRole("region", { name: "Thread messages" });
    Object.defineProperties(scroller, { scrollHeight: { value: 2000, configurable: true }, clientHeight: { value: 400, configurable: true } });
    fireEvent.scroll(scroller, { target: { scrollTop: 100 } });
    const jump = screen.getByRole("button", { name: "Jump to latest" });
    expect(jump.closest(".composer-wrap")).not.toBeNull();
    fireEvent.click(jump);
    expect(scroller.scrollTop).toBe(2000);
    expect(scroller).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("docks pending questions above the composer while keeping plan reviews in the transcript", () => {
    const [thread] = useAppStore.getState().threads;
    seedStore({
      threads: [{
        ...thread,
        userInputs: [
          {
            sessionId: "s1",
            turnId: "t",
            itemId: "q-item",
            toolCallId: "tc1",
            toolName: "ask",
            userInputId: "q1",
            viewCursor: "c1",
            questions: [{ id: "choice", header: "", question: "How should we proceed?", selection: { mode: "single" }, options: [{ label: "Ship it" }] }],
          },
          {
            sessionId: "s1",
            turnId: "t",
            itemId: "p-item",
            toolCallId: "tc2",
            toolName: "ask",
            userInputId: "p1",
            viewCursor: "c2",
            intent: { kind: "planReview", plan: "# Plan\n\n1. Update scroll" },
            questions: [{ id: "review", header: "Plan", question: "Approve?", selection: { mode: "single" }, options: [{ label: "Approve" }] }],
          },
        ],
      }],
    });
    render(<ThreadView />);
    const questionDialog = screen.getByRole("alertdialog", { name: "Question" });
    expect(questionDialog.closest(".composer-wrap")).not.toBeNull();
    expect(questionDialog.closest(".conversation")).toBeNull();
    const planDialog = screen.getByRole("alertdialog", { name: "Review the plan" });
    expect(planDialog.closest(".conversation")).not.toBeNull();
    expect(planDialog.closest(".composer-wrap")).toBeNull();
  });

  it("replaces the transcript when switching from a running thread", () => {
    const [live] = useAppStore.getState().threads;
    const next = { ...live, sessionId: "s2", title: "Other thread", status: "idle" as const, activeTurnId: undefined, items: [
      { itemId: "u", kind: "userMessage", status: "completed", text: "Another prompt", turnId: "t" },
    ] };
    seedStore({ threads: [live, next] });
    render(<ThreadView />);
    expect(screen.getByText("Do the work")).toBeInTheDocument();
    act(() => useAppStore.setState({ selectedSessionId: "s2" }));
    expect(screen.getByText("Another prompt")).toBeInTheDocument();
    expect(screen.queryByText("Do the work")).toBeNull();
    expect(screen.queryByRole("region", { name: "Task checklist" })).toBeNull();
  });

  it("labels a fresh first-message edit separately from a history fork", () => {
    seedStore({ threads: useAppStore.getState().threads.map((thread) => ({ ...thread, forkedFrom: { sessionId: "source", title: "Original", firstMessage: true } })) });
    render(<ThreadView />);
    expect(screen.getByText("Edited from Original")).toHaveAttribute("title", expect.stringContaining("no earlier history"));
    act(() => useAppStore.setState((state) => ({ threads: state.threads.map((thread) => ({ ...thread, forkedFrom: { sessionId: "source", title: "Original", cutTurnId: "t1" } })) })));
    expect(screen.getByText("Fork of Original")).toBeInTheDocument();
  });

  it("mounts the dock once next to the thread and keeps the composer while expanded", () => {
    seedStore({ dockOpen: true, dockExpanded: true });
    const { container } = render(<ThreadView />);
    expect(container.querySelectorAll("aside.dock")).toHaveLength(1);
    expect(container.querySelectorAll(".composer-wrap")).toHaveLength(1);
    expect(container.querySelector(".review-layout.expanded")).not.toBeNull();
    expect(container.querySelector("main.main.dock-focused")).not.toBeNull();
    expect(document.getElementById("prompt")).not.toBeNull();
    // Closing restores the side-by-side transcript without remounting anything.
    act(() => useAppStore.setState({ dockOpen: false, dockExpanded: false }));
    expect(container.querySelector("main.main.dock-focused")).toBeNull();
    expect(container.querySelectorAll(".composer-wrap")).toHaveLength(1);
  });

  it("opens the terminal beside the thread and shares the side panel with Changes", () => {
    seedStore({ dockOpen: true, dockExpanded: true });
    const { container } = render(<ThreadView />);
    fireEvent.click(screen.getByRole("button", { name: "Toggle terminal" }));
    expect(useAppStore.getState().terminalOpen).toBe(true);
    expect(useAppStore.getState().dockOpen).toBe(false);
    expect(useAppStore.getState().dockExpanded).toBe(false);

    const terminal = screen.getByRole("complementary", { name: "Terminal" });
    expect(terminal.closest(".thread-main")).toBeNull();
    expect(terminal.parentElement).toHaveClass("review-layout");
    expect(container.querySelector(".thread-main")?.lastElementChild).toHaveClass("composer-wrap");

    fireEvent.click(screen.getByRole("button", { name: "Toggle changes" }));
    expect(useAppStore.getState().terminalOpen).toBe(false);
    expect(useAppStore.getState().dockOpen).toBe(true);
  });

  it("shares the same side panel between Browser, Terminal and Changes", () => {
    seedStore({ dockOpen: true, dockExpanded: true });
    const { container } = render(<ThreadView />);
    fireEvent.click(screen.getByRole("button", { name: "Toggle browser" }));
    expect(useAppStore.getState().browserOpen).toBe(true);
    expect(useAppStore.getState().dockOpen).toBe(false);
    expect(useAppStore.getState().dockExpanded).toBe(false);
    const browser = screen.getByRole("complementary", { name: "Browser" });
    expect(browser.closest(".thread-main")).toBeNull();
    expect(browser.parentElement).toHaveClass("review-layout");
    expect(container.querySelector(".thread-main")?.lastElementChild).toHaveClass("composer-wrap");

    fireEvent.click(screen.getByRole("button", { name: "Toggle terminal" }));
    expect(useAppStore.getState().browserOpen).toBe(false);
    expect(useAppStore.getState().terminalOpen).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Toggle browser" }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle changes" }));
    expect(useAppStore.getState().browserOpen).toBe(false);
    expect(useAppStore.getState().dockOpen).toBe(true);
  });

  it("has three icon-only pane controls: Browser, Terminal and one side panel", () => {
    seedStore({ preview: true, dockOpen: false, inspectorTab: "files" });
    render(<ThreadView />);
    const cluster = screen.getByRole("group", { name: "Panels" });
    const buttons = within(cluster).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["Toggle browser", "Toggle terminal", "Toggle changes"]);
    for (const button of buttons) expect(button.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Toggle files" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Toggle monitor" })).toBeNull();
    const panel = screen.getByRole("button", { name: "Toggle changes" });
    expect(panel).toHaveAttribute("data-tooltip", expect.stringMatching(/^Changes, files and overview/));

    // It opens on Changes, stays pressed on any of its tabs, and closes from any of them.
    fireEvent.click(panel);
    expect(useAppStore.getState().inspectorTab).toBe("changes");
    expect(useAppStore.getState().dockOpen).toBe(true);
    expect(panel).toHaveAttribute("aria-pressed", "true");
    act(() => useAppStore.getState().setInspectorTab("activity"));
    expect(panel).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(panel);
    expect(useAppStore.getState().dockOpen).toBe(false);
    expect(panel).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the title bar outside the main panel, directly before it", () => {
    const { container } = render(<ThreadView />);
    const bar = container.querySelector("header.topbar");
    expect(bar).not.toBeNull();
    expect(bar?.closest("main")).toBeNull();
    // The focused-dock toggle in the title bar is styled from this adjacency.
    expect(bar?.nextElementSibling).toBe(container.querySelector("main.main"));
  });

  it("keeps the composer last in the thread column and empty states free of artwork or hero clutter", () => {
    seedStore({ threads: [], selectedSessionId: null });
    const { container } = render(<ThreadView />);
    expect(container.querySelector(".thread-main")?.lastElementChild).toBe(container.querySelector(".composer-wrap"));
    expect(container.querySelector(".ember-tiles")).toBeNull();
    // The workspace is already named in the title bar and sidebar; the home stage stays clear.
    expect(screen.queryByRole("heading", { name: "repo" })).toBeNull();
    expect(container.querySelector(".welcome-card")).toBeNull();
  });

  it("offers a Thread/Changes toggle for focused layouts", () => {
    const setOpen = vi.fn();
    seedStore({ dockOpen: true, setDockOpen: setOpen });
    render(<ThreadView />);
    const group = screen.getByRole("group", { name: "Thread or Changes view" });
    const thread = within(group).getByRole("button", { name: "Thread" });
    const changes = within(group).getByRole("button", { name: "Changes" });
    expect(thread).toHaveAttribute("aria-pressed", "false");
    expect(changes).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(thread);
    expect(setOpen).toHaveBeenLastCalledWith(false);
    fireEvent.click(changes);
    expect(setOpen).toHaveBeenLastCalledWith(true);
  });

  it("the Changes toggle lands on a changes/diff tab, not Overview or Files", () => {
    const setOpen = vi.fn();
    const setTab = vi.fn();
    // Overview was the open view: switching to Changes must leave it.
    seedStore({ dockOpen: false, inspectorTab: "activity", setDockOpen: setOpen, setInspectorTab: setTab });
    const { unmount } = render(<ThreadView />);
    fireEvent.click(within(screen.getByRole("group", { name: "Thread or Changes view" })).getByRole("button", { name: "Changes" }));
    expect(setTab).toHaveBeenCalledWith("changes");
    expect(setOpen).toHaveBeenCalledWith(true);
    unmount();
    setTab.mockClear();
    seedStore({ dockOpen: false, inspectorTab: "files" });
    const files = render(<ThreadView />);
    fireEvent.click(within(screen.getByRole("group", { name: "Thread or Changes view" })).getByRole("button", { name: "Changes" }));
    expect(setTab).toHaveBeenCalledWith("changes");
    files.unmount();
    // Diff stays Diff when it was the open inspector.
    setTab.mockClear();
    seedStore({ dockOpen: false, inspectorTab: "diff" });
    render(<ThreadView />);
    fireEvent.click(within(screen.getByRole("group", { name: "Thread or Changes view" })).getByRole("button", { name: "Changes" }));
    expect(setTab).not.toHaveBeenCalled();
    expect(setOpen).toHaveBeenCalledWith(true);
  });
});

describe("predicted suggestions", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w", selectedSessionId: null, threads: [] });
  });
  const predicted = (workspaceId = "w") => ({ workspaceId, signature: "s", at: Date.now(), agentId: "harness" as const, items: [
    { title: "Finish the login flow", prompt: "Wire the login submit handler and cover it." },
    { title: "Review dirty files", prompt: "Review my uncommitted changes." },
  ] });

  it("renders predicted pills quietly beneath the composer without a source caption when the feature is on", () => {
    seedStore({ suggestionsEnabled: true, suggestions: predicted(), refreshSuggestions: vi.fn(async () => {}) });
    const { container } = render(<ThreadView />);
    expect(screen.queryByText(/Predicted from workspace state/)).toBeNull();
    const chip = screen.getByRole("button", { name: /Finish the login flow/ });
    expect(chip.closest(".composer-wrap")).not.toBeNull();
    const beam = container.querySelector(".composer-beam") as HTMLElement;
    expect(beam.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Explain this codebase/ })).toBeNull();
  });

  it("falls back to the static set when disabled or generated for another workspace", () => {
    seedStore({ suggestionsEnabled: false, suggestions: predicted(), refreshSuggestions: vi.fn(async () => {}) });
    const first = render(<ThreadView />);
    expect(screen.getByRole("button", { name: /Explain this codebase/ })).toBeInTheDocument();
    expect(screen.queryByText(/Predicted from workspace state/)).toBeNull();
    first.unmount();
    seedStore({ suggestionsEnabled: true, suggestions: predicted("elsewhere") });
    render(<ThreadView />);
    expect(screen.getByRole("button", { name: /Explain this codebase/ })).toBeInTheDocument();
    expect(screen.queryByText(/Predicted from workspace state/)).toBeNull();
  });

  it("asks for suggestions when the empty state mounts and prefills the composer on click", () => {
    const refreshSuggestions = vi.fn(async () => {});
    seedStore({ suggestionsEnabled: true, suggestions: predicted(), refreshSuggestions });
    render(<ThreadView />);
    expect(refreshSuggestions).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Finish the login flow/ }));
    expect(useAppStore.getState().composer).toBe("Wire the login submit handler and cover it.");
  });

  it("keeps the new-thread home uncluttered with four compact starter pills below the composer", () => {
    seedStore({ suggestionsEnabled: false, git: { repository: true, branch: "main", dirty: false, files: [], diff: "", truncated: false }, refreshSuggestions: vi.fn(async () => {}) });
    const { container } = render(<ThreadView />);
    expect(container.querySelector(".thread-main")).toHaveClass("home");
    expect(container.querySelector(".welcome-card")).toBeNull();
    expect(screen.queryByRole("region", { name: "repo" })).toBeNull();
    expect(screen.queryByText("Clean tree")).toBeNull();
    expect(screen.queryByText(/suggestion above the composer/)).toBeNull();
    // Four compact starter pills sit beneath the centered composer, each carrying its prompt as a tooltip.
    const card = screen.getByRole("button", { name: "Explain this codebase" });
    expect(card.closest(".composer-wrap")).not.toBeNull();
    const beam = container.querySelector(".composer-beam") as HTMLElement;
    expect(beam.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelectorAll(".suggestion")).toHaveLength(4);
    expect(card).toHaveAttribute("title", expect.stringContaining("Give me a tour"));
    expect(within(card).queryByText("01")).toBeNull();
  });

  it("keeps an empty thread on its home beside the terminal and leaves it once it has messages", () => {
    seedStore({ terminalOpen: true, dockOpen: false, refreshSuggestions: vi.fn(async () => {}) });
    const terminal = render(<ThreadView />);
    expect(terminal.container.querySelector(".thread-main")).toHaveClass("home");
    terminal.unmount();
    seedStore({
      terminalOpen: false,
      selectedSessionId: "s1",
      threads: [{ sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "idle", unread: false, opened: true, items: [{ itemId: "u1", kind: "userMessage", status: "completed", text: "Hi", turnId: "t1" }] }],
    });
    const { container } = render(<ThreadView />);
    expect(container.querySelector(".thread-main")).not.toHaveClass("home");
  });

  it("does not ask while restoring or while an existing thread is selected", () => {
    const refreshSuggestions = vi.fn(async () => {});
    seedStore({ suggestionsEnabled: true, restoringSession: "s1", suggestions: predicted(), refreshSuggestions });
    const restoring = render(<ThreadView />);
    expect(refreshSuggestions).not.toHaveBeenCalled();
    restoring.unmount();
    refreshSuggestions.mockClear();
    seedStore({
      suggestionsEnabled: true,
      restoringSession: null,
      selectedSessionId: "s1",
      suggestions: predicted(),
      refreshSuggestions,
      threads: [{ sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "idle", unread: false, items: [], opened: false, opening: true }],
    });
    render(<ThreadView />);
    expect(refreshSuggestions).not.toHaveBeenCalled();
  });
});

describe("find in thread", () => {
  const item = (itemId: string, kind: "userMessage" | "agentMessage", text: string, turnId: string) => ({ itemId, kind, status: "completed" as const, text, turnId });
  beforeEach(() => {
    resetStore();
    seedStore({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w", selectedSessionId: "s1", findOpen: true, threads: [{
      sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "idle", unread: false, opened: true, lastTurnId: "t2",
      items: [item("u1", "userMessage", "Fix the login page", "t1"), item("m1", "agentMessage", "The login form now validates.", "t1"), item("u2", "userMessage", "Thanks", "t2"), item("m2", "agentMessage", "Done.", "t2")],
    }] });
  });

  it("counts matching messages, steps through them with wrap-around and marks the current one", () => {
    render(<ThreadView />);
    const input = screen.getByRole("textbox", { name: "Find in thread" });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "LOGIN" } });
    expect(document.querySelector(".find-count")).toHaveTextContent("1 of 2");
    expect(document.querySelector(".find-current")).toHaveAttribute("data-item", "u1");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(document.querySelector(".find-count")).toHaveTextContent("2 of 2");
    expect(document.querySelectorAll(".find-current")).toHaveLength(1);
    expect(document.querySelector(".find-current")).toHaveAttribute("data-item", "m1");
    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    expect(document.querySelector(".find-count")).toHaveTextContent("1 of 2");
    fireEvent.keyDown(window, { key: "g", code: "KeyG", metaKey: true, shiftKey: true });
    expect(document.querySelector(".find-count")).toHaveTextContent("2 of 2");
    fireEvent.change(input, { target: { value: "nowhere" } });
    expect(document.querySelector(".find-count")).toHaveTextContent("No matches");
    expect(screen.getByRole("button", { name: "Next match" })).toBeDisabled();
    expect(document.querySelector(".find-current")).toBeNull();
  });

  it("closes on Esc without stopping anything and clears its marks", () => {
    const stopTurn = vi.fn();
    useAppStore.setState({ stopTurn });
    render(<ThreadView />);
    const input = screen.getByRole("textbox", { name: "Find in thread" });
    fireEvent.change(input, { target: { value: "login" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(useAppStore.getState().findOpen).toBe(false);
    expect(screen.queryByRole("textbox", { name: "Find in thread" })).toBeNull();
    expect(document.querySelector(".find-current")).toBeNull();
    expect(stopTurn).not.toHaveBeenCalled();
  });

  it("hands focus back to the element that opened it", () => {
    seedStore({ findOpen: false });
    render(<ThreadView />);
    const composer = document.getElementById("prompt") as HTMLElement;
    composer.focus();
    act(() => useAppStore.getState().setFindOpen(true));
    expect(screen.getByRole("textbox", { name: "Find in thread" })).toHaveFocus();
    act(() => useAppStore.getState().setFindOpen(false));
    expect(composer).toHaveFocus();
  });
});

describe("live token speed", () => {
  beforeEach(() => { resetStore(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    { name: "Harness", agentId: "harness" },
  ] as const)("uses the same local estimate for $name", ({ agentId }) => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    seedStore({
      workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
      selectedWorkspaceId: "w",
      selectedSessionId: "live",
      threads: [{
        sessionId: "live",
        agentId,
        workspacePath: "/repo",
        title: "Live",
        updatedAt: new Date().toISOString(),
        status: "running",
        unread: false,
        opened: true,
        activeTurnId: "t1",
        turnStartedAt: now - 5_000,
        tokenSpeed: { characters: 400, activeMs: 4_000, lastAt: now },
        items: [{ itemId: "m1", kind: "agentMessage", status: "inProgress", text: "Streaming reply", turnId: "t1" }],
      }],
      models: [],
    });

    render(<ThreadView />);
    const speed = screen.getByText("~25 tok/s");
    expect(speed.closest(".msg.agent")).not.toBeNull();
    expect(speed).toHaveAttribute("title", expect.stringContaining("no provider or CLI usage data"));
  });
});

describe("completion usage", () => {
  beforeEach(() => {
    resetStore();
    seedStore({
      workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
      selectedWorkspaceId: "w",
      selectedSessionId: "s1",
      threads: [{
        sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "idle", unread: false, opened: true,
        lastTurnId: "t1", lastOutcome: "completed",
        items: [{ itemId: "u", kind: "userMessage", status: "completed", text: "Do the work", turnId: "t1" }],
        turnStats: { turnId: "t1", durationMs: 42000, inputTokens: 12040, outputTokens: 3120 },
      }],
      models: [{ modelId: "muse-spark-1.3", isActive: true, cost: { input: "1.25", output: "4.25", currency: "USD" } }],
    });
  });

  it("combines completion, duration, tokens and cost even without file changes", () => {
    render(<ThreadView />);
    const receipt = screen.getByRole("region", { name: "Done" });
    const stats = within(receipt).getByLabelText("Turn usage");
    expect(stats).toHaveTextContent("42s");
    expect(stats).toHaveTextContent("12K in · 3.1K out");
    expect(stats).toHaveTextContent("≈$0.03");
    expect(within(stats).getByTitle("Estimated cost for this turn")).toHaveTextContent("≈$0.03");
    expect(screen.getAllByLabelText("Turn usage")).toHaveLength(1);
  });

  it("shows the final local token-speed estimate", () => {
    seedStore({ threads: useAppStore.getState().threads.map((thread) => ({ ...thread, turnStats: { ...thread.turnStats!, tokensPerSecond: 48.6 } })) });
    render(<ThreadView />);
    const speed = within(screen.getByRole("region", { name: "Done" })).getByText("~49 tok/s");
    expect(speed.getAttribute("title")).toContain("no provider or CLI usage data");
  });

  it("labels the receipt estimate partial when cached usage has no price", () => {
    seedStore({ threads: useAppStore.getState().threads.map((thread) => ({ ...thread, turnStats: { ...thread.turnStats!, cachedTokens: 1000 } })) });
    render(<ThreadView />);
    expect(screen.getByTitle("Partial estimated cost; unpriced tokens are excluded")).toHaveTextContent("partial");
  });

  it("leaves turn stats alone when the model is unpriced", () => {
    seedStore({ models: [{ modelId: "muse-spark-1.3", isActive: true, cost: null }] });
    render(<ThreadView />);
    expect(document.querySelector(".turn-stats")).not.toHaveTextContent("≈");
  });

  it("keeps estimated output counts marked and only shows usage on the matching latest turn", () => {
    seedStore({ threads: useAppStore.getState().threads.map((thread) => ({ ...thread, turnStats: { turnId: "t1", durationMs: 81000, outputTokens: 2900, estimated: true } })) });
    render(<ThreadView />);
    expect(screen.getByLabelText("Turn usage")).toHaveTextContent("1m 21s");
    expect(screen.getByLabelText("Turn usage")).toHaveTextContent("~2.9K tokens");
    act(() => seedStore({ threads: useAppStore.getState().threads.map((thread) => ({ ...thread, lastTurnId: "t2", items: [...thread.items, { itemId: "u2", kind: "userMessage", status: "completed", text: "Another turn", turnId: "t2" }] })) }));
    expect(screen.queryByLabelText("Turn usage")).toBeNull();
  });

  it("leaves Undo out without a note when no file state was saved", () => {
    seedStore({ threads: useAppStore.getState().threads.map((thread) => ({ ...thread, snapshots: { t1: { snapshotId: "snap", sessionId: "s1", turnId: "t1", state: "unavailable", files: [], reason: "Undo is unavailable: workspace capture took too long.", createdAt: 1 } } })) });
    render(<ThreadView />);
    const receipt = screen.getByRole("region", { name: "Done" });
    expect(within(receipt).queryByText(/Undo is unavailable/)).toBeNull();
    expect(within(receipt).getByLabelText("Turn usage")).toBeInTheDocument();
    expect(within(receipt).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("shows stopped usage without labelling a cancelled turn Done", () => {
    seedStore({ threads: useAppStore.getState().threads.map((thread) => ({ ...thread, lastOutcome: "cancelled" })) });
    render(<ThreadView />);
    expect(screen.queryByRole("region", { name: "Done" })).toBeNull();
    expect(within(screen.getByRole("region", { name: "Stopped" })).getByLabelText("Turn usage")).toHaveTextContent("12K in · 3.1K out");
  });
});

describe("routed turns", () => {
  const route: OrchestratorRoute = {
    routeId: "r1",
    policyVersion: "policy-1",
    goal: "balanced",
    shape: "direct-small",
    reasonCodes: ["ask"],
    roles: {
      lead: { providerId: "anthropic", modelId: "anthropic/claude-opus-4-1" },
      builder: { providerId: "deepseek", modelId: "deepseek/deepseek-v4" },
      small: { providerId: "deepseek", modelId: "deepseek/deepseek-v4" },
    },
    stages: [{ stage: "small", providerId: "deepseek", modelId: "deepseek/deepseek-v4" }],
    consultCount: 0,
    reviewCount: 0,
    fallbacks: [],
    takeovers: [],
    escalations: [],
    references: {},
  };

  beforeEach(() => {
    resetStore();
    seedStore({
      workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
      selectedWorkspaceId: "w",
      selectedSessionId: "s1",
      threads: [{
        sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "running", unread: false, opened: true,
        activeTurnId: "t1", turnStartedAt: Date.now() - 3_000, routes: { t1: route },
        items: [{ itemId: "u", kind: "userMessage", status: "completed", text: "Do the work", turnId: "t1" }],
      }],
      models: [],
    });
  });

  it("names the route on the live status line", () => {
    render(<ThreadView />);
    expect(screen.getByText(/Small route/)).toBeInTheDocument();
  });

  it("marks a live route a floor raised", () => {
    seedStore({
      threads: [{
        sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "running", unread: false, opened: true,
        activeTurnId: "t1", turnStartedAt: Date.now() - 3_000,
        routes: { t1: { ...route, shape: "lead-guided", requestedShape: "direct-small", reasonCodes: ["forced-shape", "floor:high-risk"] } },
        items: [{ itemId: "u", kind: "userMessage", status: "completed", text: "Do the work", turnId: "t1" }],
      }],
    });
    render(<ThreadView />);
    expect(screen.getByText(/Lead-guided route · floor/)).toBeInTheDocument();
  });
});

describe("follow latest scroll", () => {
  const OriginalResizeObserver = window.ResizeObserver;
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;
  const originalMatchMedia = window.matchMedia;

  let observers: Array<{ callback: ResizeObserverCallback; targets: Set<Element> }>;
  let rafQueue: Map<number, FrameRequestCallback>;
  let nextRafId: number;
  let rafNow: number;

  const triggerResize = () => {
    for (const entry of observers) {
      if (entry.targets.size > 0) entry.callback([], {} as ResizeObserver);
    }
  };

  const flushFrame = (stepMs = 16.67) => {
    rafNow += stepMs;
    const pending = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of pending) cb(rafNow);
  };

  const setMetrics = (node: HTMLElement, scrollHeight: number, clientHeight = 400) => {
    Object.defineProperties(node, {
      scrollHeight: { value: scrollHeight, configurable: true },
      clientHeight: { value: clientHeight, configurable: true },
    });
  };

  beforeEach(() => {
    resetStore();
    observers = [];
    rafQueue = new Map();
    nextRafId = 1;
    rafNow = 1000;
    class ControllableResizeObserver {
      private entry: { callback: ResizeObserverCallback; targets: Set<Element> };
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: new Set() };
        observers.push(this.entry);
      }
      observe(target: Element) { this.entry.targets.add(target); }
      unobserve(target: Element) { this.entry.targets.delete(target); }
      disconnect() { this.entry.targets.clear(); }
      takeRecords() { return []; }
    }
    window.ResizeObserver = ControllableResizeObserver as unknown as typeof ResizeObserver;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = ((id: number) => {
      rafQueue.delete(id);
    }) as typeof window.cancelAnimationFrame;
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;

    seedStore({
      workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
      selectedWorkspaceId: "w",
      selectedSessionId: "s1",
      threads: [{
        sessionId: "s1",
        workspacePath: "/repo",
        title: "Streaming",
        updatedAt: new Date().toISOString(),
        status: "running",
        unread: false,
        opened: true,
        activeTurnId: "t1",
        turnStartedAt: 1000,
        items: [
          { itemId: "u1", kind: "userMessage", status: "completed", text: "Write a long answer", turnId: "t1" },
          { itemId: "a1", kind: "agentMessage", status: "inProgress", text: "Starting…", turnId: "t1" },
        ],
      }],
    });
  });

  afterEach(() => {
    window.ResizeObserver = OriginalResizeObserver;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    window.matchMedia = originalMatchMedia;
  });

  it("glides smoothly to streaming output under StrictMode without showing Jump to latest", () => {
    render(<StrictMode><ThreadView /></StrictMode>);
    const scroller = screen.getByRole("region", { name: "Thread messages" });
    setMetrics(scroller, 400, 400);
    scroller.scrollTop = 0;

    // Agent streams 220px of new output below the fold.
    setMetrics(scroller, 620, 400);
    act(() => { triggerResize(); });
    act(() => { flushFrame(); });

    // Moves smoothly instead of snapping all 220px in one frame, and never shows Jump to latest.
    expect(scroller.scrollTop).toBeGreaterThan(0);
    expect(scroller.scrollTop).toBeLessThan(220);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

    // Simulate browser firing async scroll events for each glide step while more content streams.
    act(() => { fireEvent.scroll(scroller); });
    setMetrics(scroller, 780, 400);
    act(() => { triggerResize(); });
    for (let i = 0; i < 60; i += 1) {
      act(() => { flushFrame(); });
      act(() => { fireEvent.scroll(scroller); });
    }
    expect(scroller.scrollTop).toBe(380);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("stays locked on latest through layout collapse clamping and simultaneous output growth", () => {
    render(<ThreadView />);
    const scroller = screen.getByRole("region", { name: "Thread messages" });
    setMetrics(scroller, 1400, 400);
    act(() => { triggerResize(); });
    for (let i = 0; i < 40; i += 1) act(() => { flushFrame(); });
    expect(scroller.scrollTop).toBe(1000);

    // Live status collapses (clamping scrollTop down to 940) while reply expands scrollHeight to 1560.
    setMetrics(scroller, 1560, 400);
    act(() => { fireEvent.scroll(scroller, { target: { scrollTop: 940 } }); });
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

    for (let i = 0; i < 60; i += 1) {
      act(() => { flushFrame(); });
      act(() => { fireEvent.scroll(scroller); });
    }
    expect(scroller.scrollTop).toBe(1160);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("yields immediately to upward wheel scrolling and re-engages when scrolling back to the bottom", () => {
    render(<ThreadView />);
    const scroller = screen.getByRole("region", { name: "Thread messages" });
    setMetrics(scroller, 1000, 400);
    act(() => { triggerResize(); });
    for (let i = 0; i < 60; i += 1) act(() => { flushFrame(); });
    expect(scroller.scrollTop).toBe(600);

    // User scrolls up with trackpad/wheel while new content arrives.
    act(() => {
      fireEvent.wheel(scroller, { deltaY: -40, deltaX: 0 });
      fireEvent.scroll(scroller, { target: { scrollTop: 560 } });
    });
    setMetrics(scroller, 1180, 400);
    act(() => { triggerResize(); });
    act(() => { flushFrame(); });

    // Stays pinned where the user scrolled and offers Jump to latest.
    expect(scroller.scrollTop).toBe(560);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();

    // Scrolling back down to the bottom re-engages following and hides Jump to latest.
    act(() => { fireEvent.scroll(scroller, { target: { scrollTop: 770 } }); });
    const closingJump = screen.queryByRole("button", { name: "Jump to latest" });
    if (closingJump) expect(closingJump).toHaveClass("closing");
    setMetrics(scroller, 1300, 400);
    act(() => { triggerResize(); });
    for (let i = 0; i < 60; i += 1) act(() => { flushFrame(); });
    expect(scroller.scrollTop).toBe(900);
  });

  it("ignores horizontal wheel swipes and upward wheel when already at the top of an unscrollable thread", () => {
    render(<ThreadView />);
    const scroller = screen.getByRole("region", { name: "Thread messages" });
    setMetrics(scroller, 360, 400);
    scroller.scrollTop = 0;

    // Upward wheel before overflow must not disable auto-follow.
    act(() => { fireEvent.wheel(scroller, { deltaY: -20, deltaX: 0 }); });
    setMetrics(scroller, 600, 400);
    act(() => { triggerResize(); });
    for (let i = 0; i < 60; i += 1) act(() => { flushFrame(); });
    expect(scroller.scrollTop).toBe(200);

    // Horizontal swipe across a wide code block must not disable auto-follow.
    act(() => { fireEvent.wheel(scroller, { deltaY: -2, deltaX: 40 }); });
    setMetrics(scroller, 760, 400);
    act(() => { triggerResize(); });
    for (let i = 0; i < 60; i += 1) act(() => { flushFrame(); });
    expect(scroller.scrollTop).toBe(360);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("smoothly re-engages following when the user sends a new prompt while scrolled up", () => {
    render(<ThreadView />);
    const scroller = screen.getByRole("region", { name: "Thread messages" });
    setMetrics(scroller, 1000, 400);
    act(() => { fireEvent.scroll(scroller, { target: { scrollTop: 100 } }); });
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();

    // User sends a follow-up prompt on the same thread.
    setMetrics(scroller, 1200, 400);
    act(() => {
      useAppStore.setState((state) => ({
        threads: state.threads.map((t) => ({
          ...t,
          turnStartedAt: 2000,
          items: [...t.items, { itemId: "u2", kind: "userMessage", status: "completed", text: "Follow up", turnId: "t2" }],
        })),
      }));
    });
    const closingJump = screen.queryByRole("button", { name: "Jump to latest" });
    if (closingJump) expect(closingJump).toHaveClass("closing");
    for (let i = 0; i < 80; i += 1) act(() => { flushFrame(); });
    expect(scroller.scrollTop).toBe(800);
  });

  it("attaches auto-follow when a new empty thread begins running", () => {
    seedStore({
      threads: [{
        sessionId: "s-new",
        workspacePath: "/repo",
        title: "New",
        updatedAt: new Date().toISOString(),
        status: "idle",
        unread: false,
        opened: true,
        items: [],
      }],
      selectedSessionId: "s-new",
    });
    render(<ThreadView />);
    expect(screen.queryByRole("region", { name: "Thread messages" })).toBeNull();

    // Thread starts running while still empty, mounting the scroller.
    act(() => {
      useAppStore.setState((state) => ({
        threads: state.threads.map((t) => ({ ...t, status: "running", activeTurnId: "t1", turnStartedAt: 3000 })),
      }));
    });
    const scroller = screen.getByRole("region", { name: "Thread messages" });
    setMetrics(scroller, 640, 400);
    act(() => { triggerResize(); });
    for (let i = 0; i < 60; i += 1) act(() => { flushFrame(); });
    expect(scroller.scrollTop).toBe(240);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });
});


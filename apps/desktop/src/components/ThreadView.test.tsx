import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
      activeTurnId: "t", items: [{ itemId: "u", kind: "userMessage", status: "completed", text: "Do the work", turnId: "t" }],
      plan: [{ id: "p", text: "Inspect the code", status: "inProgress" }],
    }] });
  });
  it("shows an active plan with one floating toggle and restores it inline when complete", async () => {
    render(<ThreadView />);
    const trigger = screen.getByRole("button", { name: "Plan: 0 of 1 completed" });
    expect(trigger.closest(".composer-wrap")).not.toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Plan" })).toBeNull();

    fireEvent.click(trigger);
    const plan = screen.getByRole("region", { name: "Plan" });
    expect(plan.closest(".conversation")).toBeNull();
    expect(plan.closest(".composer-wrap")).not.toBeNull();
    expect(within(plan).getByText("Plan")).toBeInTheDocument();
    expect(within(plan).queryByRole("button")).toBeNull();
    expect(screen.getAllByRole("region", { name: "Plan" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /pin plan/i })).toBeNull();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Plan" })).toBeNull());
    act(() => useAppStore.setState((s) => ({ threads: s.threads.map((t) => ({ ...t, status: "idle", plan: [{ id: "p", text: "Inspect the code", status: "completed" }] })) })));
    expect(screen.queryByRole("button", { name: /^Plan:/ })).toBeNull();
    expect(screen.getByRole("region", { name: "Plan" }).closest(".conversation")).not.toBeNull();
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

  it("dismisses the floating plan with Escape or an outside pointer without stopping the turn", async () => {
    const stopTurn = vi.fn(async () => {});
    seedStore({ stopTurn });
    render(<ThreadView />);
    const trigger = screen.getByRole("button", { name: "Plan: 0 of 1 completed" });
    fireEvent.click(trigger);
    expect(screen.getByRole("region", { name: "Plan" })).toBeInTheDocument();

    fireEvent.keyDown(document.getElementById("prompt")!, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(stopTurn).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Plan" })).toBeNull());

    fireEvent.click(trigger);
    expect(screen.getByRole("region", { name: "Plan" })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Plan" })).toBeNull());
  });
  it("places Jump to latest above the composer and jumps to the end", () => {
    render(<ThreadView />);
    const scroller = screen.getByLabelText("Agent");
    Object.defineProperties(scroller, { scrollHeight: { value: 2000, configurable: true }, clientHeight: { value: 400, configurable: true } });
    fireEvent.scroll(scroller, { target: { scrollTop: 100 } });
    const jump = screen.getByRole("button", { name: "Jump to latest" });
    expect(jump.closest(".composer-wrap")).not.toBeNull();
    fireEvent.click(jump);
    expect(scroller.scrollTop).toBe(2000);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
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

  it("uses icon-only pane controls and opens Files and Monitor directly", () => {
    seedStore({ preview: true, dockOpen: false, inspectorTab: "changes" });
    render(<ThreadView />);
    const browser = screen.getByRole("button", { name: "Toggle browser" });
    const terminal = screen.getByRole("button", { name: "Toggle terminal" });
    const files = screen.getByRole("button", { name: "Toggle files" });
    const monitor = screen.getByRole("button", { name: "Toggle monitor" });
    const changes = screen.getByRole("button", { name: "Toggle changes" });
    for (const button of [browser, terminal, files, monitor, changes]) expect(button.textContent).toBe("");
    expect(browser).toHaveAttribute("data-tooltip", "Browser");
    expect(terminal).toHaveAttribute("data-tooltip", expect.stringMatching(/^Terminal/));
    expect(files).toHaveAttribute("data-tooltip", "Files");
    expect(monitor).toHaveAttribute("data-tooltip", "Monitor");
    expect(changes).toHaveAttribute("data-tooltip", expect.stringMatching(/^Changes/));

    fireEvent.click(files);
    expect(useAppStore.getState().inspectorTab).toBe("files");
    expect(useAppStore.getState().dockOpen).toBe(true);
    expect(files).toHaveAttribute("aria-pressed", "true");
    expect(changes).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(monitor);
    expect(useAppStore.getState().inspectorTab).toBe("activity");
    expect(useAppStore.getState().dockOpen).toBe(true);
    expect(files).toHaveAttribute("aria-pressed", "false");
    expect(monitor).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(changes);
    expect(useAppStore.getState().inspectorTab).toBe("changes");
    expect(useAppStore.getState().dockOpen).toBe(true);
    expect(changes).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(monitor);
    expect(useAppStore.getState().inspectorTab).toBe("activity");
    fireEvent.click(monitor);
    expect(useAppStore.getState().dockOpen).toBe(false);
  });

  it("keeps the title bar outside the main panel, directly before it", () => {
    const { container } = render(<ThreadView />);
    const bar = container.querySelector("header.topbar");
    expect(bar).not.toBeNull();
    expect(bar?.closest("main")).toBeNull();
    // The focused-dock toggle in the title bar is styled from this adjacency.
    expect(bar?.nextElementSibling).toBe(container.querySelector("main.main"));
  });

  it("keeps the composer last in the thread column and empty states free of artwork", () => {
    seedStore({ threads: [], selectedSessionId: null });
    const { container } = render(<ThreadView />);
    expect(container.querySelector(".thread-main")?.lastElementChild).toBe(container.querySelector(".composer-wrap"));
    expect(container.querySelector(".ember-tiles")).toBeNull();
    expect(screen.getByRole("heading", { name: /What should we build/ })).toBeInTheDocument();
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

  it("the Changes toggle lands on a changes/diff tab, not Monitor, Files or Environment", () => {
    const setOpen = vi.fn();
    const setTab = vi.fn();
    // Monitor was the open inspector: switching to Changes must leave it.
    seedStore({ dockOpen: false, inspectorTab: "activity", setDockOpen: setOpen, setInspectorTab: setTab });
    const { unmount } = render(<ThreadView />);
    fireEvent.click(within(screen.getByRole("group", { name: "Thread or Changes view" })).getByRole("button", { name: "Changes" }));
    expect(setTab).toHaveBeenCalledWith("changes");
    expect(setOpen).toHaveBeenCalledWith(true);
    unmount();
    setTab.mockClear();
    seedStore({ dockOpen: false, inspectorTab: "environment" });
    const environment = render(<ThreadView />);
    fireEvent.click(within(screen.getByRole("group", { name: "Thread or Changes view" })).getByRole("button", { name: "Changes" }));
    expect(setTab).toHaveBeenCalledWith("changes");
    environment.unmount();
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

  it("renders predicted chips with their source when the feature is on", () => {
    seedStore({ suggestionsEnabled: true, suggestions: predicted(), refreshSuggestions: vi.fn(async () => {}) });
    render(<ThreadView />);
    expect(screen.getByText("Predicted from workspace state by Harness")).toBeInTheDocument();
    const chip = screen.getByRole("button", { name: /Finish the login flow/ });
    expect(chip.closest(".composer-wrap")).not.toBeNull();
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

  it("centres the empty state on the composer with the workspace beneath the heading", () => {
    seedStore({ suggestionsEnabled: false, git: { repository: true, branch: "main", dirty: false, files: [], diff: "", truncated: false }, refreshSuggestions: vi.fn(async () => {}) });
    const { container } = render(<ThreadView />);
    expect(container.querySelector(".thread-main")).toHaveClass("centered");
    const hero = screen.getByRole("region", { name: "What should we build next?" });
    expect(within(hero).getByText("repo")).toBeInTheDocument();
    expect(within(hero).getByText("main")).toBeInTheDocument();
    expect(screen.queryByText(/suggestion above the composer/)).toBeNull();
    // The chips still ride the composer's top edge, never the stage.
    expect(screen.getByRole("button", { name: /Explain this codebase/ }).closest(".composer-wrap")).not.toBeNull();
  });

  it("keeps an empty thread centred beside the terminal and docks the composer once it has messages", () => {
    seedStore({ terminalOpen: true, dockOpen: false, refreshSuggestions: vi.fn(async () => {}) });
    const terminal = render(<ThreadView />);
    expect(terminal.container.querySelector(".thread-main")).toHaveClass("centered");
    terminal.unmount();
    seedStore({
      terminalOpen: false,
      selectedSessionId: "s1",
      threads: [{ sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "idle", unread: false, opened: true, items: [{ itemId: "u1", kind: "userMessage", status: "completed", text: "Hi", turnId: "t1" }] }],
    });
    const { container } = render(<ThreadView />);
    expect(container.querySelector(".thread-main")).not.toHaveClass("centered");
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


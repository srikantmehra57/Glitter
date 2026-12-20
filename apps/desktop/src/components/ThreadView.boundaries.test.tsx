import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { ThreadView } from "./ThreadView";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";

// Which side panes throw on render; each test sets them.
const broken = vi.hoisted(() => ({ dock: false, terminal: false }));

vi.mock("./Orb", () => ({ Orb: () => <span /> }));
vi.mock("./ReviewDock", () => ({
  ReviewDock: () => {
    if (broken.dock) throw new Error("dock exploded");
    return <aside aria-label="Inspector">dock content</aside>;
  },
}));
vi.mock("./TerminalPane", () => ({
  TerminalPane: () => {
    if (broken.terminal) throw new Error("terminal exploded");
    return <aside aria-label="Terminal">terminal content</aside>;
  },
}));

describe("ThreadView pane boundaries", () => {
  beforeEach(() => {
    broken.dock = false;
    broken.terminal = false;
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetStore();
    seedStore({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w", selectedSessionId: "s1", threads: [{
      sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "idle", unread: false, opened: true,
      items: [{ itemId: "u", kind: "userMessage", status: "completed", text: "Do the work", turnId: "t" }],
    }] });
  });
  afterEach(() => vi.restoreAllMocks());

  it("a crash in the side panel leaves the thread and composer usable", () => {
    broken.dock = true;
    useAppStore.setState({ dockOpen: true });
    render(<ThreadView />);

    const panel = screen.getByRole("complementary", { name: "The side panel" });
    expect(within(panel).getByRole("alert")).toHaveTextContent("The side panel couldn’t be displayed");
    expect(screen.getByText("Do the work")).toBeInTheDocument();
    expect(document.querySelector(".composer-wrap")).not.toBeNull();
  });

  it("closing and reopening a crashed terminal mounts it afresh", () => {
    broken.terminal = true;
    useAppStore.setState({ terminalOpen: true });
    render(<ThreadView />);
    expect(screen.getByRole("complementary", { name: "The terminal" })).toHaveTextContent("The terminal couldn’t be displayed");

    act(() => useAppStore.setState({ terminalOpen: false }));
    expect(screen.queryByRole("complementary", { name: "The terminal" })).toBeNull();

    broken.terminal = false;
    act(() => useAppStore.setState({ terminalOpen: true }));
    expect(screen.getByText("terminal content")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Do the work")).toBeInTheDocument();
  });
});

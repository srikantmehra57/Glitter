import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ThreadView } from "./ThreadView";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";
import type { Thread } from "../lib/types";

vi.mock("./Orb", () => ({ Orb: () => <span /> }));
vi.mock("./ReviewDock", () => ({ ReviewDock: () => <aside /> }));
vi.mock("./TerminalPane", () => ({ TerminalPane: () => <aside /> }));

const base = { sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), unread: false, opened: true };
const ask = { itemId: "u", kind: "userMessage", status: "completed", text: "Add tests", turnId: "t1" } as const;
const reply = { itemId: "a", kind: "agentMessage", status: "completed", text: "I added the tests.", turnId: "t1" } as const;
const thread = (patch: Partial<Thread>) => ({ ...base, items: [ask], status: "idle", ...patch }) as Thread;
const chip = () => screen.queryByRole("group", { name: "Suggested next prompt" });
const setThread = (patch: Partial<Thread>) => act(() => useAppStore.setState({ threads: [thread(patch)] }));

describe("ThreadView next-prompt chip", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w", selectedSessionId: "s1", threads: [thread({ status: "running", lastTurnId: "t1" })] });
  });

  it("appears when a turn completes while the thread is open", () => {
    render(<ThreadView />);
    expect(chip()).toBeNull();
    setThread({ lastTurnId: "t1", lastOutcome: "completed", items: [ask, reply] });
    expect(chip()).toHaveTextContent("Run the tests and fix anything that fails.");
  });

  it("leaves when the next turn starts", () => {
    useAppStore.setState({ threads: [thread({ lastTurnId: "t1", lastOutcome: "completed", items: [ask, reply] })] });
    render(<ThreadView />);
    expect(chip()).not.toBeNull();
    setThread({ status: "running", lastTurnId: "t2", lastOutcome: "completed", items: [ask, reply] });
    expect(chip()).toBeNull();
  });
});

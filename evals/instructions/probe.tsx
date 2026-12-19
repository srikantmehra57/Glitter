import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useAppStore } from "../lib/store";
import type { TranscriptItem } from "../lib/types";
import { resetStore, seedStore } from "../test/store";
import { ThreadView } from "./ThreadView";

vi.mock("./Orb", () => ({ Orb: () => <span /> }));

const message = (turnId: string, text: string): TranscriptItem => ({
  itemId: turnId + ":user", kind: "userMessage", turnId, status: "completed", text,
});

const plan = (turnId: string, text: string, status: "pending" | "inProgress" | "completed"): TranscriptItem => ({
  itemId: turnId + ":checklist", kind: "taskChecklist", turnId,
  status: status === "inProgress" ? "inProgress" : "completed",
  plan: [{ id: "p", text, status }],
});

const oldItems = [message("old", "Earlier request"), plan("old", "Stale step", "inProgress")];
const later = [message("later", "Next request"), plan("later", "Current step", "inProgress")];
const cards = () => screen.getAllByRole("region", { name: "Plan" });

function show(items: TranscriptItem[], activeTurnId?: string) {
  seedStore({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w",
    selectedSessionId: "s", threads: [{
      sessionId: "s", workspacePath: "/repo", opened: true, title: "Example", unread: false,
      status: activeTurnId ? "running" : "idle", activeTurnId, items,
    }] });
  return render(<ThreadView />);
}

beforeEach(resetStore);

it("hides superseded unfinished plans", () => {
  show([...oldItems, message("another", "Another request"), plan("another", "Also stale", "pending"), ...later], "later");
  expect(screen.queryByText("Stale step")).toBeNull();
  expect(screen.queryByText("Also stale")).toBeNull();
  expect(within(screen.getByRole("region", { name: "Task checklist" })).getByText("Current step")).toBeInTheDocument();
});

it("keeps the latest unfinished plan through an unplanned follow-up", () => {
  show([...oldItems, message("quick", "Quick question")], "quick");
  expect(within(cards()[0]).getByText("Stale step")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Task checklist" })).toBeNull();
});

it("keeps completed plans in historical order", () => {
  show([message("pre", "First request"), plan("pre", "Finished first", "completed"), ...oldItems,
    message("mid", "Middle request"), plan("mid", "Finished second", "completed"), ...later], "later");
  const history = cards().filter((card) => card.textContent?.includes("Finished"));
  expect(history).toHaveLength(2);
  expect(within(history[0]).getByText("Finished first")).toBeInTheDocument();
  expect(within(history[1]).getByText("Finished second")).toBeInTheDocument();
});

it("preserves composer docking and placement", () => {
  const { container } = show([...oldItems, ...later], "later");
  const dock = screen.getByRole("region", { name: "Task checklist" });
  expect(dock.closest(".composer-wrap")).toBe(container.querySelector(".thread-main")?.lastElementChild);
  expect(screen.getAllByText("Current step")).toHaveLength(1);
  act(() => useAppStore.setState((state) => ({ threads: state.threads.map((row) => ({
    ...row, activeTurnId: undefined, status: "idle", items: [...oldItems, later[0], plan("later", "Current step", "completed")],
  })) })));
  expect(screen.queryByRole("region", { name: "Task checklist" })).toBeNull();
  expect(screen.getByText("Current step").closest(".conversation")).not.toBeNull();
});

it("preserves neighboring messages and stored inputs", () => {
  const items = [...oldItems, ...later];
  const prior = JSON.stringify(items);
  show(items, "later");
  const transcript = within(screen.getByRole("log", { name: "Thread transcript" }));
  expect(transcript.getByText("Earlier request")).toBeInTheDocument();
  expect(transcript.getByText("Next request")).toBeInTheDocument();
  expect(JSON.stringify(useAppStore.getState().threads[0].items)).toBe(prior);
});

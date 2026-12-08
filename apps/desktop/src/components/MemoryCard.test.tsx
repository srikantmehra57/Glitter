import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryCard } from "./MemoryCard";
import { resetStore, seedStore } from "../test/store";
import type { MemorySnapshot } from "../lib/types";

const SAMPLE_SNAPSHOT: MemorySnapshot = {
  global: [
    {
      id: "m-global1",
      scope: "global",
      kind: "preference",
      title: "Minimal diffs",
      content: "Keep comments concise and preserve unrelated docs.",
      tags: ["style"],
      createdAt: "2026-11-18T10:00:00.000Z",
      updatedAt: "2026-11-18T10:00:00.000Z",
      lastAccessedAt: "2026-11-18T10:00:00.000Z",
      hits: 3,
    },
  ],
  project: [
    {
      id: "m-proj1",
      scope: "project",
      kind: "pitfall",
      title: "Run tests sequentially",
      content: "Never run cargo test and node --test concurrently.",
      tags: ["testing"],
      createdAt: "2026-11-18T11:00:00.000Z",
      updatedAt: "2026-11-18T11:00:00.000Z",
      lastAccessedAt: "2026-11-18T11:00:00.000Z",
      hits: 1,
    },
  ],
  projectRoot: "/repo",
  projectTrusted: true,
  maxEntriesPerScope: 100,
};

describe("MemoryCard", () => {
  beforeEach(() => resetStore());

  it("loads memories, adds one, deletes one, and clears global scope on confirmation", async () => {
    const refreshMemory = vi.fn(async () => {});
    const saveMemoryEntry = vi.fn(async () => {});
    const deleteMemoryEntry = vi.fn(async () => {});
    const confirm = vi.fn(async () => true);

    seedStore({
      workspaces: [{ id: "w1", path: "/repo", name: "Repo", grantId: "wg-1", trusted: true }],
      selectedWorkspaceId: "w1",
      memory: SAMPLE_SNAPSHOT,
      refreshMemory,
      saveMemoryEntry,
      deleteMemoryEntry,
      confirm,
    });

    render(<MemoryCard />);
    expect(refreshMemory).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Minimal diffs")).toBeInTheDocument();
    expect(screen.getByText("Run tests sequentially")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Verify with npm run verify" } });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Run npm run verify before wrapping up." } });
    fireEvent.click(screen.getByRole("button", { name: "Add memory" }));

    await waitFor(() => expect(saveMemoryEntry).toHaveBeenCalledWith({
      scope: "global",
      kind: "fact",
      title: "Verify with npm run verify",
      content: "Run npm run verify before wrapping up.",
    }));

    fireEvent.click(screen.getByRole("button", { name: "Delete memory Minimal diffs" }));
    expect(deleteMemoryEntry).toHaveBeenCalledWith({ scope: "global", id: "m-global1" });

    fireEvent.click(screen.getByRole("button", { name: "Clear global" }));
    await waitFor(() => expect(deleteMemoryEntry).toHaveBeenCalledWith({ scope: "global", clearAll: true }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("validates empty submissions and explains untrusted workspaces cleanly", async () => {
    const saveMemoryEntry = vi.fn(async () => {});
    seedStore({
      workspaces: [{ id: "w1", path: "/untrusted", name: "Untrusted", grantId: "wg-2", trusted: false }],
      selectedWorkspaceId: "w1",
      memory: { global: [], project: [], projectRoot: "/untrusted", projectTrusted: false, maxEntriesPerScope: 100 },
      refreshMemory: vi.fn(async () => {}),
      saveMemoryEntry,
    });

    render(<MemoryCard />);
    expect(screen.getByText(/isn’t trusted, so only global memories load/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add memory" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/short title/i);
    expect(saveMemoryEntry).not.toHaveBeenCalled();
  });
});

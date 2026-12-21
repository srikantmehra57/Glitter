import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../lib/store";
import { StepTimelineDialog } from "./StepTimelineDialog";

const initial = useAppStore.getState();

function seedThread() {
  useAppStore.setState({
    ...initial,
    preview: true,
    workspaces: [{ id: "w1", path: "/repo", name: "repo", grantId: "wg-1" }],
    selectedWorkspaceId: "w1",
    selectedSessionId: "s1",
    threads: [{
      sessionId: "s1",
      agentId: "harness",
      workspacePath: "/repo",
      title: "Fix bug",
      order: 1,
      updatedAt: "2026-12-21T00:00:00.000Z",
      status: "idle",
      unread: false,
      items: [
        { itemId: "s1:t1:tool:c1", turnId: "t1", kind: "fileEdit", status: "completed", tool: "edit_file", args: JSON.stringify({ path: "src/a.ts" }), durationMs: 120 },
        { itemId: "s1:t1:tool:c2", turnId: "t1", kind: "command", status: "completed", tool: "bash", commandText: "npm test", exitCode: 1, visibleOutput: "1 failing\n" },
      ],
      snapshots: {
        t1: {
          snapshotId: "snap-1",
          sessionId: "s1",
          turnId: "t1",
          state: "ready",
          files: ["src/a.ts"],
          reason: null,
          createdAt: 10,
          steps: [
            { itemId: "s1:t1:tool:c1", state: "ready", createdAt: 10 },
            { itemId: "s1:t1:tool:c2", state: "ready", createdAt: 20 },
          ],
        },
      },
      config: { agentId: "harness" },
      modes: [],
    }],
    stepTimelineTarget: { sessionId: "s1", turnId: "t1" },
  });
}

describe("StepTimelineDialog", () => {
  beforeEach(() => {
    seedThread();
  });

  afterEach(() => {
    useAppStore.setState(initial);
    vi.restoreAllMocks();
  });

  it("scrubs checkpoints, switches diff range, and shows command output", async () => {
    render(<StepTimelineDialog />);
    expect(screen.getByRole("heading", { name: "Step timeline" })).toBeTruthy();
    expect(await screen.findByText(/2 checkpoints · Step 2 of 2/)).toBeTruthy();
    expect(screen.getByText("1 failing")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    await waitFor(() => expect(screen.getByText(/Step 1 of 2/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Through this step" }));
    expect(screen.getByRole("button", { name: "Through this step" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("branches from the selected step and closes cleanly", async () => {
    const branchFromStep = vi.fn(async () => "preview-branch-1");
    useAppStore.setState({ branchFromStep });
    render(<StepTimelineDialog />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Branch from here" }));
    });
    expect(branchFromStep).toHaveBeenCalledWith("s1", "t1", "s1:t1:tool:c2");
    fireEvent.click(screen.getByRole("button", { name: "Close step timeline" }));
    expect(useAppStore.getState().stepTimelineTarget).toBeNull();
  });
});

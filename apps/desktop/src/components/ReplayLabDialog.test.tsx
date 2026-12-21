import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../lib/store";
import { ReplayLabDialog } from "./ReplayLabDialog";

const initial = useAppStore.getState();

function seed() {
  useAppStore.setState({
    ...initial,
    preview: true,
    workspaces: [{ id: "w1", path: "/repo", name: "repo", grantId: "wg-1" }],
    selectedWorkspaceId: "w1",
    git: { repository: true, branch: "main", dirty: false, diff: "", files: [], ahead: 0, behind: 0, remotes: [] } as unknown as typeof initial.git,
    models: [
      { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic", displayLabel: "Sonnet 5" },
      { modelId: "openai/gpt-5", providerId: "openai", displayLabel: "GPT-5" },
    ] as typeof initial.models,
    repoEvals: [],
    replayRun: null,
    replayLabOpen: true,
    replayLabTab: "suite",
    replayDraft: {
      workspacePath: "/repo",
      title: "Fix list parser",
      prompt: "Return [] for empty strings",
      baseCommit: "main",
      verifyCommand: "node --test",
    },
  });
}

describe("ReplayLabDialog", () => {
  beforeEach(seed);
  afterEach(() => {
    useAppStore.setState(initial);
    vi.restoreAllMocks();
  });

  it("saves a drafted turn eval and runs the preview matrix across variants", async () => {
    render(<ReplayLabDialog />);
    expect(screen.getByRole("heading", { name: "Replay Lab" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save eval" }));
    expect(useAppStore.getState().repoEvals).toHaveLength(1);
    expect(useAppStore.getState().repoEvals[0].title).toBe("Fix list parser");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run suite" }));
    });
    await waitFor(() => expect(useAppStore.getState().replayRun?.status).toBe("completed"));
    expect(screen.getByRole("table", { name: "Variant summary" })).toBeTruthy();
    expect(screen.getAllByText(/Passed|Failed/).length).toBeGreaterThanOrEqual(2);
  });

  it("closes cleanly when dismissed", () => {
    render(<ReplayLabDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Close Replay Lab" }));
    expect(useAppStore.getState().replayLabOpen).toBe(false);
  });
});

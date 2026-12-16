import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ArenaDialog } from "./ArenaDialog";
import { useAppStore } from "../lib/store";
import { resetStore, seedStore } from "../test/store";
import type { ArenaCandidate, ArenaRace, Model } from "../lib/types";

const bridgeMocks = vi.hoisted(() => ({
  bridge: vi.fn(async (_method: string, _params?: Record<string, unknown>, _options?: { timeoutMs?: number }): Promise<unknown> => ({})),
  gitSnapshot: vi.fn(async () => ({ branch: "glitter/a", dirty: true, files: [{ path: "src/app.ts", status: "M", staged: false, unstaged: true, added: 8, removed: 2 }], diff: "", truncated: false })),
  gitWorktreeCreate: vi.fn(async (_grantId: string, base?: string) => ({ path: "/tmp/wt-mock", branch: "glitter/mock", base: base || "main", grantId: "wg-mock" })),
  gitWorktreeHandoff: vi.fn(async () => ({ files: 1, branch: "glitter/mock", snapshot: { branch: "main", dirty: true, files: [], diff: "", truncated: false } })),
  gitWorktreeRemove: vi.fn(async () => ({ branch: "glitter/mock", branchKept: false })),
}));

vi.mock("../lib/bridge", async (original) => {
  const actual = await original<typeof import("../lib/bridge")>();
  bridgeMocks.bridge.mockImplementation((...args: Parameters<typeof actual.bridge>) => actual.bridge(...args));
  return {
    ...actual,
    bridge: bridgeMocks.bridge,
    gitSnapshot: bridgeMocks.gitSnapshot,
    gitWorktreeCreate: bridgeMocks.gitWorktreeCreate,
    gitWorktreeHandoff: bridgeMocks.gitWorktreeHandoff,
    gitWorktreeRemove: bridgeMocks.gitWorktreeRemove,
  };
});

const sampleModels: Model[] = [
  { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic", displayLabel: "Claude Sonnet 5", isActive: true, cost: { input: "3", output: "15" } },
  { modelId: "openai/gpt-5", providerId: "openai", displayLabel: "GPT-5", cost: { input: "2.5", output: "10" } },
  { modelId: "google/gemini-3-pro", providerId: "google", displayLabel: "Gemini 3 Pro", cost: { input: "1.25", output: "5" } },
];

function makeCandidate(patch: Partial<ArenaCandidate> = {}): ArenaCandidate {
  return {
    id: "cand-1",
    label: "Claude Sonnet 5",
    modelId: "anthropic/claude-sonnet-5",
    providerId: "anthropic",
    planNote: "",
    worktree: { path: "/tmp/wt-1", branch: "glitter/cand-1", base: "main", grantId: "wg-1", workspaceId: "w" },
    sessionId: "h-1",
    status: "completed",
    startedAt: 1_000,
    finishedAt: 5_000,
    durationMs: 4_000,
    estimatedSpendUsd: 0.042,
    diffStat: { files: 2, added: 18, removed: 4 },
    verification: { ok: true, exitCode: 0, timedOut: false, durationMs: 220, output: "12 tests passed" },
    ...patch,
  };
}

function makeRace(patch: Partial<ArenaRace> = {}): ArenaRace {
  return {
    id: "arena-1",
    workspaceId: "w",
    workspacePath: "/repo",
    workspaceGrantId: "g",
    prompt: "Harden auth parser",
    base: "main",
    verifyCommand: "npm test",
    spendCapUsd: 0.5,
    spendCapTripped: false,
    status: "completed",
    createdAt: 1_000,
    winnerId: "cand-1",
    candidates: [
      makeCandidate(),
      makeCandidate({
        id: "cand-2",
        label: "GPT-5",
        modelId: "openai/gpt-5",
        providerId: "openai",
        worktree: { path: "/tmp/wt-2", branch: "glitter/cand-2", base: "main", grantId: "wg-2", workspaceId: "w" },
        sessionId: "h-2",
        durationMs: 6_500,
        estimatedSpendUsd: 0.095,
        diffStat: { files: 3, added: 31, removed: 9 },
        verification: { ok: false, exitCode: 1, timedOut: false, durationMs: 310, output: "Assertion failed in auth.test.ts" },
      }),
    ],
    ...patch,
  };
}

describe("ArenaDialog", () => {
  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
    seedStore({
      workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
      selectedWorkspaceId: "w",
      git: { repository: true, branch: "main", dirty: false, files: [], diff: "", truncated: false },
      models: sampleModels,
      arenaOpen: true,
    });
  });

  it("validates repository state, prompt, spend cap, and candidate count before launching", async () => {
    const user = userEvent.setup();
    render(<ArenaDialog />);

    const dialog = screen.getByRole("dialog", { name: "Worktree Arena" });
    expect(within(dialog).getAllByRole("combobox")).toHaveLength(2);

    // Add and remove 3rd candidate.
    await user.click(within(dialog).getByRole("button", { name: "Add 3rd candidate" }));
    expect(within(dialog).getAllByRole("combobox")).toHaveLength(3);
    await user.click(within(dialog).getByRole("button", { name: "Remove candidate 3" }));
    expect(within(dialog).getAllByRole("combobox")).toHaveLength(2);

    // Empty prompt validation.
    await user.click(within(dialog).getByRole("button", { name: "Start race" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/task prompt/i);

    // Non-positive spend cap validation (checked cleanly via submit handler after entering prompt).
    await user.type(within(dialog).getByLabelText("Task prompt"), "Refactor routing");
    fireEvent.change(within(dialog).getByLabelText("Shared spend cap (USD)"), { target: { value: "0" } });
    await user.click(within(dialog).getByRole("button", { name: "Start race" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/positive USD/i);

    // Non-repository disables launching and shows notice.
    act(() => {
      seedStore({ git: { repository: false, branch: "", dirty: false, files: [], diff: "", truncated: false } });
    });
    expect(within(dialog).getByText("Worktree races require a Git repository with at least one commit.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Start race" })).toBeDisabled();
  });

  it("launches a 2-model preview race in isolated worktrees and settles scorecard metrics", async () => {
    seedStore({ preview: true });
    const user = userEvent.setup();
    render(<ArenaDialog />);

    const dialog = screen.getByRole("dialog", { name: "Worktree Arena" });
    await user.type(within(dialog).getByLabelText("Task prompt"), "Add unit tests for parser");
    await user.type(within(dialog).getByLabelText("Verification command"), "npm test");
    await user.click(within(dialog).getByRole("button", { name: "Start race" }));

    await waitFor(() => {
      expect(within(dialog).getByRole("region", { name: "Arena scorecard" })).toBeInTheDocument();
      expect(within(dialog).getAllByText("Completed")).toHaveLength(2);
    });

    const state = useAppStore.getState();
    expect(state.threads).toHaveLength(2);
    expect(state.threads[0].worktree?.grantId).toBeTruthy();
    expect(state.threads[1].worktree?.grantId).toBeTruthy();
    expect(state.threads[0].worktree?.grantId).not.toBe(state.threads[1].worktree?.grantId);
    expect(within(dialog).getAllByText(/Verify passed \(0\)/)).toHaveLength(2);
  });

  it("renders ranked scorecard, screenshot preview, spend cap alert, and wired actions", async () => {
    const compareArenaCandidates = vi.fn(async () => {});
    const inspectArenaCandidate = vi.fn(async () => {});
    const reverifyArenaCandidate = vi.fn(async () => {});
    const adoptArenaCandidate = vi.fn(async () => {});
    const discardArenaCandidate = vi.fn(async () => {});
    const discardLosingArenaCandidates = vi.fn(async () => {});
    const openViewer = vi.fn();

    seedStore({
      arenaRace: makeRace({
        spendCapTripped: true,
        candidates: [
          makeCandidate({
            screenshot: { type: "image", mediaType: "image/jpeg", data: "AQID" },
            screenshotUrl: "http://localhost:5173/auth",
          }),
          makeCandidate({
            id: "cand-2",
            label: "GPT-5",
            modelId: "openai/gpt-5",
            providerId: "openai",
            worktree: { path: "/tmp/wt-2", branch: "glitter/cand-2", base: "main", grantId: "wg-2", workspaceId: "w" },
            sessionId: "h-2",
            durationMs: 6_500,
            estimatedSpendUsd: 0.495,
            diffStat: { files: 3, added: 31, removed: 9 },
            verification: { ok: false, exitCode: 1, timedOut: false, durationMs: 310, output: "Assertion failed in auth.test.ts" },
          }),
        ],
      }),
      compareArenaCandidates,
      inspectArenaCandidate,
      reverifyArenaCandidate,
      adoptArenaCandidate,
      discardArenaCandidate,
      discardLosingArenaCandidates,
      openViewer,
    });

    const user = userEvent.setup();
    render(<ArenaDialog />);

    const dialog = screen.getByRole("dialog", { name: "Worktree Arena" });
    expect(within(dialog).getByText(/Shared spend cap.*reached; remaining running candidates were stopped/)).toBeInTheDocument();
    expect(within(dialog).getByText("Top ranked")).toBeInTheDocument();
    expect(within(dialog).getByText("Verify passed (0)")).toBeInTheDocument();
    expect(within(dialog).getByText("Verify failed (1)")).toBeInTheDocument();
    expect(within(dialog).getByText("12 tests passed")).toBeInTheDocument();
    expect(within(dialog).getByText("Assertion failed in auth.test.ts")).toBeInTheDocument();
    expect(within(dialog).getByText("2 files · +18 −4")).toBeInTheDocument();

    // Screenshot thumbnail opens image viewer.
    await user.click(within(dialog).getByRole("button", { name: "Preview browser screenshot for Claude Sonnet 5" }));
    expect(openViewer).toHaveBeenCalledWith(
      [{ mediaType: "image/jpeg", base64Data: "AQID", name: "Claude Sonnet 5" }],
      0,
    );

    // Card actions fire with candidate ids.
    await user.click(within(dialog).getAllByRole("button", { name: "Inspect" })[0]);
    expect(inspectArenaCandidate).toHaveBeenCalledWith("cand-1");

    await user.click(within(dialog).getAllByRole("button", { name: "Cherry-pick" })[0]);
    expect(inspectArenaCandidate).toHaveBeenLastCalledWith("cand-1", { openDiff: true });

    await user.click(within(dialog).getAllByRole("button", { name: "Compare split" })[0]);
    expect(compareArenaCandidates).toHaveBeenCalledWith("cand-1", "cand-2");

    await user.click(within(dialog).getAllByRole("button", { name: "Re-verify" })[0]);
    expect(reverifyArenaCandidate).toHaveBeenCalledWith("cand-1");

    await user.click(within(dialog).getAllByRole("button", { name: "Adopt to Local" })[0]);
    expect(adoptArenaCandidate).toHaveBeenCalledWith("cand-1");

    await user.click(within(dialog).getAllByRole("button", { name: "Discard" })[1]);
    expect(discardArenaCandidate).toHaveBeenCalledWith("cand-2");

    await user.click(within(dialog).getByRole("button", { name: "Discard losing worktrees (1)" }));
    expect(discardLosingArenaCandidates).toHaveBeenCalled();
  });

  it("adopts winner via gitWorktreeHandoff and discards losing worktrees with deleteBranch: true", async () => {
    const confirm = vi.fn(async () => true);
    const refreshGit = vi.fn(async () => {});
    const openBeside = vi.fn(async () => {});
    const selectThread = vi.fn(async () => {});

    seedStore({
      preview: false,
      arenaOpen: false,
      confirm,
      refreshGit,
      openBeside,
      selectThread,
      arenaRace: makeRace(),
    });

    await useAppStore.getState().compareArenaCandidates("cand-1", "cand-2");
    expect(selectThread).toHaveBeenCalledWith("h-1");
    expect(openBeside).toHaveBeenCalledWith("h-2");

    await useAppStore.getState().adoptArenaCandidate("cand-1");
    expect(confirm).toHaveBeenCalled();
    expect(bridgeMocks.gitWorktreeHandoff).toHaveBeenCalledWith("wg-1");
    expect(useAppStore.getState().arenaRace?.candidates.find((c) => c.id === "cand-1")?.adopted).toBe(true);

    await useAppStore.getState().discardLosingArenaCandidates();
    expect(bridgeMocks.bridge).toHaveBeenCalledWith("deleteSession", { sessionId: "h-2" });
    expect(bridgeMocks.gitWorktreeRemove).toHaveBeenCalledWith("wg-2", { deleteBranch: true });
    expect(bridgeMocks.gitWorktreeRemove).not.toHaveBeenCalledWith("wg-1", expect.anything());
    expect(useAppStore.getState().arenaRace?.candidates.find((c) => c.id === "cand-2")?.status).toBe("discarded");
  });
});

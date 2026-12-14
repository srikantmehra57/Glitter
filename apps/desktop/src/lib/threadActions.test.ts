import { beforeEach, describe, expect, it, vi } from "vitest";
import { exportThreadMarkdown, copyAppLogPath, copySessionId, copyThreadLogPath, copyThreadPath, openAppConfig, openThreadFolder, openThreadInEditor, reportThreadIssue, threadIssueUrl, threadRootPath } from "./threadActions";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "./store";
import type { Thread } from "./types";

const native = vi.hoisted(() => ({ openPath: vi.fn(), supportPaths: vi.fn(), openConfigFile: vi.fn(), openUrl: vi.fn(), bridge: vi.fn(), saveOutputText: vi.fn() }));
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), openPath: native.openPath, supportPaths: native.supportPaths, openConfigFile: native.openConfigFile, openUrl: native.openUrl, bridge: native.bridge, saveOutputText: native.saveOutputText }));

const thread = (partial: Partial<Thread> = {}): Thread => ({
  sessionId: "h-thread-123",
  agentId: "harness",
  workspacePath: "/repo",
  title: "Fix the composer",
  updatedAt: new Date().toISOString(),
  status: "idle",
  unread: false,
  items: [],
  ...partial,
});

beforeEach(() => {
  resetStore();
  vi.clearAllMocks();
  native.supportPaths.mockResolvedValue({ appLogPath: "/logs/glitter.log", sessionLogPath: "/data/harness/sessions/h-thread-123.jsonl" });
  seedStore({
    workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
    selectedWorkspaceId: "w",
    threads: [thread()],
  });
});

describe("thread support actions", () => {
  it("uses the worktree root and grant for Finder and copied paths", async () => {
    seedStore({ threads: [thread({ worktree: { grantId: "g-wt", path: "/worktrees/one", branch: "glitter/one", base: "main", workspaceId: "w" } })] });
    const current = useAppStore.getState().threads[0];
    expect(threadRootPath(current)).toBe("/worktrees/one");
    await openThreadFolder(current.sessionId);
    expect(native.openPath).toHaveBeenCalledWith("/worktrees/one", "g-wt", "default");
    await copyThreadPath(current.sessionId);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("/worktrees/one");
  });

  it("opens local and worktree thread roots in the configured editor", async () => {
    seedStore({ editor: "cursor" });
    await openThreadInEditor("h-thread-123");
    expect(native.openPath).toHaveBeenCalledWith("/repo", "g", "cursor");

    seedStore({
      editor: "zed",
      threads: [thread({ worktree: { grantId: "g-wt", path: "/worktrees/one", branch: "glitter/one", base: "main", workspaceId: "w" } })],
    });
    await openThreadInEditor("h-thread-123");
    expect(native.openPath).toHaveBeenLastCalledWith("/worktrees/one", "g-wt", "zed");
  });

  it("copies the session ID and the Harness task log path", async () => {
    await copySessionId("h-thread-123");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("h-thread-123");
    await copyThreadLogPath("h-thread-123");
    expect(native.supportPaths).toHaveBeenCalledWith("h-thread-123");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("/data/harness/sessions/h-thread-123.jsonl");
  });

  it("reports a missing Harness log instead of copying a guessed path", async () => {
    native.supportPaths.mockResolvedValue({ appLogPath: "/logs/glitter.log", sessionLogPath: null });
    await copyThreadLogPath("h-thread-123");
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(useAppStore.getState().error).toContain("no saved session log");
  });

  it("copies the app log and opens the native config", async () => {
    await copyAppLogPath();
    expect(native.supportPaths).toHaveBeenCalledWith();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("/logs/glitter.log");
    await openAppConfig();
    expect(native.openConfigFile).toHaveBeenCalledTimes(1);
  });

  it("opens a pre-filled issue draft without exposing the workspace path", async () => {
    const current = useAppStore.getState().threads[0];
    const url = new URL(threadIssueUrl(current));
    expect(url.origin + url.pathname).toBe("https://github.com/srikantmehra57/Glitter/issues/new");
    expect(url.searchParams.get("title")).toBe("Thread issue: Fix the composer");
    expect(url.searchParams.get("body")).toContain("Session ID: h-thread-123");
    expect(url.searchParams.get("body")).toContain("Agent: Harness");
    expect(url.searchParams.get("body")).not.toContain("/repo");
    await reportThreadIssue(current.sessionId);
    expect(native.openUrl).toHaveBeenCalledWith(url.toString());
  });
});

describe("thread Markdown export", () => {
  beforeEach(() => {
    resetStore();
    native.bridge.mockReset();
    native.saveOutputText.mockReset();
    seedStore({
      composer: "unsent draft",
      threads: [{ sessionId: "h-one", workspacePath: "/repo", title: "Example", updatedAt: new Date().toISOString(), status: "idle", unread: false, items: [] }],
    });
  });

  it("saves the host's redacted transcript and leaves a cancelled save harmless", async () => {
    native.bridge.mockResolvedValue({ markdown: "# Redacted thread" });
    native.saveOutputText.mockResolvedValue(null);
    await exportThreadMarkdown("h-one");
    expect(native.bridge).toHaveBeenCalledWith("exportSession", { agentId: "harness", sessionId: "h-one" });
    expect(native.saveOutputText).toHaveBeenCalledWith("thread.md", "# Redacted thread", false);
    expect(useAppStore.getState().composer).toBe("unsent draft");
    expect(useAppStore.getState().error).toBeNull();
  });

  it("reports a failed export without opening a save dialog or changing the draft", async () => {
    native.bridge.mockRejectedValue(new Error("Saved log is damaged"));
    await exportThreadMarkdown("h-one");
    expect(native.saveOutputText).not.toHaveBeenCalled();
    expect(useAppStore.getState().error).toContain("Saved log is damaged");
    expect(useAppStore.getState().composer).toBe("unsent draft");
  });

  it("reports a failed save without changing the draft", async () => {
    native.bridge.mockResolvedValue({ markdown: "# Redacted thread" });
    native.saveOutputText.mockRejectedValue(new Error("Disk is full"));
    await exportThreadMarkdown("h-one");
    expect(useAppStore.getState().error).toContain("Disk is full");
    expect(useAppStore.getState().composer).toBe("unsent draft");
  });

  it("never calls the live host for preview threads", async () => {
    seedStore({ preview: true });
    await exportThreadMarkdown("h-one");
    expect(native.bridge).not.toHaveBeenCalled();
    expect(native.saveOutputText).not.toHaveBeenCalled();
  });
});

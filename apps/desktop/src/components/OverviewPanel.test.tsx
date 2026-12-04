import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { OverviewPanel } from "./OverviewPanel";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";

const refreshHarnessMcp = vi.fn(async () => {});
const refreshHarnessMcpConfig = vi.fn(async () => {});

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  seedStore({
    preview: true,
    workspaces: [{ id: "w", path: "/repo", name: "Portfolio", grantId: "g" }],
    selectedWorkspaceId: "w",
    selectedSessionId: "thread-1",
    threads: [{
      sessionId: "thread-1",
      agentId: "harness",
      workspacePath: "/repo",
      title: "Build the portfolio",
      updatedAt: new Date(0).toISOString(),
      status: "idle",
      unread: false,
      context: { usedTokens: 4900, windowTokens: 10000 },
      items: [
        { itemId: "one", kind: "toolCall", status: "completed", presentation: { kind: "terminal", artifactPath: "outputs/resume.html" } },
        { itemId: "two", kind: "toolCall", status: "completed", presentation: { kind: "terminal", artifactPath: "outputs/report.pdf" } },
        { itemId: "duplicate", kind: "toolCall", status: "completed", presentation: { kind: "terminal", artifactPath: "outputs/resume.html" } },
        { itemId: "ask", kind: "userMessage", status: "completed", refs: [{ id: "r", kind: "file", path: "src/app.ts" }] },
        { itemId: "sub", kind: "toolCall", tool: "task", status: "inProgress", args: JSON.stringify({ description: "Audit the styles" }) },
      ],
    }],
    git: { repository: true, branch: "feat/overview", dirty: true, diff: "", files: [{ path: "src/App.tsx", status: " M", added: 447, removed: 54 }] },
    harnessMcpConfig: { servers: [{ name: "docs", source: "workspace", transport: "http", url: "http://localhost:4000/mcp", args: 0, envKeys: [], headerKeys: [] }], error: null },
    harnessMcp: { servers: [{ name: "docs", transport: "http", tools: 4 }], error: null },
    browserState: { status: "ready", url: "http://localhost:5191/", title: "mehra", viewport: { width: 1100, height: 760 } },
    refreshHarnessMcp,
    refreshHarnessMcpConfig,
  });
});

it("shows the workspace, branch and context once, without repeating Changes", async () => {
  render(<OverviewPanel />);
  await waitFor(() => {
    expect(refreshHarnessMcp).toHaveBeenCalledWith("thread-1");
    expect(refreshHarnessMcpConfig).toHaveBeenCalledWith("thread-1");
  });
  // Every section is visible at once: nothing hides behind a disclosure.
  for (const name of ["Workspace", "Context", "Subagents", "Thread files", "Connectors", "Servers"]) {
    expect(screen.getByRole("region", { name })).toBeInTheDocument();
  }
  expect(screen.queryByText("Remote Control")).toBeNull();
  expect(screen.queryByRole("button", { name: "Commit or push" })).toBeNull();

  const context = screen.getByRole("region", { name: "Context" });
  expect(context).toHaveTextContent("49%");
  expect(within(context).getByRole("meter", { name: "Context window used" })).toHaveAttribute("aria-valuenow", "49");
  expect(context).toHaveTextContent("4.9K / 10K");
  expect(context).toHaveTextContent("5.1K left");

  fireEvent.click(screen.getByRole("button", { name: "feat/overview, 1 changed files, 447 additions and 54 deletions" }));
  expect(useAppStore.getState().inspectorTab).toBe("changes");
  fireEvent.click(screen.getByRole("button", { name: /Portfolio/ }));
  expect(useAppStore.getState().inspectorTab).toBe("files");
});

it("lists subagents, connectors and the local server", () => {
  render(<OverviewPanel />);
  const subagents = screen.getByRole("region", { name: "Subagents" });
  expect(within(subagents).getByText("Reviewer")).toBeInTheDocument();
  expect(within(subagents).getByText("Audit the styles")).toHaveAttribute("title", "Audit the styles");
  expect(subagents).toHaveTextContent("1 running");

  const connectors = screen.getByRole("region", { name: "Connectors" });
  expect(connectors).toHaveTextContent("docs");
  expect(connectors).toHaveTextContent("4 tools");
  fireEvent.click(within(connectors).getByRole("button", { name: "Manage" }));
  expect(useAppStore.getState().settingsOpen).toBe(true);
  expect(useAppStore.getState().settingsTab).toBe("Extensions");

  expect(screen.getByText("localhost:5191")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open mehra in Browser" }));
  expect(useAppStore.getState().browserOpen).toBe(true);
});

it("merges attached files and saved outputs into one deduplicated list", () => {
  const openFile = vi.fn(async () => {});
  seedStore({ openFile });
  render(<OverviewPanel />);
  const files = screen.getByRole("region", { name: "Thread files" });
  expect(within(files).getAllByText("resume.html")).toHaveLength(1);
  expect(within(files).getByRole("button", { name: /app\.ts/ })).toHaveTextContent("Attached");
  expect(within(files).getByRole("button", { name: /report\.pdf/ })).toHaveTextContent("Output");
  fireEvent.click(within(files).getByRole("button", { name: /resume\.html/ }));
  expect(openFile).toHaveBeenCalledWith("outputs/resume.html");
  fireEvent.click(within(files).getByRole("button", { name: /app\.ts/ }));
  expect(openFile).toHaveBeenCalledWith("src/app.ts");
});

it("keeps empty and unavailable states honest", () => {
  seedStore({
    selectedSessionId: null,
    threads: [],
    harnessMcp: null,
    harnessMcpConfig: null,
    browserState: { status: "ready", url: "https://example.com/", title: "Example", viewport: { width: 1100, height: 760 } },
  });
  render(<OverviewPanel />);
  expect(screen.getByText("Open a thread to see its context usage.")).toBeInTheDocument();
  expect(screen.getByText("Open a thread to see its connectors.")).toBeInTheDocument();
  expect(screen.getByText("Files you attach and files the agent saves appear here.")).toBeInTheDocument();
  expect(screen.getByText("Local servers opened in Browser appear here.")).toBeInTheDocument();
  // A remote page is not a local server.
  expect(screen.queryByText("Example")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
});

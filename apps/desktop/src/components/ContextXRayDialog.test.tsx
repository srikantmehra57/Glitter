import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "./Composer";
import { ContextXRayDialog } from "./ContextXRayDialog";
import { useAppStore } from "../lib/store";
import { resetStore, seedStore } from "../test/store";
import type { ContextInspection, Thread } from "../lib/types";

const thread = (patch: Partial<Thread> = {}): Thread => ({
  sessionId: "s1",
  workspacePath: "/repo",
  title: "Inspect Context",
  updatedAt: new Date().toISOString(),
  status: "idle",
  unread: false,
  items: [],
  opened: true,
  context: { usedTokens: 45_000, windowTokens: 200_000 },
  ...patch,
});

const sampleInspection = (patch: Partial<ContextInspection> = {}): ContextInspection => ({
  sessionId: "s1",
  modelId: "anthropic/claude-sonnet-5",
  providerWire: "anthropic",
  windowTokens: 200_000,
  provisional: false,
  inputBudget: 180_000,
  outputReserve: 20_000,
  estimatedTotal: 45_000,
  savedTokens: 0,
  utilization: 0.225,
  evictedCount: 0,
  pinnedCount: 0,
  pinnedTokens: 0,
  pinCapChars: 80_000,
  pinnedItems: [],
  messages: [
    { index: 0, endIndex: 0, role: "user", label: "Inspect store and bash output", tokens: 120, pinned: false },
    { index: 1, endIndex: 2, role: "assistant", label: "Read store.ts carefully", tokens: 12_500, pinId: "msg:read-1", pinned: false, toolCount: 1 },
    { index: 3, endIndex: 4, role: "assistant", label: "Ran npm run verify", tokens: 6_300, pinId: "msg:bash-1", pinned: false, toolCount: 1 },
    { index: 5, endIndex: 5, role: "user", label: "Now keep only the latest answer", tokens: 90, pinned: false },
    { index: 6, endIndex: 6, role: "assistant", label: "Latest assistant summary", tokens: 300, pinId: "msg:last-1", pinned: false },
  ],
  canCompactSpan: true,
  categories: [
    { id: "system_core", label: "System & rules", placement: "stable", tokens: 3_000, share: 3_000 / 45_000 },
    { id: "memory", label: "Memory", placement: "stable", tokens: 1_000, share: 1_000 / 45_000 },
    { id: "tool_outputs", label: "Tool outputs", placement: "history", tokens: 41_000, share: 41_000 / 45_000 },
  ],
  cache: {
    status: "shifted",
    hitRate: 0.62,
    lastInputTokens: 45_000,
    lastCacheReadTokens: 27_900,
    lastCacheWriteTokens: 17_100,
    shifts: ["Tool definitions changed (e.g. an MCP tool was activated)."],
  },
  heavyItems: [
    {
      callId: "call-read",
      pinId: "tool:call-read",
      tool: "read_file",
      label: "apps/desktop/src/lib/store.ts",
      originalTokens: 12_400,
      effectiveTokens: 12_400,
      savedTokens: 0,
      rung: "full",
      evicted: false,
      pinned: false,
      recoverable: true,
      inCachedPrefix: true,
      hasImages: false,
      messageIndex: 2,
    },
    {
      callId: "call-bash",
      pinId: "tool:call-bash",
      tool: "bash",
      label: "npm run verify",
      originalTokens: 6_200,
      effectiveTokens: 6_200,
      savedTokens: 0,
      rung: "full",
      evicted: false,
      pinned: false,
      recoverable: false,
      inCachedPrefix: false,
      hasImages: false,
      messageIndex: 4,
    },
  ],
  ...patch,
});

describe("ContextXRayDialog", () => {
  beforeEach(resetStore);

  it("renders token categories, cache shifts, and heavy items", () => {
    seedStore({
      threads: [thread()],
      selectedSessionId: "s1",
      contextXRayOpen: true,
      contextXRay: sampleInspection(),
    });
    render(<ContextXRayDialog />);
    const dialog = screen.getByRole("dialog", { name: "Context X-Ray" });
    expect(within(dialog).getByText("System & rules")).toBeInTheDocument();
    expect(within(dialog).getByText("Memory")).toBeInTheDocument();
    expect(within(dialog).getByText("Prefix shifted")).toBeInTheDocument();
    expect(within(dialog).getByText(/62% hit rate/)).toBeInTheDocument();
    expect(within(dialog).getByText("Tool definitions changed (e.g. an MCP tool was activated).")).toBeInTheDocument();
    expect(within(dialog).getByText("apps/desktop/src/lib/store.ts")).toBeInTheDocument();
    expect(within(dialog).getByText("In cache")).toBeInTheDocument();
    expect(within(dialog).getByText("Recoverable")).toBeInTheDocument();
  });

  it("dispatches setContextEvictions on Evict, Evict recoverable, Restore, and Restore all", async () => {
    const setContextEvictions = vi.fn(async () => {});
    seedStore({
      threads: [thread()],
      selectedSessionId: "s1",
      contextXRayOpen: true,
      contextXRay: sampleInspection(),
      setContextEvictions,
    });
    const user = userEvent.setup();
    render(<ContextXRayDialog />);

    await user.click(screen.getByRole("button", { name: "Evict bash output" }));
    expect(setContextEvictions).toHaveBeenLastCalledWith(["call-bash"]);

    await user.click(screen.getByRole("button", { name: "Evict recoverable" }));
    expect(setContextEvictions).toHaveBeenLastCalledWith(["call-read"]);

    act(() => {
      seedStore({
        contextXRay: sampleInspection({
          evictedCount: 1,
          savedTokens: 12_300,
          cache: {
            status: "warm",
            hitRate: 0.9,
            shifts: [],
            projectedShift: "Next turn will rewrite the cached prefix once (earlier messages changed), then re-stabilize.",
          },
          heavyItems: [
            { ...sampleInspection().heavyItems[0], evicted: true, rung: "evicted", effectiveTokens: 100, savedTokens: 12_300 },
            sampleInspection().heavyItems[1],
          ],
        }),
      });
    });
    expect(screen.getByText("Saved 12.3K")).toBeInTheDocument();
    expect(screen.getByText(/Next turn will rewrite the cached prefix once/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Restore read_file output" }));
    expect(setContextEvictions).toHaveBeenLastCalledWith([]);

    await user.click(screen.getByRole("button", { name: "Restore all" }));
    expect(setContextEvictions).toHaveBeenLastCalledWith([]);
  });

  it("pins and unpins tool outputs, assistant messages, and carried-over items", async () => {
    const setContextPins = vi.fn(async () => {});
    seedStore({
      threads: [thread()],
      selectedSessionId: "s1",
      contextXRayOpen: true,
      contextXRay: sampleInspection(),
      setContextPins,
    });
    const user = userEvent.setup();
    render(<ContextXRayDialog />);

    await user.click(screen.getByRole("button", { name: "Pin read_file output" }));
    expect(setContextPins).toHaveBeenLastCalledWith(["tool:call-read"]);

    await user.click(screen.getByRole("button", { name: "Pin message 2" }));
    expect(setContextPins).toHaveBeenLastCalledWith(["msg:read-1"]);

    act(() => {
      seedStore({
        contextXRay: sampleInspection({
          pinnedCount: 2,
          pinnedTokens: 13_000,
          pinnedItems: [
            { id: "tool:call-read", kind: "tool", label: "apps/desktop/src/lib/store.ts", tool: "read_file", callId: "call-read", tokens: 12_400, truncated: false, carriedOver: false },
            { id: "msg:older-compacted", kind: "assistant", label: "Critical invariant note", tokens: 600, truncated: false, carriedOver: true },
          ],
          heavyItems: [
            { ...sampleInspection().heavyItems[0], pinned: true },
            sampleInspection().heavyItems[1],
          ],
        }),
      });
    });
    expect(screen.getByText("Pinned 13K")).toBeInTheDocument();
    expect(screen.getByText("Carried over")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Unpin Critical invariant note" }));
    expect(setContextPins).toHaveBeenLastCalledWith(["tool:call-read"]);
  });

  it("selects historical span boundaries and dispatches compactSpan", async () => {
    const compactSpan = vi.fn(async () => {});
    seedStore({
      threads: [thread()],
      selectedSessionId: "s1",
      contextXRayOpen: true,
      contextXRay: sampleInspection(),
      compactSpan,
    });
    const user = userEvent.setup();
    render(<ContextXRayDialog />);

    await user.selectOptions(screen.getByLabelText("Span start message"), "1");
    await user.selectOptions(screen.getByLabelText("Span end message"), "4");
    await user.click(screen.getByRole("button", { name: "Compact span" }));
    expect(compactSpan).toHaveBeenCalledWith(1, 4);
  });

  it("disables eviction, pin, and span compaction controls while the thread is running", () => {
    seedStore({
      threads: [thread({ status: "running" })],
      selectedSessionId: "s1",
      contextXRayOpen: true,
      contextXRay: sampleInspection(),
    });
    render(<ContextXRayDialog />);
    expect(screen.getByRole("button", { name: "Evict read_file output" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pin read_file output" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Evict recoverable" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Compact span" })).toBeDisabled();
  });

  it("opens from the Composer context popover Inspect button", async () => {
    const openContextXRay = vi.fn(async () => {});
    seedStore({
      workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
      selectedWorkspaceId: "w",
      threads: [thread()],
      selectedSessionId: "s1",
      preview: true,
      openContextXRay,
    });
    const user = userEvent.setup();
    render(<Composer />);
    await user.click(screen.getByRole("button", { name: /Context window/ }));
    await user.click(screen.getByRole("button", { name: "Inspect" }));
    expect(openContextXRay).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().contextXRayOpen).toBe(false);
  });
});

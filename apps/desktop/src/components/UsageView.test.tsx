import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { UsageView } from "./UsageView";
import { useAppStore } from "../lib/store";
import { resetStore, seedStore } from "../test/store";
import type { UsageLedger, UsageTurn } from "../lib/usageLedger";

const turn = (partial: Partial<UsageTurn>): UsageTurn => ({
  key: `s:${Math.random()}`,
  at: Date.now() - 60_000,
  agentId: "harness",
  providerId: "anthropic",
  modelId: "anthropic/claude-sonnet-5",
  inputTokens: 0,
  cachedTokens: 0,
  outputTokens: 0,
  estimated: false,
  durationMs: 10_000,
  threadId: "s",
  workspace: "/repos/alpha",
  tools: {},
  ...partial,
});

const ledger: UsageLedger = {
  version: 1,
  days: [],
  turns: [
    turn({ inputTokens: 6_000, cachedTokens: 4_500, outputTokens: 1_500, effort: "high", tools: { bash: 2, read_file: 3 }, workspace: "/repos/alpha" }),
    turn({ agentId: "harness", providerId: "openai", modelId: "openai/gpt-5.5", inputTokens: 2_000, outputTokens: 500, workspace: "/repos/beta" }),
    turn({ agentId: "grok", providerId: "xai", modelId: "grok-4.7", outputTokens: 0, estimated: true, workspace: "/repos/alpha" }),
  ],
};

function seed(extra: Record<string, unknown> = {}) {
  seedStore({ preview: false, usageLedger: ledger, agents: [], ...extra });
}

describe("UsageView", () => {
  beforeEach(() => { resetStore(); });

  it("opens on recorded turns and switches the chart and ranking to tokens together", () => {
    seed();
    render(<UsageView embedded />);

    const activity = screen.getByRole("region", { name: "Activity" });
    expect(within(activity).getByRole("status", { name: "Period total" })).toHaveTextContent("3 turns");
    expect(within(activity).getByRole("button", { name: "Turns" })).toHaveAttribute("aria-pressed", "true");
    const breakdown = screen.getByRole("region", { name: "Usage breakdown" });
    expect(within(breakdown).getByRole("button", { name: /grok-4.7.*1 turn/ })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Estimated spend" })).toHaveTextContent("Partial estimate");
    expect(screen.queryByRole("region", { name: "Tools used" })).toBeNull();

    fireEvent.click(within(activity).getByRole("button", { name: "Tokens" }));
    expect(within(activity).getByRole("status", { name: "Period total" })).toHaveTextContent("≈10K tokens");
    expect(within(breakdown).getByRole("button", { name: /claude-sonnet-5.*7.5K tokens.*75%/ })).toBeInTheDocument();
    expect(within(breakdown).queryByRole("button", { name: /grok-4.7/ })).toBeNull();
  });

  it("lets a model or workspace narrow activity without hiding the other models from the breakdown", () => {
    seed({ workspaces: [{ id: "b", path: "/repos/beta", name: "Atlas", icon: "rocket" }] });
    render(<UsageView embedded />);
    const activity = screen.getByRole("region", { name: "Activity" });
    const breakdown = screen.getByRole("region", { name: "Usage breakdown" });

    fireEvent.click(within(breakdown).getByRole("button", { name: /claude-sonnet-5/ }));
    expect(within(activity).getByRole("status", { name: "Period total" })).toHaveTextContent("1 turn");
    expect(within(breakdown).getByRole("button", { name: /gpt-5.5/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Remove model filter/ }));
    expect(within(activity).getByRole("status", { name: "Period total" })).toHaveTextContent("3 turns");

    fireEvent.click(within(breakdown).getByRole("button", { name: "Workspaces" }));
    expect(within(breakdown).getByRole("button", { name: /alpha/ })).toBeInTheDocument();
    fireEvent.click(within(breakdown).getByRole("button", { name: /Atlas/ }));
    expect(within(activity).getByRole("status", { name: "Period total" })).toHaveTextContent("1 turn");
    fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
    expect(screen.getByRole("option", { name: /Atlas.*\/repos\/beta/ }).querySelector(".lucide-rocket")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: /All workspaces/ }));
    expect(within(activity).getByRole("status", { name: "Period total" })).toHaveTextContent("3 turns");
  });

  it("reads a period's exact count with a pointer or arrow keys", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = new Date(2026, 9, 23, 15);
    vi.setSystemTime(now);
    try {
      seed({
        usageLedger: {
          version: 1, days: [],
          turns: [turn({ at: new Date(2026, 9, 22, 10).getTime() }), turn({ at: now.getTime() - 60_000 })],
        },
      });
      render(<UsageView embedded />);
      const chart = screen.getByRole("group", { name: "Turns per day" });
      const yesterday = within(chart).getByRole("button", { name: /Oct 22.*1 turn/ });
      const today = within(chart).getByRole("button", { name: /Oct 23.*1 turn/ });
      fireEvent.pointerEnter(yesterday);
      expect(yesterday).toHaveAttribute("aria-pressed", "true");
      act(() => yesterday.focus());
      fireEvent.keyDown(yesterday, { key: "ArrowRight" });
      expect(today).toHaveFocus();
      expect(today).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(screen.getByRole("button", { name: "1 year" }));
      expect(screen.getByRole("group", { name: "Turns per week" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps estimates in separate currencies and flags usage without a price", () => {
    seed({
      usageLedger: {
        version: 1, days: [],
        turns: [
          turn({ calls: [{ at: Date.now() - 60_000, providerId: "test", modelId: "test/usd", inputTokens: 100, cachedTokens: 0, outputTokens: 0, durationMs: 1, toolCalls: 0, estimatedCost: { currency: "USD", amount: 2, partial: false } }] }),
          turn({ calls: [{ at: Date.now() - 60_000, providerId: "test", modelId: "test/eur", inputTokens: 100, cachedTokens: 0, outputTokens: 0, durationMs: 1, toolCalls: 0, estimatedCost: { currency: "EUR", amount: 3, partial: false } }] }),
          turn({ modelId: "test/unknown", providerId: "test", inputTokens: 3_000 }),
        ],
      },
    });
    render(<UsageView embedded />);
    const spend = screen.getByRole("region", { name: "Estimated spend" });
    expect(spend).toHaveTextContent("$2.00");
    expect(spend).toHaveTextContent("EUR 3.00");
    expect(spend).toHaveTextContent("Partial estimate");
  });

  it("lists every model call behind a recent Harness turn in Recent turns", () => {
    const now = Date.now();
    seed({
      usageLedger: {
        version: 1,
        days: [],
        turns: [turn({
          inputTokens: 2_300,
          cachedTokens: 900,
          outputTokens: 120,
          durationMs: 30_000,
          calls: [
            { at: now - 90_000, providerId: "anthropic", modelId: "anthropic/claude-sonnet-5", effort: "high", inputTokens: 900, cachedTokens: 0, outputTokens: 40, stopReason: "tool_use", durationMs: 12_000, toolCalls: 2 },
            { at: now - 60_000, providerId: "anthropic", modelId: "anthropic/claude-sonnet-5", effort: "high", inputTokens: 1_400, cachedTokens: 900, outputTokens: 80, stopReason: "end_turn", durationMs: 18_000, attempt: 2, toolCalls: 0 },
          ],
        })],
      },
    });
    render(<UsageView embedded />);
    const card = screen.getByRole("region", { name: "Recent turns" });
    const disclosure = card.querySelector("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    fireEvent.click(within(card).getByText("Recent turns"));
    expect(disclosure).toHaveAttribute("open");
    const group = card.querySelector(".usage-call-turns > li") as HTMLElement;
    expect(within(group).getByText("2 calls · 2.4K tokens · 30s")).toBeInTheDocument();
    const rows = [...group.querySelectorAll(".usage-call-list > li")] as HTMLElement[];
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("900 in · 40 out · 2 tools")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Tool use")).toBeInTheDocument();
    expect(within(rows[0]).getByText("high")).toBeInTheDocument();
    expect(within(rows[1]).getByText("attempt 2")).toBeInTheDocument();
    expect(within(rows[1]).getByText("End turn")).toBeInTheDocument();
    expect(within(rows[1]).getByText("1.4K in · 80 out")).toHaveAttribute("title", "1,400 input, 900 of it cached · 80 output tokens");
  });

  it("attributes routed call costs to the model that ran them", () => {
    const now = Date.now();
    seed({
      usageLedger: {
        version: 1,
        days: [],
        turns: [turn({
          calls: [
            { at: now - 30_000, providerId: "anthropic", modelId: "anthropic/claude-opus-4-1", role: "lead", stage: "lead-plan", inputTokens: 400, cachedTokens: 0, outputTokens: 60, stopReason: "end_turn", durationMs: 8_000, toolCalls: 0, estimatedCost: { currency: "USD", amount: 1, partial: false } },
            { at: now, providerId: "deepseek", modelId: "deepseek/deepseek-v4", role: "builder", stage: "builder", inputTokens: 900, cachedTokens: 0, outputTokens: 120, stopReason: "end_turn", durationMs: 9_000, toolCalls: 1, estimatedCost: { currency: "USD", amount: 2, partial: false } },
          ],
        })],
      },
    });
    render(<UsageView embedded />);
    const spend = screen.getByRole("region", { name: "Estimated spend" });
    expect(within(spend).getByText("$3.00")).toBeVisible();
    expect(within(spend).getByText("deepseek-v4")).toBeVisible();
    expect(within(spend).getByText("$2.00")).toBeVisible();
    const card = screen.getByRole("region", { name: "Recent turns" });
    const rows = [...card.querySelectorAll(".usage-call-what")] as HTMLElement[];
    expect(rows[0]).toHaveTextContent("Lead");
    expect(rows[1]).toHaveTextContent("Builder");
  });

  it("filters Turn waterfall calls to one thread and returns to all threads", () => {
    const now = Date.now();
    const call = { at: now - 60_000, providerId: "anthropic", modelId: "anthropic/claude-sonnet-5", inputTokens: 100, cachedTokens: 0, outputTokens: 20, stopReason: "end_turn", durationMs: 1_000, toolCalls: 0 };
    seed({
      trajectoryThreadId: "s1",
      threads: [{ sessionId: "s1", workspacePath: "/repos/alpha", title: "Fix the composer", updatedAt: new Date(now).toISOString(), status: "idle", unread: false, items: [] }],
      usageLedger: {
        version: 1,
        days: [],
        turns: [
          turn({ key: "s1:t1", threadId: "s1", calls: [call] }),
          turn({ key: "s2:t2", threadId: "s2", providerId: "openai", modelId: "openai/gpt-5.5", calls: [{ ...call, providerId: "openai", modelId: "openai/gpt-5.5" }] }),
        ],
      },
    });
    render(<UsageView embedded />);
    expect(screen.getByText("Fix the composer")).toBeVisible();
    const card = screen.getByRole("region", { name: "Recent turns" });
    expect(card.querySelectorAll(".usage-call-turns > li")).toHaveLength(1);
    expect(within(card).getAllByText("claude-sonnet-5")).not.toHaveLength(0);
    expect(within(card).queryByText("gpt-5.5")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View all threads" }));
    expect(useAppStore.getState().trajectoryThreadId).toBeNull();
    expect(screen.getByRole("region", { name: "Recent turns" }).querySelectorAll(".usage-call-turns > li")).toHaveLength(2);
  });

  it("shows honest empty states when nothing is recorded", () => {
    seed({ usageLedger: { version: 1, turns: [], days: [] } });
    render(<UsageView embedded />);
    expect(screen.getByText("No usage recorded yet")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Estimated spend" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Usage breakdown" })).toBeNull();
    expect(screen.getByRole("button", { name: "Clear history" })).toBeDisabled();
  });

  it("adds rolled-up ledger days to the totals only inside the matching window", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 23, 15, 0, 0));
    try {
      seed({
        usageLedger: {
          version: 1,
          turns: [turn({ at: Date.now() - 3_600_000, inputTokens: 1_000, outputTokens: 200, durationMs: 12 * 60_000, threadId: "today", key: "today" })],
          days: [{
            day: "2026-10-01",
            agentId: "harness",
            providerId: "anthropic",
            modelId: "anthropic/claude-sonnet-5",
            turns: 2,
            estimatedTurns: 0,
            inputTokens: 200_000,
            cachedTokens: 0,
            outputTokens: 22_200,
            durationMs: 0,
            tools: { bash: 4 },
          }],
        },
      });
      render(<UsageView embedded />);
      const activity = screen.getByRole("region", { name: "Activity" });
      expect(within(activity).getByRole("status", { name: "Period total" })).toHaveTextContent("3 turns");
      const breakdown = screen.getByRole("region", { name: "Usage breakdown" });
      fireEvent.click(within(breakdown).getByRole("button", { name: "Workspaces" }));
      expect(within(breakdown).getByText(/Workspace recorded for 1 of 3 turns/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "7 days" }));
      expect(within(activity).getByRole("status", { name: "Period total" })).toHaveTextContent("1 turn");
      expect(within(breakdown).queryByText(/Workspace recorded for/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("redraws as soon as a finished turn changes the stored ledger", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date(2026, 9, 23, 15).getTime();
    vi.setSystemTime(start);
    try {
      seed({ usageLedger: { version: 1, days: [], turns: [] } });
      render(<UsageView embedded />);
      expect(screen.getByText("No usage recorded yet")).toBeInTheDocument();
      vi.setSystemTime(start + 1_000);
      act(() => {
        seedStore({ usageLedger: { version: 1, days: [], turns: [turn({ at: Date.now(), inputTokens: 1_200, outputTokens: 300 })] } });
      });
      expect(within(screen.getByRole("region", { name: "Activity" })).getByRole("status", { name: "Period total" })).toHaveTextContent("1 turn");
      expect(screen.queryByText("No usage recorded yet")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the history after confirming", async () => {
    const confirm = vi.fn(async () => true);
    seed({ confirm });
    render(<UsageView embedded />);
    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    await vi.waitFor(() => expect(useAppStore.getState().usageLedger.turns).toEqual([]));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Clear usage history?", danger: true }));
  });
});

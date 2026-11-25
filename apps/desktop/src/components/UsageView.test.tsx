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

  it("summarizes tokens, spend, cache and the token mix, then lists models and tools", () => {
    seed();
    render(<UsageView embedded />);

    const summary = screen.getByRole("region", { name: "Usage summary" });
    expect(summary).toHaveTextContent("Tokens used");
    expect(summary).toHaveTextContent("≈10K");
    expect(summary).toHaveTextContent("Read from cache");
    expect(summary).toHaveTextContent("56%"); // 4,500 / 8,000 input tokens
    expect(within(summary).getByLabelText("1 day")).toBeInTheDocument();
    expect(within(summary).getByRole("img", { name: /Token breakdown: 45% cached input, 35% fresh input, 20% output/ })).toBeInTheDocument();
    expect(summary).toHaveTextContent("Context the provider reused; billed at a discount");

    const models = screen.getByRole("region", { name: "By model" });
    const rows = within(models).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual(["claude-sonnet-5", "gpt-5.5"]);
    expect(rows[0]).toHaveTextContent("Anthropic");
    expect(rows[0]).toHaveTextContent("75%");
    expect(rows[1]).toHaveTextContent("OpenAI");

    const tools = screen.getByRole("region", { name: "Tools used" });
    expect(tools).toHaveTextContent("5 tool calls in this window");
    expect(within(tools).getByText("read file")).toBeInTheDocument();
    expect(within(tools).getByText("3 runs")).toBeInTheDocument();

    expect(within(screen.getByRole("region", { name: "By workspace" })).getByText("alpha")).toBeInTheDocument();
    expect(screen.getByText(/≈ marks 1 turn whose agent reported no counts/)).toBeInTheDocument();
  });

  it("filters by workspace and by model, and changes the time window", () => {
    seed();
    render(<UsageView embedded />);
    const summary = screen.getByRole("region", { name: "Usage summary" });

    fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
    fireEvent.click(screen.getByRole("option", { name: /beta/ }));
    expect(summary).toHaveTextContent("2.5K");
    fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
    fireEvent.click(screen.getByRole("option", { name: /All workspaces/ }));
    expect(summary).toHaveTextContent("≈10K");

    const models = screen.getByRole("region", { name: "By model" });
    fireEvent.click(within(models).getByRole("button", { name: /claude-sonnet-5/ }));
    expect(summary).toHaveTextContent("7.5K");
    fireEvent.click(screen.getByRole("button", { name: /Model: claude-sonnet-5/ }));
    expect(summary).toHaveTextContent("≈10K");

    expect(screen.getByRole("tab", { name: "30 days" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("img", { name: "Tokens per day across 30 days" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "All year" }));
    expect(screen.getByRole("img", { name: /Tokens per week across \d+ weeks/ })).toBeInTheDocument();
  });

  it("reads a day's total on hover with a single immediate tooltip", () => {
    seed();
    render(<UsageView embedded />);
    const chart = screen.getByRole("img", { name: "Tokens per day across 30 days" });
    const days = chart.querySelectorAll<HTMLElement>(".usage-day");
    const today = days[days.length - 1];
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerEnter(today);
    expect(screen.getByRole("tooltip")).toHaveTextContent(/tokens/);
    fireEvent.pointerLeave(chart);
    expect(screen.queryByRole("tooltip")).toBeNull();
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

  it("tags each routed call with the role that made it", () => {
    const now = Date.now();
    seed({
      usageLedger: {
        version: 1,
        days: [],
        turns: [turn({
          calls: [
            { at: now - 30_000, providerId: "anthropic", modelId: "anthropic/claude-opus-4-1", role: "lead", stage: "lead-plan", inputTokens: 400, cachedTokens: 0, outputTokens: 60, stopReason: "end_turn", durationMs: 8_000, toolCalls: 0 },
            { at: now, providerId: "deepseek", modelId: "deepseek/deepseek-v4", role: "builder", stage: "builder", inputTokens: 900, cachedTokens: 0, outputTokens: 120, stopReason: "end_turn", durationMs: 9_000, toolCalls: 1 },
          ],
        })],
      },
    });
    render(<UsageView embedded />);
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
    expect(screen.getByText("Fix the composer")).toBeInTheDocument();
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
    const summary = screen.getByRole("region", { name: "Usage summary" });
    expect(within(summary.querySelector(".lead") as HTMLElement).getByText("0")).toBeInTheDocument();
    expect(screen.getByText("Daily activity appears after your first turn.")).toBeInTheDocument();
    expect(screen.getByText("Each model’s share appears here after your first turn.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Tools used" })).toBeNull();
    expect(screen.getByText("Harness turns list every call here. Other agents report totals only.")).toBeInTheDocument();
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
      const summary = screen.getByRole("region", { name: "Usage summary" });
      expect(within(summary).getByText("223.4K")).toBeInTheDocument();
      expect(screen.getByText("4 runs")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("tab", { name: "7 days" }));
      expect(within(summary).getByText("1.2K")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("redraws as soon as a finished turn changes the stored ledger", () => {
    seed({ usageLedger: { version: 1, turns: [], days: [] } });
    render(<UsageView embedded />);
    expect(screen.getByText("Daily activity appears after your first turn.")).toBeInTheDocument();
    act(() => { seedStore({ usageLedger: { version: 1, days: [], turns: [turn({ inputTokens: 1_200, outputTokens: 300 })] } }); });
    expect(within(screen.getByRole("region", { name: "Usage summary" }).querySelector(".lead") as HTMLElement).getByText("1.5K")).toBeInTheDocument();
    expect(screen.queryByText("Daily activity appears after your first turn.")).toBeNull();
  });

  it("clears the history after confirming", async () => {
    const confirm = vi.fn(async () => true);
    seed({ confirm });
    render(<UsageView embedded />);
    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));
    await vi.waitFor(() => expect(useAppStore.getState().usageLedger.turns).toEqual([]));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Clear usage history?", danger: true }));
  });

  it("counts total tokens up smoothly and finishes immediately under Reduce motion", async () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));
    let at = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => at);
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback: FrameRequestCallback) => {
      at += 100;
      const stamp = at;
      return window.setTimeout(() => callback(stamp), 0) as unknown as number;
    });
    try {
      seed();
      render(<UsageView embedded />);
      const summary = screen.getByRole("region", { name: "Usage summary" });
      const lead = () => summary.querySelector(".lead strong")?.textContent;
      expect(lead()).toBe("≈0");
      act(() => useAppStore.setState({ reduceMotion: true }));
      await vi.waitFor(() => expect(lead()).toBe("≈10K"));
    } finally {
      raf.mockRestore();
      now.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

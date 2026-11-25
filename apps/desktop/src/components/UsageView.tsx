import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { createPortal } from "react-dom";
import {
  ChevronRight,
  Clock3,
  Cpu,
  FilePenLine,
  FileText,
  FolderGit2,
  Globe,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { builtInPrice, mergeModelCost } from "../../../../packages/glitter-harness/src/harness/pricing";
import { estimateCallCost, formatCost } from "../lib/cost";
import { formatDuration, humanizeStopReason } from "../lib/format";
import { mockUsageLedger } from "../lib/mock";
import { ORCHESTRATOR_USAGE_ROLE_LABELS } from "../lib/orchestrator";
import { motionReduced } from "../lib/presence";
import { PROVIDERS, customProviders } from "../lib/providers";
import { CHATGPT_PROVIDER_ID } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { ChatGptUsageLink } from "./ChatGptPlan";
import { useAppStore } from "../lib/store";
import { SelectMenu } from "./SelectMenu";
import type { Model, ModelCall } from "../lib/types";
import {
  buildModelSkyline,
  buildToolSymphony,
  computeTokenEconomy,
  filterSlicesByRange,
  formatCount,
  peakTokens,
  sliceWorkspaceKey,
  streakStats,
  workspaceLabelFor,
  type TelemetryRange,
} from "../lib/usageChart";
import { groupUsage, ledgerSlices, type UsageSlice } from "../lib/usageLedger";

const RANGES: Array<{ id: TelemetryRange; label: string }> = [
  { id: 7, label: "7 days" },
  { id: 30, label: "30 days" },
  { id: 90, label: "90 days" },
  { id: 365, label: "All year" },
];

const COLOR_SLOTS = 5;
const TRAJECTORY_TURNS = 8;
const tokensOf = (entry: { inputTokens: number; outputTokens: number }) => entry.inputTokens + entry.outputTokens;
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

const PROVIDER_NAMES: Record<string, string> = {
  ...Object.fromEntries(PROVIDERS.map((provider) => [provider.id, provider.name])),
  meta: "Meta",
  alibaba: "Alibaba Cloud",
  opencode: "OpenCode Zen",
};

export const providerName = (id: string, customs: ReadonlyArray<{ id: string; name: string }> = []) =>
  PROVIDER_NAMES[id] ?? customs.find((row) => row.id === id)?.name ?? (id === "harness" ? "Harness" : (id ? id[0].toUpperCase() + id.slice(1) : "Unknown"));

const modelLabel = (modelId: string) => (modelId === "other" ? "Other" : modelId.includes("/") ? modelId.slice(modelId.indexOf("/") + 1) : modelId);

const TOOL_ICONS: Record<string, ComponentType<{ size?: number; "aria-hidden"?: boolean }>> = {
  bash: Terminal,
  shell: Terminal,
  codebase_search: Search,
  grep: Search,
  read_file: FileText,
  edit_file: FilePenLine,
  web_search: Globe,
  web_fetch: Globe,
};

function Count({ value, format = formatCount }: { value: number; format?: (value: number) => string }) {
  const reduceMotion = useAppStore((state) => state.reduceMotion);
  const [shown, setShown] = useState(() => (motionReduced() ? value : 0));
  const latest = useRef(shown);
  latest.current = shown;
  useEffect(() => {
    if (reduceMotion || motionReduced() || latest.current === value) { setShown(value); return; }
    const from = latest.current;
    const started = performance.now();
    let frame = 0;
    const tick = (at: number) => {
      const progress = Math.min(1, (at - started) / 650);
      setShown(Math.round(from + (value - from) * (1 - (1 - progress) ** 3)));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reduceMotion]);
  return <>{format(shown)}</>;
}

type UsageTip = { text: string; x: number; y: number; below: boolean };

function useUsageTip() {
  const [tip, setTip] = useState<UsageTip | null>(null);
  const open = tip !== null;
  useEffect(() => {
    if (!open) return;
    const hide = () => setTip(null);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return {
    tip,
    show: (target: Element, text: string) => {
      const rect = target.getBoundingClientRect();
      const below = rect.top < 56;
      const margin = Math.min(120, window.innerWidth / 2);
      setTip({
        text,
        x: Math.min(Math.max(rect.left + rect.width / 2, margin), window.innerWidth - margin),
        y: below ? rect.bottom : rect.top,
        below,
      });
    },
    hide: () => setTip(null),
  };
}

function resolveModelCost(modelId: string | undefined, providerId: string, catalog: readonly Model[]) {
  const hit = modelId ? catalog.find((model) => model.modelId === modelId) : undefined;
  const bare = modelId?.includes("/") ? modelId.slice(modelId.indexOf("/") + 1) : modelId ?? "";
  return mergeModelCost(hit?.cost, bare ? builtInPrice(providerId, bare) : null);
}

function summarizeWindowSpend(slices: readonly UsageSlice[], catalog: readonly Model[]) {
  const currencies = new Map<string, number>();
  let partial = false;
  let pricedAny = false;

  for (const slice of slices) {
    if (slice.calls?.length) {
      for (const call of slice.calls) {
        const cost = call.estimatedCost ?? estimateCallCost(call, resolveModelCost(call.modelId, call.providerId, catalog));
        if (!cost) { partial = true; continue; }
        currencies.set(cost.currency, (currencies.get(cost.currency) ?? 0) + cost.amount);
        partial = partial || cost.partial;
        pricedAny = true;
      }
      continue;
    }
    const cost = estimateCallCost(
      { inputTokens: slice.inputTokens, cachedTokens: slice.cachedTokens, outputTokens: slice.outputTokens },
      resolveModelCost(slice.modelId, slice.providerId, catalog),
    );
    if (!cost) { if (tokensOf(slice) > 0) partial = true; continue; }
    currencies.set(cost.currency, (currencies.get(cost.currency) ?? 0) + cost.amount);
    partial = partial || cost.partial;
    pricedAny = true;
  }

  const list = [...currencies.entries()].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => a.currency.localeCompare(b.currency));
  return { list, partial, pricedAny };
}

const callTokens = (call: ModelCall) => `${call.inputTokens.toLocaleString()} input${call.cachedTokens ? `, ${call.cachedTokens.toLocaleString()} of it cached` : ""} · ${call.outputTokens.toLocaleString()} output tokens`;

/** Turn Seismograph & Call Waterfall: scaled timeline bars showing context ramp and cache hits. */
function Trajectory({
  turns,
  slots,
  modelSlots,
  emptyText = "Harness turns list every call here. Other agents report totals only.",
}: {
  turns: UsageSlice[];
  slots: Map<string, number>;
  modelSlots: Map<string, number>;
  emptyText?: string;
}) {
  return (
    <section className="usage-trajectory" aria-labelledby="usage-trajectory-title">
      <div className="usage-section-head">
        <div>
          <h2 id="usage-trajectory-title">Recent turns</h2>
          <p>Open a turn to see each model call it made: tokens, cache reads, why it stopped and how long it took.</p>
        </div>
      </div>
      {turns.length ? (
        <ol className="usage-call-turns">
          {turns.map((slice) => {
            const calls = slice.calls ?? [];
            const at = new Date(slice.at);
            const totalDuration = Math.max(1, calls.reduce((sum, call) => sum + Math.max(1, call.durationMs), 0));
            const maxCallTokens = Math.max(1, ...calls.map((call) => call.inputTokens + call.outputTokens));
            let offsetCursor = 0;

            return (
              <li key={`${slice.threadId ?? "turn"}:${slice.at}`}>
                <details>
                  <summary>
                    <i className="usage-swatch" data-slot={slots.get(slice.providerId) ?? 0} aria-hidden="true" />
                    <ChevronRight size={13} className="usage-call-chevron" aria-hidden="true" />
                    <strong>{modelLabel(slice.modelId ?? "")}</strong>
                    {slice.workspace ? <span className="usage-call-ws">{workspaceLabelFor(slice.workspace)}</span> : null}
                    <span className="usage-call-spark" aria-hidden="true">
                      {calls.map((call, idx) => (
                        <i
                          key={`${call.at}:${idx}`}
                          data-slot={modelSlots.get(call.modelId) ?? slots.get(call.providerId) ?? 1}
                          style={{ flexGrow: Math.max(1, call.durationMs) }}
                        />
                      ))}
                    </span>
                    <span className="usage-call-when">{at.toLocaleDateString([], { month: "short", day: "numeric" })} · {at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                    <span className="usage-call-sum">{plural(calls.length, "call")} · {formatCount(tokensOf(slice))} tokens · {formatDuration(slice.durationMs)}</span>
                  </summary>
                  <ol className="usage-call-list">
                    {calls.map((call, position) => {
                      const leftPct = (offsetCursor / totalDuration) * 100;
                      const widthPct = Math.max(3, (Math.max(1, call.durationMs) / totalDuration) * 100);
                      offsetCursor += Math.max(1, call.durationMs);
                      const callTok = call.inputTokens + call.outputTokens;
                      const cachedShare = call.inputTokens > 0 ? Math.min(1, call.cachedTokens / call.inputTokens) : 0;
                      const barSlot = modelSlots.get(call.modelId) ?? slots.get(call.providerId) ?? 1;
                      const costLabel = call.estimatedCost ? `${call.estimatedCost.partial ? "≈" : ""}${formatCost(call.estimatedCost.amount, call.estimatedCost.currency)}` : null;
                      return (
                        <li key={`${call.at}:${position}`}>
                          <span className="usage-call-step">{position + 1}</span>
                          <span className="usage-call-what">
                            {call.role ? <span className="picker-tag usage-call-role">{ORCHESTRATOR_USAGE_ROLE_LABELS[call.role]}</span> : null}
                            {modelLabel(call.modelId)}
                            {call.effort ? <em>{call.effort}</em> : null}
                            {call.attempt ? <span className="picker-tag usage-call-retry">attempt {call.attempt}</span> : null}
                          </span>
                          <span className="usage-waterfall-track" title={`Timeline ${Math.round(widthPct)}% · Context ${Math.round((callTok / maxCallTokens) * 100)}% of peak call (${Math.round(cachedShare * 100)}% cached)`}>
                            <span
                              className="usage-waterfall-bar"
                              data-slot={barSlot}
                              style={{ left: `${leftPct.toFixed(1)}%`, width: `${Math.min(100 - leftPct, widthPct).toFixed(1)}%` }}
                            >
                              {cachedShare > 0 ? <i className="usage-waterfall-cache" style={{ width: `${Math.round(cachedShare * 100)}%` }} /> : null}
                            </span>
                          </span>
                          <span className="usage-call-tokens" title={callTokens(call)}>
                            {formatCount(call.inputTokens)} in · {formatCount(call.outputTokens)} out{call.toolCalls ? ` · ${plural(call.toolCalls, "tool")}` : ""}
                            {costLabel ? ` · ${costLabel}` : ""}
                          </span>
                          <span className="usage-call-stop">{humanizeStopReason(call.stopReason)}</span>
                          <span className="usage-call-time">{formatDuration(call.durationMs)}</span>
                        </li>
                      );
                    })}
                  </ol>
                </details>
              </li>
            );
          })}
        </ol>
      ) : <p className="usage-empty">{emptyText}</p>}
    </section>
  );
}

export function UsageView({ embedded = false, actionsHost }: { embedded?: boolean; actionsHost?: HTMLElement | null } = {}) {
  const stored = useAppStore((state) => state.usageLedger);
  const catalog = useAppStore((state) => state.models);
  const hasChatGptAccount = useAppStore((state) => Boolean(state.chatGptStatus?.accounts.length));
  const trajectoryThreadId = useAppStore((state) => state.trajectoryThreadId);
  const trajectoryThreadTitle = useAppStore((state) => state.trajectoryThreadId ? state.threads.find((thread) => thread.sessionId === state.trajectoryThreadId)?.title : undefined);
  const clearTrajectory = useAppStore((state) => state.clearThreadTrajectory);
  const preview = useAppStore((state) => state.preview);
  const confirm = useAppStore((state) => state.confirm);
  const clearUsageHistory = useAppStore((state) => state.clearUsageHistory);
  const { tip, show: showTip, hide: hideTip } = useUsageTip();

  const [range, setRange] = useState<TelemetryRange>(30);
  const [workspaceFilter, setWorkspaceFilter] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!trajectoryThreadId) return;
    const frame = requestAnimationFrame(() => document.getElementById("usage-trajectory-title")?.scrollIntoView({ block: "start", behavior: motionReduced() ? "auto" : "smooth" }));
    return () => cancelAnimationFrame(frame);
  }, [trajectoryThreadId]);

  const now = useMemo(() => new Date(nowMs), [nowMs]);
  const previewDay = preview ? startOfPreview(now) : 0;
  const ledger = useMemo(() => preview ? mockUsageLedger() : stored, [preview, previewDay, stored]);
  const all = useMemo(() => ledgerSlices(ledger), [ledger]);
  const rawSlices = useMemo(() => all.filter((slice) => slice.at <= nowMs), [all, nowMs]);

  // Consistent color slots by all-time usage so colors stay stable across range & filter toggles.
  const slots = useMemo(
    () => new Map(groupUsage(all, (slice) => slice.providerId).map((group, index) => [group.id, index < COLOR_SLOTS ? index + 1 : 0])),
    [all],
  );
  const allRankedModels = useMemo(() => groupUsage(rawSlices, (slice) => slice.modelId), [rawSlices]);
  const modelSlots = useMemo(
    () => new Map(allRankedModels.map((group, index) => [group.id, index < COLOR_SLOTS ? index + 1 : 0])),
    [allRankedModels],
  );
  const knownModels = useMemo(() => new Set(allRankedModels.slice(0, COLOR_SLOTS).map((g) => g.id)), [allRankedModels]);

  // Distinct workspaces available in the selected time range
  const rangeSlices = useMemo(() => filterSlicesByRange(rawSlices, now, range), [rawSlices, now, range]);
  const workspaceOptions = useMemo(() => {
    const groups = groupUsage(rangeSlices, sliceWorkspaceKey);
    return groups.map((group) => ({ key: group.id, label: workspaceLabelFor(group.id), tokens: tokensOf(group) }));
  }, [rangeSlices]);

  const activeWorkspaceFilter = workspaceFilter && workspaceOptions.some((w) => w.key === workspaceFilter) ? workspaceFilter : null;
  const slices = useMemo(
    () => filterSlicesByRange(rawSlices, now, range, { workspace: activeWorkspaceFilter, modelId: modelFilter, knownModels }),
    [rawSlices, now, range, activeWorkspaceFilter, modelFilter, knownModels],
  );

  const economy = useMemo(() => computeTokenEconomy(slices), [slices]);
  const spend = useMemo(() => summarizeWindowSpend(slices, catalog), [slices, catalog]);
  const streaks = useMemo(() => streakStats(rawSlices, now), [rawSlices, now]);
  const peak = useMemo(() => peakTokens(slices, now), [slices, now]);

  const skyline = useMemo(
    () => buildModelSkyline(slices, now, range, modelSlots, modelLabel),
    [slices, now, range, modelSlots],
  );
  const symphony = useMemo(() => buildToolSymphony(slices), [slices]);
  const individual = useMemo(() => slices.filter((slice) => !slice.wholeDay), [slices]);
  const trajectory = useMemo(
    () => (trajectoryThreadId ? rawSlices : slices)
      .filter((slice) => !slice.wholeDay && slice.calls?.length && (!trajectoryThreadId || slice.threadId === trajectoryThreadId))
      .sort((a, b) => b.at - a.at)
      .slice(0, TRAJECTORY_TURNS),
    [rawSlices, slices, trajectoryThreadId],
  );

  const approx = economy.estimatedTurns ? "≈" : "";
  const economyTotal = Math.max(1, economy.totalTokens);
  const cachedPct = economy.totalTokens ? Math.round((economy.cachedTokens / economyTotal) * 100) : 0;
  const freshPct = economy.totalTokens ? Math.round((economy.freshInputTokens / economyTotal) * 100) : 0;
  const outputPct = economy.totalTokens ? Math.max(0, 100 - cachedPct - freshPct) : 0;

  const providerStatus = useAppStore((state) => state.providerStatus);
  const customs = useMemo(() => customProviders(providerStatus ?? []), [providerStatus]);
  const modelRows = useMemo(() => groupUsage(slices, (slice) => slice.modelId ?? "").filter((group) => tokensOf(group) > 0).map((group) => {
    const own = slices.filter((slice) => (slice.modelId ?? "") === group.id);
    const cost = summarizeWindowSpend(own, catalog);
    const first = cost.list[0];
    const provider = own[0]?.providerId ?? "";
    return {
      id: group.id,
      label: group.id ? modelLabel(group.id) : "Unknown model",
      provider: providerName(provider, customs),
      slot: modelSlots.get(group.id) ?? 0,
      turns: group.turns,
      tokens: tokensOf(group),
      approx: group.estimatedTurns > 0,
      share: economy.totalTokens ? tokensOf(group) / economy.totalTokens : 0,
      spend: first ? `${cost.partial ? "≈" : ""}${formatCost(first.amount, first.currency)}` : "—",
    };
  }), [slices, catalog, customs, modelSlots, economy.totalTokens]);
  const workspaceRows = useMemo(() => {
    const groups = groupUsage(slices, sliceWorkspaceKey);
    const total = Math.max(1, groups.reduce((sum, group) => sum + tokensOf(group), 0));
    return groups.slice(0, 6).map((group) => ({ key: group.id, label: workspaceLabelFor(group.id), tokens: tokensOf(group), share: tokensOf(group) / total }));
  }, [slices]);

  const clearHistory = async () => {
    const ok = await confirm({ title: "Clear usage history?", body: "Every recorded turn and daily total is removed from this Mac.", confirmLabel: "Clear history", danger: true });
    if (ok) clearUsageHistory();
  };

  const refreshPage = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setNowMs(Date.now());
    await new Promise((resolve) => setTimeout(resolve, 250));
    setRefreshing(false);
  };

  const refresh = (
    <button type="button" className="secondary small" aria-label="Refresh usage" disabled={refreshing} onClick={() => void refreshPage()}>
      <RefreshCw size={13} className={refreshing ? "spin" : undefined} aria-hidden="true" />
      {refreshing ? "Refreshing…" : "Refresh"}
    </button>
  );

  const clear = (
    <button type="button" className="secondary small usage-clear" disabled={preview || !(stored.turns.length || stored.days.length)} onClick={() => void clearHistory()}>
      <Trash2 size={13} aria-hidden="true" />Clear history
    </button>
  );

  const Shell = embedded ? "div" : "main";
  const shellProps = embedded
    ? { className: "usage-embed" }
    : { id: "main-content", tabIndex: -1, className: "main usage-main solo" };

  const primarySpend = spend.list[0];

  return (
    <Shell {...shellProps}>
      {embedded && actionsHost ? createPortal(<>{refresh}{clear}</>, actionsHost) : null}
      {embedded ? null : (
        <header className="topbar usage-topbar" data-tauri-drag-region>
          <div className="usage-page-title">
            <h1>Usage stats</h1>
            <span className="usage-scope">App usage</span>
          </div>
          <span className="grow" />
          {refresh}
          {clear}
        </header>
      )}

      <div className="usage-scroll">
        {embedded && actionsHost === undefined ? <div className="usage-head-actions">{refresh}{clear}</div> : null}

        <div className="usage-lens" role="region" aria-label="Usage filters">
          <div className="usage-periods" role="tablist" aria-label="Time window">
            {RANGES.map((item) => (
              <button key={item.id} type="button" role="tab" aria-selected={range === item.id} onClick={() => setRange(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
          {workspaceOptions.length > 1 ? (
            <div className="usage-ws-select">
              <SelectMenu
                id="usage-workspace"
                ariaLabel="Workspace"
                icon={<FolderGit2 size={13} aria-hidden="true" />}
                value={activeWorkspaceFilter ?? ""}
                placeholder="All workspaces"
                options={[
                  { value: "", label: "All workspaces", description: `${formatCount(workspaceOptions.reduce((sum, ws) => sum + ws.tokens, 0))} tokens` },
                  ...workspaceOptions.map((ws) => ({ value: ws.key, label: ws.label, description: `${formatCount(ws.tokens)} tokens` })),
                ]}
                onChange={(value) => setWorkspaceFilter(value || null)}
              />
            </div>
          ) : null}
          {modelFilter ? (
            <button type="button" className="usage-filter-chip" onClick={() => setModelFilter(null)}>
              <Cpu size={11} aria-hidden="true" />
              <span>Model: {modelFilter === "other" ? "Other" : modelLabel(modelFilter)}</span>
              <X size={11} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <section className="usage-summary-card" aria-label="Usage summary">
          <dl className="usage-kpis">
            <div className="lead">
              <dt>Tokens used</dt>
              <dd><strong>{approx}<Count value={economy.totalTokens} /></strong><span>{plural(economy.turns, "turn")}</span></dd>
            </div>
            <div>
              <dt>Estimated spend</dt>
              <dd>
                <strong>{primarySpend ? `${spend.partial ? "≈" : ""}${formatCost(primarySpend.amount, primarySpend.currency)}` : economy.totalTokens ? "Unpriced" : "$0.00"}</strong>
                <span>{spend.list.length > 1 ? `+${spend.list.length - 1} more currencies` : spend.partial ? "Some models have no price" : "From model prices"}</span>
              </dd>
            </div>
            <div>
              <dt>Read from cache</dt>
              <dd><strong>{economy.inputTokens ? `${Math.round(economy.cacheHitRate * 100)}%` : "0%"}</strong><span>of input tokens</span></dd>
            </div>
            <div>
              <dt>Streak</dt>
              <dd><strong aria-label={plural(streaks.current, "day")}><Count value={streaks.current} format={(count) => plural(count, "day")} /></strong><span>Busiest day {formatCount(peak)}</span></dd>
            </div>
          </dl>
          {hasChatGptAccount || all.some((slice) => slice.providerId === CHATGPT_PROVIDER_ID) ? <div className="usage-mix">ChatGPT plan <ChatGptUsageLink /></div> : null}
          <div className="usage-mix">
            <div
              className="usage-mix-bar"
              role="img"
              aria-label={economy.totalTokens
                ? `Token breakdown: ${cachedPct}% cached input, ${freshPct}% fresh input, ${outputPct}% output`
                : "No token breakdown yet"}
            >
              {economy.totalTokens ? (
                <>
                  {economy.cachedTokens > 0 ? <span className="seg-cached" style={{ flexGrow: economy.cachedTokens }} /> : null}
                  {economy.freshInputTokens > 0 ? <span className="seg-fresh" style={{ flexGrow: economy.freshInputTokens }} /> : null}
                  {economy.outputTokens > 0 ? <span className="seg-output" style={{ flexGrow: economy.outputTokens }} /> : null}
                </>
              ) : <span className="seg-empty" />}
            </div>
            <ul className="usage-mix-legend">
              <li><i className="dot-cached" aria-hidden="true" /><span><strong>Cached input</strong> {formatCount(economy.cachedTokens)} · {cachedPct}%</span><small>Context the provider reused; billed at a discount</small></li>
              <li><i className="dot-fresh" aria-hidden="true" /><span><strong>Fresh input</strong> {formatCount(economy.freshInputTokens)} · {freshPct}%</span><small>New prompt, files and tool results</small></li>
              <li><i className="dot-output" aria-hidden="true" /><span><strong>Output</strong> {formatCount(economy.outputTokens)} · {outputPct}%</span><small>What the model wrote, including tool calls</small></li>
            </ul>
          </div>
        </section>

        <section className="usage-card usage-daily" aria-labelledby="usage-daily-title">
          <div className="usage-section-head">
            <div>
              <h2 id="usage-daily-title">Tokens per {skyline.unit}</h2>
              <p>{skyline.unit === "week" ? "Each bar is one week of the last year" : `Each bar is one day of the last ${range} days`}, split by model.</p>
            </div>
          </div>
          {economy.totalTokens ? (
            <>
              <div className="usage-days" role="img" aria-label={`Tokens per ${skyline.unit} across ${plural(skyline.bars.length, skyline.unit)}`} onPointerLeave={hideTip}>
                {skyline.bars.map((bar) => (
                  <span
                    key={bar.key}
                    className="usage-day"
                    onPointerEnter={(event) => bar.totalTokens ? showTip(event.currentTarget, bar.label) : hideTip()}
                  >
                    <span className="usage-day-fill" style={{ height: `${bar.totalTokens ? Math.max(3, (bar.totalTokens / skyline.maxTokens) * 100) : 0}%` }}>
                      {bar.stacks.map((stack) => <i key={stack.modelId} data-slot={stack.slot} style={{ flexGrow: stack.tokens }} />)}
                    </span>
                  </span>
                ))}
              </div>
              <div className="usage-days-axis" aria-hidden="true">
                <span>{skyline.bars[0]?.shortLabel}</span>
                <span>{skyline.bars[Math.floor(skyline.bars.length / 2)]?.shortLabel}</span>
                <span>{skyline.unit === "day" ? "Today" : skyline.bars[skyline.bars.length - 1]?.shortLabel}</span>
              </div>
            </>
          ) : <p className="usage-empty">Daily activity appears after your first turn.</p>}
        </section>

        <section className="usage-card usage-models" aria-labelledby="usage-models-title">
          <div className="usage-section-head">
            <div>
              <h2 id="usage-models-title">By model</h2>
              <p>Select a model to filter the page to it.</p>
            </div>
          </div>
          {modelRows.length ? (
            <table className="usage-table">
              <thead>
                <tr><th scope="col">Model</th><th scope="col">Turns</th><th scope="col">Tokens</th><th scope="col" className="share">Share</th><th scope="col">Spend</th></tr>
              </thead>
              <tbody>
                {modelRows.map((row) => (
                  <tr key={row.id} className={modelFilter === row.id ? "on" : undefined}>
                    <th scope="row">
                      <button type="button" aria-pressed={modelFilter === row.id} onClick={() => setModelFilter((current) => current === row.id ? null : row.id)}>
                        <i className="usage-swatch" data-slot={row.slot} aria-hidden="true" />
                        <span><strong>{row.label}</strong><small>{row.provider}</small></span>
                      </button>
                    </th>
                    <td>{row.turns.toLocaleString()}</td>
                    <td>{row.approx ? "≈" : ""}{formatCount(row.tokens)}</td>
                    <td className="share"><span className="usage-share-cell"><span className="usage-share-track"><span data-slot={row.slot} style={{ width: `${Math.max(2, Math.round(row.share * 100))}%` }} /></span><em>{Math.round(row.share * 100)}%</em></span></td>
                    <td>{row.spend}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="usage-empty">Each model’s share appears here after your first turn.</p>}
        </section>

        {workspaceRows.length > 1 || symphony.totalRuns ? (
          <div className="usage-pair">
            {workspaceRows.length > 1 ? (
              <section className="usage-card" aria-labelledby="usage-ws-title">
                <div className="usage-section-head"><div><h2 id="usage-ws-title">By workspace</h2><p>Where the tokens went</p></div></div>
                <ol className="usage-ranking">
                  {workspaceRows.map((row) => (
                    <li key={row.key}>
                      <span className="usage-rank-name"><FolderGit2 size={13} aria-hidden="true" />{row.label}</span>
                      <span className="usage-share-track"><span data-slot={1} style={{ width: `${Math.max(2, Math.round(row.share * 100))}%` }} /></span>
                      <strong>{formatCount(row.tokens)}</strong>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
            {symphony.totalRuns ? (
              <section className="usage-card usage-tools" aria-labelledby="usage-tools-title">
                <div className="usage-section-head"><div><h2 id="usage-tools-title">Tools used</h2><p>{plural(symphony.totalRuns, "tool call")} in this window</p></div></div>
                <ol className="usage-ranking">
                  {symphony.topTools.map((tool) => {
                    const Icon = TOOL_ICONS[tool.name] ?? Wrench;
                    return (
                      <li key={tool.name}>
                        <span className="usage-rank-name"><Icon size={13} aria-hidden />{tool.name.replace(/_/g, " ")}</span>
                        <span className="usage-share-track"><span data-slot={2} style={{ width: `${Math.max(2, Math.round((tool.count / Math.max(1, symphony.topTools[0]?.count ?? 1)) * 100))}%` }} /></span>
                        <strong>{plural(tool.count, "run")}</strong>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ) : null}
          </div>
        ) : null}

        {trajectoryThreadId ? (
          <div className="usage-thread-filter">
            <span>Model calls for <strong>{trajectoryThreadTitle ?? "this thread"}</strong></span>
            <button type="button" className="text-btn" onClick={clearTrajectory}>View all threads</button>
          </div>
        ) : null}
        <Trajectory
          turns={trajectory}
          slots={slots}
          modelSlots={modelSlots}
          emptyText={trajectoryThreadId ? "No recent model calls are recorded for this thread. Older turns and other agents may report totals only." : undefined}
        />

        <p className="usage-note">
          <Clock3 size={12} aria-hidden />
          <span>
            Counted on this Mac from provider-reported tokens as each turn finishes, across {plural(individual.length, "recent turn")}.
            {economy.estimatedTurns ? ` ≈ marks ${plural(economy.estimatedTurns, "turn")} whose agent reported no counts; those are estimated from the reply.` : ""}
          </span>
        </p>
      </div>
      {tip ? <div className={`usage-tip${tip.below ? " below" : ""}`} role="tooltip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div> : null}
    </Shell>
  );
}

const startOfPreview = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

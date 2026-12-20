import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChartColumn, Check, ChevronRight, FolderGit2, RefreshCw, Trash2, X } from "lucide-react";
import { builtInPrice, mergeModelCost } from "../../../../packages/glitter-harness/src/harness/pricing";
import { CHATGPT_PROVIDER_ID } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { estimateCallCost, formatCost } from "../lib/cost";
import { formatDuration, humanizeStopReason } from "../lib/format";
import { mockUsageLedger } from "../lib/mock";
import { ORCHESTRATOR_USAGE_ROLE_LABELS } from "../lib/orchestrator";
import { motionReduced } from "../lib/presence";
import { PROVIDERS, customProviders } from "../lib/providers";
import { useAppStore } from "../lib/store";
import type { EstimatedCost, Model, ModelCall } from "../lib/types";
import { addDays, computeTokenEconomy, filterSlicesByRange, formatCount, workspaceLabelFor, type TelemetryRange } from "../lib/usageChart";
import { groupUsage, ledgerSlices, type UsageSlice } from "../lib/usageLedger";
import { ChatGptUsageLink } from "./ChatGptPlan";
import { SelectMenu } from "./SelectMenu";
import { UsageActivity, usageAmount, type UsageMetric } from "./UsageActivity";
import { WorkspaceIcon } from "./WorkspaceIcon";

const RANGES: { id: TelemetryRange; label: string }[] = [
  { id: 7, label: "7 days" },
  { id: 30, label: "30 days" },
  { id: 90, label: "90 days" },
  { id: 365, label: "1 year" },
];

const tokensOf = (entry: { inputTokens: number; outputTokens: number }) => entry.inputTokens + entry.outputTokens;
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
const turnModelKey = (slice: UsageSlice) => JSON.stringify([slice.providerId, slice.modelId ?? ""]);

const PROVIDER_NAMES: Record<string, string> = {
  ...Object.fromEntries(PROVIDERS.map((provider) => [provider.id, provider.name])),
  meta: "Meta",
  alibaba: "Alibaba Cloud",
  opencode: "OpenCode Zen",
};

const providerName = (id: string, customs: ReadonlyArray<{ id: string; name: string }> = []) =>
  PROVIDER_NAMES[id] ?? customs.find((row) => row.id === id)?.name ?? (id === "harness" ? "Built-in agent" : (id ? id[0].toUpperCase() + id.slice(1) : "Unknown"));

const modelLabel = (modelId?: string) => modelId?.replace(/^[^/]+\//, "") || "Unknown model";

function resolveModelCost(modelId: string | undefined, providerId: string, catalog: readonly Model[]) {
  const hit = modelId ? catalog.find((model) => model.modelId === modelId) : undefined;
  const bare = modelId?.includes("/") ? modelId.slice(modelId.indexOf("/") + 1) : modelId ?? "";
  return mergeModelCost(hit?.cost, bare ? builtInPrice(providerId, bare) : null);
}

function summarizeWindowSpend(slices: readonly UsageSlice[], catalog: readonly Model[]) {
  const currencies = new Map<string, number>();
  const modelTotals = new Map<string, { modelId: string; amount: number; currency: string }>();
  let partial = false;

  function addEstimate(cost: EstimatedCost | undefined, tokens: number, providerId: string, modelId?: string) {
    if (!cost) {
      partial ||= tokens > 0;
      return;
    }
    partial ||= cost.partial;
    currencies.set(cost.currency, (currencies.get(cost.currency) ?? 0) + cost.amount);
    const id = JSON.stringify([cost.currency, providerId, modelId]);
    const total = modelTotals.get(id) ?? { modelId: modelId ?? "", amount: 0, currency: cost.currency };
    total.amount += cost.amount;
    modelTotals.set(id, total);
  }

  for (const slice of slices) {
    if (slice.calls?.length) {
      for (const call of slice.calls) {
        if (call.providerId === CHATGPT_PROVIDER_ID) continue;
        const cost = call.estimatedCost ?? estimateCallCost(call, resolveModelCost(call.modelId, call.providerId, catalog));
        addEstimate(cost, tokensOf(call), call.providerId, call.modelId);
      }
      continue;
    }
    if (slice.providerId === CHATGPT_PROVIDER_ID) continue;
    const cost = estimateCallCost(
      { inputTokens: slice.inputTokens, cachedTokens: slice.cachedTokens, outputTokens: slice.outputTokens },
      resolveModelCost(slice.modelId, slice.providerId, catalog),
    );
    addEstimate(cost, tokensOf(slice), slice.providerId, slice.modelId);
  }

  const list = [...currencies.entries()].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => a.currency.localeCompare(b.currency));
  const highest = list.length === 1 && modelTotals.size > 1
    ? [...modelTotals.values()].sort((a, b) => b.amount - a.amount)[0]
    : null;
  return { list, partial, highest: highest && highest.amount > 0 ? highest : null };
}

const callTokens = (call: ModelCall) => `${call.inputTokens.toLocaleString()} input${call.cachedTokens ? `, ${call.cachedTokens.toLocaleString()} of it cached` : ""} · ${call.outputTokens.toLocaleString()} output tokens`;

function Trajectory({
  turns,
  slots,
  modelSlots,
  workspaceLabel,
  emptyText,
}: {
  turns: UsageSlice[];
  slots: Map<string, number>;
  modelSlots: Map<string, number>;
  workspaceLabel: (path: string) => string;
  emptyText: string;
}) {
  return (
    <>
      {turns.length ? (
        <ol className="usage-call-turns">
          {turns.map((slice) => {
            const calls = slice.calls ?? [];
            const at = new Date(slice.at);
            const totalDuration = Math.max(1, calls.reduce((sum, call) => sum + Math.max(1, call.durationMs), 0));
            const maxCallTokens = Math.max(1, ...calls.map((call) => call.inputTokens + call.outputTokens));
            let offsetCursor = 0;

            return (
              <li key={slice.key ?? `${slice.threadId ?? "turn"}:${slice.at}`}>
                <details>
                  <summary>
                    <i className="usage-swatch" data-slot={slots.get(slice.providerId) ?? 0} aria-hidden="true" />
                    <ChevronRight size={13} className="usage-call-chevron" aria-hidden="true" />
                    <strong>{modelLabel(slice.modelId)}</strong>
                    {slice.workspace ? <span className="usage-call-ws">{workspaceLabel(slice.workspace)}</span> : null}
                    <span className="usage-call-when">{at.toLocaleDateString([], { month: "short", day: "numeric" })} · {at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                    <span className="usage-call-sum">{plural(calls.length, "call")} · {formatCount(tokensOf(slice))} tokens · {formatDuration(slice.durationMs)}</span>
                  </summary>
                  <ol className="usage-call-list">
                    {calls.map((call, position) => {
                      const leftPct = (offsetCursor / totalDuration) * 100;
                      const widthPct = (Math.max(1, call.durationMs) / totalDuration) * 100;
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
    </>
  );
}

type Breakdown = "models" | "workspaces";

function UsageBreakdown({ modelBase, workspaceBase, metric, customs, labels, workspaceLabel, modelFilter, workspaceFilter, onModel, onWorkspace }: {
  modelBase: UsageSlice[];
  workspaceBase: UsageSlice[];
  metric: UsageMetric;
  customs: ReturnType<typeof customProviders>;
  labels: ReadonlyMap<string, string>;
  workspaceLabel: (path: string) => string;
  modelFilter: string | null;
  workspaceFilter: string | null;
  onModel: (key: string | null) => void;
  onWorkspace: (key: string | null) => void;
}) {
  const [grouping, setGrouping] = useState<Breakdown>("models");
  const [showAll, setShowAll] = useState(false);
  const byWorkspace = grouping === "workspaces";
  const base = byWorkspace ? workspaceBase : modelBase;
  const count = metric === "turns" ? (slice: { turns: number }) => slice.turns : tokensOf;
  const total = base.reduce((sum, slice) => sum + count(slice), 0);
  const grouped = groupUsage(base, byWorkspace ? (slice) => slice.workspace : turnModelKey)
    .filter((group) => count(group) > 0)
    .sort((a, b) => count(b) - count(a));
  const rows = showAll ? grouped : grouped.slice(0, 5);
  const attributed = byWorkspace ? grouped.reduce((sum, group) => sum + count(group), 0) : total;

  function chooseGrouping(next: Breakdown) {
    if (next === grouping) return;
    setGrouping(next);
    setShowAll(false);
  }

  return (
    <section className="usage-card usage-breakdown" aria-labelledby="usage-breakdown-title">
      <div className="usage-section-head">
        <h2 id="usage-breakdown-title">Usage breakdown</h2>
        <div className="usage-segments" role="group" aria-label="Group usage by">
          <button type="button" aria-pressed={!byWorkspace} onClick={() => chooseGrouping("models")}>Models</button>
          <button type="button" aria-pressed={byWorkspace} onClick={() => chooseGrouping("workspaces")}>Workspaces</button>
        </div>
      </div>
      {rows.length ? (
        <ol className="usage-ranking" role="list">
          {rows.map((group) => {
            const id = group.id;
            const [providerId, modelId] = byWorkspace ? ["", ""] : JSON.parse(id) as [string, string];
            const name = byWorkspace ? workspaceLabel(id) : labels.get(modelId) ?? modelLabel(modelId);
            const filtered = byWorkspace ? workspaceFilter === id : modelFilter === id;
            const amount = count(group);
            const share = amount / total * 100;
            const percent = share < 1 ? "<1%" : share > 99 && amount < total ? ">99%" : `${Math.round(share)}%`;
            return (
              <li key={id}>
                <button type="button" aria-pressed={filtered} title={byWorkspace ? id : undefined}
                  onClick={() => (byWorkspace ? onWorkspace : onModel)(filtered ? null : id)}>
                  <span className="usage-rank-label">
                    <strong>{name}</strong>
                    {!byWorkspace ? <small>{providerName(providerId, customs)}</small> : null}
                  </span>
                  <span className="usage-rank-measure">
                    <span className="usage-rank-track" aria-hidden="true"><i style={{ width: `${share}%` }} /></span>
                    <span className="usage-rank-count">{usageAmount(amount, metric, group.estimatedTurns > 0)}</span>
                    <span className="usage-rank-share">{percent}</span>
                  </span>
                  {filtered ? <Check className="usage-rank-mark" size={14} aria-hidden="true" /> :
                    <ChevronRight className="usage-rank-mark" size={14} aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ol>
      ) : <p className="usage-help">{byWorkspace ? "No workspace breakdown is available for this selection." : "No model breakdown is available for this selection."}</p>}
      {grouped.length > 5 ? <button type="button" className="text-btn usage-show-all" aria-expanded={showAll}
        onClick={() => setShowAll(!showAll)}>{showAll ? "Show top 5" : `Show all ${grouped.length} ${grouping}`}</button> : null}
      {byWorkspace && attributed < total ? (
        <p className="usage-help usage-breakdown-note">
          Workspace recorded for {metric === "turns" ? attributed.toLocaleString() : formatCount(attributed)} of {usageAmount(total, metric)}.
          Older daily totals have no workspace.
        </p>
      ) : null}
      {!byWorkspace && rows.length ? <p className="usage-help usage-breakdown-note">Grouped by the model recorded on each turn. A turn can call several models.</p> : null}
    </section>
  );
}

function UsageSpend({ spend, hasPlan, estimatedTurns, labels }: {
  spend: ReturnType<typeof summarizeWindowSpend>;
  hasPlan: boolean;
  estimatedTurns: number;
  labels: ReadonlyMap<string, string>;
}) {
  return (
    <section className="usage-card usage-spend" aria-labelledby="usage-spend-title">
      <div className="usage-section-head"><h2 id="usage-spend-title">Estimated spend</h2></div>
      {spend.list.length ? (
        <>
          <ul className="usage-spend-amounts" role="list">
            {spend.list.map(({ amount, currency }) => <li key={currency} className="usage-figure">{formatCost(amount, currency)}</li>)}
          </ul>
          <p className="usage-help">{spend.partial ? "Partial estimate. Some tokens have no known rate." : "Calculated from recorded tokens and model rates."}</p>
          {estimatedTurns ? <p className="usage-help">Some token counts are estimated.</p> : null}
        </>
      ) : (
        <>
          <p className="usage-spend-unavailable">No estimate available</p>
          <p className="usage-help">{spend.partial ? "Model rates are missing for this usage." : "An estimate needs priced usage."}</p>
        </>
      )}
      {spend.highest ? (
        <dl className="usage-spend-driver">
          <dt>Largest priced share</dt>
          <dd><span>{labels.get(spend.highest.modelId) ?? modelLabel(spend.highest.modelId)}</span>
            <strong>{formatCost(spend.highest.amount, spend.highest.currency)}</strong></dd>
        </dl>
      ) : null}
      {hasPlan ? <PlanUsage /> : null}
    </section>
  );
}

function PlanUsage() {
  return <div className="usage-plan-link"><span>ChatGPT plan limits</span><ChatGptUsageLink /></div>;
}

export function UsageView({ embedded = false, actionsHost }: { embedded?: boolean; actionsHost?: HTMLElement | null } = {}) {
  const stored = useAppStore((state) => state.usageLedger);
  const workspaces = useAppStore((state) => state.workspaces);
  const catalog = useAppStore((state) => state.models);
  const hasChatGptAccount = useAppStore((state) => Boolean(state.chatGptStatus?.accounts.length));
  const trajectoryThreadId = useAppStore((state) => state.trajectoryThreadId);
  const trajectoryThreadTitle = useAppStore((state) => state.trajectoryThreadId ? state.threads.find((thread) => thread.sessionId === state.trajectoryThreadId)?.title : undefined);
  const clearTrajectory = useAppStore((state) => state.clearThreadTrajectory);
  const preview = useAppStore((state) => state.preview);
  const confirm = useAppStore((state) => state.confirm);
  const clearUsageHistory = useAppStore((state) => state.clearUsageHistory);
  const providerStatus = useAppStore((state) => state.providerStatus);
  const reduceMotion = useAppStore((state) => state.reduceMotion);

  const [range, setRange] = useState<TelemetryRange>(30);
  const [metric, setMetric] = useState<UsageMetric>("turns");
  const [workspaceFilter, setWorkspaceFilter] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const trajectoryRef = useRef<HTMLDetailsElement>(null);
  const trajectoryTitleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!trajectoryThreadId || !trajectoryRef.current) return;
    trajectoryRef.current.open = true;
    const frame = requestAnimationFrame(() => {
      trajectoryTitleRef.current?.scrollIntoView({ block: "start", behavior: reduceMotion || motionReduced() ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [trajectoryThreadId, reduceMotion]);

  // A ledger update can arrive between clock ticks.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a change to stored only forces a fresh Date.now()
  const now = useMemo(() => new Date(Math.max(nowMs, Date.now())), [nowMs, stored]);
  const previewThrough = preview ? addDays(now, 1).getTime() - 1 : 0;
  const ledger = useMemo(() => preview ? mockUsageLedger(previewThrough) : stored, [preview, previewThrough, stored]);
  const all = useMemo(() => ledgerSlices(ledger), [ledger]);
  const rawSlices = useMemo(() => all.filter((slice) => slice.at <= now.getTime()), [all, now]);
  const rangeSlices = useMemo(() => filterSlicesByRange(rawSlices, now, range), [rawSlices, now, range]);
  const workspaceBase = useMemo(() => modelFilter === null ? rangeSlices : rangeSlices.filter((slice) => turnModelKey(slice) === modelFilter), [rangeSlices, modelFilter]);
  const modelBase = useMemo(() => workspaceFilter === null ? rangeSlices : rangeSlices.filter((slice) => slice.workspace === workspaceFilter), [rangeSlices, workspaceFilter]);
  const slices = useMemo(() => workspaceFilter === null ? workspaceBase : workspaceBase.filter((slice) => slice.workspace === workspaceFilter), [workspaceBase, workspaceFilter]);
  const economy = useMemo(() => computeTokenEconomy(slices), [slices]);
  const spend = useMemo(() => summarizeWindowSpend(slices, catalog), [slices, catalog]);
  const labels = useMemo(() => new Map(catalog.map((model) => [model.modelId, model.displayLabel || modelLabel(model.modelId)])), [catalog]);
  const customs = useMemo(() => customProviders(providerStatus ?? []), [providerStatus]);
  // The ledger stays keyed by folder, even after a workspace leaves the sidebar.
  const byPath = useMemo(() => new Map(workspaces.map((workspace) => [workspace.path, workspace])), [workspaces]);
  const workspaceLabel = useCallback((path: string) => byPath.get(path)?.name ?? workspaceLabelFor(path), [byPath]);
  const workspaceOptions = useMemo(() => [...new Set(rawSlices.flatMap((slice) => slice.workspace ? [slice.workspace] : []))]
    .map((path) => ({ value: path, label: workspaceLabel(path), description: path, icon: <WorkspaceIcon icon={byPath.get(path)?.icon} size={15} /> }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value)), [rawSlices, byPath, workspaceLabel]);

  const trajectory = useMemo(() => (trajectoryThreadId ? rawSlices : slices)
    .filter((slice) => slice.calls?.length && (!trajectoryThreadId || slice.threadId === trajectoryThreadId))
    .sort((a, b) => b.at - a.at)
    .slice(0, 8), [rawSlices, slices, trajectoryThreadId]);

  const slots = useMemo(() => new Map(groupUsage(all, (slice) => slice.providerId).slice(0, 5)
    .map((group, index) => [group.id, index + 1])), [all]);
  const modelSlots = useMemo(() => new Map(groupUsage(all, (slice) => slice.modelId).slice(0, 5)
    .map((group, index) => [group.id, index + 1])), [all]);

  const hasPlan = hasChatGptAccount || all.some((slice) => slice.providerId === CHATGPT_PROVIDER_ID || slice.calls?.some((call) => call.providerId === CHATGPT_PROVIDER_ID));
  const modelFilterId = modelFilter === null ? null : (JSON.parse(modelFilter) as [string, string])[1];
  const modelFilterLabel = modelFilterId === null ? "" : labels.get(modelFilterId) ?? modelLabel(modelFilterId);
  const workspaceScoped = workspaceFilter !== null;

  function resetFilters() {
    setWorkspaceFilter(null);
    setModelFilter(null);
  }

  const clearHistory = async () => {
    const ok = await confirm({ title: "Clear usage history?", body: "Every recorded turn and daily total is removed from this Mac.", confirmLabel: "Clear history", danger: true });
    if (ok) {
      clearUsageHistory();
      resetFilters();
    }
  };

  const actions = <>
    <button type="button" className="secondary small" aria-label="Refresh usage" onClick={() => setNowMs(Date.now())}>
      <RefreshCw size={13} aria-hidden="true" />Refresh
    </button>
    <button type="button" className="secondary small usage-clear" disabled={preview || !(stored.turns.length || stored.days.length)} onClick={() => void clearHistory()}>
      <Trash2 size={13} aria-hidden="true" />Clear history
    </button>
  </>;

  const Shell = embedded ? "div" : "main";
  const shellProps = embedded
    ? { className: "usage-embed" }
    : { id: "main-content", tabIndex: -1, className: "main usage-main solo" };

  return (
    <Shell {...shellProps}>
      {embedded && actionsHost ? createPortal(actions, actionsHost) : null}
      {!embedded ? <header className="topbar usage-topbar" data-tauri-drag-region><h1>Usage stats</h1><span className="grow" />{actions}</header> : null}
      <div className="usage-scroll">
        {embedded && actionsHost === undefined ? <div className="usage-head-actions">{actions}</div> : null}
        {rawSlices.length ? (
          <div className="usage-lens" role="region" aria-label="Usage filters">
            <div className="usage-segments" role="group" aria-label="Time window">
              {RANGES.map((item) => <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => setRange(item.id)}>{item.label}</button>)}
            </div>
            <div className="usage-scope-controls">
              {modelFilterId !== null ? (
                <button type="button" className="usage-filter-chip" aria-label={`Remove model filter for ${modelFilterLabel}`} onClick={() => setModelFilter(null)}>
                  <span>{modelFilterLabel}</span><X size={12} aria-hidden="true" />
                </button>
              ) : null}
              {workspaceOptions.length || workspaceScoped ? (
                <SelectMenu id="usage-workspace" ariaLabel="Workspace"
                  icon={workspaceFilter ? <WorkspaceIcon icon={byPath.get(workspaceFilter)?.icon} size={13} /> : <FolderGit2 size={13} aria-hidden="true" />}
                  value={workspaceFilter ?? ""} placeholder={workspaceFilter ? workspaceLabel(workspaceFilter) : "All workspaces"}
                  options={[
                    { value: "", label: "All workspaces" },
                    ...workspaceOptions,
                  ]}
                  onChange={(value) => setWorkspaceFilter(value || null)}
                />
              ) : null}
            </div>
          </div>
        ) : null}

        {slices.length ? (
          <div className="usage-overview">
            <UsageActivity slices={slices} now={now} range={range} economy={economy} metric={metric} onMetric={setMetric} />
            <UsageSpend spend={spend} hasPlan={hasPlan} estimatedTurns={economy.estimatedTurns} labels={labels} />
          </div>
        ) : (
          <div className="usage-card usage-empty-state">
            <ChartColumn size={22} aria-hidden="true" />
            <div>
              <h2>{rawSlices.length ? "No usage in this view" : "No usage recorded yet"}</h2>
              <p className="usage-help">{rawSlices.length ? "Try a longer time window or clear a filter." : "Usage appears here after your first recorded turn."}</p>
              {rawSlices.length && (workspaceScoped || modelFilter !== null)
                ? <button type="button" className="text-btn" onClick={resetFilters}>Clear filters</button> : null}
              {hasPlan ? <PlanUsage /> : null}
            </div>
          </div>
        )}

        {rangeSlices.length ? <UsageBreakdown modelBase={modelBase} workspaceBase={workspaceBase} metric={metric}
          customs={customs} labels={labels} workspaceLabel={workspaceLabel} modelFilter={modelFilter} workspaceFilter={workspaceFilter}
          onModel={setModelFilter} onWorkspace={setWorkspaceFilter} /> : null}

        {rawSlices.length || trajectoryThreadId ? (
          <section className="usage-card usage-trajectory" aria-labelledby="usage-trajectory-title">
            <details ref={trajectoryRef}>
              <summary><ChevronRight size={15} className="usage-call-chevron" aria-hidden="true" /><h2 ref={trajectoryTitleRef} id="usage-trajectory-title">Recent turns</h2></summary>
              {trajectoryThreadId ? <div className="usage-thread-filter">
                <span>Model calls for <strong>{trajectoryThreadTitle ?? "this thread"}</strong></span>
                <button type="button" className="text-btn" onClick={clearTrajectory}>View all threads</button>
              </div> : null}
              <Trajectory turns={trajectory} slots={slots} modelSlots={modelSlots} workspaceLabel={workspaceLabel}
                emptyText={trajectoryThreadId ? "No recent model calls are recorded for this thread." : "No recent model calls are recorded for this selection."} />
            </details>
          </section>
        ) : null}
      </div>
    </Shell>
  );
}

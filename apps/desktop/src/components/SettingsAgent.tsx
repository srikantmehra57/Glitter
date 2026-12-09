import { useShallow } from "zustand/react/shallow";
import { Activity, BookMarked, CircleDollarSign, Gauge, TriangleAlert, Webhook } from "lucide-react";
import { normalizeHarnessLimits } from "../lib/harnessLimits";
import { useAppStore } from "../lib/store";
import { DEFAULT_HARNESS_LIMITS } from "../lib/types";
import { DiagnosticsCard } from "./DiagnosticsCard";
import { HooksCard } from "./HooksCard";
import { MemoryCard } from "./MemoryCard";
import { LimitInput, RunLimitsCard } from "./RunLimitsCard";
import { Group, NavRow, Row } from "./SettingsSection";
import type { SettingsPageProps } from "./SettingsModal";

/** Settings → Agent: how far a run goes, what the agent keeps, and what runs after its edits. */
export function AgentPage({ draft, edit, view, push }: SettingsPageProps) {
  const s = useAppStore(useShallow((state) => ({
    limitsError: state.harnessLimitsError,
    hooksError: state.harnessHooksError,
    diagnosticsError: state.harnessDiagnosticsError,
  })));

  if (view === "limits") return <RunLimitsCard limits={draft.harnessLimits} onChange={(harnessLimits) => edit({ harnessLimits })} syncError={s.limitsError} onRetry={() => { void useAppStore.getState().applyHarnessLimits(true); }} />;
  if (view === "memory") return <MemoryCard />;
  if (view === "hooks") return <HooksCard hooks={draft.harnessHooks ?? []} onChange={(harnessHooks) => edit({ harnessHooks })} syncError={s.hooksError} onRetry={() => { void useAppStore.getState().applyHarnessHooks(true); }} />;
  if (view === "diagnostics") return <DiagnosticsCard diagnostics={draft.harnessDiagnostics ?? { enabled: false, rules: [] }} onChange={(harnessDiagnostics) => edit({ harnessDiagnostics })} syncError={s.diagnosticsError} onRetry={() => { void useAppStore.getState().applyHarnessDiagnostics(true); }} />;

  const limits = normalizeHarnessLimits(draft.harnessLimits ?? DEFAULT_HARNESS_LIMITS);
  const hooks = draft.harnessHooks?.length ?? 0;
  const diagnostics = draft.harnessDiagnostics?.enabled === true;
  const attention = <span className="row-attention"><TriangleAlert size={12} aria-hidden="true" />Needs attention</span>;

  return <>
    <Group title="Limits" dataSection="limits">
      <Row setting="spend-cap" icon={<CircleDollarSign size={16} />} label={<label htmlFor="limit-spend-cap">Spend cap per thread</label>} help="Stops a thread once its estimated spend reaches this. 0 means no cap; unpriced models aren’t counted.">
        <LimitInput id="limit-spend-cap" value={draft.spendCapUsd ?? 0} min={0} max={1000} prefix="$" suffix="USD" onCommit={(spendCapUsd) => edit({ spendCapUsd })} />
      </Row>
      <NavRow setting="limits" icon={<Gauge size={16} />} label="Run limits" help="Steps per turn, approval expiry and provider retries." value={s.limitsError ? attention : `${limits.maxSteps} steps per turn`} onClick={() => push("limits")} />
    </Group>

    <Group title="Memory and automation" dataSection="automation">
      <NavRow setting="memory" icon={<BookMarked size={16} />} label="Memory" help="Facts and preferences the agent keeps between threads." onClick={() => push("memory")} />
      <NavRow setting="hooks" icon={<Webhook size={16} />} label="Hooks" help="Run a command after a tool finishes." value={s.hooksError ? attention : hooks ? String(hooks) : "None"} onClick={() => push("hooks")} />
      <NavRow setting="diagnostics" icon={<Activity size={16} />} label="Diagnostics" help="Send compiler and linter errors back after edits." value={s.diagnosticsError ? attention : diagnostics ? "On" : "Off"} onClick={() => push("diagnostics")} />
    </Group>
  </>;
}

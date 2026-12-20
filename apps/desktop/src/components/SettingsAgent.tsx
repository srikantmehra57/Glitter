import { useShallow } from "zustand/react/shallow";
import { Activity, BookMarked, CircleCheckBig, CircleDollarSign, Gauge, Route, ScrollText, TriangleAlert, Webhook } from "lucide-react";
import { normalizeHarnessLimits } from "../lib/harnessLimits";
import { activeWorkspace, useAppStore } from "../lib/store";
import { DEFAULT_HARNESS_LIMITS } from "../lib/types";
import { DiagnosticsCard } from "./DiagnosticsCard";
import { DoneContractCard } from "./DoneContractCard";
import { HooksCard } from "./HooksCard";
import { LEAN_LOOP_HELP, LeanLoopCard } from "./LeanLoopCard";
import { MemoryCard } from "./MemoryCard";
import { OutputStylesCard } from "./OutputStylesCard";
import { LimitInput, RunLimitsCard } from "./RunLimitsCard";
import { Group, NavRow, Row, SwitchRow } from "./SettingsSection";
import type { SettingsPageProps } from "./SettingsModal";

/** Settings → Agent: how the agent works, how far a run goes, what it keeps, and what runs after its edits. */
export function AgentPage({ draft, edit, view, push }: SettingsPageProps) {
  const s = useAppStore(useShallow((state) => ({
    limitsError: state.harnessLimitsError,
    hooksError: state.harnessHooksError,
    diagnosticsError: state.harnessDiagnosticsError,
    doneContractsError: state.doneContractsError,
    workingStyleError: state.harnessWorkingStyleError,
    workspace: activeWorkspace(state),
  })));
  const contracts = draft.workspaceDoneContracts ?? {};
  const contract = s.workspace ? contracts[s.workspace.path] : undefined;
  const leanLoop = draft.leanLoop !== false;

  if (view === "lean-loop") return <LeanLoopCard enabled={leanLoop} onChange={(on) => edit({ leanLoop: on })} syncError={s.workingStyleError} onRetry={() => { void useAppStore.getState().applyHarnessWorkingStyle(true); }} />;
  if (view === "limits") return <RunLimitsCard limits={draft.harnessLimits} onChange={(harnessLimits) => edit({ harnessLimits })} syncError={s.limitsError} onRetry={() => { void useAppStore.getState().applyHarnessLimits(true); }} />;
  if (view === "memory") return <MemoryCard />;
  if (view === "hooks") return <HooksCard hooks={draft.harnessHooks ?? []} onChange={(harnessHooks) => edit({ harnessHooks })} syncError={s.hooksError} onRetry={() => { void useAppStore.getState().applyHarnessHooks(true); }} />;
  if (view === "diagnostics") return <DiagnosticsCard diagnostics={draft.harnessDiagnostics ?? { enabled: false, rules: [] }} onChange={(harnessDiagnostics) => edit({ harnessDiagnostics })} syncError={s.diagnosticsError} onRetry={() => { void useAppStore.getState().applyHarnessDiagnostics(true); }} />;
  if (view === "done-contract") return <DoneContractCard workspaceName={s.workspace?.name} contract={contract} onChange={(next) => { if (s.workspace) edit({ workspaceDoneContracts: { ...contracts, [s.workspace.path]: next } }); }} syncError={s.doneContractsError} onRetry={() => { void useAppStore.getState().applyDoneContracts(true); }} />;
  if (view === "output-styles") return <OutputStylesCard styles={draft.outputStyles ?? []} chosenId={draft.outputStyleId} onChange={(outputStyles) => edit({ outputStyles })} onChoose={(outputStyleId) => edit({ outputStyleId })} syncError={s.workingStyleError} onRetry={() => { void useAppStore.getState().applyHarnessWorkingStyle(true); }} />;

  const limits = normalizeHarnessLimits(draft.harnessLimits ?? DEFAULT_HARNESS_LIMITS);
  const hooks = draft.harnessHooks?.length ?? 0;
  const diagnostics = draft.harnessDiagnostics?.enabled === true;
  const attention = <span className="row-attention"><TriangleAlert size={12} aria-hidden="true" />Needs attention</span>;

  return <>
    <Group title="Working style" dataSection="style">
      <SwitchRow setting="lean-loop" icon={<Route size={16} />} label="Lean Loop" help={LEAN_LOOP_HELP} checked={leanLoop} onChange={(on) => edit({ leanLoop: on })} />
      <NavRow setting="lean-loop-details" icon={<ScrollText size={16} />} label="Instructions and effect" help="The eight lines every model is given, and how your turns changed with them." value={s.workingStyleError ? attention : undefined} onClick={() => push("lean-loop")} />
      <NavRow setting="output-styles" icon={<ScrollText size={16} />} label="Output styles" help="Named instructions added to every reply, after Lean Loop." value={s.workingStyleError ? attention : draft.outputStyleId ?? "None"} onClick={() => push("output-styles")} />
    </Group>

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
      <NavRow setting="done-contract" icon={<CircleCheckBig size={16} />} label="Done contract" help="Checks a turn that changed files must pass before it counts as done, for the open workspace." value={s.doneContractsError ? attention : contract?.enabled ? "On" : "Off"} onClick={() => push("done-contract")} />
    </Group>
  </>;
}

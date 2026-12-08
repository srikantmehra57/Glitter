import type { ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Activity, BookMarked, Check, CircleDollarSign, FileLock, FolderCheck, Gauge, ListChecks, Lock, ShieldAlert, ShieldCheck, TriangleAlert, Webhook } from "lucide-react";
import { effectiveProtectedPaths } from "../lib/permissionRules";
import { normalizeHarnessLimits } from "../lib/harnessLimits";
import { currentWorkspace, useAppStore } from "../lib/store";
import { APPROVAL_DESCRIPTIONS, APPROVAL_LABELS, APPROVAL_ORDER, DEFAULT_HARNESS_LIMITS, type ApprovalMode } from "../lib/types";
import { DiagnosticsCard } from "./DiagnosticsCard";
import { HooksCard } from "./HooksCard";
import { MemoryCard } from "./MemoryCard";
import { PermissionRulesCard, ProtectedPathsCard } from "./PermissionRulesCard";
import { LimitInput, RunLimitsCard } from "./RunLimitsCard";
import { Group, NavRow, Row, SwitchRow } from "./SettingsSection";
import type { SettingsPageProps } from "./SettingsModal";

const APPROVAL_LOOK: Record<ApprovalMode, { icon: ReactNode; badge?: string }> = {
  onRequest: { icon: <ShieldCheck size={16} />, badge: "Recommended" },
  promptUnmatched: { icon: <ShieldCheck size={16} /> },
  guarded: { icon: <ShieldAlert size={16} /> },
  denyUnmatched: { icon: <Lock size={16} />, badge: "Strict" },
  allowAll: { icon: <TriangleAlert size={16} /> },
};

/** Settings → Agent: how freely the built-in agent works, its limits, and what it keeps. */
export function AgentPage({ draft, edit, view, push }: SettingsPageProps) {
  const s = useAppStore(useShallow((state) => ({
    ruleProblems: state.harnessRuleProblems,
    rulesError: state.harnessRulesError,
    limitsError: state.harnessLimitsError,
    hooksError: state.harnessHooksError,
    diagnosticsError: state.harnessDiagnosticsError,
  })));

  if (view === "protected") return <ProtectedPathsCard paths={draft.protectedPaths} onChange={(protectedPaths) => edit({ protectedPaths })} />;
  if (view === "rules") return <PermissionRulesCard rules={draft.harnessRules ?? []} onChange={(harnessRules) => edit({ harnessRules })} workspaces={draft.workspaces} workspaceRules={draft.workspaceHarnessRules ?? {}} onWorkspaceChange={(path, rules) => edit({ workspaceHarnessRules: { ...draft.workspaceHarnessRules, [path]: rules } })} problems={s.ruleProblems} syncError={s.rulesError} onRetry={() => { void useAppStore.getState().applyHarnessRules(true).catch(() => {}); }} />;
  if (view === "limits") return <RunLimitsCard limits={draft.harnessLimits} onChange={(harnessLimits) => edit({ harnessLimits })} syncError={s.limitsError} onRetry={() => { void useAppStore.getState().applyHarnessLimits(true); }} />;
  if (view === "memory") return <MemoryCard />;
  if (view === "hooks") return <HooksCard hooks={draft.harnessHooks ?? []} onChange={(harnessHooks) => edit({ harnessHooks })} syncError={s.hooksError} onRetry={() => { void useAppStore.getState().applyHarnessHooks(true); }} />;
  if (view === "diagnostics") return <DiagnosticsCard diagnostics={draft.harnessDiagnostics ?? { enabled: false, rules: [] }} onChange={(harnessDiagnostics) => edit({ harnessDiagnostics })} syncError={s.diagnosticsError} onRetry={() => { void useAppStore.getState().applyHarnessDiagnostics(true); }} />;

  const offered: ApprovalMode[] = draft.defaultApprovalMode === "denyUnmatched" ? ["denyUnmatched", ...APPROVAL_ORDER] : [...APPROVAL_ORDER];
  const modes = offered.filter((mode) => mode !== "allowAll");
  const protectedCount = effectiveProtectedPaths(draft.protectedPaths).length;
  const ruleCount = (draft.harnessRules?.length ?? 0) + Object.values(draft.workspaceHarnessRules ?? {}).reduce((sum, rules) => sum + rules.length, 0);
  const limits = normalizeHarnessLimits(draft.harnessLimits ?? DEFAULT_HARNESS_LIMITS);
  const hooks = draft.harnessHooks?.length ?? 0;
  const diagnostics = draft.harnessDiagnostics?.enabled === true;
  const attention = <span className="row-attention"><TriangleAlert size={12} aria-hidden="true" />Needs attention</span>;

  return <>
    <Group title="Approvals" footer="For new threads. Full access is chosen on a thread, from the composer." dataSection="approvals">
      <div className="choice-list" role="radiogroup" aria-label="Default permissions for new threads" data-setting="approvals">
        {modes.map((mode) => <label key={mode} className={`setting-row choice-row${draft.defaultApprovalMode === mode ? " selected" : ""}`}>
          <input type="radio" name="settings-approvals" value={mode} checked={draft.defaultApprovalMode === mode} onChange={() => edit({ defaultApprovalMode: mode })} />
          <span className="row-icon" aria-hidden="true">{APPROVAL_LOOK[mode].icon}</span>
          <span className="setting-copy">
            <span className="setting-label">{APPROVAL_LABELS[mode]}{APPROVAL_LOOK[mode].badge ? <em className="row-badge">{APPROVAL_LOOK[mode].badge}</em> : null}</span>
            <span className="field-help">{APPROVAL_DESCRIPTIONS[mode]}</span>
          </span>
          <span className="choice-check" aria-hidden="true"><Check size={14} strokeWidth={2.6} /></span>
        </label>)}
      </div>
    </Group>

    <Group title="Safety">
      <TrustRow />
      <NavRow setting="protected" icon={<FileLock size={16} />} label="Protected files" value={`${protectedCount} ${protectedCount === 1 ? "pattern" : "patterns"}`} onClick={() => push("protected")} />
      <NavRow setting="rules" icon={<ListChecks size={16} />} label="Allow & deny rules" value={s.ruleProblems.length || s.rulesError ? attention : ruleCount ? String(ruleCount) : "None"} onClick={() => push("rules")} />
    </Group>

    <Group title="Limits">
      <Row setting="spend-cap" icon={<CircleDollarSign size={16} />} label={<label htmlFor="limit-spend-cap">Spend cap per thread</label>} help="Stops a thread once its estimated spend reaches this. 0 means no cap; unpriced models aren’t counted.">
        <LimitInput id="limit-spend-cap" value={draft.spendCapUsd ?? 0} min={0} max={1000} prefix="$" suffix="USD" onCommit={(spendCapUsd) => edit({ spendCapUsd })} />
      </Row>
      <NavRow setting="limits" icon={<Gauge size={16} />} label="Run limits" value={s.limitsError ? attention : `${limits.maxSteps} steps per turn`} onClick={() => push("limits")} />
    </Group>

    <Group title="Memory and automation">
      <NavRow setting="memory" icon={<BookMarked size={16} />} label="Memory" help="Facts and preferences the agent keeps between threads." onClick={() => push("memory")} />
      <NavRow setting="hooks" icon={<Webhook size={16} />} label="Hooks" help="Run a command after a tool finishes." value={s.hooksError ? attention : hooks ? String(hooks) : "None"} onClick={() => push("hooks")} />
      <NavRow setting="diagnostics" icon={<Activity size={16} />} label="Diagnostics" help="Send compiler and linter errors back after edits." value={s.diagnosticsError ? attention : diagnostics ? "On" : "Off"} onClick={() => push("diagnostics")} />
    </Group>
  </>;
}

/** Trust decides whether the open workspace's own rules and skills reach the model. */
function TrustRow() {
  const s = useAppStore(useShallow((state) => ({
    workspace: currentWorkspace(state),
    untrustWorkspace: state.untrustWorkspace,
    openTrustDialog: state.openTrustDialog,
    confirm: state.confirm,
  })));
  const workspace = s.workspace;
  if (!workspace?.grantId) return null;
  return <SwitchRow setting="trust" icon={<FolderCheck size={16} />} label={`Trust ${workspace.name}`} help="Load this workspace’s AGENTS.md, rules and skills." checked={workspace.trusted === true} onChange={(on) => {
    if (on) { void s.openTrustDialog(workspace.id); return; }
    void s.confirm({ title: `Stop trusting ${workspace.name}?`, body: "Its skills and rules will no longer load.", confirmLabel: "Stop trusting", danger: true }).then((ok) => { if (ok) void s.untrustWorkspace(workspace.id); });
  }} />;
}

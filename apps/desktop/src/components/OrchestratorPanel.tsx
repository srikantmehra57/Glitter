import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Activity, Check, ChevronRight, KeyRound, LoaderCircle, ShieldCheck, TriangleAlert } from "lucide-react";
import { describeError } from "../lib/errors";
import { humanizeModelLabel } from "../lib/format";
import {
  ORCHESTRATOR_GOAL_COPY,
  ORCHESTRATOR_ROLE_LABELS,
  effectiveOrchestratorAssignments,
  normalizeOrchestratorGoal,
  orchestratorBlindReviewProblem,
  orchestratorDisclosure,
  orchestratorReady,
  storedOrchestratorModel,
} from "../lib/orchestrator";
import { auditorFamilyErrors, modelFamily } from "../../../../packages/glitter-harness/src/harness/orchestrator/families";
import { PROVIDERS, providerName, type ProviderEntry } from "../lib/providers";
import { useAppStore } from "../lib/store";
import { ORCHESTRATOR_GOALS, type Model, type OrchestratorAssignments, type OrchestratorModel, type OrchestratorRole, type Settings } from "../lib/types";
import { AgentMark, ModelIcon } from "./AgentPicker";
import { modelKey } from "./ModelPicker";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { Group, Row, SwitchRow } from "./SettingsSection";

const ROLE_HELP: Record<OrchestratorRole, string> = {
  lead: "Diagnoses, plans and reviews. A frontier reasoning model makes the most of the role.",
  builder: "Follows the plan through the long tool loop. A cheap, capable coding model keeps the cost down.",
  small: "Handles trivial edits, copy and plain questions without involving the Lead.",
  router: "Judges each prompt with one short call and no tools. Any reliable JSON model will do.",
  auditor: "Takes the Lead’s review of the Builder’s work. It must come from another model family than the Builder.",
};

type ProbeView = { key: string; status: "checking" | "passed" | "failed"; detail: string };
type RoleTarget = { probeRole: OrchestratorRole; model: OrchestratorModel; inherits?: "builder" };

const targetKey = (role: OrchestratorRole, model: OrchestratorModel) => `${role}\u0000${model.providerId ?? ""}\u0000${model.modelId}`;
const sameModel = (left?: OrchestratorModel, right?: OrchestratorModel) => Boolean(left && right && left.modelId === right.modelId && (left.providerId ?? "") === (right.providerId ?? ""));

/**
 * Settings → Models → Orchestrator: which models take the Lead, Builder, Small-task and
 * Router roles for built-in agent threads, the optional Blind reviewer that
 * takes the Lead's reviews, the goal that decides how often the Lead is
 * involved, and who receives the user's prompts and code.
 */
export function OrchestratorPanel({ draft, onChange, customProviders: customs = [], onManageProviders }: {
  draft: Settings;
  onChange: (patch: Partial<Settings>) => void;
  customProviders?: ProviderEntry[];
  onManageProviders: () => void;
}) {
  const loadModelCatalog = useAppStore((state) => state.loadModelCatalog);
  const probeOrchestratorRole = useAppStore((state) => state.probeOrchestratorRole);
  const [catalog, setCatalog] = useState<{ models: Model[]; loading: boolean; error: string | null }>({ models: [], loading: true, error: null });
  const [probes, setProbes] = useState<Partial<Record<OrchestratorRole, ProbeView>>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    let live = true;
    setCatalog((previous) => ({ models: previous.models, loading: true, error: null }));
    void loadModelCatalog("harness").then(
      (models) => { if (live) setCatalog({ models, loading: false, error: null }); },
      (error) => { if (live) setCatalog({ models: [], loading: false, error: describeError("Could not load the built-in agent’s models", error) }); },
    );
    return () => { live = false; };
  }, [loadModelCatalog]);

  const assignments = draft.orchestratorModels ?? {};
  const goal = normalizeOrchestratorGoal(draft.orchestratorGoal);
  const effective = effectiveOrchestratorAssignments(assignments);
  const ready = orchestratorReady(assignments);
  const enabled = draft.orchestratorEnabled === true;
  const modelLabel = (role: OrchestratorRole) => {
    const model = effective[role];
    return model ? humanizeModelLabel(model.modelId) : null;
  };

  // Small-task reuses a Builder check only when it runs the same model; Router
  // always has its own JSON check, and waits for Advanced to open so a check
  // the user never sees does not spend tokens.
  const targets: Partial<Record<OrchestratorRole, RoleTarget>> = {};
  if (effective.lead) targets.lead = { probeRole: "lead", model: effective.lead };
  if (effective.builder) targets.builder = { probeRole: "builder", model: effective.builder };
  if (effective.small) targets.small = sameModel(effective.small, effective.builder)
    ? { probeRole: "builder", model: effective.small, inherits: "builder" }
    : { probeRole: "small", model: effective.small };
  if (effective.router && advancedOpen) targets.router = { probeRole: "router", model: effective.router };
  if (effective.auditor) targets.auditor = { probeRole: "auditor", model: effective.auditor };

  const runProbe = useCallback(async (role: OrchestratorRole, target: RoleTarget, refresh: boolean) => {
    const key = targetKey(target.probeRole, target.model);
    setProbes((all) => ({ ...all, [role]: { key, status: "checking", detail: "" } }));
    try {
      const result = await probeOrchestratorRole(target.probeRole, target.model, refresh ? { refresh: true } : undefined);
      setProbes((all) => all[role]?.key === key ? { ...all, [role]: { key, status: result.status, detail: result.detail } } : all);
    } catch (error) {
      setProbes((all) => all[role]?.key === key ? { ...all, [role]: { key, status: "failed", detail: describeError("The check could not run", error) } } : all);
    }
  }, [probeOrchestratorRole]);

  const targetsSignature = (Object.entries(targets) as Array<[OrchestratorRole, RoleTarget]>)
    .map(([role, target]) => `${role}:${target.probeRole}:${targetKey(target.probeRole, target.model)}:${target.inherits ?? ""}`)
    .sort()
    .join("|");

  useEffect(() => {
    for (const [role, target] of Object.entries(targets) as Array<[OrchestratorRole, RoleTarget]>) {
      if (target.inherits) continue;
      // A result for this exact assignment is already shown; only a change pays for a check.
      if (probes[role]?.key === targetKey(target.probeRole, target.model)) continue;
      void runProbe(role, target, false);
    }
    // `probes` is read to skip answered assignments; the signature gates new work.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- targets is rebuilt each render; targetsSignature names the parts that matter
  }, [targetsSignature, probes, runProbe]);

  const probeView = (role: OrchestratorRole): ProbeView | undefined => {
    const target = targets[role];
    if (!target) return undefined;
    const source = target.inherits ? probes.builder : probes[role];
    return source?.key === targetKey(target.probeRole, target.model) ? source : undefined;
  };

  const roleControl = (role: OrchestratorRole, select: ReactNode) => {
    const target = targets[role];
    const view = probeView(role);
    const label = ORCHESTRATOR_ROLE_LABELS[role];
    return (
      <div className="orchestrator-role-control">
        <div className="orchestrator-role-line">
          {select}
          {target && !target.inherits ? (
            <button type="button" className="icon-btn small" aria-label={`Check the ${label} model`} data-tooltip={view?.status === "checking" ? "Checking…" : view ? "Check again" : "Run the capability check"} disabled={view?.status === "checking"} onClick={() => void runProbe(role, target, true)}>
              {view?.status === "checking" ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Activity size={14} aria-hidden="true" />}
            </button>
          ) : null}
        </div>
        {target && view ? (
          <span className="orchestrator-probe" role="status" title={view.detail}>
            <span className="orchestrator-probe-line">
              {view.status === "checking" ? <span className="test-chip"><LoaderCircle size={10} className="spin" aria-hidden="true" />Checking…</span>
                : view.status === "passed" ? <span className="test-chip ok"><Check size={10} strokeWidth={3} aria-hidden="true" />Ready</span>
                : <span className="test-chip failed"><TriangleAlert size={10} aria-hidden="true" />Not supported</span>}
              {target.inherits ? <span className="orchestrator-probe-note">Builder’s check</span> : null}
            </span>
            {view.status === "failed" && view.detail ? <span className="orchestrator-probe-detail">{view.detail}</span> : null}
          </span>
        ) : null}
      </div>
    );
  };

  const setRole = (role: OrchestratorRole, value: string) => {
    const next: OrchestratorAssignments = { ...assignments };
    if (!value) delete next[role];
    else {
      const model = catalog.models.find((item) => modelKey(item) === value);
      if (!model) return;
      next[role] = { modelId: model.modelId, ...(model.providerId ? { providerId: model.providerId } : {}) };
    }
    onChange({ orchestratorModels: next });
  };

  const roleOptions = (role: OrchestratorRole, inherit?: { label: string; description: string }): SelectMenuOption[] => {
    const options: SelectMenuOption[] = inherit ? [{ value: "", label: inherit.label, description: inherit.description }] : [];
    // The library is what is offered: only the models the user added.
    const listed = catalog.models;
    const saved = storedOrchestratorModel(assignments, role);
    if (saved) {
      const savedKey = modelKey(saved);
      if (!listed.some((model) => modelKey(model) === savedKey && !model.unavailable)) {
        const known = catalog.models.find((model) => modelKey(model) === savedKey);
        options.push({ value: savedKey, label: humanizeModelLabel(saved.modelId), description: !known ? "Saved selection · not in the current catalog" : known.unavailable ? "Unavailable on this account" : "Not in your model library" });
      }
    }
    for (const model of listed) {
      if (model.unavailable) continue;
      // A Blind reviewer from the Builder's family, or one the harness cannot place, could not run.
      const blocked = role === "auditor" && effective.builder ? auditorFamilyErrors(model, effective.builder).length > 0 : false;
      options.push({
        value: modelKey(model),
        label: humanizeModelLabel(model.modelId, model.displayLabel),
        ...(blocked ? { disabled: true } : {}),
        description: blocked ? (modelFamily(model.modelId) ? "Same model family as the Builder" : "Model family unknown") : providerName(model.providerId, customs),
        icon: <ModelIcon modelId={model.modelId} providerId={model.providerId} size={18} hostName={providerName(model.providerId, customs)} fallback={<AgentMark id="harness" size={18} />} />,
      });
    }
    return options;
  };

  const roleValue = (role: OrchestratorRole) => {
    const model = storedOrchestratorModel(assignments, role);
    return model ? modelKey(model) : "";
  };

  const disclosure = orchestratorDisclosure(assignments).map(({ providerId, roles }) => {
    const local = PROVIDERS.find((provider) => provider.id === providerId)?.local;
    return `${providerName(providerId, customs)}${local ? " on this Mac" : ""} (${roles.map((role) => ORCHESTRATOR_ROLE_LABELS[role]).join(", ")})`;
  });

  const blindProblem = orchestratorBlindReviewProblem(assignments);
  const status = !enabled
    ? "Off. New threads use the one model chosen in the composer."
    : ready
      ? "On. New built-in agent threads split work between the roles below."
      : blindProblem
        ? "Choose a Blind reviewer from another model family than the Builder, or turn Blind review off, to start a thread with Orchestrator."
        : "Choose a Lead and a Builder to start a thread with Orchestrator.";

  const choose = (role: OrchestratorRole, label: string, inherit?: { label: string; description: string }, problem?: string) =>
    <Row setting={`orch-${role}`} label={<label htmlFor={`orchestrator-${role}`} className="setting-label">{label}</label>} help={problem ? <span className="orchestrator-status warn" role="alert">{problem}</span> : ROLE_HELP[role]}>
      {roleControl(role, <SelectMenu id={`orchestrator-${role}`} ariaLabel={label} value={roleValue(role)} placeholder={catalog.loading ? "Loading models…" : "Choose a model"} options={roleOptions(role, inherit)} disabled={catalog.loading} onChange={(value) => setRole(role, value)} />)}
    </Row>;

  return <>
    <Group label="Orchestrator" dataSection="orch-mode">
      <SwitchRow setting="orch-enabled" label="Use Orchestrator for new threads" help={<span className={enabled && !ready ? "orchestrator-status warn" : "orchestrator-status"}>{status}</span>} checked={enabled} onChange={(orchestratorEnabled) => onChange({ orchestratorEnabled })} />
      <Row setting="orch-goal" label={<label htmlFor="orchestrator-goal" className="setting-label">Goal</label>} help={`${ORCHESTRATOR_GOAL_COPY[goal].summary} It never changes permissions or approvals.`}>
        <SelectMenu
          id="orchestrator-goal"
          ariaLabel="Orchestrator goal"
          value={goal}
          placeholder="Balanced"
          options={ORCHESTRATOR_GOALS.map((value) => ({ value, label: ORCHESTRATOR_GOAL_COPY[value].label, description: ORCHESTRATOR_GOAL_COPY[value].summary }))}
          onChange={(value) => onChange({ orchestratorGoal: normalizeOrchestratorGoal(value) })}
        />
      </Row>
    </Group>

    <Group title="Roles" dataSection="orch-roles" footer="Small-task can reuse the Builder’s model.">
      {choose("lead", "Lead model")}
      {choose("builder", "Builder model")}
      {choose("small", "Small-task model", { label: "Same as Builder", description: modelLabel("small") ? `Uses ${modelLabel("small")}` : "Choose a Builder first" })}
    </Group>

    <Group title="Blind review" dataSection="orch-blind" footer="Used wherever the Lead would review. The reviewer sees the request, the acceptance criteria, the diff, the commands and their output, never the Builder’s own account. A turn it cannot review does not start.">
      {choose("auditor", "Blind reviewer", { label: "Off", description: "The Lead reviews the Builder’s work" }, blindProblem)}
    </Group>

    {catalog.error ? <p className="settings-error" role="alert">{catalog.error} Add a provider key, then reopen this page.</p> : null}
    {!catalog.loading && !catalog.error && !catalog.models.length ? <Group label="No providers">
      <Row icon={<KeyRound size={16} />} label="No providers connected" help="The roles need a provider before they can run.">
        <button type="button" className="ghost-btn small" onClick={onManageProviders}>Add a provider</button>
      </Row>
    </Group> : null}

    <details className="settings-disclosure orchestrator-advanced" onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
      <summary><ChevronRight size={13} aria-hidden="true" />Advanced</summary>
      <Group label="Router">
        {choose("router", "Router model", { label: "Same as Small-task", description: modelLabel("router") ? `Uses ${modelLabel("router")}` : "Choose a Small-task model first" })}
      </Group>
    </details>

    <Group title="Where your code goes" dataSection="orch-disclosure">
      <Row icon={<ShieldCheck size={16} />} label={disclosure.length ? `Sent to ${disclosure.join(", ")}` : "Assign models to see who receives your prompts and code"} help="Nothing is sent until a thread runs. Keys stay in your Mac’s keychain." />
    </Group>
  </>;
}

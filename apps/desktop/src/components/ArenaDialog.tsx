import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Columns2, Eye, GitMerge, Play, Plus, RefreshCw, Square, Swords, Trash2, Upload, X, XCircle } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { ARENA_MAX_CANDIDATES, ARENA_MIN_CANDIDATES, computeArenaTotalSpend, defaultArenaCandidates, rankArenaCandidates, validateArenaLaunch } from "../lib/arena";
import { formatCost } from "../lib/cost";
import { closeDialog, useModalDialog } from "../lib/dialogFocus";
import { describeError } from "../lib/errors";
import { motionReduced, useRetained } from "../lib/presence";
import { currentWorkspace, useAppStore } from "../lib/store";
import type { ArenaCandidate, ArenaDraftCandidate, ArenaLaunchInput } from "../lib/types";

function formatDuration(ms: number | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const secs = ms / 1_000;
  return secs < 60 ? `${secs.toFixed(1)}s` : `${Math.floor(secs / 60)}m ${Math.round(secs % 60)}s`;
}

function statusLabel(candidate: ArenaCandidate): string {
  switch (candidate.status) {
    case "pending": return "Queued";
    case "running": return "Running";
    case "verifying": return "Verifying";
    case "completed": return "Completed";
    case "failed": return "Failed";
    case "stopped": return "Stopped";
    case "discarded": return "Discarded";
  }
}

/**
 * Parallel Worktree Arena: launch 2–3 models (or competing plans) against the
 * same task + base commit in derived worktrees and compare a verifiable scorecard.
 */
export function ArenaDialog() {
  const s = useAppStore(useShallow((state) => ({
    open: state.arenaOpen,
    draft: state.arenaDraft,
    race: state.arenaRace,
    busy: state.arenaBusy,
    models: state.models,
    git: state.git,
    workspaces: state.workspaces,
    selectedWorkspaceId: state.selectedWorkspaceId,
    closeArena: state.closeArena,
    resetArenaRace: state.resetArenaRace,
    startArenaRace: state.startArenaRace,
    reverifyArenaCandidate: state.reverifyArenaCandidate,
    stopArenaRace: state.stopArenaRace,
    inspectArenaCandidate: state.inspectArenaCandidate,
    compareArenaCandidates: state.compareArenaCandidates,
    adoptArenaCandidate: state.adoptArenaCandidate,
    discardArenaCandidate: state.discardArenaCandidate,
    discardLosingArenaCandidates: state.discardLosingArenaCandidates,
    openViewer: state.openViewer,
  })));
  const workspace = currentWorkspace(s);
  const dialog = useRef<HTMLDialogElement>(null);
  const shown = useRetained(s.open ? (s.race?.id ?? "setup") : null);
  useModalDialog(s.open, dialog);

  const [prompt, setPrompt] = useState("");
  const [sourcePlan, setSourcePlan] = useState<string | undefined>(undefined);
  const [base, setBase] = useState("");
  const [verifyCommand, setVerifyCommand] = useState("");
  const [spendCapText, setSpendCapText] = useState("");
  const [candidates, setCandidates] = useState<ArenaDraftCandidate[]>(() => defaultArenaCandidates(s.models));
  const [error, setError] = useState<string | null>(null);
  const [workingCandidateId, setWorkingCandidateId] = useState<string | null>(null);

  useEffect(() => {
    if (!s.open || s.race) return;
    const draft = s.draft;
    setPrompt(draft?.prompt ?? "");
    setSourcePlan(draft?.sourcePlan);
    setBase(draft?.base ?? "");
    setVerifyCommand(draft?.verifyCommand ?? "");
    setSpendCapText(draft?.spendCapUsd != null ? String(draft.spendCapUsd) : "");
    setCandidates(draft?.candidates?.length ? draft.candidates : defaultArenaCandidates(s.models));
    setError(null);
  }, [s.open, s.draft, s.race, s.models]);

  if (!shown) return null;

  const dismiss = () => {
    if (dialog.current && motionReduced()) closeDialog(dialog.current);
    s.closeArena();
  };

  const usableModels = s.models.filter((model) => !model.unavailable && Boolean(model.modelId));
  const repository = Boolean(workspace) && s.git?.repository !== false;

  const parsedSpendCap = spendCapText.trim()
    ? Number(spendCapText.trim())
    : null;
  const spendCapInvalid = spendCapText.trim() !== "" && (!Number.isFinite(parsedSpendCap) || (parsedSpendCap ?? 0) <= 0);

  const updateCandidate = (index: number, patch: Partial<ArenaDraftCandidate>) => {
    setCandidates((prev) => prev.map((entry, idx) => idx === index ? { ...entry, ...patch } : entry));
  };

  const addCandidate = () => {
    if (candidates.length >= ARENA_MAX_CANDIDATES) return;
    const picked = usableModels.find((m) => !candidates.some((c) => c.modelId === m.modelId)) ?? usableModels[0];
    setCandidates((prev) => [
      ...prev,
      {
        label: picked?.displayLabel?.trim() || picked?.modelId.split("/").pop() || `Candidate ${prev.length + 1}`,
        modelId: picked?.modelId ?? prev[0]?.modelId ?? "",
        ...(picked?.providerId ? { providerId: picked.providerId } : {}),
        planNote: "",
      },
    ]);
  };

  const removeCandidate = (index: number) => {
    if (candidates.length <= ARENA_MIN_CANDIDATES) return;
    setCandidates((prev) => prev.filter((_, idx) => idx !== index));
  };

  const launch = async () => {
    if (spendCapInvalid) {
      setError("Spend cap must be a positive USD amount or left blank.");
      return;
    }
    const payload: ArenaLaunchInput = {
      prompt,
      ...(sourcePlan?.trim() ? { sourcePlan } : {}),
      base,
      verifyCommand,
      spendCapUsd: parsedSpendCap,
      candidates,
    };
    const problem = validateArenaLaunch({
      hasWorkspace: Boolean(workspace),
      isRepository: repository,
      prompt: payload.prompt,
      candidates: payload.candidates,
      verifyCommand: payload.verifyCommand,
      spendCapUsd: payload.spendCapUsd,
    });
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    try {
      await s.startArenaRace(payload);
    } catch (cause) {
      setError(describeError("Could not launch Arena race", cause));
    }
  };

  const race = s.race;
  const ranked = race ? rankArenaCandidates(race.candidates) : [];
  const spendSummary = race ? computeArenaTotalSpend(race.candidates) : { totalUsd: 0, hasUnpriced: false };
  const activeCount = race ? race.candidates.filter((c) => c.status !== "discarded").length : 0;
  const loserCount = race?.winnerId ? race.candidates.filter((c) => c.status !== "discarded" && c.id !== race.winnerId).length : 0;

  const runCandidateAction = async (id: string, label: string, work: () => Promise<void>) => {
    setError(null);
    setWorkingCandidateId(id);
    try {
      await work();
    } catch (cause) {
      setError(describeError(label, cause));
    } finally {
      setWorkingCandidateId(null);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="modal arena-dialog"
      aria-labelledby="arena-title"
      aria-describedby="arena-subtitle"
      aria-hidden={!s.open}
      aria-busy={s.busy || undefined}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}
      onClose={dismiss}
      onClick={(event) => { if (event.target === event.currentTarget && !s.busy) dismiss(); }}
    >
      <div className="arena-shell">
        <header className="xray-head">
          <span className="xray-mark" aria-hidden="true"><Swords size={15} /></span>
          <div className="xray-heading">
            <h2 id="arena-title">Worktree Arena</h2>
            <p id="arena-subtitle" className="xray-subtitle">
              {race
                ? `${race.status === "running" ? "Racing" : race.status === "stopped" ? "Stopped" : "Completed"} · ${activeCount} worktree${activeCount === 1 ? "" : "s"} · Spend ${formatCost(spendSummary.totalUsd)}${race.spendCapUsd != null ? ` / ${formatCost(race.spendCapUsd)} cap` : ""}${spendSummary.hasUnpriced ? " (partial)" : ""}`
                : workspace
                  ? `Race 2–3 models in isolated worktrees on ${workspace.name}`
                  : "Open a Git repository to race models in worktrees"}
            </p>
          </div>
          <div className="xray-head-actions">
            {race && race.status !== "running" ? (
              <button type="button" className="ghost-btn small" onClick={() => { setError(null); s.resetArenaRace(); }}>New race</button>
            ) : null}
            <button type="button" className="icon-btn" aria-label="Close Worktree Arena" onClick={dismiss}><X size={16} /></button>
          </div>
        </header>

        <div className="xray-body">
          {error ? <div className="xray-error" role="alert">{error}</div> : null}

          {!race ? (
            <form className="arena-form" onSubmit={(event) => { event.preventDefault(); void launch(); }}>
              {!repository && workspace ? (
                <div className="xray-error" role="status">Worktree races require a Git repository with at least one commit.</div>
              ) : null}
              <label className="arena-field">
                <span>Task prompt</span>
                <textarea
                  rows={3}
                  maxLength={20000}
                  value={prompt}
                  placeholder="Describe the change to race across isolated worktrees…"
                  disabled={s.busy}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </label>

              {sourcePlan ? (
                <div className="arena-plan-box">
                  <div className="arena-plan-head">
                    <span>Approved plan context</span>
                    <button type="button" className="text-btn" onClick={() => setSourcePlan(undefined)}>Remove plan</button>
                  </div>
                  <pre>{sourcePlan}</pre>
                </div>
              ) : null}

              <div className="arena-candidates-head">
                <span>Candidates ({candidates.length}/{ARENA_MAX_CANDIDATES})</span>
                {candidates.length < ARENA_MAX_CANDIDATES ? (
                  <button type="button" className="ghost-btn small" disabled={s.busy} onClick={addCandidate}>
                    <Plus size={12} aria-hidden="true" />
                    Add 3rd candidate
                  </button>
                ) : null}
              </div>

              <div className="arena-candidates">
                {candidates.map((cand, index) => (
                  <div key={index} className="arena-candidate-row">
                    <div className="arena-candidate-top">
                      <select
                        aria-label={`Candidate ${index + 1} model`}
                        value={cand.modelId}
                        disabled={s.busy}
                        onChange={(event) => {
                          const selectedId = event.target.value;
                          const found = usableModels.find((m) => m.modelId === selectedId);
                          updateCandidate(index, {
                            modelId: selectedId,
                            providerId: found?.providerId,
                            label: found?.displayLabel?.trim() || selectedId.split("/").pop() || `Candidate ${index + 1}`,
                          });
                        }}
                      >
                        {!cand.modelId ? <option value="">Select model…</option> : null}
                        {cand.modelId && !usableModels.some((m) => m.modelId === cand.modelId) ? (
                          <option value={cand.modelId}>{cand.modelId}</option>
                        ) : null}
                        {usableModels.map((model) => (
                          <option key={model.modelId} value={model.modelId}>
                            {model.displayLabel || model.modelId}
                          </option>
                        ))}
                      </select>
                      <input
                        aria-label={`Candidate ${index + 1} label`}
                        placeholder="Label"
                        maxLength={40}
                        value={cand.label}
                        disabled={s.busy}
                        onChange={(event) => updateCandidate(index, { label: event.target.value })}
                      />
                      {candidates.length > ARENA_MIN_CANDIDATES ? (
                        <button type="button" className="icon-btn small" aria-label={`Remove candidate ${index + 1}`} disabled={s.busy} onClick={() => removeCandidate(index)}>
                          <X size={13} />
                        </button>
                      ) : null}
                    </div>
                    <input
                      aria-label={`Candidate ${index + 1} approach note`}
                      placeholder="Optional competing approach or plan note…"
                      maxLength={300}
                      value={cand.planNote}
                      disabled={s.busy}
                      onChange={(event) => updateCandidate(index, { planNote: event.target.value })}
                    />
                  </div>
                ))}
              </div>

              <div className="arena-options-grid">
                <label className="arena-field">
                  <span>Base branch / commit</span>
                  <input
                    aria-label="Base branch or commit"
                    placeholder="Current branch"
                    maxLength={256}
                    value={base}
                    disabled={s.busy}
                    onChange={(event) => setBase(event.target.value)}
                  />
                </label>
                <label className="arena-field">
                  <span>Verification command</span>
                  <input
                    aria-label="Verification command"
                    placeholder="e.g. npm test"
                    maxLength={512}
                    value={verifyCommand}
                    disabled={s.busy}
                    onChange={(event) => setVerifyCommand(event.target.value)}
                  />
                </label>
                <label className="arena-field">
                  <span>Shared spend cap (USD)</span>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    aria-label="Shared spend cap (USD)"
                    placeholder="No cap"
                    value={spendCapText}
                    disabled={s.busy}
                    onChange={(event) => setSpendCapText(event.target.value)}
                  />
                </label>
              </div>
            </form>
          ) : (
            <div className="arena-scorecard" role="region" aria-label="Arena scorecard">
              {race.spendCapTripped ? (
                <div className="xray-error" role="status">
                  Shared spend cap ({formatCost(race.spendCapUsd ?? 0)}) reached; remaining running candidates were stopped.
                </div>
              ) : null}
              {ranked.map((cand, index) => {
                const discarded = cand.status === "discarded";
                const isWinner = race.winnerId === cand.id;
                const peer = ranked.find((other) => other.id !== cand.id && other.status !== "discarded");
                const busyThis = workingCandidateId === cand.id;
                return (
                  <article key={cand.id} className={`arena-card${isWinner ? " winner" : ""}${discarded ? " discarded" : ""}`}>
                    <div className="arena-card-head">
                      <span className="arena-rank">#{index + 1}</span>
                      <strong className="arena-card-title">{cand.label}</strong>
                      <span className="arena-model-id">{cand.modelId}</span>
                      <span className={`arena-status s-${cand.status}`}>{statusLabel(cand)}</span>
                      {cand.adopted ? <span className="arena-badge adopted">Adopted</span> : isWinner ? <span className="arena-badge winner">Top ranked</span> : null}
                    </div>
                    <div className="arena-metrics">
                      <span className={`arena-verify-pill${cand.verification ? (cand.verification.ok ? " pass" : " fail") : ""}`}>
                        {cand.verification ? (
                          cand.verification.ok
                            ? <><CheckCircle2 size={12} aria-hidden="true" /> Verify passed (0)</>
                            : <><XCircle size={12} aria-hidden="true" /> {cand.verification.timedOut ? "Verify timed out" : `Verify failed (${cand.verification.exitCode})`}</>
                        ) : cand.status === "verifying"
                          ? "Verifying…"
                          : race.verifyCommand
                            ? "Pending verify"
                            : "No verify check"}
                      </span>
                      <span>
                        {cand.diffStat ? `${cand.diffStat.files} file${cand.diffStat.files === 1 ? "" : "s"} · +${cand.diffStat.added} −${cand.diffStat.removed}` : "Diff pending"}
                      </span>
                      <span>{formatDuration(cand.durationMs)}</span>
                      <span>{cand.estimatedSpendUsd != null ? `${formatCost(cand.estimatedSpendUsd)}${cand.spendPartial ? "+" : ""}` : "—"}</span>
                    </div>
                    {cand.error ? <p className="arena-card-error">{cand.error}</p> : null}
                    {cand.verification?.output ? (
                      <pre className="arena-verify-output">{cand.verification.output}</pre>
                    ) : null}
                    {cand.screenshot ? (
                      <button
                        type="button"
                        className="arena-shot-btn"
                        aria-label={`Preview browser screenshot for ${cand.label}`}
                        onClick={() => s.openViewer([{ mediaType: cand.screenshot!.mediaType, base64Data: cand.screenshot!.data, name: cand.label }], 0)}
                      >
                        <img
                          src={`data:${cand.screenshot.mediaType};base64,${cand.screenshot.data}`}
                          alt={`${cand.label} browser screenshot`}
                        />
                        <span>{cand.screenshotUrl || "Browser snapshot"}</span>
                      </button>
                    ) : null}
                    {!discarded ? (
                      <div className="arena-card-actions">
                        <button type="button" className="ghost-btn small" disabled={busyThis} onClick={() => void s.inspectArenaCandidate(cand.id)}>
                          <Eye size={12} aria-hidden="true" />
                          Inspect
                        </button>
                        {cand.status !== "running" && cand.status !== "pending" ? (
                          <button type="button" className="ghost-btn small" disabled={busyThis} onClick={() => void s.inspectArenaCandidate(cand.id, { openDiff: true })}>
                            <GitMerge size={12} aria-hidden="true" />
                            Cherry-pick
                          </button>
                        ) : null}
                        {peer ? (
                          <button type="button" className="ghost-btn small" disabled={busyThis} onClick={() => void s.compareArenaCandidates(cand.id, peer.id)}>
                            <Columns2 size={12} aria-hidden="true" />
                            Compare split
                          </button>
                        ) : null}
                        {race.verifyCommand && cand.status !== "running" && cand.status !== "verifying" ? (
                          <button type="button" className="ghost-btn small" disabled={busyThis} onClick={() => void runCandidateAction(cand.id, "Could not verify candidate", () => s.reverifyArenaCandidate(cand.id))}>
                            <RefreshCw size={12} aria-hidden="true" />
                            Re-verify
                          </button>
                        ) : null}
                        <span className="grow" />
                        {cand.status !== "running" && cand.status !== "pending" ? (
                          <button type="button" className="secondary small" disabled={busyThis || cand.adopted} onClick={() => void runCandidateAction(cand.id, "Could not adopt candidate", () => s.adoptArenaCandidate(cand.id))}>
                            <Upload size={12} aria-hidden="true" />
                            {cand.adopted ? "Adopted" : "Adopt to Local"}
                          </button>
                        ) : null}
                        <button type="button" className="ghost-btn small" disabled={busyThis} onClick={() => void runCandidateAction(cand.id, "Could not discard candidate", () => s.discardArenaCandidate(cand.id))}>
                          <Trash2 size={12} aria-hidden="true" />
                          Discard
                        </button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <footer className="xray-foot">
          {race ? (
            <>
              <div className="xray-foot-left">
                {race.status === "running" ? (
                  <button type="button" className="secondary small" onClick={() => void s.stopArenaRace()}>
                    <Square size={12} aria-hidden="true" />
                    Stop race
                  </button>
                ) : loserCount > 0 ? (
                  <button type="button" className="secondary small" onClick={() => void s.discardLosingArenaCandidates()}>
                    <Trash2 size={12} aria-hidden="true" />
                    Discard losing worktrees ({loserCount})
                  </button>
                ) : null}
              </div>
              <span className="grow" />
              <button type="button" className="primary" onClick={dismiss}>Done</button>
            </>
          ) : (
            <>
              <span className="grow" />
              <button type="button" className="secondary" disabled={s.busy} onClick={dismiss}>Cancel</button>
              <button type="button" className="primary" disabled={s.busy || !repository} onClick={() => void launch()}>
                <Play size={13} aria-hidden="true" />
                {s.busy ? "Launching…" : "Start race"}
              </button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FlaskConical, Play, Plus, Square, Trash2, X, XCircle } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { formatCost } from "../lib/cost";
import { closeDialog, useModalDialog } from "../lib/dialogFocus";
import { formatDuration } from "../lib/format";
import { motionReduced, useRetained } from "../lib/presence";
import {
  REPO_EVAL_MAX_VARIANTS,
  defaultReplayVariants,
  summarizeVariantMatrix,
  type RepoEvalCase,
  type RepoEvalCell,
  type RepoEvalOrchestratorGoal,
  type RepoEvalVariant,
} from "../lib/repoEvals";
import { currentWorkspace, useAppStore } from "../lib/store";

const CELL_LABELS: Record<RepoEvalCell["status"], string> = {
  pending: "Queued",
  running: "Running",
  verifying: "Verifying",
  passed: "Passed",
  failed: "Failed",
  error: "Error",
  stopped: "Stopped",
  skipped: "Skipped",
};

/**
 * Replay Lab (Differentiation 7.1): save completed turns as local repo
 * benchmarks and replay them across models, Output Styles, Orchestrator goals,
 * or base/AGENTS.md refs inside disposable worktrees under a USD spend cap.
 */
export function ReplayLabDialog() {
  const s = useAppStore(useShallow((state) => ({
    open: state.replayLabOpen,
    tab: state.replayLabTab,
    draft: state.replayDraft,
    repoEvals: state.repoEvals,
    run: state.replayRun,
    error: state.replayError,
    models: state.models,
    outputStyles: state.outputStyles ?? [],
    git: state.git,
    workspaces: state.workspaces,
    selectedWorkspaceId: state.selectedWorkspaceId,
    closeReplayLab: state.closeReplayLab,
    setReplayLabTab: state.setReplayLabTab,
    saveRepoEval: state.saveRepoEval,
    deleteRepoEval: state.deleteRepoEval,
    startReplayRun: state.startReplayRun,
    stopReplayRun: state.stopReplayRun,
  })));
  const workspace = currentWorkspace(s);
  const dialog = useRef<HTMLDialogElement>(null);
  const shown = useRetained(s.open ? (workspace?.id ?? "empty") : null);
  useModalDialog(s.open, dialog);

  const workspaceCases = useMemo(
    () => (workspace ? s.repoEvals.filter((entry) => entry.workspacePath === workspace.path) : []),
    [s.repoEvals, workspace],
  );

  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [baseCommit, setBaseCommit] = useState("");
  const [verifyCommand, setVerifyCommand] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [variants, setVariants] = useState<RepoEvalVariant[]>(() => defaultReplayVariants(s.models));
  const [spendCapText, setSpendCapText] = useState("1");

  useEffect(() => {
    if (!s.open) return;
    if (s.draft) {
      setEditingId(undefined);
      setTitle(s.draft.title ?? "");
      setPrompt(s.draft.prompt ?? "");
      setBaseCommit(s.draft.baseCommit ?? "");
      setVerifyCommand(s.draft.verifyCommand ?? "");
      setFormError(null);
    }
    if (!variants.length && s.models.length) {
      setVariants(defaultReplayVariants(s.models));
    }
    setSelectedIds((prev) => {
      const kept = prev.filter((id) => workspaceCases.some((entry) => entry.id === id));
      return kept.length ? kept : workspaceCases.map((entry) => entry.id);
    });
  }, [s.open, s.draft, s.models, workspaceCases, variants.length]);

  if (!shown) return null;

  const dismiss = () => {
    if (dialog.current && motionReduced()) closeDialog(dialog.current);
    s.closeReplayLab();
  };

  const usableModels = s.models.filter((model) => !model.unavailable && Boolean(model.modelId));
  const isRunning = s.run?.status === "running";
  const summaryRows = s.run ? summarizeVariantMatrix(s.run) : [];

  const resetForm = () => {
    setEditingId(undefined);
    setTitle("");
    setPrompt("");
    setBaseCommit(s.git?.branch ?? "");
    setVerifyCommand("");
    setFormError(null);
  };

  const loadIntoForm = (entry: RepoEvalCase) => {
    setEditingId(entry.id);
    setTitle(entry.title);
    setPrompt(entry.prompt);
    setBaseCommit(entry.baseCommit);
    setVerifyCommand(entry.verifyCommand);
    setFormError(null);
  };

  const onSaveCase = () => {
    const err = s.saveRepoEval({
      id: editingId,
      title,
      prompt,
      baseCommit,
      verifyCommand,
      ...(s.draft?.sourceSessionId ? { sourceSessionId: s.draft.sourceSessionId } : {}),
      ...(s.draft?.sourceTurnId ? { sourceTurnId: s.draft.sourceTurnId } : {}),
    });
    if (err) {
      setFormError(err);
      return;
    }
    resetForm();
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => prev.includes(id) ? prev.filter((entry) => entry !== id) : [...prev, id]);
  };

  const updateVariant = (id: string, patch: Partial<RepoEvalVariant>) => {
    setVariants((prev) => prev.map((variant) => variant.id === id ? { ...variant, ...patch } : variant));
  };

  const addVariant = () => {
    if (variants.length >= REPO_EVAL_MAX_VARIANTS || !usableModels.length) return;
    const model = usableModels[variants.length % usableModels.length];
    setVariants((prev) => [
      ...prev,
      {
        id: `v-${Date.now()}-${prev.length + 1}`,
        label: model.displayLabel || model.modelId.split("/").pop() || `Variant ${prev.length + 1}`,
        modelId: model.modelId,
        ...(model.providerId ? { providerId: model.providerId } : {}),
        orchestratorGoal: "off",
      },
    ]);
  };

  const removeVariant = (id: string) => {
    if (variants.length <= 1) return;
    setVariants((prev) => prev.filter((variant) => variant.id !== id));
  };

  const launch = () => {
    const parsedCap = spendCapText.trim() ? Number(spendCapText.trim()) : null;
    const caseIds = selectedIds.length ? selectedIds : workspaceCases.map((entry) => entry.id);
    void s.startReplayRun({ caseIds, variants, spendCapUsd: parsedCap });
  };

  return (
    <dialog
      ref={dialog}
      className="modal replay-lab-dialog"
      aria-labelledby="replay-lab-title"
      aria-describedby="replay-lab-subtitle"
      aria-hidden={!s.open}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}
    >
      <div className="replay-shell">
        <header className="replay-head">
          <span className="replay-mark" aria-hidden="true"><FlaskConical size={15} /></span>
          <div className="replay-heading">
            <h2 id="replay-lab-title">Replay Lab</h2>
            <p id="replay-lab-subtitle" className="replay-subtitle">
              {workspace ? `${workspace.name} · ${workspaceCases.length} saved eval${workspaceCases.length === 1 ? "" : "s"}` : "Open a workspace to manage local repo evals."}
            </p>
          </div>
          <button type="button" className="icon-btn small" aria-label="Close Replay Lab" onClick={dismiss}>
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="replay-tabs" role="tablist" aria-label="Replay Lab sections">
          <button type="button" role="tab" id="replay-tab-suite" aria-selected={s.tab === "suite"} aria-controls="replay-panel-suite" className={`replay-tab${s.tab === "suite" ? " is-active" : ""}`} onClick={() => s.setReplayLabTab("suite")}>
            Suite
          </button>
          <button type="button" role="tab" id="replay-tab-matrix" aria-selected={s.tab === "matrix"} aria-controls="replay-panel-matrix" className={`replay-tab${s.tab === "matrix" ? " is-active" : ""}`} onClick={() => s.setReplayLabTab("matrix")}>
            Matrix
          </button>
        </div>

        <div className="replay-body">
          {s.error ? <div className="replay-error" role="alert">{s.error}</div> : null}

          {s.tab === "suite" ? (
            <section id="replay-panel-suite" role="tabpanel" aria-labelledby="replay-tab-suite" className="replay-panel">
              <div className="replay-form">
                <div className="replay-field">
                  <label htmlFor="replay-case-title">Title</label>
                  <input id="replay-case-title" type="text" value={title} placeholder="Fix empty CSV header parsing" onChange={(event) => setTitle(event.target.value)} />
                </div>
                <div className="replay-field">
                  <label htmlFor="replay-case-prompt">Prompt</label>
                  <textarea id="replay-case-prompt" rows={3} value={prompt} placeholder="What should the agent do?" onChange={(event) => setPrompt(event.target.value)} />
                </div>
                <div className="replay-field-row">
                  <div className="replay-field">
                    <label htmlFor="replay-case-base">Base branch or commit</label>
                    <input id="replay-case-base" type="text" value={baseCommit} placeholder="HEAD" onChange={(event) => setBaseCommit(event.target.value)} />
                  </div>
                  <div className="replay-field">
                    <label htmlFor="replay-case-verify">Offline verify command</label>
                    <input id="replay-case-verify" type="text" value={verifyCommand} placeholder="npm test" onChange={(event) => setVerifyCommand(event.target.value)} />
                  </div>
                </div>
                {formError ? <div className="replay-error" role="alert">{formError}</div> : null}
                <div className="replay-form-actions">
                  {editingId ? <button type="button" className="ghost-btn small" onClick={resetForm}>Cancel edit</button> : null}
                  <button type="button" className="primary-btn small" onClick={onSaveCase}>{editingId ? "Update eval" : "Save eval"}</button>
                </div>
              </div>

              {workspaceCases.length ? (
                <ul className="replay-case-list" role="list" aria-label="Saved eval cases">
                  {workspaceCases.map((entry) => {
                    const checked = selectedIds.includes(entry.id);
                    return (
                      <li key={entry.id} className="replay-case-row">
                        <label className="replay-case-check">
                          <input type="checkbox" checked={checked} onChange={() => toggleSelected(entry.id)} />
                          <span className="replay-case-meta">
                            <strong>{entry.title}</strong>
                            <span>{entry.verifyCommand}{entry.baseCommit ? ` · base ${entry.baseCommit}` : ""}</span>
                          </span>
                        </label>
                        <div className="replay-case-actions">
                          <button type="button" className="ghost-btn small" onClick={() => loadIntoForm(entry)}>Edit</button>
                          <button type="button" className="icon-btn small" aria-label={`Delete eval ${entry.title}`} onClick={() => s.deleteRepoEval(entry.id)}>
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="replay-quiet">No saved evals for this workspace yet. Save one from any completed turn receipt or add one above.</p>
              )}
            </section>
          ) : (
            <section id="replay-panel-matrix" role="tabpanel" aria-labelledby="replay-tab-matrix" className="replay-panel">
              <div className="replay-variants-head">
                <h3>Variants</h3>
                <div className="replay-run-controls">
                  <label htmlFor="replay-spend-cap" className="replay-cap-label">Cap (USD)</label>
                  <input id="replay-spend-cap" className="replay-cap-input" type="number" min="0.01" step="0.1" value={spendCapText} disabled={isRunning} onChange={(event) => setSpendCapText(event.target.value)} />
                  <button type="button" className="ghost-btn small" disabled={isRunning || variants.length >= REPO_EVAL_MAX_VARIANTS} onClick={addVariant}>
                    <Plus size={12} aria-hidden="true" />Add
                  </button>
                </div>
              </div>

              <div className="replay-variants">
                {variants.map((variant, index) => (
                  <div key={variant.id} className="replay-variant-card">
                    <div className="replay-variant-row">
                      <label htmlFor={`rv-label-${variant.id}`} className="visually-hidden">Variant {index + 1} label</label>
                      <input id={`rv-label-${variant.id}`} type="text" value={variant.label} disabled={isRunning} placeholder={`Variant ${index + 1}`} onChange={(event) => updateVariant(variant.id, { label: event.target.value })} />
                      <label htmlFor={`rv-model-${variant.id}`} className="visually-hidden">Variant {index + 1} model</label>
                      <select
                        id={`rv-model-${variant.id}`}
                        value={variant.modelId}
                        disabled={isRunning}
                        onChange={(event) => {
                          const model = usableModels.find((item) => item.modelId === event.target.value);
                          updateVariant(variant.id, { modelId: event.target.value, providerId: model?.providerId });
                        }}
                      >
                        {usableModels.map((model) => (
                          <option key={model.modelId} value={model.modelId}>{model.displayLabel || model.modelId}</option>
                        ))}
                      </select>
                      {variants.length > 1 ? (
                        <button type="button" className="icon-btn small" aria-label={`Remove variant ${variant.label}`} disabled={isRunning} onClick={() => removeVariant(variant.id)}>
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                    <div className="replay-variant-row">
                      <label htmlFor={`rv-style-${variant.id}`} className="visually-hidden">Output style</label>
                      <select id={`rv-style-${variant.id}`} value={variant.outputStyleId ?? ""} disabled={isRunning} onChange={(event) => updateVariant(variant.id, { outputStyleId: event.target.value || undefined })}>
                        <option value="">Default style</option>
                        {s.outputStyles.map((style) => <option key={style.name} value={style.name}>{style.name}</option>)}
                      </select>
                      <label htmlFor={`rv-goal-${variant.id}`} className="visually-hidden">Orchestrator goal</label>
                      <select id={`rv-goal-${variant.id}`} value={variant.orchestratorGoal ?? "off"} disabled={isRunning} onChange={(event) => updateVariant(variant.id, { orchestratorGoal: event.target.value as RepoEvalOrchestratorGoal })}>
                        <option value="off">Manual</option>
                        <option value="cost">Orchestrator · Cost</option>
                        <option value="balanced">Orchestrator · Balanced</option>
                        <option value="output">Orchestrator · Output</option>
                      </select>
                      <label htmlFor={`rv-base-${variant.id}`} className="visually-hidden">Optional base ref or AGENTS.md revision</label>
                      <input id={`rv-base-${variant.id}`} type="text" value={variant.baseRef ?? ""} disabled={isRunning} placeholder="Base ref (optional)" onChange={(event) => updateVariant(variant.id, { baseRef: event.target.value || undefined })} />
                    </div>
                  </div>
                ))}
              </div>

              {s.run ? (
                <div className="replay-results">
                  {s.run.spendCapTripped ? (
                    <div className="replay-error" role="status">Stopped when spend reached the ${s.run.spendCapUsd?.toFixed(2)} cap.</div>
                  ) : null}
                  <table className="replay-table" aria-label="Variant summary">
                    <thead>
                      <tr>
                        <th scope="col">Variant</th>
                        <th scope="col">Pass rate</th>
                        <th scope="col">Avg latency</th>
                        <th scope="col">Spend</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summaryRows.map((row) => (
                        <tr key={row.variantId}>
                          <td>{row.label}</td>
                          <td>{row.scored ? `${row.passed}/${row.scored} (${Math.round((row.passed / row.scored) * 100)}%)` : "—"}</td>
                          <td>{row.avgDurationMs != null ? formatDuration(row.avgDurationMs) : "—"}</td>
                          <td>{row.partialSpend ? "partial " : ""}{formatCost(row.totalSpendUsd, "USD")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="replay-cells">
                    {s.run.cases.map((evalCase) => (
                      <div key={evalCase.id} className="replay-case-group">
                        <h4>{evalCase.title}</h4>
                        <div className="replay-cell-grid">
                          {s.run!.variants.map((variant) => {
                            const cell = s.run!.cells.find((entry) => entry.caseId === evalCase.id && entry.variantId === variant.id);
                            if (!cell) return null;
                            return (
                              <details key={variant.id} className={`replay-cell status-${cell.status}`}>
                                <summary>
                                  <span className="replay-cell-head">
                                    {cell.status === "passed" ? <CheckCircle2 size={13} aria-hidden="true" /> : cell.status === "failed" || cell.status === "error" ? <XCircle size={13} aria-hidden="true" /> : null}
                                    <strong>{variant.label}</strong>
                                  </span>
                                  <span className="replay-cell-status">{CELL_LABELS[cell.status]}</span>
                                </summary>
                                <div className="replay-cell-detail">
                                  {cell.durationMs != null ? <span>{formatDuration(cell.durationMs)}</span> : null}
                                  {cell.exitCode != null ? <span>exit {cell.exitCode}</span> : null}
                                  {cell.spendUsd != null ? <span>{cell.spendPartial ? "partial " : ""}{formatCost(cell.spendUsd, "USD")}</span> : null}
                                  {cell.error ? <p className="replay-cell-err">{cell.error}</p> : null}
                                  {cell.output ? <pre>{cell.output}</pre> : null}
                                </div>
                              </details>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="replay-quiet">Each case × variant runs sequentially in a disposable Git worktree under your USD spend cap, then cleans up automatically.</p>
              )}
            </section>
          )}
        </div>

        <footer className="replay-foot">
          <p className="replay-foot-note">Runs strictly inside isolated worktrees under your spend cap. Your active workspace stays untouched.</p>
          <div className="replay-foot-actions">
            {isRunning ? (
              <button type="button" className="ghost-btn" onClick={() => void s.stopReplayRun()}>
                <Square size={13} aria-hidden="true" />
                <span>Stop</span>
              </button>
            ) : (
              <button type="button" className="primary-btn" disabled={!workspaceCases.length || !variants.length} onClick={launch}>
                <Play size={13} aria-hidden="true" />
                <span>Run suite</span>
              </button>
            )}
          </div>
        </footer>
      </div>
    </dialog>
  );
}

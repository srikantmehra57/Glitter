import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, GitBranch, History, RotateCcw, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { turnSnapshotStepReview } from "../lib/bridge";
import { parseUnifiedDiff } from "../lib/diff";
import { closeDialog, useModalDialog } from "../lib/dialogFocus";
import { buildFlightSteps, flightStuckSignals, flightTurnUsage } from "../lib/flightRecorder";
import { formatDuration, formatTokens, isTauri } from "../lib/format";
import { motionReduced, useRetained } from "../lib/presence";
import { threadScope, useAppStore } from "../lib/store";
import type { GitReview } from "../lib/types";
import { DiffLines } from "./DiffLines";

type DiffScope = "step" | "turn";

/**
 * Execution Flight Recorder (Differentiation 5.1): scrubbable inspector over a
 * turn's saved per-tool checkpoints showing step/cumulative file diffs, command
 * output, stuck signals, turn usage, rewind, and branch-from-here into a fresh
 * isolated worktree opened alongside in split view.
 */
export function StepTimelineDialog() {
  const s = useAppStore(useShallow((state) => ({
    target: state.stepTimelineTarget,
    branching: state.stepTimelineBranching,
    error: state.stepTimelineError,
    preview: state.preview,
    threads: state.threads,
    workspaces: state.workspaces,
    closeStepTimeline: state.closeStepTimeline,
    rewindToStep: state.rewindToStep,
    branchFromStep: state.branchFromStep,
  })));
  const shown = useRetained(s.target);
  const dialog = useRef<HTMLDialogElement>(null);
  const thread = shown ? s.threads.find((item) => item.sessionId === shown.sessionId) : undefined;
  const workspace = thread ? threadScope(s, thread) : undefined;
  const snapshot = shown && thread ? thread.snapshots?.[shown.turnId] : undefined;
  const route = shown && thread ? thread.routes?.[shown.turnId] : undefined;
  const steps = useMemo(() => buildFlightSteps(snapshot, thread?.items ?? []), [snapshot, thread?.items]);
  const stuckSignals = useMemo(() => flightStuckSignals(route), [route]);
  const usage = useMemo(() => flightTurnUsage(thread?.turnCalls, route), [thread?.turnCalls, route]);

  const initialIndex = useMemo(() => {
    if (!shown?.itemId || !steps.length) return Math.max(0, steps.length - 1);
    const found = steps.findIndex((step) => step.itemId === shown.itemId);
    return found >= 0 ? found : Math.max(0, steps.length - 1);
  }, [shown?.itemId, steps]);

  const selectionKey = shown ? `${shown.sessionId}:${shown.turnId}:${shown.itemId ?? ""}` : "";
  const [selection, setSelection] = useState<{ key: string; index: number; scope: DiffScope }>({ key: "", index: initialIndex, scope: "step" });
  const activeIndex = selection.key === selectionKey ? Math.min(Math.max(0, selection.index), Math.max(0, steps.length - 1)) : initialIndex;
  const diffScope: DiffScope = selection.key === selectionKey ? selection.scope : "step";
  const activeStep = steps[activeIndex];

  const [reviewState, setReviewState] = useState<{ key: string; loading: boolean; review: GitReview | null; error: string | null }>({ key: "", loading: false, review: null, error: null });
  const reviewKey = shown && snapshot && activeStep ? `${snapshot.snapshotId}:${activeStep.itemId}:${diffScope}` : "";

  useModalDialog(Boolean(s.target), dialog);

  useEffect(() => {
    if (!s.target || !shown || !snapshot || !activeStep || !reviewKey) return;
    if (!s.preview && isTauri() && !workspace?.grantId) {
      setReviewState({ key: reviewKey, loading: false, review: null, error: "Re-open this workspace to inspect saved step diffs." });
      return;
    }
    let cancelled = false;
    setReviewState((prev) => prev.key === reviewKey ? prev : { key: reviewKey, loading: true, review: null, error: null });
    void turnSnapshotStepReview(workspace?.grantId ?? "", shown.sessionId, snapshot.snapshotId, activeStep.itemId, diffScope)
      .then((review) => {
        if (!cancelled) setReviewState({ key: reviewKey, loading: false, review, error: null });
      })
      .catch((caught) => {
        if (!cancelled) setReviewState({ key: reviewKey, loading: false, review: null, error: caught instanceof Error ? caught.message : String(caught) });
      });
    return () => { cancelled = true; };
  }, [s.target, s.preview, shown, snapshot, activeStep, workspace?.grantId, diffScope, reviewKey]);

  if (!shown) return null;

  const dismiss = () => {
    if (dialog.current && motionReduced()) closeDialog(dialog.current);
    s.closeStepTimeline();
  };

  const setIndex = (index: number) => {
    if (!steps.length) return;
    setSelection({ key: selectionKey, index: Math.min(Math.max(0, index), steps.length - 1), scope: diffScope });
  };

  const setScope = (scope: DiffScope) => {
    setSelection({ key: selectionKey, index: activeIndex, scope });
  };

  const activeReview = reviewState.key === reviewKey ? reviewState : { loading: true, review: null, error: null };
  const parsedDiff = activeReview.review?.diff ? parseUnifiedDiff(activeReview.review.diff) : { files: [], truncated: false };
  const running = thread?.status === "running";
  const canAct = Boolean(activeStep && activeStep.state === "ready" && !running && !s.branching);
  const canBranch = Boolean(canAct && snapshot);

  return (
    <dialog
      ref={dialog}
      className="modal step-timeline-dialog"
      aria-labelledby="step-timeline-title"
      aria-describedby="step-timeline-subtitle"
      aria-hidden={!s.target}
      aria-busy={activeReview.loading || s.branching || undefined}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}
    >
      <div className="flight-shell">
        <header className="flight-head">
          <span className="flight-mark" aria-hidden="true"><History size={15} /></span>
          <div className="flight-heading">
            <h2 id="step-timeline-title">Step timeline</h2>
            <p id="step-timeline-subtitle" className="flight-subtitle">
              {steps.length
                ? `${steps.length} checkpoint${steps.length === 1 ? "" : "s"} · Step ${activeIndex + 1} of ${steps.length}`
                : "No saved step checkpoints for this turn."}
            </p>
          </div>
          <button type="button" className="icon-btn small" aria-label="Close step timeline" onClick={dismiss}>
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="flight-body">
          {s.error ? <div className="flight-error" role="alert">{s.error}</div> : null}

          {!steps.length ? (
            <p className="flight-quiet">This turn has no saved per-tool checkpoints to inspect.</p>
          ) : (
            <>
              <section className="flight-scrubber" aria-label="Step scrubber">
                <div className="flight-scrub-row">
                  <button
                    type="button"
                    className="icon-btn small"
                    aria-label="Previous step"
                    disabled={activeIndex <= 0}
                    onClick={() => setIndex(activeIndex - 1)}
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                  </button>
                  <label htmlFor="step-timeline-slider" className="visually-hidden">Step checkpoint</label>
                  <input
                    id="step-timeline-slider"
                    className="flight-slider"
                    type="range"
                    min={0}
                    max={Math.max(0, steps.length - 1)}
                    step={1}
                    value={activeIndex}
                    aria-valuetext={activeStep ? `Step ${activeIndex + 1} of ${steps.length}: ${activeStep.label}${activeStep.detail ? ` ${activeStep.detail}` : ""}` : undefined}
                    onChange={(event) => setIndex(Number(event.target.value))}
                  />
                  <button
                    type="button"
                    className="icon-btn small"
                    aria-label="Next step"
                    disabled={activeIndex >= steps.length - 1}
                    onClick={() => setIndex(activeIndex + 1)}
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                </div>
                <ol className="flight-chips" role="list" aria-label="Checkpoints">
                  {steps.map((step) => (
                    <li key={step.itemId}>
                      <button
                        type="button"
                        className={`flight-chip${step.index === activeIndex ? " is-active" : ""}${step.state !== "ready" ? " is-dim" : ""}`}
                        aria-current={step.index === activeIndex ? "step" : undefined}
                        title={`${step.label}${step.detail ? ` · ${step.detail}` : ""}`}
                        onClick={() => setIndex(step.index)}
                      >
                        {step.index + 1}
                      </button>
                    </li>
                  ))}
                </ol>
              </section>

              {activeStep ? (
                <section className="flight-meta" aria-label="Selected step">
                  <div className="flight-meta-top">
                    <div className="flight-meta-title">
                      <span className="flight-step-index">Step {activeIndex + 1}</span>
                      <strong>{activeStep.label}</strong>
                      {activeStep.detail ? <span className="flight-step-detail" title={activeStep.detail}>{activeStep.detail}</span> : null}
                    </div>
                    <div className="flight-meta-badges">
                      {activeStep.exitCode != null ? (
                        <span className={`flight-pill${activeStep.exitCode === 0 ? " is-ok" : " is-bad"}`}>exit {activeStep.exitCode}</span>
                      ) : null}
                      {activeStep.durationMs != null ? <span className="flight-pill">{formatDuration(activeStep.durationMs)}</span> : null}
                      <span className="flight-pill">{activeStep.state === "ready" ? "Ready" : activeStep.state === "undone" ? "Restored" : "Unavailable"}</span>
                    </div>
                  </div>
                  {(stuckSignals.length > 0 || usage) ? (
                    <div className="flight-meta-sub">
                      {stuckSignals.map((signal) => (
                        <span key={signal.code} className="flight-stuck">
                          <TriangleAlert size={11} aria-hidden="true" />
                          <span>{signal.label}</span>
                        </span>
                      ))}
                      {usage ? (
                        <span className="flight-usage">
                          Turn total: {formatTokens(usage.inputTokens + usage.cachedTokens)} in · {formatTokens(usage.outputTokens)} out · {usage.calls} call{usage.calls === 1 ? "" : "s"}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              ) : null}

              <section className="flight-section" aria-label="File changes">
                <div className="flight-section-head">
                  <h3>File diff</h3>
                  <div className="flight-scope" role="group" aria-label="Diff range">
                    <button type="button" className={`flight-scope-btn${diffScope === "step" ? " is-active" : ""}`} aria-pressed={diffScope === "step"} onClick={() => setScope("step")}>This step</button>
                    <button type="button" className={`flight-scope-btn${diffScope === "turn" ? " is-active" : ""}`} aria-pressed={diffScope === "turn"} onClick={() => setScope("turn")}>Through this step</button>
                  </div>
                </div>
                {activeReview.loading ? (
                  <p className="flight-quiet">Loading saved diff…</p>
                ) : activeReview.error ? (
                  <div className="flight-error" role="alert">{activeReview.error}</div>
                ) : !parsedDiff.files.length ? (
                  <p className="flight-quiet">No file changes in this range.</p>
                ) : (
                  <div className="flight-diffs">
                    {parsedDiff.files.map((file) => (
                      <div key={file.path} className="flight-diff-file">
                        <div className="flight-diff-path">{file.path}</div>
                        <DiffLines lines={file.lines} path={file.path} numbered />
                      </div>
                    ))}
                    {activeReview.review?.truncated || parsedDiff.truncated ? (
                      <p className="flight-quiet">Diff output was truncated to keep the preview bounded.</p>
                    ) : null}
                  </div>
                )}
              </section>

              {(activeStep?.output || activeStep?.error) ? (
                <section className="flight-section" aria-label="Tool output">
                  <div className="flight-section-head">
                    <h3><SquareTerminal size={13} aria-hidden="true" /> Output</h3>
                  </div>
                  <pre className="flight-output">{activeStep.output || activeStep.error}</pre>
                </section>
              ) : null}
            </>
          )}
        </div>

        <footer className="flight-foot">
          <p className="flight-foot-note">Branching creates a new worktree and forked thread opened alongside. Your current files and thread stay untouched.</p>
          <div className="flight-foot-actions">
            {activeStep && canAct ? (
              <button
                type="button"
                className="ghost-btn"
                onClick={() => void s.rewindToStep(shown.sessionId, shown.turnId, activeStep.itemId)}
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>Rewind files to here</span>
              </button>
            ) : null}
            <button
              type="button"
              className="primary-btn"
              disabled={!canBranch}
              onClick={() => { if (activeStep) void s.branchFromStep(shown.sessionId, shown.turnId, activeStep.itemId); }}
            >
              <GitBranch size={13} aria-hidden="true" />
              <span>{s.branching ? "Branching…" : "Branch from here"}</span>
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}

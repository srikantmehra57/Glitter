import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  Activity, AlignLeft, BellRing, Check, CircleDashed, CircleDot, ChevronRight, CircleAlert, CircleSlash, ChevronUp, Copy, Eye, FilePen, FileText, FoldVertical, Globe, Info, Lightbulb, ListChecks,
  LoaderCircle, Play, RotateCcw, Search, SquareTerminal, Target, Undo2, Workflow, Wrench, X,
} from "lucide-react";
import { ACTIVITY_KINDS, activitySummary, activityTitle, agentCounts, backgroundAgents, computeVirtualWindow, estimateRunHeight, groupAgentRuns, openPlanSteps, parseWorkflowMessage, relativeToWorkspace, runSummary, showTerminalReceipt, stabilizeRuns, withoutSupersededChecklists, type AgentState, type AgentRun, type AgentStep, type AgentStepKind, type AgentStepStatus } from "../lib/agent";
import { copyText, formatArgs, formatDuration, formatTokens, humanizeModelLabel, humanizeProvider, humanizeToolName, summarizeArgs } from "../lib/format";
import { estimateCallCost, formatCost } from "../lib/cost";
import { formatTokenSpeed, TOKEN_SPEED_ESTIMATE } from "../lib/tokenSpeed";
import { modelFor } from "../lib/effort";
import { orchestratorRouteCallFact, orchestratorRouteExecution, orchestratorRouteFacts, orchestratorRouteFallback, orchestratorRouteFloor, orchestratorRouteLabel, orchestratorRouteTitle } from "../lib/orchestrator";
import { currentThread, useAppStore } from "../lib/store";
import { AGENT_LABELS, type AgentId, type PlanItem, type Thread, type TokenSpeed } from "../lib/types";
import { approvalPreview } from "../lib/approvalPreview";
import { EditPreview } from "./EditPreview";
import { Markdown } from "./Markdown";
import { Collapse } from "./Presence";
import { EXIT_FAST_MS, usePresence } from "../lib/presence";
import { AgentMessage, selectThreadBusy, UserMessage } from "./ThreadMessage";
import { AgentMark as ProductAgentMark, ModelIcon } from "./AgentPicker";
import { AgentAvatar, AgentStack, RoleIcon } from "./AgentAvatar";
import { agentIdentity, distinctNames, itemIdentity } from "../lib/agentIdentity";


const LABELS: Partial<Record<AgentStepKind, [running: string, done: string]>> = {
  reasoning: ["Thinking", "Thought"],
  read: ["Reading", "Read"],
  edit: ["Editing", "Edited"],
  search: ["Searching", "Searched"],
  command: ["Running", "Ran"],
  web: ["Looking up", "Looked up"],
  tool: ["Calling", "Called"],
  compaction: ["Compacting context", "Compacted context"],
};

function CopyChip({ text, ariaLabel, label = "Copy" }: { text: string; ariaLabel: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current != null) window.clearTimeout(timer.current); }, []);
  return (
    <>
      <button
        type="button"
        className={`well-copy${copied ? " copied" : ""}`}
        aria-label={copied ? "Copied to clipboard" : ariaLabel}
        onClick={(event) => {
          event.stopPropagation();
          void copyText(text).then((ok) => {
            if (!ok) return;
            setCopied(true);
            if (timer.current != null) window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => setCopied(false), 1600);
          });
        }}
      >
        {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
        <span>{copied ? "Copied" : label}</span>
      </button>
      <span className="visually-hidden" role="status">{copied ? "Copied" : ""}</span>
    </>
  );
}

function StepIcon({ kind }: { kind: AgentStepKind }) {
  const props = { size: 13, "aria-hidden": true } as const;
  switch (kind) {
    case "reasoning": return <Lightbulb {...props} />;
    case "read": return <Eye {...props} />;
    case "edit": return <FilePen {...props} />;
    case "search": return <Search {...props} />;
    case "command": return <SquareTerminal {...props} />;
    case "web": return <Globe {...props} />;
    case "workflow": return <Workflow {...props} />;
    case "compaction": return <FoldVertical {...props} />;
    case "reminder": return <BellRing {...props} />;
    case "other": return <CircleDot {...props} />;
    default: return <Wrench {...props} />;
  }
}

/** One quiet mark: the kind of work at rest, its state when that needs attention. */
function StepStatus({ step }: { step: AgentStep }) {
  if (step.status === "failed") return <CircleAlert size={14} aria-hidden="true" />;
  if (step.status === "running") return <LoaderCircle size={13} className="spin" aria-hidden="true" />;
  if (step.status === "cancelled" || step.status === "skipped") return <CircleSlash size={13} aria-hidden="true" />;
  // A delegated agent shows its role, not one robot for every child.
  if (step.kind === "subagent") return <RoleIcon role={itemIdentity(step.item).role} />;
  return <StepIcon kind={step.kind} />;
}

function seconds(ms?: number) {
  if (ms == null) return "";
  const value = ms / 1000;
  return value < 10 ? `${Math.max(0.1, Math.round(value * 10) / 10)}s` : value < 60 ? `${Math.round(value)}s` : `${Math.floor(value / 60)}m ${Math.round(value % 60)}s`;
}

function runDateOf(run: AgentRun): Date | null {
  for (const step of run.steps) {
    if (!step.item.recordedAt) continue;
    const parsed = new Date(step.item.recordedAt);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

function dayStamp(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatDayDivider(date: Date, now = new Date()): string {
  const key = dayStamp(date);
  if (key === dayStamp(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === dayStamp(yesterday)) return "Yesterday";
  return date.toLocaleDateString(undefined, date.getFullYear() === now.getFullYear()
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", year: "numeric" });
}

function PlanMark({ status }: { status: PlanItem["status"] }) {
  if (status === "completed") return <span className="plan-mark done"><Check size={10} strokeWidth={2.75} aria-hidden="true" /></span>;
  if (status === "inProgress") return <span className="plan-mark active" aria-hidden="true"><i /><i /><i /><i /></span>;
  if (status === "failed") return <span className="plan-mark failed"><X size={10} strokeWidth={3} aria-hidden="true" /></span>;
  if (status === "cancelled" || status === "skipped") return <span className="plan-mark skipped"><CircleSlash size={12} aria-hidden="true" /></span>;
  return <span className="plan-mark" />;
}

const PLAN_STATES: Record<PlanItem["status"], string> = {
  pending: "Pending",
  inProgress: "In progress",
  completed: "Complete",
  failed: "Failed",
  cancelled: "Stopped",
  skipped: "Skipped",
};

function PlanStep({ item, status = item.status }: { item: PlanItem; status?: PlanItem["status"] }) {
  return (
    <li className={`plan-item ${status}`} data-plan-id={item.id} aria-current={status === "inProgress" ? "step" : undefined}>
      <PlanMark status={status} />
      <span className="plan-item-text">{status === "inProgress" && item.activeForm ? item.activeForm : item.text}</span>
      <span className={status === "pending" || status === "completed" ? "visually-hidden" : "plan-item-state"}>{PLAN_STATES[status]}</span>
    </li>
  );
}

function PlanProgress({ done, total }: { done: number; total: number }) {
  const pct = Math.round((done / Math.max(1, total)) * 100);
  return (
    <span className="plan-progress-wrap">
      <span className="plan-count">{done} of {total}</span>
      <span className="plan-progress" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
    </span>
  );
}

function PlanView({ items, live, outcome }: { items: PlanItem[]; live: boolean; outcome?: string }) {
  const [open, setOpen] = useState(true);
  const [toggled, setToggled] = useState(false);
  if (!items.length) return null;
  const done = items.filter((item) => item.status === "completed").length;
  const allDone = done === items.length;
  const stoppedStatus = outcome === "failed" || outcome === "cancelled" ? outcome : "pending";
  return (
    <section className={`card plan${open ? " open" : ""}${allDone ? " complete" : ""}`} aria-label="Plan">
      <button type="button" className="card-head" aria-expanded={open} onClick={() => { setToggled(true); setOpen(!open); }}>
        <ListChecks size={14} className="card-glyph" aria-hidden="true" />
        <span className="card-title">Plan</span>
        <PlanProgress done={done} total={items.length} />
        <ChevronRight size={13} className={`caret ${open ? "open" : ""}`} aria-hidden="true" />
      </button>
      <Collapse open={open} animate={toggled}>{() => (
        <ol role="list">
          {items.map((item) => <PlanStep key={item.id} item={item} status={!live && item.status === "inProgress" ? stoppedStatus : item.status} />)}
        </ol>
      )}</Collapse>
    </section>
  );
}

/** A small ring that fills as steps complete; the pill's at-a-glance progress. */
function PlanRing({ done, total }: { done: number; total: number }) {
  const radius = 5.25;
  const length = 2 * Math.PI * radius;
  const filled = length * (done / Math.max(1, total));
  return (
    <svg className={`plan-ring${done === total ? " complete" : ""}`} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle className="plan-ring-track" cx="8" cy="8" r={radius} />
      <circle className="plan-ring-fill" cx="8" cy="8" r={radius} strokeDasharray={`${filled} ${length}`} transform="rotate(-90 8 8)" />
    </svg>
  );
}

/**
 * The ongoing task's checklist, floating as one centered pill above the composer
 * while a turn works through it. The pill names the current step and the count;
 * it opens the full list in a popover centered above it, so the transcript keeps
 * its room. Escape and outside clicks close the popover. Finishing or stopping
 * the turn returns the plan to its place in the transcript.
 */
export function PlanMenu({ items }: { items: PlanItem[] }) {
  const [open, setOpen] = useState(false);
  const panel = usePresence(open, EXIT_FAST_MS);
  const root = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const done = items.filter((item) => item.status === "completed").length;
  const current = items.find((item) => item.status === "inProgress") ?? items.find((item) => item.status === "pending");
  const currentId = current?.id;
  const currentText = current ? (current.status === "inProgress" && current.activeForm ? current.activeForm : current.text) : "Plan";
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (root.current && !root.current.contains(event.target as Node)) setOpen(false); };
    // Capture runs before the app's own Escape (which stops the turn), so an open panel takes the key first.
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); setOpen(false); } };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", key, true); };
  }, [open]);
  // Keep the step being worked on in view as the list advances.
  useLayoutEffect(() => {
    if (!panel.mounted || !currentId) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-plan-id="${CSS.escape(currentId)}"]`);
    if (!row || !list) return;
    const top = row.offsetTop - list.offsetTop;
    if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = Math.max(0, top - row.offsetHeight);
  }, [panel.mounted, currentId]);
  return (
    <section ref={root} className={`plan-float${open ? " open" : ""}`} aria-label="Task checklist">
      {panel.mounted ? (
        <div id={panelId} className={`plan-panel${panel.closing ? " closing" : ""}`} role="dialog" aria-label="Plan">
          <div className="plan-panel-head">
            <ListChecks size={14} className="card-glyph" aria-hidden="true" />
            <span className="plan-panel-title">Plan</span>
            <PlanProgress done={done} total={items.length} />
          </div>
          <ol ref={listRef} className="plan-checklist" role="list">
            {items.map((item) => <PlanStep key={item.id} item={item} />)}
          </ol>
        </div>
      ) : null}
      <button
        type="button"
        className="plan-pill"
        aria-label={`Plan: ${done} of ${items.length} completed`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panel.mounted ? panelId : undefined}
        title={currentText}
        onClick={() => setOpen(!open)}
      >
        <PlanRing done={done} total={items.length} />
        <span className="plan-pill-step" key={currentId ?? "plan"}>{currentText}</span>
        <span className="plan-pill-count">{done} of {items.length}</span>
        <ChevronUp size={13} className="plan-pill-caret" aria-hidden="true" />
      </button>
    </section>
  );
}

/** Truncated tool output says so; the Harness saves the full text in the workspace and names it in the result. */
function FullOutputLink({ step }: { step: AgentStep }) {
  if (!step.item.truncated) return null;
  return <span className="output-truncated">Output truncated</span>;
}

/** A write that replaced an existing file shows the saved before/after. Other edits keep the preview parsed from the call arguments. */
function completedEditPreview(item: AgentStep["item"]) {
  const fromArgs = approvalPreview(item.tool ?? "", item.args);
  const meta = item.presentation;
  if (meta?.kind === "diff" && typeof meta.oldText === "string" && meta.oldText.length > 0 && typeof meta.newText === "string" && (fromArgs == null || fromArgs.kind === "write")) {
    return { kind: "replace" as const, path: meta.path, before: meta.oldText, after: meta.newText };
  }
  return fromArgs;
}

function StepRowView({ step }: { step: AgentStep }) {
  const openFile = useAppStore((state) => state.openFile);
  const setInspectorTab = useAppStore((state) => state.setInspectorTab);
  const setDockOpen = useAppStore((state) => state.setDockOpen);
  const rewindToStep = useAppStore((state) => state.rewindToStep);
  const sessionId = useAppStore((state) => state.selectedSessionId);
  // Only mutating tools get a native checkpoint; its state becomes ready when
  // the turn finishes. A step cannot be rewound mid-turn or after another rewind.
  const stepCheckpoint = useAppStore((state) => {
    const thread = state.threads.find((item) => item.sessionId === state.selectedSessionId);
    const snapshot = step.item.turnId ? thread?.snapshots?.[step.item.turnId] : undefined;
    return snapshot?.steps?.find((item) => item.itemId === step.item.itemId)?.state;
  });
  const failed = step.status === "failed";
  const running = step.status === "running";
  const labels = LABELS[step.kind];
  const identity = step.kind === "subagent" ? itemIdentity(step.item) : null;
  const verb = identity ? identity.name : step.kind === "workflow" ? "Workflow" : step.kind === "reminder" ? "Reminder" : step.kind === "other" ? step.title : labels ? labels[running ? 0 : 1] : step.title;
  const summary = step.kind === "reasoning"
    ? (step.detail ?? "").replace(/[#*_`>]/g, "").split("\n").map((line) => line.trim()).find(Boolean) ?? ""
    : identity ? identity.task || step.title
    : step.kind === "reminder" || step.kind === "other" ? (step.detail ?? "").split("\n").map((line) => line.trim()).find(Boolean) ?? ""
    : step.kind === "tool" ? humanizeToolName(step.item.tool ?? "", step.item.kind)
    : step.path || step.command || summarizeArgs(step.item.tool ?? "", step.item.args);
  const toolArgs = step.kind === "tool" ? summarizeArgs(step.item.tool ?? "", step.item.args) : "";
  const body = step.kind === "reminder" || step.kind === "other"
    ? (step.detail && step.detail.includes("\n") ? step.detail : undefined)
    : step.kind === "reasoning" || step.kind === "subagent" || step.kind === "workflow" || step.kind === "compaction"
    ? step.detail
    : step.output || step.error || (step.item.args && formatArgs(step.item.args));
  const [open, setOpen] = useState(false);
  // A failure that happens while this row is on screen opens itself. One restored
  // already failed stays a single line, so a past error does not dump its log into the thread.
  const [toggled, setToggled] = useState(false);
  const wasFailed = useRef(failed);
  useEffect(() => {
    if (!wasFailed.current && failed) { setToggled(true); setOpen(true); }
    wasFailed.current = failed;
  }, [failed]);
  const preview = step.kind === "edit" && step.status === "completed" ? completedEditPreview(step.item) : null;
  const expandable = Boolean(body || preview || (step.kind === "read" && step.path) || step.item.presentation?.artifactPath || stepCheckpoint === "ready" || step.item.truncated);
  const hasFooterActions = Boolean((step.kind === "read" && step.path) || step.item.presentation?.artifactPath || (stepCheckpoint === "ready" && sessionId && step.item.turnId) || step.item.truncated);
  const durationLabel = seconds(step.durationMs);
  return (
    <li className={`step ${step.kind} ${step.status} ${open ? "open" : ""}`}>
      <span className="step-node" aria-hidden="true">
        <StepStatus step={step} />
      </span>
      <div className="step-main">
        <button type="button" className="step-head" aria-expanded={expandable ? open : undefined} disabled={!expandable} onClick={() => { setToggled(true); setOpen(!open); }}>
          <span className="step-verb">{verb}</span>
          {summary && !(step.kind === "reasoning" && open) ? <span className="step-summary" title={summary}>{summary}</span> : null}
          {toolArgs ? <span className="step-args" title={toolArgs}>{toolArgs}</span> : null}
          <span className="step-meta">
            {step.item.background ? <span className="task-bg" title={step.item.backgroundInitiator ? `Backgrounded by ${step.item.backgroundInitiator}` : "Running in the background"}>background</span> : null}
            {step.item.exitCode != null && step.item.exitCode !== 0 ? <span className="exit bad">exit {step.item.exitCode}</span> : null}
            {failed && !step.item.exitCode ? <span className="exit bad">Failed</span> : null}
            {expandable ? <ChevronRight size={12} className={`caret ${open ? "open" : ""}`} aria-hidden="true" /> : null}
          </span>
        </button>
        <Collapse open={open} animate={toggled}>{() => (
          <div className="step-detail">
            {preview ? <div className="step-edit">
              <EditPreview preview={preview} completed />
              <div className="step-actions">
                <button type="button" className="ghost-btn small" onClick={() => { setInspectorTab("changes"); setDockOpen(true); }}>Open in Changes</button>
                {step.path ? <button type="button" className="ghost-btn small" onClick={() => void openFile(step.path!)}>Open file</button> : null}
                {stepCheckpoint === "ready" && sessionId && step.item.turnId ? <button type="button" className="ghost-btn small" aria-label="Rewind files to this tool call" title="Restore files to the state captured at this tool call, undoing later file changes in the turn" onClick={() => void rewindToStep(sessionId, step.item.turnId!, step.item.itemId)}><Undo2 size={12} aria-hidden="true" />Rewind files to here</button> : null}
                {durationLabel ? <span className="step-detail-time">{durationLabel}</span> : null}
              </div>
              {step.output ? <details className="step-extra"><summary><ChevronRight size={12} className="details-caret" aria-hidden="true" />Tool output</summary><pre className="step-body">{step.output}</pre></details> : null}
            </div> : body ? (
              step.kind === "reasoning" ? (
                <div className="thought">
                  <div className="thought-bar">
                    <span className="thought-head"><Lightbulb size={12} aria-hidden="true" />Reasoning{durationLabel ? ` · ${durationLabel}` : ""}</span>
                    <CopyChip text={body} ariaLabel="Copy reasoning" />
                  </div>
                  <div className="thought-body"><Markdown>{body}</Markdown></div>
                </div>
              ) : step.kind === "command" ? (
                <div className={`terminal${failed ? " failed" : ""}`}>
                  {step.command ? (
                    <div className="terminal-cmd">
                      <span className="prompt" aria-hidden="true">$</span>
                      <span className="terminal-cmd-text">{step.command}</span>
                      <CopyChip text={step.command} ariaLabel="Copy command" />
                    </div>
                  ) : null}
                  <pre>{step.output || step.error || "No output"}</pre>
                  {(step.item.exitCode != null || durationLabel || step.output) ? (
                    <div className={`terminal-exit ${step.item.exitCode == null ? "" : step.item.exitCode === 0 ? "ok" : "bad"}`}>
                      {step.item.exitCode != null ? <span>Exit {step.item.exitCode}</span> : null}
                      {durationLabel ? <span className="terminal-duration">{durationLabel}</span> : null}
                      {step.output ? <span className="terminal-exit-end"><CopyChip text={step.output} ariaLabel="Copy command output" label="Copy output" /></span> : null}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className={`step-well${failed ? " failed" : ""}`}>
                  <div className="step-well-head">
                    <span className="step-well-label">{failed ? "Error output" : "Output"}</span>
                    {durationLabel ? <span className="step-detail-time">{durationLabel}</span> : null}
                    <CopyChip text={body} ariaLabel={failed ? "Copy error output" : "Copy step output"} />
                  </div>
                  <pre className={`step-body ${failed ? "failed" : ""}`}>{body}</pre>
                </div>
              )
            ) : null}
            {failed && step.error && step.output && step.error !== step.output ? (
              <div className="step-well failed">
                <div className="step-well-head">
                  <span className="step-well-label">Failure detail</span>
                  <CopyChip text={step.error} ariaLabel="Copy failure detail" />
                </div>
                <pre className="step-body failed">{step.error}</pre>
              </div>
            ) : null}
            {!preview && hasFooterActions ? (
              <div className="step-actions">
                {step.kind === "read" && step.path ? <button type="button" className="ghost-btn small" onClick={() => void openFile(step.path!)}>Open file</button> : null}
                {step.item.presentation?.artifactPath ? <button type="button" className="ghost-btn small" onClick={() => void openFile(step.item.presentation!.artifactPath!)}>Open saved output</button> : null}
                {stepCheckpoint === "ready" && sessionId && step.item.turnId ? <button type="button" className="ghost-btn small" aria-label="Rewind files to this tool call" title="Restore files to the state captured at this tool call, undoing later file changes in the turn" onClick={() => void rewindToStep(sessionId, step.item.turnId!, step.item.itemId)}><Undo2 size={12} aria-hidden="true" />Rewind files to here</button> : null}
                <FullOutputLink step={step} />
              </div>
            ) : preview ? <FullOutputLink step={step} /> : null}
          </div>
        )}</Collapse>
      </div>
    </li>
  );
}

const StepRow = memo(StepRowView);

function ActivityGroupView({ steps, live }: { steps: AgentStep[]; live: boolean }) {
  const failed = steps.some((step) => step.status === "failed");
  // Closed until the reader opens it, including while it is running and when a step failed.
  // A restored group mounts closed and still; only a click animates it.
  const [open, setOpen] = useState(false);
  const [toggled, setToggled] = useState(false);
  const summary = useMemo(() => activitySummary(steps), [steps]);
  const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  if (steps.length < 2) {
    return <div className="activity-body single"><ol className="steps">{steps.map((step) => <StepRow key={step.id} step={step} />)}</ol></div>;
  }
  // The counts stay in the tooltip: the collapsed row itself says what ran, not its composition.
  const facts = [
    plural(steps.length, "step"),
    summary.thoughts ? plural(summary.thoughts, "thought") : "",
    summary.edits ? plural(summary.edits, "edit") : "",
    summary.files ? plural(summary.files, "file") : "",
    summary.commands ? plural(summary.commands, "command") : "",
    failed ? plural(summary.failures || 1, "failure") : "",
    summary.durationMs ? seconds(summary.durationMs) : "",
  ].filter(Boolean).join(" · ");
  const onlyThoughts = steps.every((step) => step.kind === "reasoning");
  return (
    <div className={`activity-group ${open ? "open" : ""}${live ? " live" : ""}${failed ? " failed" : ""}`}>
      <button type="button" className={`group-head${live ? " live" : ""}${failed ? " failed" : ""}`} aria-expanded={open} title={facts} onClick={() => { setToggled(true); setOpen(!open); }}>
        {live ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : onlyThoughts ? <Lightbulb size={14} aria-hidden="true" /> : <Activity size={14} aria-hidden="true" />}
        <span className="group-title">{activityTitle(steps, live)}</span>
        {failed ? <span className="group-fail">{plural(summary.failures || 1, "failure")}</span> : null}
        {summary.durationMs ? <span className="group-meta">{seconds(summary.durationMs)}</span> : null}
        <ChevronRight size={13} className={`caret ${open ? "open" : ""}`} aria-hidden="true" />
      </button>
      <Collapse open={open} animate={toggled}>{() => (
        <div className="activity-body">
          <ol className="steps">{steps.map((step) => <StepRow key={step.id} step={step} />)}</ol>
        </div>
      )}</Collapse>
    </div>
  );
}

const ActivityGroup = memo(ActivityGroupView, (previous, next) => previous.live === next.live && previous.steps.length === next.steps.length && previous.steps.every((step, index) => step === next.steps[index]));

/**
 * A note the agent wrote between steps: narration, not the answer. One quiet
 * line until the reader opens it, including the newest note of a live turn.
 * A note the reader opened stays open.
 */
function AgentNoteView({ step }: { step: AgentStep }) {
  const text = step.detail ?? "";
  // A note of only markup (a rule, an empty fence) still shows its first line rather than a blank row.
  const summary = text.replace(/[#*_`>]/g, "").split("\n").map((line) => line.trim()).find(Boolean) ?? text.trim().split("\n")[0] ?? "";
  const [open, setOpen] = useState(false);
  // Only a note the reader opens animates; one restored folded must not shift the scroll.
  const [toggled, setToggled] = useState(false);
  return (
    <div className={`trace-note${open ? " open" : ""}`} data-item={step.id}>
      <div className="trace-note-main">
        <button
          type="button"
          className="trace-note-head"
          aria-expanded={open}
          title={summary}
          onClick={() => { setToggled(true); setOpen(!open); }}
        >
          <AlignLeft size={14} aria-hidden="true" />
          <span className="trace-note-summary">{open ? "Agent update" : summary}</span>
          <ChevronRight size={13} className={`caret ${open ? "open" : ""}`} aria-hidden="true" />
        </button>
        <Collapse open={open} animate={toggled}>{() => (
          <div className="trace-note-body"><Markdown>{text}</Markdown></div>
        )}</Collapse>
      </div>
    </div>
  );
}

const AgentNote = memo(AgentNoteView);

/** A seam in the transcript: older turns are no longer carried in full, so the work that follows starts fresh. */
function ContextDivider({ step }: { step: AgentStep }) {
  const failed = step.status === "failed";
  const running = step.status === "running";
  const label = failed ? "Context compaction failed" : running ? "Compacting context" : "Context compacted";
  return (
    <div className={`context-divider${failed ? " failed" : ""}${running ? " running" : ""}`} role="separator" aria-label={label} data-item={step.id} title={step.detail || undefined}>
      <span className="context-line" aria-hidden="true" />
      <span className="context-chip">
        {running ? <LoaderCircle size={12} className="spin" aria-hidden="true" /> : <FoldVertical size={12} aria-hidden="true" />}
        {label}
      </span>
      <span className="context-line" aria-hidden="true" />
    </div>
  );
}

type TraceEntry = { node: ReactElement; loose?: boolean };

/**
 * A settled turn summarizes multi-row activity. Plans, agents and errors
 * keep their recorded positions and stay visible when activity folds.
 */
function Trace({ entries, steps, holds, foldable, run, isLast }: { entries: TraceEntry[]; steps: AgentStep[]; holds: string[]; foldable: boolean; run: AgentRun; isLast: boolean }) {
  const foldsByDefault = foldable && run.status !== "failed";
  const [open, setOpen] = useState(!foldsByDefault);
  const [toggled, setToggled] = useState(false);
  const wasFoldedByDefault = useRef(foldsByDefault);
  useEffect(() => {
    // A turn settling in view folds its work away; one restored by the virtual list mounts folded and still.
    if (foldsByDefault && !wasFoldedByDefault.current) { setToggled(true); setOpen(false); }
    wasFoldedByDefault.current = foldsByDefault;
  }, [foldsByDefault]);
  const turnMs = useAppStore((state) => completedTurnStats(currentThread(state), run, isLast)?.durationMs);
  const summary = useMemo(() => activitySummary(steps), [steps]);
  if (!entries.length) return null;
  const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  const duration = turnMs ? formatDuration(turnMs) : summary.durationMs ? `~${formatDuration(summary.durationMs)}` : "";
  const facts = [summary.steps ? plural(summary.steps, "step") : "", holds.length ? plural(holds.length, "update") : ""].filter(Boolean).join(" · ");
  // Fold each stretch of work around the always-visible cards, preserving
  // their transcript positions when the reader opens the trace.
  const sections: ReactNode[] = [];
  for (let start = 0; start < entries.length;) {
    const first = entries[start];
    if (foldable && first.loose) {
      sections.push(first.node);
      start++;
      continue;
    }
    let end = start + 1;
    while (end < entries.length && !(foldable && entries[end].loose)) end++;
    const rows = entries.slice(start, end);
    sections.push(<Collapse key={first.node.key} open={!foldable || open} animate={toggled}>{() => <div className={`trace${foldable ? " folded-body" : ""}`}>{rows.map((entry) => entry.node)}</div>}</Collapse>);
    start = end;
  }
  return <>
    {foldable ? (
      <button type="button" className={`trace-head${open ? " open" : ""}${summary.failures ? " failed" : ""}`} aria-expanded={open} data-holds={holds.join(" ")} onClick={() => { setToggled(true); setOpen(!open); }}>
        <Activity size={14} className="card-glyph" aria-hidden="true" />
        <span className="trace-title">Activity</span>
        <span className="trace-meta">
          {duration ? <span>Worked for {duration}</span> : null}
          {facts ? <span>{facts}</span> : null}
          {summary.failures ? <span className="group-fail">{plural(summary.failures, "failure")}</span> : null}
        </span>
        <ChevronRight size={13} className={`caret ${open ? "open" : ""}`} aria-hidden="true" />
      </button>
    ) : null}
    {sections}
  </>;
}

/** The message a run settles on: its last, with no work after it. While a run is live, a message the agent then works past becomes a note. */
function settledAnswerId(steps: AgentStep[]) {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step.kind === "error" || step.item.kind === "taskChecklist" || hiddenStep(step)) continue;
    return step.kind === "message" && step.detail ? step.id : undefined;
  }
  return undefined;
}

function completedTurnStats(thread: Thread | undefined, run: AgentRun, isLast: boolean) {
  const stats = thread?.turnStats;
  return isLast && thread && thread.status !== "running" && stats && stats.turnId === run.turnId
    && stats.turnId === thread.lastTurnId && !backgroundAgents(thread.items).length ? stats : undefined;
}

/**
 * Observe one stable boolean so historical runs don't subscribe to every
 * receipt action. The latest run also carries its matching usage summary.
 */
function Completion({ run, isLast }: { run: AgentRun; isLast: boolean }) {
  const hasDetails = useAppStore((state) => {
    const thread = currentThread(state);
    const snapshot = run.turnId ? thread?.snapshots?.[run.turnId] : undefined;
    const stats = completedTurnStats(thread, run, isLast);
    return Boolean(snapshot?.files.length || stats);
  });
  // A turn that ended on a question is paused, not finished: the question card
  // speaks for it, so it does not also read as Ended early with a Continue.
  const asking = useAppStore((state) => Boolean(run.turnId && currentThread(state)?.userInputs?.some((request) => request.turnId === run.turnId)));
  if (run.status === "running" || run.status === "waiting" || asking) return null;
  const hasAnswer = Boolean(settledAnswerId(run.steps));
  if (run.status === "completed" ? !hasDetails && !runSummary(run).changed.length && !hasAnswer : !isLast) return null;
  return <Receipt run={run} isLast={isLast} />;
}

/** Provider totals when they were reported; the reply estimate otherwise. Input includes cache, matching what the provider billed. */
function tokenFact(stats: { inputTokens?: number; cachedTokens?: number; outputTokens?: number; estimated?: boolean }) {
  const input = (stats.inputTokens ?? 0) + (stats.cachedTokens ?? 0);
  const output = stats.outputTokens ?? 0;
  const mark = stats.estimated ? "~" : "";
  if (input > 0) {
    const text = output > 0 ? `${mark}${formatTokens(input)} in · ${mark}${formatTokens(output)} out` : `${mark}${formatTokens(input)} in`;
    return <span title={stats.estimated ? "Estimated tokens for this turn" : "Input and output tokens reported for this turn"}>{text}</span>;
  }
  if (!output) return null;
  return <span title={stats.estimated ? "Estimated output tokens for this turn" : "Output tokens for this turn"}>{mark}{formatTokens(output)} tokens</span>;
}

function ReceiptView({ run, isLast }: { run: AgentRun; isLast: boolean }) {
  const continueThread = useAppStore((state) => state.continueThread);
  const stopRecovery = useAppStore((state) => state.stopRecovery);
  const retryLast = useAppStore((state) => state.retryLast);
  const sessionId = useAppStore((state) => state.selectedSessionId);
  const workspacePath = useAppStore((state) => currentThread(state)?.workspacePath);
  const threadError = useAppStore((state) => currentThread(state)?.error);
  const recoveryDismissed = useAppStore((state) => currentThread(state)?.recoveryDismissed);
  const recoveryNotice = useAppStore((state) => currentThread(state)?.notice?.message);
  const agentId: AgentId = "harness";
  const busy = useAppStore(selectThreadBusy);
  const openFileDiff = useAppStore((state) => state.openFileDiff);
  const setInspectorTab = useAppStore((state) => state.setInspectorTab);
  const setDockOpen = useAppStore((state) => state.setDockOpen);
  const [filesOpen, setFilesOpen] = useState(false);
  const snapshot = useAppStore((state) => run.turnId ? currentThread(state)?.snapshots?.[run.turnId] : undefined);
  const snapshotPending = useAppStore((state) => currentThread(state)?.snapshotPending);
  const snapshotError = useAppStore((state) => currentThread(state)?.snapshotError?.turnId === run.turnId ? currentThread(state)?.snapshotError?.message : undefined);
  const restoreSnapshot = useAppStore((state) => state.restoreSnapshot);
  const agentName = AGENT_LABELS[agentId];
  const stats = useAppStore((state) => completedTurnStats(currentThread(state), run, isLast));
  const costModel = useAppStore((state) => {
    const thread = currentThread(state);
    return modelFor(state.models, thread?.config ?? {});
  });
  const route = useAppStore((state) => (run.turnId ? currentThread(state)?.routes?.[run.turnId] : undefined));
  const routeExecution = route ? orchestratorRouteExecution(route) : undefined;
  const routeCatalogModel = useAppStore((state) => (routeExecution
    ? state.models.find((model) => model.modelId === routeExecution.modelId && (!model.providerId || model.providerId === routeExecution.providerId))
      ?? state.models.find((model) => model.modelId === routeExecution.modelId)
    : undefined));
  const turnCalls = useAppStore((state) => currentThread(state)?.turnCalls);
  // A routed turn's cost spans the models it used, so the single-model estimate would be wrong.
  const turnCost = !route && stats && costModel ? estimateCallCost({ inputTokens: (stats.inputTokens ?? 0) + (stats.cachedTokens ?? 0), cachedTokens: stats.cachedTokens ?? 0, outputTokens: stats.outputTokens ?? 0 }, costModel.cost) : undefined;
  // Hosts that report no per-turn usage still reported each step's time; their
  // sum, marked ~, fills the receipt's otherwise-empty metrics row.
  const derivedMs = run.steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0);
  const routeCallFact = route ? orchestratorRouteCallFact(turnCalls, route.routeId) : undefined;
  // A floor raised the user's per-message choice; a fallback is routing's own recovery.
  const routeFloor = route ? orchestratorRouteFloor(route) : undefined;
  const routeFallback = route ? orchestratorRouteFallback(route) : undefined;
  const routeFacts = route ? orchestratorRouteFacts(route) : [];
  const receiptModel = routeExecution ?? costModel;
  // A route's model is the one the bridge actually ran; its provider prefix would only repeat the provider name.
  const receiptModelLabel = routeExecution
    ? humanizeModelLabel(routeExecution.modelId.slice(routeExecution.modelId.indexOf("/") + 1), routeCatalogModel?.displayLabel)
    : costModel ? humanizeModelLabel(costModel.modelId, costModel.displayLabel) : undefined;
  const receiptModelTitle = routeExecution
    ? `${receiptModelLabel} as ${routeExecution.role}${routeExecution.providerId ? ` via ${humanizeProvider(routeExecution.providerId)}` : ""}`
    : costModel?.providerId ? `${receiptModelLabel} via ${humanizeProvider(costModel.providerId)}` : undefined;
  // One quiet line of facts, most useful first: time, speed, tokens, cost, the route, then the model that did the work.
  const metrics = stats || route ? <span className="turn-stats" aria-label="Turn usage">
    {stats ? <span className="turn-duration" title="Time spent on this turn">{formatDuration(stats.durationMs)}</span> : derivedMs > 0 ? <span className="turn-duration" title="Sum of the step times the agent reported">~{formatDuration(derivedMs)}</span> : null}
    {stats?.tokensPerSecond != null ? <span title={TOKEN_SPEED_ESTIMATE}>{formatTokenSpeed(stats.tokensPerSecond)}</span> : null}
    {stats ? tokenFact(stats) : null}
    {turnCost != null && costModel ? <span title={turnCost.partial ? "Partial estimated cost; unpriced tokens are excluded" : "Estimated cost for this turn"}>≈{formatCost(turnCost.amount, turnCost.currency)}{turnCost.partial ? " partial" : ""}</span> : null}
    {route ? <span className="turn-route" title={orchestratorRouteTitle(route)}>{orchestratorRouteLabel(route)}{routeFloor ? " · floor" : routeFallback ? " · fallback" : ""}</span> : null}
    {routeCallFact ? <span className="turn-route-calls" title="Model calls this turn made">{routeCallFact}</span> : null}
    {receiptModel && receiptModelLabel ? <span className="turn-model" title={receiptModelTitle}><ModelIcon modelId={receiptModel.modelId} providerId={receiptModel.providerId} size={12} fallback={<ProductAgentMark size={12} />} />{receiptModelLabel}</span> : null}
  </span> : derivedMs > 0 ? <span className="turn-stats" aria-label="Turn duration">
    <span className="turn-duration" title="Sum of the step times the agent reported">~{formatDuration(derivedMs)}</span>
  </span> : null;
  const openDiff = (raw: string) => openFileDiff(relativeToWorkspace(raw, workspacePath) ?? raw);
  if (run.status !== "completed" && !showTerminalReceipt(run.status, isLast, busy)) return null;
  const summary = runSummary(run);
  const changed = snapshot?.state === "ready" || snapshot?.state === "undone" ? snapshot.files : summary.changed;
  const fileCount = changed.length;
  const undone = snapshot?.state === "undone";
  const snapshotActions = <>
    {snapshot && fileCount > 0 && ["ready", "undone"].includes(snapshot.state) && sessionId && run.turnId ? <button type="button" className="ghost-btn small" disabled={busy || !!snapshotPending} title={undone ? "Restore this turn’s saved changes" : "Restore the file state from before this turn"} onClick={() => void restoreSnapshot(sessionId, run.turnId!)}><Undo2 size={12} aria-hidden="true" />{snapshotPending === run.turnId ? "Restoring…" : undone ? "Reapply" : "Undo"}</button> : null}
  </>;
  // Undo appears only when it can run. Why it cannot (no saved state, a large
  // file, a busy shell) is not something to act on, so the strip says nothing;
  // only an Undo or Reapply the user started and that failed gets a line.
  const snapshotNote = snapshotError ? <span className="receipt-note danger" role="alert"><Info size={12} aria-hidden="true" /><span>{snapshotError}</span></span> : null;
  const reviewAction = <button type="button" className="ghost-btn small" title="Open this turn’s changes in the Changes panel" onClick={() => { setInspectorTab("changes"); setDockOpen(true); }}>Review</button>;
  if (run.status === "completed") {
    const hasAnswer = Boolean(settledAnswerId(run.steps));
    // A turn that ended with plan steps still open did not finish its task, so
    // it never reads as Done; the last one offers Continue to pick it up.
    const left = undone ? 0 : openPlanSteps(run);
    if (!fileCount && !stats && !hasAnswer && !left) return null;
    const label = undone ? "Undone" : left ? "Ended early" : "Done";
    const statusTitle = undone ? "Files restored to their state before this turn. Thread history is kept."
      : left ? `The agent ended this turn with ${left} plan step${left === 1 ? "" : "s"} still open.` : undefined;
    return (
      <section className="receipt completed" aria-label={left ? label : "Done"}>
        <div className="receipt-head">
          {/* An undone turn says so in place of Done; its files are back to their state before it. */}
          <span className={`receipt-status${undone ? " undone" : left ? " unfinished" : ""}`} title={statusTitle}>
            <span className="receipt-icon">{undone ? <Undo2 size={11} aria-hidden="true" /> : left ? <CircleDashed size={11} strokeWidth={2.4} aria-hidden="true" /> : <Check size={11} strokeWidth={2.6} aria-hidden="true" />}</span>
            <strong>{label}</strong>
            {left ? <span className="receipt-left">{left} step{left === 1 ? "" : "s"} left</span> : null}
          </span>
          {metrics}
          <span className="receipt-actions">
            {left && isLast && !busy ? <button type="button" className="ghost-btn small" title="Ask the agent to finish the open plan steps" onClick={() => void continueThread()}><Play size={12} aria-hidden="true" />Continue</button> : null}
            {snapshotActions}
            {reviewAction}
          </span>
        </div>
        {routeFacts.length ? (
          <div className="receipt-route-facts" aria-label="Route details">
            {routeFacts.map((fact) => <span key={fact}>{fact}</span>)}
          </div>
        ) : null}
        {fileCount ? (() => {
          const files = filesOpen ? changed : changed.slice(0, 3);
          const more = changed.length - files.length;
          return (
            <section className="changes-card" aria-label="Changed files">
              <div className="changes-head">
                <FilePen size={13} aria-hidden="true" />
                <span className="changes-title">Changed {fileCount} file{fileCount === 1 ? "" : "s"}</span>
              </div>
              <ul className="change-rows">
                {files.map((path) => {
                  const parts = path.split(/[\\/]/).filter(Boolean);
                  const name = parts.pop() ?? path;
                  return (
                    <li key={path}>
                      <button type="button" className="change-row" title={`${path} — open diff`} onClick={() => openDiff(path)}>
                        <FilePen size={12} aria-hidden="true" />
                        <span className="change-name">{name}</span>
                        {parts.length ? <span className="change-dir">{parts.join("/")}</span> : null}
                        <ChevronRight size={12} className="change-arrow" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {changed.length > 3 ? (
                <button type="button" className="changes-more" aria-expanded={filesOpen} onClick={() => setFilesOpen(!filesOpen)}>
                  {filesOpen ? "Show fewer files" : `Show ${more} more file${more === 1 ? "" : "s"}`}
                </button>
              ) : null}
            </section>
          );
        })() : null}
        {snapshotNote}
      </section>
    );
  }
  const label = run.status === "cancelled" ? "Stopped" : run.status === "failed" ? "Run failed" : "Interrupted";
  const recordedError = run.steps.some((step) => step.kind === "error" && step.detail && (!threadError || step.detail === threadError));
  const detail = run.status === "interrupted" && recoveryNotice ? recoveryNotice
    : run.status === "interrupted" ? `${agentName} disconnected mid-run. Completed steps are kept.`
    : run.status === "cancelled" ? "You stopped this run. Completed steps are kept."
    : recordedError ? "Review the error above, then retry or continue."
    : threadError || "Review the last step, then retry or continue.";
  return (
    <section className={`receipt ${run.status}`} aria-label={label}>
      <div className="receipt-recovery">
        <span className="receipt-icon">{run.status === "failed" ? <CircleAlert size={14} aria-hidden="true" /> : <CircleSlash size={13} aria-hidden="true" />}</span>
        <div className="receipt-text">
          <div className="receipt-title-row">
            <strong>{label}</strong>
            {metrics}
          </div>
          <p>{detail}</p>
        </div>
      </div>
      <div className="receipt-footer">
        <span className="receipt-footer-start">
          {run.status === "interrupted" && !recoveryDismissed ? <button type="button" className="ghost-btn small" onClick={stopRecovery}>Leave stopped</button> : null}
          {snapshotActions}
        </span>
        <span className="receipt-actions">
          <button type="button" className={`${recoveryDismissed ? "primary" : "secondary"} small`} onClick={() => void retryLast()}><RotateCcw size={12} aria-hidden="true" />Retry</button>
          {recoveryDismissed ? null : (
            <button type="button" className="primary small" onClick={() => void continueThread()}><Play size={12} aria-hidden="true" />Continue</button>
          )}
        </span>
      </div>
      {snapshotNote}
    </section>
  );
}

const Receipt = memo(ReceiptView);

/**
 * One live status at a time: an in-progress thought only joins the list once
 * it's done. Host reminder child sessions with nothing but the generic
 * placeholder are bookkeeping, not work.
 */
function hiddenStep(step: AgentStep) {
  if (step.kind === "reasoning" && step.status === "running") return true;
  // Models often emit a text block of only whitespace between tool calls; it has
  // nothing to read, so it must not become an empty note row or the answer.
  if (step.kind === "message") return !step.detail?.trim();
  return step.kind === "reminder" && !step.item.text?.trim();
}

function AgentStateMark({ state }: { state: AgentStepStatus }) {
  if (state === "running") return <LoaderCircle size={13} className="spin" aria-label="Running" />;
  if (state === "completed") return <Check size={13} strokeWidth={2.6} aria-label="Done" />;
  if (state === "failed") return <CircleAlert size={13} aria-label="Failed" />;
  if (state === "cancelled") return <CircleSlash size={13} aria-label="Stopped" />;
  if (state === "skipped") return <CircleSlash size={13} aria-label="Skipped" />;
  return <CircleDot size={13} aria-label="Waiting" />;
}

const SUBAGENT_STATUS: Record<AgentStepStatus, string> = {
  running: "Running",
  pending: "Waiting",
  completed: "Done",
  failed: "Failed",
  cancelled: "Stopped",
  skipped: "Skipped",
};

function SubagentsCard({ steps }: { steps: AgentStep[] }) {
  const sessionId = useAppStore((s) => s.selectedSessionId);
  const openChild = useAppStore((s) => s.openChild);
  const counts = new Map<string, number>();
  const identities = steps.map((step) => itemIdentity(step.item));
  const names = distinctNames(identities);
  const rows = steps.map((step, index) => {
    const state = step.item.status === "pending" ? "pending" : step.status;
    const label = SUBAGENT_STATUS[state];
    counts.set(label, (counts.get(label) ?? 0) + 1);
    return { step, state, label, identity: identities[index], name: names[index] };
  });
  const summary = Object.values(SUBAGENT_STATUS)
    .filter((label) => counts.has(label))
    .map((label) => `${counts.get(label)} ${label.toLowerCase()}`)
    .join(" · ");
  // One agent is named in the head; a team is counted and shown as faces.
  const title = steps.length === 1 ? names[0] : `${steps.length} agents`;
  return (
    <details className="card agents subagents" aria-label="Delegated agents" open>
      <summary className="card-head">
        <AgentStack identities={identities} />
        <span className="card-title">{title}</span>
        <span className="subagents-summary">{summary}</span>
        <ChevronRight size={13} className="caret" aria-hidden="true" />
      </summary>
      <ol className="agent-rows" role="list">
        {rows.map(({ step, state, label, identity, name }) => (
          <li key={step.id} className={`agent-row-item ${state}`}>
            <AgentAvatar identity={identity} status={state} />
            <span className="agent-ident">
              <span className="agent-name">{name}</span>
              <span className="agent-task" title={step.title}>{identity.task || step.title}</span>
            </span>
            <span className="agent-row-status">{state === "running" ? <LoaderCircle size={11} className="spin" aria-hidden="true" /> : null}{label}{step.item.durationMs ? ` · ${seconds(step.item.durationMs)}` : ""}</span>
            {sessionId && step.item.childSessionId ? (
              <button type="button" className="ghost-btn small" aria-label={`Transcript for ${name}: ${step.title}`} onClick={() => void openChild(sessionId, step.id)}>
                <FileText size={12} aria-hidden="true" />Transcript
              </button>
            ) : null}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** A workflow keeps its own progress and outcome together. */
function WorkflowCardView({ step }: { step: AgentStep }) {
  const counts = agentCounts(step.item);
  const state: AgentState = step.status === "running" ? "running" : step.status === "failed" ? "failed" : step.status === "cancelled" ? "cancelled" : "completed";
  const [open, setOpen] = useState(true);
  // Only a click animates the card body; a remount in the virtual list does not.
  const [toggled, setToggled] = useState(false);
  const outcome = useMemo(() => state !== "running" ? parseWorkflowMessage(step.item.message) : null, [state, step.item.message]);
  const rows = (step.item.children ?? []).map((child, index) => {
    const activity = outcome?.activity.get(child.childId);
    // A workflow names its agents ("Conversation UX"); the name also picks the role's face.
    const identity = agentIdentity(child.label || child.phase || "", { hint: child.label });
    return {
      id: `${child.childId}:${child.attempt}`,
      state: counts.states[index],
      identity,
      title: child.label || identity.name,
      detail: [child.phase, child.attempt > 1 ? `attempt ${child.attempt}` : "", activity?.toolCalls ? `${activity.toolCalls} tool calls` : ""].filter(Boolean).join(" · "),
      durationMs: child.durationMs ?? activity?.durationMs,
      tokens: child.usage?.outputTokens,
    };
  });
  const status = state === "running"
    ? counts.total ? `${counts.completed} of ${counts.total} done` : "Starting…"
    : state === "failed" ? `Failed${step.item.reason ? ` · ${step.item.reason}` : ""}${counts.total ? ` · ${counts.completed} of ${counts.total} finished` : ""}`
    : state === "cancelled" ? "Stopped"
    : `${counts.total} agents finished`;
  return (
    <section className={`card agents ${state}${open ? " open" : ""}`} aria-label="Workflow agents">
      <button type="button" className="card-head" aria-expanded={open} onClick={() => { setToggled(true); setOpen(!open); }}>
        {rows.length ? <AgentStack identities={rows.map((row) => row.identity)} /> : <Workflow size={14} className="card-glyph" aria-hidden="true" />}
        <span className="card-title">{[counts.total ? `${counts.total} agents` : "Workflow", step.title !== "Workflow" ? step.title : ""].filter(Boolean).join(" · ")}</span>
        <span className={`agents-status ${state}`}>{state === "running" ? <LoaderCircle size={11} className="spin" aria-hidden="true" /> : null}{status}</span>
        <ChevronRight size={13} className={`caret ${open ? "open" : ""}`} aria-hidden="true" />
      </button>
      <Collapse open={open} animate={toggled}>{() => (
        <ol className="agent-rows">
          {rows.map((row) => (
            <li key={row.id} className={`agent-row-item ${row.state}`}>
              <AgentAvatar identity={row.identity} status={row.state} />
              <span className="agent-ident">
                <span className="agent-name" title={row.title}>{row.title}</span>
                {row.detail ? <span className="agent-task">{row.detail}</span> : null}
              </span>
              <span className="agent-state"><AgentStateMark state={row.state} /></span>
              <span className="agent-meta">{[row.durationMs ? seconds(row.durationMs) : "", row.tokens ? `${row.tokens.toLocaleString("en-US")} tokens` : ""].filter(Boolean).join(" · ")}</span>
            </li>
          ))}
          {!rows.length ? <li className="agent-message">{state === "running" ? "Starting agents…" : "No agents ran."}</li> : null}
          {outcome?.text ? <li className="agent-message"><Markdown>{outcome.text}</Markdown></li> : null}
          {outcome?.evidence.length ? <li className="agent-message"><strong>Evidence</strong><ul>{outcome.evidence.map((entry, index) => <li key={index}>{entry}</li>)}</ul></li> : null}
          {outcome?.unresolved.length ? <li className="agent-message"><strong>Unresolved</strong><ul>{outcome.unresolved.map((entry, index) => <li key={index}>{entry}</li>)}</ul></li> : null}
          {outcome?.failure ? <li className="agent-message failed">{outcome.failure}</li> : null}
        </ol>
      )}</Collapse>
    </section>
  );
}

const WorkflowCard = memo(WorkflowCardView);

function SystemErrorCard({ detail, live }: { detail: string; live: boolean }) {
  return (
    <div className="system-note" role={live ? "alert" : undefined}>
      <span className="system-note-icon" aria-hidden="true"><CircleAlert size={14} /></span>
      <div className="system-note-body">
        <div className="system-note-head">
          <span className="system-note-label">Error</span>
          <CopyChip text={detail} ariaLabel="Copy error message" />
        </div>
        <span>{detail}</span>
      </div>
    </div>
  );
}

function RunViewView({ run, header, dateLabel, dockedChecklistId, isLast, hideActiveTrace = false, onHeightChange, tokenSpeed }: { run: AgentRun; header?: ReactNode; dateLabel?: string; dockedChecklistId?: string; isLast: boolean; hideActiveTrace?: boolean; onHeightChange?: (id: string, height: number) => void; tokenSpeed?: TokenSpeed }) {
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined" || !onHeightChange) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const h = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
        if (h > 0) onHeightChange(run.id, h);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [run.id, onHeightChange]);

  const live = run.status === "running" || run.status === "waiting";
  // When the live WorkingIndicator is mounted for this active turn, routine work
  // (tool groups, thoughts, and intermediate notes) is consolidated inside that
  // single indicator so two thinking/activity rows never stack on top of each other.
  const hideLiveTrace = Boolean(hideActiveTrace && live && isLast);
  // The user's message (and the goal or plan under it), then the agent's work,
  // its answer, and anything that came after the answer.
  const blocks: ReactNode[] = [];
  const entries: TraceEntry[] = [];
  const after: ReactNode[] = [];
  const traceSteps: AgentStep[] = [];
  const holds: string[] = [];
  let answer: ReactNode = null;
  let buffer: AgentStep[] = [];
  let placed = false;
  const subagents = run.steps.filter((step) => step.kind === "subagent");
  const answerId = settledAnswerId(run.steps);
  const push = (node: ReactElement, loose = false) => { if (answer) after.push(node); else entries.push({ node, loose }); };
  const flush = () => {
    if (!buffer.length) return;
    if (!hideLiveTrace) {
      push(<ActivityGroup key={`g-${buffer[0].id}`} steps={buffer} live={live && buffer.some((step) => step.status === "running")} />);
      traceSteps.push(...buffer);
    }
    buffer = [];
  };
  for (const step of run.steps) {
    if (step.item.kind === "taskChecklist") {
      if (step.id !== dockedChecklistId && step.item.plan?.length) {
        flush();
        push(<div key={step.id} className="run-inline"><PlanView items={step.item.plan} live={live && step.item.status === "inProgress"} outcome={step.item.status} /></div>, true);
      }
      continue;
    }
    if (hiddenStep(step)) continue;
    if (step.kind === "compaction") {
      flush();
      push(<ContextDivider key={step.id} step={step} />, hideLiveTrace);
      continue;
    }
    if (ACTIVITY_KINDS.has(step.kind)) { buffer.push(step); continue; }
    flush();
    if (step.kind === "user") {
      blocks.push(<UserMessage key={step.id} step={step} />);
      if (header && !placed) { blocks.push(<div key="run-header" className="run-header">{header}</div>); placed = true; }
    }
    else if (step.kind === "subagent") {
      if (step === subagents[0]) push(<SubagentsCard key={step.id} steps={subagents} />, true);
    }
    else if (step.kind === "workflow") push(<WorkflowCard key={step.id} step={step} />, true);
    else if (step.kind === "error") push(<SystemErrorCard key={step.id} detail={step.detail || "Something went wrong."} live={live} />, true);
    else if (step.detail && step.id === answerId) answer = <AgentMessage key={step.id} step={step} final={!live} partial={!live && run.status !== "completed"} canRetry={isLast && run.status === "completed"} tokenSpeed={live && isLast ? tokenSpeed : undefined} />;
    else if (step.detail && !hideLiveTrace) { push(<AgentNote key={step.id} step={step} />); holds.push(step.id); }
  }
  // While the run is live, the work since the last message belongs to the live status line
  // (it opens to show it), so it isn't repeated above that line.
  if (live && isLast) buffer = [];
  flush();
  if (header && !placed) blocks.unshift(<div key="run-header" className="run-header">{header}</div>);
  // Tool calls, thoughts and notes fold into one Activity row while the turn runs, too;
  // the checklist, agents, errors and the live status line carry the progress.
  // One line is already its own summary; a fold over it would only add a click.
  const foldable = !hideLiveTrace && entries.filter((entry) => !entry.loose).length > 1;
  return (
    <section ref={rootRef} className={`run ${run.status}`} data-run={run.id}>
      {dateLabel ? (
        <div className="run-date" role="separator" aria-label={dateLabel}>
          <span className="context-line" aria-hidden="true" />
          <span className="run-date-label">{dateLabel}</span>
          <span className="context-line" aria-hidden="true" />
        </div>
      ) : null}
      {blocks}
      {entries.length || answer || after.length ? (
        <div className="agent-turn">
          <Trace entries={entries} steps={traceSteps} holds={holds} foldable={foldable} run={run} isLast={isLast} />
          {answer}
          {after}
        </div>
      ) : null}
      <Completion run={run} isLast={isLast} />
    </section>
  );
}

const RunView = memo(RunViewView);

/** The single live status line opens to show all activity for the running turn. */
export function WorkingIndicator({ label, paused, peak, meta, live, prior, closing = false }: { label: string; paused?: boolean; peak?: boolean; meta?: string; live?: AgentStep[]; prior?: AgentStep[]; agentId?: AgentId; agentName?: string; closing?: boolean }) {
  const [open, setOpen] = useState(false);
  const thought = live?.find((step) => step.kind === "reasoning" && step.status === "running");
  // A compaction is a seam in the trace above, never a step in the live list.
  const actions = live?.filter((step) => step !== thought && step.kind !== "compaction") ?? [];
  const priorWorkView = useMemo(() => {
    if (!prior?.length) return { nodes: [] as ReactElement[], holds: [] as string[], failures: 0 };
    const nodes: ReactElement[] = [];
    const holds: string[] = [];
    let buffer: AgentStep[] = [];
    const activitySteps: AgentStep[] = [];
    const flush = () => {
      if (!buffer.length) return;
      nodes.push(<ActivityGroup key={`pg-${buffer[0].id}`} steps={buffer} live={false} />);
      activitySteps.push(...buffer);
      buffer = [];
    };
    for (const step of prior) {
      if (hiddenStep(step) || step.kind === "compaction") continue;
      if (ACTIVITY_KINDS.has(step.kind)) { buffer.push(step); continue; }
      flush();
      if (step.kind === "message" && step.detail) {
        nodes.push(<AgentNote key={step.id} step={step} />);
        holds.push(step.id);
      }
    }
    flush();
    return { nodes, holds, failures: activitySummary(activitySteps).failures };
  }, [prior]);
  const failures = priorWorkView.failures + actions.filter((step) => step.status === "failed").length;
  const expandable = Boolean(live || priorWorkView.nodes.length);
  // Leaving, the block folds its own height away (from what it measures now),
  // so the reply above it settles into place instead of the thread jumping.
  const wrap = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  // scrollHeight, not offsetHeight: the closing animation already clamps the
  // box's height, so offsetHeight would read the animation's start value back.
  useLayoutEffect(() => { if (closing && wrap.current) setHeight(wrap.current.scrollHeight); }, [closing]);
  return (
    <div ref={wrap} className={`working-wrap${paused ? " paused" : " active"}${peak ? " peak" : ""}${open && expandable ? " open" : ""}${closing ? " closing" : ""}`} style={closing && height != null ? { "--working-h": `${height}px` } as React.CSSProperties : undefined} inert={closing}>
      <span className="visually-hidden" role="status" aria-live="polite">{label}</span>
      <button type="button" className={`working${peak ? " peak" : ""}${paused ? " paused" : ""}`} aria-expanded={expandable ? open : undefined} data-holds={priorWorkView.holds.length ? priorWorkView.holds.join(" ") : undefined} disabled={!expandable} onClick={() => setOpen(!open)}>
        <span className="working-label" title={label}>{label}</span>
        {failures ? <span className="group-fail">{failures} {failures === 1 ? "failure" : "failures"}</span> : null}
        {meta ? <span className="working-meta" title={meta}>{meta}</span> : null}
        {expandable ? <ChevronRight size={12} className={`caret ${open ? "open" : ""}`} aria-hidden="true" /> : null}
      </button>
      <Collapse open={open && expandable}>{() => (
        <div className="working-detail" aria-live="off">
          {priorWorkView.nodes.length ? <div className="working-prior">{priorWorkView.nodes}</div> : null}
          {actions.length ? <ol className="steps">{actions.map((step) => <StepRow key={step.id} step={step} />)}</ol> : null}
          {thought?.detail ? (
            <div className="thought live">
              <div className="thought-bar">
                <p className="thought-head"><Lightbulb size={12} aria-hidden="true" />Thinking</p>
                <CopyChip text={thought.detail} ariaLabel="Copy live thinking" />
              </div>
              <div className="thought-body"><Markdown>{thought.detail}</Markdown></div>
            </div>
          ) : null}
          {!priorWorkView.nodes.length && !thought?.detail && !actions.length ? <p className="working-empty">{thought ? "Reasoning privately. The model hasn't shared its thoughts yet." : "Waiting on the model."}</p> : null}
        </div>
      )}</Collapse>
    </div>
  );
}

export function AgentTimeline({ thread, scrollContainerRef, dockedChecklistId, hideActiveTrace = false }: { thread: Thread; scrollContainerRef?: React.RefObject<HTMLDivElement | null>; dockedChecklistId?: string; hideActiveTrace?: boolean }) {
  // Last render's runs, so a stream frame hands every settled run back as the same
  // object and only the run being written re-renders (see `stabilizeRuns`).
  const previousRuns = useRef<AgentRun[]>([]);
  // Only the run that owns the docked checklist hides its inline copy; the
  // others keep their memoized render.
  const dockedTurnId = useMemo(() => dockedChecklistId ? thread.items.find((item) => item.itemId === dockedChecklistId)?.turnId : undefined, [thread.items, dockedChecklistId]);
  const loadEarlierHistory = useAppStore((state) => state.loadEarlierHistory);
  // Prepend preserves the reader's place: remember the height, then add the
  // growth to scrollTop once the older page has rendered above the viewport.
  const historyScroll = useRef<{ height: number } | null>(null);
  const onLoadEarlier = () => {
    const scroller = scrollContainerRef?.current;
    if (scroller) historyScroll.current = { height: scroller.scrollHeight };
    void loadEarlierHistory(thread.sessionId);
  };
  useLayoutEffect(() => {
    const scroller = scrollContainerRef?.current;
    const pending = historyScroll.current;
    if (!scroller || !pending) return;
    const grown = scroller.scrollHeight - pending.height;
    if (grown > 0) scroller.scrollTop += grown;
    historyScroll.current = null;
  }, [thread.items.length, scrollContainerRef]);
  useEffect(() => {
    if (!thread.historyLoading) historyScroll.current = null;
  }, [thread.historyLoading]);
  const runs = useMemo(() => {
    const next = stabilizeRuns(previousRuns.current, groupAgentRuns(withoutSupersededChecklists(thread.items), { activeTurnId: thread.activeTurnId, lastTurnId: thread.lastTurnId, lastOutcome: thread.lastOutcome, waiting: Boolean(thread.pendingApproval || thread.userInputs?.length), threadRunning: thread.status === "running" }));
    previousRuns.current = next;
    return next;
  }, [thread.items, thread.activeTurnId, thread.lastTurnId, thread.lastOutcome, thread.pendingApproval, thread.userInputs, thread.status]);
  // Show a quiet date separator only when a thread spans multiple calendar days.
  const dateLabels = useMemo(() => {
    const labels = new Map<string, string>();
    const dates = runs.map((run) => runDateOf(run));
    const distinctDays = new Set(dates.filter((date): date is Date => date != null).map(dayStamp));
    if (distinctDays.size < 2) return labels;
    const today = new Date();
    let previousDay: string | null = null;
    runs.forEach((run, index) => {
      const date = dates[index];
      if (!date) return;
      const key = dayStamp(date);
      if (key !== previousDay) {
        labels.set(run.id, formatDayDivider(date, today));
        previousDay = key;
      }
    });
    return labels;
  }, [runs]);
  const heightsRef = useRef<Map<string, number>>(new Map());
  const [scrollState, setScrollState] = useState({ top: 0, height: 0 });

  const onHeightChange = useCallback((id: string, height: number) => {
    heightsRef.current.set(id, height);
  }, []);

  const getHeight = useCallback((run: AgentRun) => {
    return heightsRef.current.get(run.id) ?? estimateRunHeight(run);
  }, []);

  // The window on screen, as of the last render, and the newest runs — both read
  // from the scroll handler without making it re-render.
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const shownWindow = useRef<{ start: number; end: number; virtualized: boolean; height: number } | null>(null);

  useEffect(() => {
    const scroller = scrollContainerRef?.current;
    if (!scroller) return;
    let frame: number | null = null;
    const measure = () => {
      const top = scroller.scrollTop;
      const height = scroller.clientHeight;
      const next = computeVirtualWindow(runsRef.current, top, height, getHeight, 4, 10);
      const shown = shownWindow.current;
      // Scrolling within the slice that is already rendered changes nothing on
      // screen, so it must not re-render the timeline (this used to happen on
      // every scroll frame, re-running every visible run).
      if (shown && shown.start === next.startIndex && shown.end === next.endIndex && shown.virtualized === next.isVirtualized && shown.height === height) return;
      setScrollState({ top, height });
    };
    const updateScroll = () => {
      if (frame != null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    };
    updateScroll();
    scroller.addEventListener("scroll", updateScroll, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateScroll) : null;
    ro?.observe(scroller);
    return () => {
      if (frame != null) window.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", updateScroll);
      ro?.disconnect();
    };
  }, [scrollContainerRef, getHeight]);

  useEffect(() => {
    const activeIds = new Set(runs.map((r) => r.id));
    for (const key of heightsRef.current.keys()) {
      if (!activeIds.has(key)) heightsRef.current.delete(key);
    }
  }, [runs]);

  const goalPct = thread.goal?.percentComplete != null ? Math.max(0, Math.min(100, Math.round(thread.goal.percentComplete))) : null;
  const goal = thread.goal?.objective ? (
    <section className="card goal" aria-label="Goal">
      <div className="card-head static">
        <Target size={14} className="card-glyph" aria-hidden="true" />
        <span className="card-title">{thread.goal.objective}</span>
        {goalPct != null ? (
          <span className="plan-progress-wrap">
            <span className="plan-count">{goalPct}%</span>
            <span className="plan-progress" aria-hidden="true"><span style={{ width: `${goalPct}%` }} /></span>
          </span>
        ) : null}
      </div>
      {thread.goal.currentWork || thread.goal.nextWork ? (
        <dl className="goal-body">
          {thread.goal.currentWork ? <><dt>Now</dt><dd>{thread.goal.currentWork}</dd></> : null}
          {thread.goal.nextWork ? <><dt>Next</dt><dd>{thread.goal.nextWork}</dd></> : null}
        </dl>
      ) : null}
    </section>
  ) : null;
  const header = goal;

  const virtualWindow = useMemo(() => {
    if (!scrollContainerRef?.current) {
      return { startIndex: 0, endIndex: Math.max(0, runs.length - 1), totalHeight: 0, isVirtualized: false };
    }
    return computeVirtualWindow(runs, scrollState.top, scrollState.height, getHeight, 4, 10);
  }, [runs, scrollState, getHeight, scrollContainerRef]);
  // What this render shows, so the scroll handler can tell a move that matters from one that does not.
  useEffect(() => {
    shownWindow.current = { start: virtualWindow.startIndex, end: virtualWindow.endIndex, virtualized: virtualWindow.isVirtualized, height: scrollState.height };
  });

  const isVisible = (index: number) => {
    if (!virtualWindow.isVirtualized) return true;
    if (index === runs.length - 1) return true;
    return index >= virtualWindow.startIndex && index <= virtualWindow.endIndex;
  };

  const liveTokenSpeed = thread.status === "running" && !thread.pendingApproval && !thread.userInputs?.length && !thread.cancelRequested ? thread.tokenSpeed : undefined;
  return (
    <div className="timeline">
      {thread.historyCursor ? (
        <div className="timeline-history">
          <span className="context-line" aria-hidden="true" />
          <button type="button" className="ghost-btn small history-btn" onClick={onLoadEarlier} disabled={thread.historyLoading} aria-busy={thread.historyLoading || undefined}>
            {thread.historyLoading ? <LoaderCircle size={12} className="spin" aria-hidden="true" /> : null}
            {thread.historyLoading ? "Loading earlier messages…" : thread.historyFailed ? "Retry earlier messages" : "Load earlier messages"}
          </button>
          <span className="context-line" aria-hidden="true" />
        </div>
      ) : null}
      {runs.map((run, index) => {
        if (!isVisible(index)) {
          const h = heightsRef.current.get(run.id) ?? estimateRunHeight(run);
          return <div key={run.id} data-virtual-run={run.id} className="run-placeholder" style={{ height: h }} aria-hidden="true" />;
        }
        return (
          <RunView
            key={run.id}
            run={run}
            isLast={index === runs.length - 1}
            hideActiveTrace={hideActiveTrace}
            tokenSpeed={index === runs.length - 1 ? liveTokenSpeed : undefined}
            header={index === runs.length - 1 ? header : undefined}
            dateLabel={dateLabels.get(run.id)}
            dockedChecklistId={run.turnId === dockedTurnId ? dockedChecklistId : undefined}
            onHeightChange={onHeightChange}
          />
        );
      })}
      {!runs.length && header ? <div className="run-header">{header}</div> : null}
    </div>
  );
}

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronRight, Clock, Copy, ShieldAlert, TriangleAlert } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { currentThread, useAppStore } from "../lib/store";
import { copyText, describeApprovalScope, formatArgs, humanizeToolName, shortcutLabel, summarizeArgs } from "../lib/format";
import { approvalPreview } from "../lib/approvalPreview";
import { usePresence, useRetained } from "../lib/presence";
import { EditPreview } from "./EditPreview";
import { SelectMenu } from "./SelectMenu";

const EXPIRY_NOTICE_MS = 5 * 60 * 1000;
export function ApprovalCard() {
  // The pending approval and the flags that gate it — not the thread, which is
  // replaced on every streamed token and would re-render this card each time.
  const { approval, approvalPending, cancelRequested, more, approvalScope } = useAppStore(useShallow((s) => {
    const thread = currentThread(s);
    return { approval: thread?.pendingApproval, approvalPending: thread?.approvalPending, cancelRequested: thread?.cancelRequested, more: thread?.queuedApprovals?.length ?? 0, approvalScope: thread?.approvalScope };
  }));
  const decide = useAppStore((s) => s.decide);
  const pickScope = useAppStore((s) => s.pickApprovalScope);
  const [feedback, setFeedback] = useState<{ approvalId: string; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  useEffect(() => () => { if (copyTimer.current != null) window.clearTimeout(copyTimer.current); }, []);
  // The card stays mounted for one exit after the request resolves (the shared
  // `closing` convention); `shown` keeps drawing the last request during it.
  const { mounted, closing } = usePresence(Boolean(approval));
  const shown = useRetained(approval);
  const explaining = feedback?.approvalId === shown?.approvalId && feedback != null;
  const expiresAt = shown?.expiresAt;
  const [now, setNow] = useState(() => Date.now());
  const card = useRef<HTMLElement>(null);
  const titleId = useId();
  const descId = useId();
  useEffect(() => {
    if (!expiresAt || expiresAt <= Date.now()) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= expiresAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  // Waiting state contract: the card takes focus when a request arrives and
  // hands it back to whatever had it when the request leaves. A user who
  // already moved focus into the card (or away from it) is left alone.
  const approvalId = approval?.approvalId ?? null;
  useEffect(() => {
    setCopied(false);
    const node = card.current;
    if (!approvalId || !node) return;
    const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const inside = prior != null && node.contains(prior);
    const opener = inside ? null : prior;
    if (!inside) node.focus({ preventScroll: true });
    return () => {
      // Restore only when focus died with the card — still inside it, detached
      // with it, or stranded on <body>. A deliberate move away is left alone.
      const active = document.activeElement;
      const stranded = active === document.body || !active?.isConnected || (active instanceof HTMLElement && node.contains(active));
      if (stranded && opener?.isConnected) opener.focus();
    };
  }, [approvalId]);
  if (!mounted || !shown) return null;
  const toolLabel = humanizeToolName(shown.toolName);
  const summary = summarizeArgs(shown.toolName, shown.rawArgs);
  const details = shown.rawArgs && shown.rawArgs !== summary ? formatArgs(shown.rawArgs) : "";
  const preview = approvalPreview(shown.toolName, shown.rawArgs);
  const allow = shown.availableChoices.filter((choice) => !choice.decision.startsWith("denied"));
  const deny = shown.availableChoices.filter((choice) => choice.decision.startsWith("denied"));
  const feedbackChoice = deny.find((choice) => choice.acceptsFeedback) ?? deny[0];
  // Thread choices that name their reach share one picker and one button, narrowest first.
  const scopes = allow.filter((choice) => choice.scope === "session" && choice.scopeLabel);
  const grouped = scopes.length > 1;
  const buttons = grouped ? allow.filter((choice) => !scopes.includes(choice)) : allow;
  const picked = grouped ? scopes.find((choice) => approvalScope?.approvalId === shown.approvalId && choice.choiceId === approvalScope.choiceId) ?? scopes[0] : undefined;
  const risk = typeof shown.subject?.risk === "string" ? shown.subject.risk : "";
  const subject = shown.subject && typeof shown.subject.kind === "string"
    ? [String(shown.subject.kind), typeof shown.subject.path === "string" ? shown.subject.path : typeof shown.subject.workspaceRoot === "string" ? shown.subject.workspaceRoot : ""].filter(Boolean).join(" · ")
    : "";
  const remaining = expiresAt != null ? expiresAt - now : null;
  const expired = remaining != null && remaining <= 0;
  const showCountdown = remaining != null && !expired && remaining < EXPIRY_NOTICE_MS;
  const countdown = remaining != null ? `${Math.floor(remaining / 60000)}:${String(Math.floor((remaining % 60000) / 1000)).padStart(2, "0")}` : "";
  const disabled = approvalPending || cancelRequested || expired || closing;
  const scopeNote = describeApprovalScope(allow[0]?.scope ?? "");
  return (
    <section
      ref={card}
      className={`approval${closing ? " closing" : ""}${expired ? " expired" : ""}`}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={summary ? descId : undefined}
      aria-keyshortcuts="Enter Escape"
      tabIndex={closing ? -1 : 0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) {
          // Esc inside an in-card field is the field's own business; it must
          // never bubble to the window handler that reads it as "stop the turn".
          const target = event.target as HTMLElement;
          if (event.key === "Escape" && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable)) event.stopPropagation();
          return;
        }
        // Only with focus on the card itself: a focused button or the feedback
        // field keeps Enter and Esc for its own use.
        if (disabled) return;
        const choice = event.key === "Enter" ? allow[0] : event.key === "Escape" ? deny[0] : undefined;
        if (!choice) return;
        event.preventDefault();
        void decide(shown.approvalId, choice.choiceId);
      }}
    >
      <header className="approval-head">
        <span className="approval-icon"><ShieldAlert size={14} aria-hidden="true" /></span>
        <div className="approval-head-copy">
          <h3 id={titleId}>Allow {toolLabel}?</h3>
          {shown.delegatedTask ? <p className="muted">Delegated run: {shown.delegatedTask}</p> : null}
          {subject ? <p className="muted approval-subject">{subject}</p> : null}
        </div>
        {(more > 0 || showCountdown) ? (
          <div className="approval-head-badges">
            {more ? <span className="approval-badge">+{more} more waiting</span> : null}
            {showCountdown ? <span className="approval-badge approval-expiry"><Clock size={11} aria-hidden="true" />Expires in {countdown}</span> : null}
          </div>
        ) : null}
      </header>
      {preview ? <EditPreview preview={preview} /> : null}
      {summary ? (
        <div className="approval-cmd">
          <pre className="cmd" id={descId}>{summary}</pre>
          <button
            type="button"
            className={`well-copy approval-cmd-copy${copied ? " copied" : ""}`}
            aria-label={copied ? "Copied command" : "Copy command"}
            disabled={disabled}
            onClick={() => {
              void copyText(summary).then((ok) => {
                if (!ok) return;
                setCopied(true);
                if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
                copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
              });
            }}
          >
            {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      ) : null}
      {details ? (
        <details className="approval-args">
          <summary><ChevronRight size={12} className="details-caret" aria-hidden="true" />Full arguments</summary>
          <pre className="cmd">{details}</pre>
        </details>
      ) : null}
      {risk ? <p className="approval-risk"><TriangleAlert size={13} aria-hidden="true" /><span>{risk} It can only be allowed once.</span></p> : null}
      {expired ? <p className="muted approval-expiry-notice" role="status">This approval expired. Stop or re-run the turn.</p> : null}
      <div className="choices approval-footer">
        <div className="approval-deny">
          {deny.map((choice, index) => (
            <button key={choice.choiceId} disabled={disabled} className="secondary" onClick={() => void decide(shown.approvalId, choice.choiceId)}>{choice.label}{index === 0 ? <kbd>{shortcutLabel("⌫")}</kbd> : null}</button>
          ))}
          {feedbackChoice && !explaining ? <button type="button" className="ghost-btn" disabled={disabled} onClick={() => setFeedback({ approvalId: shown.approvalId, text: "" })}>Deny and explain…</button> : null}
        </div>
        {/* The allow side stays grouped on the trailing edge and wraps cleanly as one unit. */}
        <div className="approval-allow">
          {buttons.map((choice, index) => (
            <button key={choice.choiceId} disabled={disabled} title={describeApprovalScope(choice.scope) || undefined} className={index === 0 ? "primary accent" : "secondary"} onClick={() => void decide(shown.approvalId, choice.choiceId)}>{choice.label}{index === 0 ? <kbd>{shortcutLabel("Y")}</kbd> : index === 1 && !grouped ? <kbd>{shortcutLabel("⇧Y")}</kbd> : null}</button>
          ))}
          {picked ? (
            <div className="approval-grant" role="group" aria-label="Allow in this thread">
              <SelectMenu
                id={`approval-scope-${shown.approvalId}`}
                className="approval-scope-select"
                ariaLabel="What to allow in this thread"
                heading="Allow in this thread"
                value={picked.choiceId}
                placeholder={scopes[0].scopeLabel ?? ""}
                options={scopes.map((choice) => ({ value: choice.choiceId, label: choice.scopeLabel ?? choice.label }))}
                disabled={disabled}
                onChange={(choiceId) => pickScope(shown.approvalId, choiceId)}
              />
              <button type="button" className="secondary" disabled={disabled} title={describeApprovalScope(picked.scope) || undefined} onClick={() => void decide(shown.approvalId, picked.choiceId)}>Allow in thread<kbd>{shortcutLabel("⇧Y")}</kbd></button>
            </div>
          ) : null}
        </div>
      </div>
      {explaining && feedbackChoice ? <form className="approval-feedback" onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && feedback.text.trim()) void decide(shown.approvalId, feedbackChoice.choiceId, feedback.text);
      }}>
        <label htmlFor="denial-feedback">Explain what the agent should do instead</label>
        <textarea id="denial-feedback" autoFocus rows={2} maxLength={8000} value={feedback.text} disabled={disabled} onChange={(event) => setFeedback({ approvalId: shown.approvalId, text: event.target.value })} />
        <p className="muted">Denies this request, then sends your feedback to the running turn or queues it until the agent can accept it.</p>
        <div className="choices">
          <button type="button" className="secondary" disabled={disabled} onClick={() => setFeedback(null)}>Cancel explanation</button>
          <button type="submit" className="primary" disabled={disabled || !feedback.text.trim()}>Deny and send feedback</button>
        </div>
      </form> : null}
      {scopeNote ? <p className="muted approval-scope">{scopeNote}</p> : null}
    </section>
  );
}

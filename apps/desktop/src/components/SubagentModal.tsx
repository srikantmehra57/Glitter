import { useRef, useState } from "react";
import { closeDialog, useModalDialog } from "../lib/dialogFocus";
import { motionReduced, useRetained } from "../lib/presence";
import { LoaderCircle, ScanSearch, X } from "lucide-react";
import { useAppStore } from "../lib/store";
import { agentIdentity, itemIdentity, type AgentIdentity } from "../lib/agentIdentity";
import type { TranscriptItem } from "../lib/types";
import { AgentAvatar } from "./AgentAvatar";

const CHILD_ITEMS = 40;
const SNIPPET = 280;

function snippet(item: TranscriptItem): string {
  const text = item.text ?? item.fallbackText ?? "";
  return text.length > SNIPPET ? `${text.slice(0, SNIPPET)}…` : text;
}

function role(item: TranscriptItem, agent: string): string {
  if (item.kind === "userMessage") return "Brief";
  if (item.kind === "agentMessage") return agent;
  if (item.kind === "toolCall") return item.tool ? `Tool · ${item.tool}` : "Tool";
  if (item.kind === "compaction") return "Compaction";
  return item.kind;
}

/**
 * Child drill-down: a delegated child's result plus its transcript, read
 * without attaching (`readChildSession`).
 */
export function SubagentModal() {
  const open = useAppStore((s) => s.childSession);
  // Drawn from the last child view while the dialog animates out.
  const viewing = useRetained(open);
  const close = useAppStore((s) => s.closeChild);
  const forkChildThread = useAppStore((s) => s.forkChildThread);
  const [forking, setForking] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  // The child wears the same face and name it has in the thread's agents card.
  const source = useAppStore((s) => viewing ? s.threads.find((thread) => thread.sessionId === viewing.sessionId)?.items.find((item) => item.itemId === viewing.itemId) : undefined);
  const identity: AgentIdentity = source ? itemIdentity(source) : agentIdentity(viewing?.title ?? "");

  useModalDialog(Boolean(open), dialog);
  const dismiss = () => {
    // Reduced motion unmounts the dialog immediately. Close it while its opener can still regain focus.
    if (dialog.current && motionReduced()) closeDialog(dialog.current);
    close();
  };

  const items = viewing?.items ?? [];
  const shown = items.slice(-CHILD_ITEMS);
  const result = viewing?.result ?? null;
  const onFork = async () => {
    setForking(true);
    try { await forkChildThread(); } finally { setForking(false); }
  };

  if (!viewing) return null;

  return <dialog ref={dialog} className="modal preview-dialog" aria-labelledby="child-title" aria-hidden={!open} onCancel={(event) => { event.preventDefault(); dismiss(); }} onClose={close} onClick={(event) => { if (event.target === event.currentTarget) dismiss(); }}>
    <header className="settings-header">
      <div className="child-identity">
        <AgentAvatar identity={identity} size={32} />
        <div>
          <h2 id="child-title">{identity.name}<span className="child-task"> · {identity.task || viewing.title}</span></h2>
          <p>Read-only child thread — nothing here attaches it.</p>
        </div>
      </div>
      <button type="button" className="icon-btn settings-close" aria-label="Close child view" onClick={dismiss}><X size={16} /></button>
    </header>
    {!viewing ? null : viewing.loading ? (
      <p className="review-note"><LoaderCircle size={13} className="spin" aria-hidden="true" /> Reading child transcript…</p>
    ) : (
      <>
        {result ? (
          <section className="child-result" aria-label="Child result">
            <div className="monitor-heading"><span>Result</span></div>
            <p className="child-summary">{result.summary}</p>
            {result.text ? <pre className="child-text">{result.text}</pre> : null}
            {result.errorKind ? <p className="review-note" role="alert">Failed: {result.errorKind}</p> : null}
            {result.artifactRefs.length || result.evidenceRefs.length ? (
              <ul className="child-refs">
                {result.artifactRefs.map((ref) => <li key={`a:${ref}`}>Artifact · {ref}</li>)}
                {result.evidenceRefs.map((ref) => <li key={`e:${ref}`}>Evidence · {ref}</li>)}
              </ul>
            ) : null}
          </section>
        ) : <p className="review-note">No result yet — the child has not finished one.</p>}
        <div className="monitor-heading child-transcript-head"><span>Transcript</span></div>
        {viewing.error ? <p className="review-note" role="alert">{viewing.error}</p>
          : shown.length ? (
            <ol className="preview-items">
              {items.length > shown.length ? <li className="preview-gap" aria-hidden="true">⋯ {items.length - shown.length} earlier items</li> : null}
              {shown.map((item) => (
                <li key={item.itemId} className={`preview-item kind-${item.kind}`}>
                  <span className="preview-role">{role(item, identity.name)}</span>
                  <span className="preview-text">{snippet(item) || "—"}</span>
                </li>
              ))}
            </ol>
          ) : <p className="review-note">No transcript items yet.</p>}
        <footer className="preview-foot">
          <span className="preview-note"><ScanSearch size={12} aria-hidden="true" />Point-in-time read — the child may still be writing.</span>
          <button type="button" className="ghost-btn small" onClick={onFork} disabled={forking} aria-busy={forking || undefined}>
            {forking ? "Forking…" : "Fork to a new thread"}
          </button>
        </footer>
      </>
    )}
  </dialog>;
}

import { useEffect, useId, useRef, useState } from "react";
import { BookmarkPlus, Check, X } from "lucide-react";
import { useModalDialog } from "../lib/dialogFocus";
import { extensionOf, LESSON_CONTENT_LIMIT, LESSON_TITLE_LIMIT, ruleDraft, type LessonKind, type LessonOffer } from "../lib/lessons";
import { useAppStore } from "../lib/store";
import { describeError } from "../lib/errors";
import { ErrorBoundary } from "./ErrorBoundary";
import { Presence } from "./Presence";

const KINDS: Array<{ value: LessonKind; label: string }> = [
  { value: "preference", label: "Preference" },
  { value: "pitfall", label: "Pitfall" },
  { value: "workflow", label: "Workflow" },
  { value: "decision", label: "Decision" },
  { value: "fact", label: "Fact" },
];

/**
 * After a turn that acted on a correction (line comments, an edit and resend,
 * or a stuck loop the Lead resolved), one quiet line offers to keep it as a
 * lesson (Differentiation 7.2). Nothing is saved until the user saves it.
 */
export function LessonOfferLine({ sessionId, offer }: { sessionId: string; offer: LessonOffer }) {
  const [open, setOpen] = useState(false);
  const dismiss = useAppStore((s) => s.dismissLesson);
  if (offer.state === "dismissed") return null;
  if (offer.state === "saved") {
    return <div className="lesson-line saved" role="status"><Check size={12} strokeWidth={2.6} aria-hidden="true" /><span>Saved as a project memory</span></div>;
  }
  return <>
    <div className="lesson-line" role="group" aria-label="Keep this correction as a lesson">
      <BookmarkPlus size={13} aria-hidden="true" />
      <span className="lesson-line-text">Keep this as a lesson?</span>
      <button type="button" className="ghost-btn small" onClick={() => setOpen(true)}>Save lesson…</button>
      <button type="button" className="text-btn" onClick={() => dismiss(sessionId)}>Not now</button>
    </div>
    <Presence open={open}>
      <ErrorBoundary pane="lesson" label="Save a lesson" onClose={() => setOpen(false)}>
        <LessonDialog sessionId={sessionId} offer={offer} open={open} onClose={() => setOpen(false)} />
      </ErrorBoundary>
    </Presence>
  </>;
}

function LessonDialog({ sessionId, offer, open, onClose }: { sessionId: string; offer: LessonOffer; open: boolean; onClose: () => void }) {
  const node = useRef<HTMLDialogElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const id = useId();
  const [title, setTitle] = useState(offer.title);
  const [content, setContent] = useState(offer.content);
  const [kind, setKind] = useState<LessonKind>(offer.kind);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const saveLesson = useAppStore((s) => s.saveLesson);
  const draftRule = useAppStore((s) => s.draftLessonRule);
  const draftDiagnostic = useAppStore((s) => s.draftLessonDiagnostic);
  useModalDialog(open, node);
  useEffect(() => { if (open) titleField.current?.focus(); }, [open]);
  const rule = ruleDraft(offer.path);
  const extension = extensionOf(offer.path);
  const save = async () => {
    if (!title.trim() || !content.trim()) { setProblem("A lesson needs a title and what to remember."); return; }
    setSaving(true);
    setProblem(null);
    try {
      await saveLesson(sessionId, { title: title.trim(), content: content.trim(), kind });
      onClose();
    } catch (error) {
      setProblem(describeError("Could not save the lesson", error));
    } finally {
      setSaving(false);
    }
  };
  return <dialog ref={node} className="modal confirm-dialog lesson-dialog" aria-labelledby={`${id}-title`} onCancel={(event) => { event.preventDefault(); onClose(); }} onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="confirm-head">
      <div className="confirm-copy">
        <h2 id={`${id}-title`}>Save a lesson</h2>
        <p>Saved as a memory for this workspace. The agent reads it in future threads here. Edit it so it says what to do next time.</p>
      </div>
      <button type="button" className="icon-btn confirm-close" aria-label="Cancel" onClick={onClose}><X size={16} /></button>
    </header>
    <form id={`${id}-form`} className="lesson-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="field"><label htmlFor={`${id}-name`}>Title</label><input ref={titleField} id={`${id}-name`} value={title} maxLength={LESSON_TITLE_LIMIT} onChange={(event) => { setTitle(event.target.value); setProblem(null); }} /></div>
      <div className="field"><label htmlFor={`${id}-content`}>What to remember</label><textarea id={`${id}-content`} rows={5} value={content} maxLength={LESSON_CONTENT_LIMIT} onChange={(event) => { setContent(event.target.value); setProblem(null); }} /></div>
      <div className="field"><label htmlFor={`${id}-kind`}>Kind</label>
        <select id={`${id}-kind`} value={kind} onChange={(event) => setKind(event.target.value as LessonKind)}>
          {KINDS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
        </select>
      </div>
      {problem ? <p className="settings-error" role="alert">{problem}</p> : null}
      {rule || extension ? <p className="lesson-elsewhere">
        Better as a rule or a check?{" "}
        {rule ? <button type="button" className="text-btn" onClick={() => { draftRule(sessionId); onClose(); }}>Draft a rule for {offer.path}</button> : null}
        {rule && extension ? " · " : null}
        {extension ? <button type="button" className="text-btn" onClick={() => { draftDiagnostic(sessionId); onClose(); }}>Draft a diagnostic for {extension} files</button> : null}
        <span className="lesson-elsewhere-note">Opens Settings with a draft; nothing changes until you add it there.</span>
      </p> : null}
    </form>
    <footer className="confirm-foot">
      <button type="button" className="secondary" onClick={onClose}>Cancel</button>
      <button type="submit" form={`${id}-form`} className="primary" disabled={saving}>{saving ? "Saving…" : "Save lesson"}</button>
    </footer>
  </dialog>;
}

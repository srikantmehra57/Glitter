import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { MessageSquare } from "lucide-react";
import { useAppStore } from "../lib/store";
import type { UserInputAnswer, UserInputRequest, UserInputResponse } from "../lib/types";

type UserInputQuestion = UserInputRequest["questions"][number];

type AnswerDraft = { text?: string; labels?: string[]; freeText?: boolean };

/**
 * Waiting state contract: a question card takes focus when it appears and hands
 * it back to whatever had it when the request leaves. Focus that already lives
 * inside the card, or moved away on purpose, is left alone.
 */
export function useWaitingFocus(card: RefObject<HTMLElement | null>, requestId: string, closing: boolean) {
  const opener = useRef<HTMLElement | null>(null);
  const giveBack = (node: HTMLElement | null) => {
    const active = document.activeElement;
    const stranded = active === document.body || !active?.isConnected || (node && active instanceof HTMLElement && node.contains(active));
    if (stranded && opener.current?.isConnected) opener.current.focus();
    opener.current = null;
  };
  useEffect(() => {
    const node = card.current;
    if (!node) return;
    const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!(prior && node.contains(prior))) {
      opener.current = prior;
      node.focus({ preventScroll: true });
    }
    return () => giveBack(node);
    // Each card mounts once per request id (the parent keys them); the exit is
    // driven by the `closing` flag below.
  }, [requestId]);
  useEffect(() => { if (closing) giveBack(card.current); }, [closing]);
}

/** Esc inside a field belongs to the field: it must not bubble to the window handler that reads it as "stop the turn". */
export function keepFieldEscape(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Escape" && event.target !== event.currentTarget) {
    const target = event.target as HTMLElement;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable) event.stopPropagation();
  }
}

export function UserInputCard({ request, disabled, closing = false, agentName = "Harness" }: { request: UserInputRequest; disabled: boolean; closing?: boolean; agentName?: string }) {
  const respond = useAppStore((state) => state.respondUserInput);
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>({});
  // Several questions are asked one at a time: the card shows the current one,
  // and the last step sends every answer together.
  const [step, setStep] = useState(0);
  // Which way the reader last moved, so the next question slides in from that side.
  const [moved, setMoved] = useState<"next" | "back" | null>(null);
  const [clarifying, setClarifying] = useState(false);
  const [clarification, setClarification] = useState("");
  const [error, setError] = useState("");
  const card = useRef<HTMLElement>(null);
  const titleId = useId();
  const questions = request.questions;
  const count = questions.length;
  const index = Math.min(step, Math.max(0, count - 1));
  const last = index >= count - 1;
  const edit = (id: string, patch: AnswerDraft) => { setError(""); setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } })); };
  const send = (response: UserInputResponse) => {
    setError("");
    void respond(request.sessionId, request.userInputId, response);
  };
  useWaitingFocus(card, request.userInputId, closing);
  /** The answer to one question, or why it is not ready yet. */
  const answerFor = (question: UserInputQuestion): UserInputAnswer | string => {
    const draft = drafts[question.id] ?? {};
    const name = question.header || question.question;
    if (draft.freeText || !question.options.length) {
      if (!draft.text?.trim()) return `Enter an answer for ${name}.`;
      return { questionId: question.id, freeText: draft.text.trim() };
    }
    const labels = draft.labels ?? [];
    const multiple = question.selection.mode === "multiple";
    const min = multiple ? question.selection.minSelections ?? 1 : 1;
    const max = multiple ? question.selection.maxSelections ?? question.options.length : 1;
    if (labels.length < min || labels.length > max) return `Choose ${min === max ? min : `${min}–${max}`} option(s) for ${name}.`;
    return multiple ? { questionId: question.id, selectedLabels: labels } : { questionId: question.id, selectedLabel: labels[0] };
  };
  // Moving between questions keeps focus in the card, on the new question's first control.
  const focusQuestion = () => globalThis.requestAnimationFrame?.(() => card.current?.querySelector<HTMLElement>(".question input, .question textarea")?.focus({ preventScroll: true }));
  const go = (next: number) => { setError(""); setMoved(next > index ? "next" : "back"); setStep(next); focusQuestion(); };
  const advance = () => {
    const answer = answerFor(questions[index]);
    if (typeof answer === "string") { setError(answer); return; }
    if (!last) { go(index + 1); return; }
    const answers: UserInputAnswer[] = [];
    for (let at = 0; at < count; at += 1) {
      const result = answerFor(questions[at]);
      if (typeof result === "string") { setStep(at); setError(result); return; }
      answers.push(result);
    }
    send({ action: "answer", answers });
  };
  const question = questions[index];
  const draft = question ? drafts[question.id] ?? {} : {};
  const freeText = Boolean(question && (draft.freeText || !question.options.length));
  const multiple = question?.selection.mode === "multiple";
  return <section ref={card} className={`approval user-input${closing ? " closing" : ""}`} role="alertdialog" aria-labelledby={titleId} tabIndex={-1}
    onKeyDown={keepFieldEscape}>
    <header className="approval-head">
      <span className="approval-icon"><MessageSquare size={14} aria-hidden="true" /></span>
      <div className="approval-head-copy">
        <h3 id={titleId}>{agentName} needs your input</h3>
        <p className="muted">Answer to continue the run, or explain another direction.</p>
      </div>
      {count > 1 && !clarifying ? <div className="approval-head-badges">
        <span className="approval-badge question-step" aria-live="polite">Question {index + 1} of {count}</span>
      </div> : null}
    </header>
    <fieldset disabled={disabled || closing} className="settings-fields">
      {clarifying ? <label className="field">Explain what {agentName} should consider instead
        <textarea rows={3} maxLength={500} value={clarification} onChange={(event) => setClarification(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && clarification.trim()) {
            event.preventDefault();
            send({ action: "clarify", text: clarification.trim() });
          }
        }} />
      </label> : question ? <fieldset className={`question${moved ? ` step-${moved}` : ""}`} key={question.id}>
          <legend>{question.header ? `${question.header}: ` : ""}{question.question}</legend>
          {!freeText && <div className="question-options">{question.options.map((option) => <label className="question-option" key={option.label}>
            <input type={multiple ? "checkbox" : "radio"} name={`${request.userInputId}:${question.id}`}
              checked={draft.labels?.includes(option.label) ?? false}
              onChange={(event) => edit(question.id, { labels: multiple ? event.target.checked ? [...(draft.labels ?? []), option.label] : (draft.labels ?? []).filter((label) => label !== option.label) : [option.label] })}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); advance(); } }} />
            <span className="question-option-copy">
              <strong>{option.label}</strong>
              {option.description && <small>{option.description}</small>}
              {option.preview && <pre>{option.preview.content}</pre>}
            </span>
          </label>)}</div>}
          {freeText && <textarea aria-label={`Answer: ${question.question}`} rows={3} maxLength={500} value={draft.text ?? ""} onChange={(event) => edit(question.id, { text: event.target.value })}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); advance(); } }} />}
          {question.options.length > 0 && <button type="button" className="text-btn question-toggle" onClick={() => edit(question.id, { freeText: !freeText })}>{freeText ? "Choose from options" : "Write another answer"}</button>}
        </fieldset> : null}
      {error && <p className="question-error" role="alert">{error}</p>}
      <div className="choices approval-footer">
        <button type="button" className="text-btn" onClick={() => send({ action: "cancel" })}>Decline to answer</button>
        <span className="grow" />
        <div className="approval-allow">
          {clarifying ? null : index > 0 ? <button type="button" className="secondary" onClick={() => go(index - 1)}>Back</button>
            : <button type="button" className="secondary" onClick={() => { setClarifying(true); setError(""); }}>Let me explain</button>}
          {clarifying ? <button type="button" className="secondary" onClick={() => { setClarifying(false); setError(""); }}>Back to questions</button> : null}
          <button type="button" className="primary" disabled={clarifying && !clarification.trim()} onClick={() => clarifying ? send({ action: "clarify", text: clarification.trim() }) : advance()}>{clarifying ? "Send explanation" : last ? (count > 1 ? "Send answers" : "Send answer") : "Next"}</button>
        </div>
      </div>
    </fieldset>
  </section>;
}

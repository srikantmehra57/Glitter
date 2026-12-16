import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, CircleAlert, Copy, Crosshair, Ellipsis, FileText, FolderOpen, GitFork, History, Pencil, RotateCcw, Undo2 } from "lucide-react";
import type { AgentStep } from "../lib/agent";
import { copyText, shortcutLabel } from "../lib/format";
import { currentThread, useAppStore } from "../lib/store";
import { stableMarkdown } from "../lib/streamText";
import { useStreamReveal } from "../lib/useStreamReveal";
import { formatTokenSpeed, readTokenSpeed, TOKEN_SPEED_ESTIMATE } from "../lib/tokenSpeed";
import type { ComposerImage, ContextRef, TokenSpeed } from "../lib/types";
import { Markdown } from "./Markdown";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { paneThread, usePaneSessionId } from "../lib/paneScope";

/** The recorded local 24-hour time, with the full date and time on hover; nothing when missing or invalid. */
function MessageTime({ recordedAt }: { recordedAt?: string }) {
  const date = recordedAt ? new Date(recordedAt) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return (
    <time className="msg-time" dateTime={recordedAt} title={date.toLocaleString()}>
      {date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
    </time>
  );
}

function MessageHeader({ speaker, recordedAt, status, meta, actions }: { speaker: "Agent"; recordedAt?: string; status?: string; meta?: ReactNode; actions?: ReactNode }) {
  const responding = status === "Responding";
  const partial = status === "Partial reply";
  return (
    <header className="msg-head">
      <span className="msg-speaker">{speaker}</span>
      <MessageTime recordedAt={recordedAt} />
      {status ? (
        <span className={`msg-state${responding ? " responding" : partial ? " partial" : ""}`} role={responding ? "status" : undefined}>
          {responding ? <i className="msg-state-dot" aria-hidden="true" /> : null}
          {status}
        </span>
      ) : null}
      {meta}
      {actions ? <div className="msg-actions" role="group" aria-label="Message actions">{actions}</div> : null}
    </header>
  );
}

function CopyMessage({ text }: { text: string }) {
  const [result, setResult] = useState("");
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current != null) window.clearTimeout(timer.current); }, []);
  const copied = result === "Copied";
  const failed = Boolean(result && !copied);
  const Icon = copied ? Check : failed ? CircleAlert : Copy;
  return (
    <>
      <button
        type="button"
        className={`icon-btn msg-action-btn${copied ? " copied" : failed ? " failed" : ""}`}
        aria-label="Copy message"
        data-tooltip={result || "Copy"}
        data-tooltip-side="top"
        data-tooltip-align="end"
        onClick={async () => {
          const ok = await copyText(text);
          setResult(ok ? "Copied" : "Could not copy");
          if (timer.current != null) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setResult(""), 1800);
        }}
      >
        <Icon size={13} aria-hidden="true" />
      </button>
      <span className="visually-hidden" role="status">{result}</span>
    </>
  );
}

function MessageAttachments({ images, refs }: { images?: ComposerImage[]; refs?: ContextRef[] }) {
  const openFile = useAppStore((state) => state.openFile);
  const openViewer = useAppStore((state) => state.openViewer);
  if (!refs?.length && !images?.length) return null;
  return (
    <div className="bubble-attachments">
      {refs?.length ? <div className="bubble-refs">{refs.map((ref) => {
        if (ref.kind === "element") {
          return <span key={ref.id} className="attachment element-ref" title={`${ref.element.selector} · ${ref.element.url}`}><Crosshair size={12} aria-hidden="true" /><span>{ref.path}</span></span>;
        }
        const name = ref.path.split("/").filter(Boolean).pop() ?? ref.path;
        return ref.kind === "folder"
          ? <span key={ref.id} className="attachment" title={ref.path}><FolderOpen size={12} aria-hidden="true" /><span>{name}</span></span>
          : <button key={ref.id} type="button" className="attachment" aria-label={`Open ${ref.path}`} title={ref.path} onClick={() => void openFile(ref.path)}><FileText size={12} aria-hidden="true" /><span>{name}</span></button>;
      })}</div> : null}
      {images?.length ? <div className="submitted-images">{images.map((image, index) => (
        <button key={`${image.name}-${index}`} type="button" className="submitted-image" aria-label={`Preview ${image.name}`} title={image.name} onClick={() => openViewer(images, index)}>
          <img src={`data:${image.mediaType};base64,${image.base64Data}`} alt={image.name} />
        </button>
      ))}</div> : null}
    </div>
  );
}

export function PendingMessage({ text, images }: { text: string; images: ComposerImage[] }) {
  return (
    <article className="msg user pending" aria-label="Your message">
      <div className="bubble">
        <MessageAttachments images={images} />
        {text ? <div className="bubble-body"><Markdown>{text}</Markdown></div> : null}
      </div>
    </article>
  );
}

/** Subscribe to one boolean so streamed frames do not redraw older message actions. */
export const selectThreadBusy = (state: Parameters<typeof currentThread>[0] & { submitting: boolean; starting: boolean }) => {
  const thread = currentThread(state);
  return thread?.status === "running" || state.submitting || state.starting || Boolean(thread?.opening || thread?.configPending || thread?.snapshotPending || thread?.rewindPending);
};

function UserMessageView({ step }: { step: AgentStep }) {
  const paneId = usePaneSessionId();
  const menuId = useId();
  const editHintId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const editRef = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const refocusEdit = useRef(false);
  const sendPrompt = useAppStore((state) => state.sendPrompt);
  const editAndResend = useAppStore((state) => state.editAndResend);
  const rewindToMessage = useAppStore((state) => state.rewindToMessage);
  const sessionId = paneId;
  const busy = useAppStore(selectThreadBusy);
  const { item } = step;
  const canRestoreFiles = useAppStore((state) => {
    const snapshot = item.turnId ? paneThread(state, paneId)?.snapshots?.[item.turnId] : undefined;
    return Boolean(snapshot?.state === "ready" && snapshot.files.length);
  });
  const text = step.detail ?? "";
  const hasAttachments = Boolean(item.images?.length || item.refs?.length);
  const canResend = Boolean(text.trim() || hasAttachments);
  const branches = Boolean(sessionId && item.turnId);

  const syncEditHeight = (field: HTMLTextAreaElement | null) => {
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.max(76, Math.min(field.scrollHeight, 280))}px`;
  };

  useLayoutEffect(() => {
    if (editing) {
      const field = editRef.current;
      syncEditHeight(field);
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    } else if (refocusEdit.current) {
      refocusEdit.current = false;
      editButton.current?.focus();
    }
  }, [editing]);

  const resend = (value: string) => {
    if (sessionId && item.turnId) void editAndResend(sessionId, item.turnId, value, item.images, item.refs);
    else {
      useAppStore.setState({ composer: value, images: item.images ?? [], contextRefs: item.refs ?? [] });
      void sendPrompt({ resetTaskState: true });
    }
  };
  const cancel = () => {
    refocusEdit.current = true;
    setEditing(false);
  };
  const validEdit = Boolean(draft.trim() || hasAttachments) && draft.trim() !== text.trim();
  const save = () => {
    if (!validEdit || busy) return;
    setEditing(false);
    resend(draft.trim());
  };
  const options: SelectMenuOption[] = [];
  if (canResend) options.push({ value: "resend", label: "Resend this message", icon: <RotateCcw size={14} /> });
  if (branches) options.push({ value: "rewind", label: "Rewind to here", icon: <Undo2 size={14} /> });
  if (branches && canRestoreFiles) options.push({ value: "restore", label: "Rewind and restore files", icon: <History size={14} /> });

  const actions = canResend || options.length > 0;
  return (
    <article className={`msg user${editing ? " editing" : ""}`} aria-label="Your message" data-item={step.id}>
      <div className="bubble">
        <MessageAttachments images={item.images} refs={item.refs} />
        {editing ? (
          <form className="msg-edit" onSubmit={(event) => { event.preventDefault(); save(); }}>
            <textarea
              ref={editRef}
              aria-label="Edit message"
              aria-describedby={branches ? editHintId : undefined}
              rows={3}
              value={draft}
              readOnly={busy}
              onChange={(event) => {
                setDraft(event.target.value);
                syncEditHeight(event.currentTarget);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  cancel();
                } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  save();
                }
              }}
            />
            {branches ? (
              <p className="msg-edit-note" id={editHintId}>
                <GitFork size={12} aria-hidden="true" />
                <span>Resending starts a new thread from this message.</span>
              </p>
            ) : null}
            <div className="msg-edit-row">
              <span className="msg-edit-hint">
                <kbd>{shortcutLabel("↵")}</kbd> to resend · <kbd>Esc</kbd> to cancel
              </span>
              <button type="button" className="ghost-btn small" onClick={cancel}>Cancel</button>
              <button type="submit" className="primary small" disabled={!validEdit || busy}>Resend</button>
            </div>
          </form>
        ) : text ? <div className="bubble-body"><Markdown>{text}</Markdown></div> : null}
      </div>
      {!editing && (item.recordedAt || actions) ? (
        <footer className="msg-foot">
          <MessageTime recordedAt={item.recordedAt} />
          {actions ? <div className="msg-actions" role="group" aria-label="Message actions">
            {text ? <CopyMessage text={text} /> : null}
            {canResend ? <button ref={editButton} type="button" className="icon-btn msg-action-btn" aria-label="Edit and resend" data-tooltip="Edit" data-tooltip-side="top" data-tooltip-align="end" disabled={busy} onClick={() => {
              setDraft(text);
              setEditing(true);
            }}><Pencil size={13} aria-hidden="true" /></button> : null}
            {options.length ? <SelectMenu id={menuId} className="action-menu message-more" ariaLabel="More message actions" placeholder="" icon={<Ellipsis size={15} aria-hidden="true" />} options={options} disabled={busy} onChange={(value) => {
              if (value === "resend") resend(text);
              else if (sessionId && value === "restore") void rewindToMessage(sessionId, item.itemId, { restoreFiles: true });
              else if (sessionId && value === "rewind") void rewindToMessage(sessionId, item.itemId);
            }} /> : null}
          </div> : null}
        </footer>
      ) : null}
    </article>
  );
}

export const UserMessage = memo(UserMessageView);

/** Three soft points in a slow wave: the reply has started but no word is ready yet. */
function TypingDots() {
  return <span className="typing-dots" role="status" aria-label="Writing"><i /><i /><i /></span>;
}

function StreamingTokenSpeed({ speed }: { speed: TokenSpeed }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const reading = readTokenSpeed(speed, now);
  if (!reading || reading.idle) return null;
  return <span className="turn-stats msg-speed" title={TOKEN_SPEED_ESTIMATE}>{formatTokenSpeed(reading.tokensPerSecond)}</span>;
}

function AgentMessageView({ step, final, partial, canRetry, tokenSpeed }: { step: AgentStep; final: boolean; partial: boolean; canRetry: boolean; tokenSpeed?: TokenSpeed }) {
  const retryLast = useAppStore((state) => state.retryLast);
  const busy = useAppStore(selectThreadBusy);
  const text = step.detail ?? "";
  // Paced, word-whole reveal with a short fade per word (lib/streamText.ts).
  const reveal = useStreamReveal(text, !final && step.item.status !== "completed");
  const source = reveal.writing ? stableMarkdown(reveal.text) : text;
  const settling = reveal.writing || reveal.fresh < reveal.text.length;
  return (
    <article className={`msg agent${!final ? " streaming" : ""}${reveal.writing ? " writing" : ""}${partial ? " partial" : ""}`} aria-label="Agent reply" data-item={step.id}>
      <MessageHeader speaker="Agent" recordedAt={final ? step.item.recordedAt : undefined} status={partial ? "Partial reply" : final ? undefined : "Responding"} meta={!final && tokenSpeed ? <StreamingTokenSpeed speed={tokenSpeed} /> : null} actions={final ? <>
        {text ? <CopyMessage text={text} /> : null}
        {canRetry ? <button type="button" className="icon-btn msg-action-btn" aria-label="Retry last turn" data-tooltip="Retry last turn" data-tooltip-side="top" data-tooltip-align="end" disabled={busy} onClick={() => void retryLast()}><RotateCcw size={13} aria-hidden="true" /></button> : null}
      </> : null} />
      <div className="agent-message-body">
        {source.trim() ? <Markdown fresh={settling ? reveal.fresh : undefined}>{source}</Markdown> : reveal.writing ? <TypingDots /> : null}
      </div>
    </article>
  );
}

export const AgentMessage = memo(AgentMessageView);

/**
 * An update the agent writes between steps: narration, not the answer. It is
 * prose in the turn, in the place it was written, so the reader follows the
 * work as it happens. It is set like the answer, so the last one becomes the
 * answer by gaining its header and nothing else moves.
 */
function AgentNoteView({ step, live }: { step: AgentStep; live: boolean }) {
  const text = step.detail ?? "";
  const reveal = useStreamReveal(text, live && step.item.status !== "completed");
  const source = reveal.writing ? stableMarkdown(reveal.text) : text;
  const settling = reveal.writing || reveal.fresh < reveal.text.length;
  if (!source.trim()) return null;
  return (
    <div className={`msg agent note${reveal.writing ? " writing" : ""}`} data-item={step.id}>
      <div className="agent-message-body"><Markdown fresh={settling ? reveal.fresh : undefined}>{source}</Markdown></div>
    </div>
  );
}

export const AgentNote = memo(AgentNoteView);

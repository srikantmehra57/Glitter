import { Component, useRef, type ErrorInfo, type ReactNode } from "react";
import { CircleAlert, X } from "lucide-react";
import { useModalDialog } from "../lib/dialogFocus";
import { log } from "../lib/logger";

type Props = {
  children: ReactNode;
  /** Stable id for the crash log, e.g. "changes". Omit for the window-level boundary. */
  pane?: string;
  /** How the fallback names the pane: "Changes", "The terminal". */
  label?: string;
  /**
   * A new value clears a caught error so the pane mounts afresh: the thread,
   * tab or open state it shows. Switching away from a crash recovers it.
   */
  resetKey?: unknown;
  /** The pane's own element and layout class, so its fallback keeps the slot. */
  as?: "aside" | "section" | "div";
  className?: string;
  /** A closed pane shows nothing, crashed or not. */
  hidden?: boolean;
  /** For a dialog: the fallback is itself a dialog, and Close runs this. */
  onClose?: () => void;
};

type State = { error: string | null; resetKey: unknown };

/**
 * Catches a render error below it. The window keeps one at its root; each
 * pane and dialog has its own, so one crash leaves the rest of the app usable.
 * React unmounts the crashed subtree, so Try again (or a new `resetKey`)
 * mounts it from scratch.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (Object.is(props.resetKey, state.resetKey)) return null;
    return { error: null, resetKey: props.resetKey };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[glitter] ui_crash", this.props.pane ?? "window", error, info.componentStack);
    // Also to the app log: the webview console is gone by the time anyone
    // reads a crash report, and the component stack is what locates it.
    log.error("ui.crash", { pane: this.props.pane ?? "window", message, stack: info.componentStack?.trim().split("\n").slice(0, 12).join(" < ") });
  }

  private retry = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const { pane, label = "This part of Glitter", as: Tag = "div", className, hidden, onClose } = this.props;
    if (hidden) return null;
    if (onClose) return <DialogCrash label={label} error={error} onClose={onClose} />;
    if (!pane) {
      return (
        <div className="empty">
          <h2>Glitter hit a display error</h2>
          <p>Your threads and files are unchanged. Try again, or reload the window.</p>
          <p className="muted">{error}</p>
          <div className="pane-error-actions">
            <button className="primary" onClick={this.retry}>Try again</button>
            <button className="secondary" onClick={() => window.location.reload()}>Reload window</button>
          </div>
        </div>
      );
    }
    return (
      <Tag className={className ? `${className} pane-error` : "pane-error"} aria-label={label}>
        <div className="pane-error-body" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <h2>{label} couldn’t be displayed</h2>
          <p>Your threads and files are unchanged. If it keeps happening, quit and reopen Glitter.</p>
          <p className="pane-error-detail">{error}</p>
          <button type="button" className="ghost-btn small" onClick={this.retry}>Try again</button>
        </div>
      </Tag>
    );
  }
}

/** A crashed dialog closes like any other: Close, Escape or the backdrop. */
function DialogCrash({ label, error, onClose }: { label: string; error: string; onClose: () => void }) {
  const node = useRef<HTMLDialogElement>(null);
  useModalDialog(true, node);
  // Close at once rather than waiting out the parent's exit animation.
  const close = () => { node.current?.close(); onClose(); };
  return (
    <dialog
      ref={node}
      className="modal confirm-dialog"
      aria-labelledby="dialog-crash-title"
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); close(); } }}
    >
      <header className="confirm-head">
        <div className="confirm-copy">
          <h2 id="dialog-crash-title">{label} couldn’t be displayed</h2>
          <p>Nothing was changed. Close it and open it again; if it keeps happening, quit and reopen Glitter.</p>
          <p className="pane-error-detail">{error}</p>
        </div>
        <button type="button" className="icon-btn confirm-close" aria-label="Close" onClick={close}><X size={16} /></button>
      </header>
      <footer className="confirm-foot">
        <button type="button" className="primary" onClick={close}>Close</button>
      </footer>
    </dialog>
  );
}

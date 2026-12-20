import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ErrorBoundary } from "./ErrorBoundary";
import { log } from "../lib/logger";

/** Throws while `crash.on` is set, so a test can let the next mount succeed. */
const crash = { on: true };
function Fragile({ text = "pane content" }: { text?: string }) {
  if (crash.on) throw new Error("render exploded");
  return <p>{text}</p>;
}

describe("ErrorBoundary", () => {
  beforeEach(() => {
    crash.on = true;
    // React reports every caught render error to console.error; keep the run quiet.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("contains a pane crash in the pane's own slot and leaves its siblings working", () => {
    render(<div>
      <ErrorBoundary pane="inspector" label="The side panel" as="aside" className="dock"><Fragile /></ErrorBoundary>
      <ErrorBoundary pane="thread" label="This thread"><p>thread still here</p></ErrorBoundary>
    </div>);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("The side panel couldn’t be displayed");
    expect(alert).toHaveTextContent("Your threads and files are unchanged.");
    expect(alert).toHaveTextContent("render exploded");
    const slot = screen.getByRole("complementary", { name: "The side panel" });
    expect(slot).toHaveClass("dock", "pane-error");
    expect(screen.getByText("thread still here")).toBeInTheDocument();
  });

  it("logs the crash with the pane that failed", () => {
    const error = vi.spyOn(log, "error").mockImplementation(() => {});
    render(<ErrorBoundary pane="terminal" label="The terminal"><Fragile /></ErrorBoundary>);
    expect(error).toHaveBeenCalledWith("ui.crash", expect.objectContaining({ pane: "terminal", message: "render exploded" }));
  });

  it("Try again mounts the pane from scratch", () => {
    render(<ErrorBoundary pane="composer" label="The composer"><Fragile text="composer back" /></ErrorBoundary>);
    crash.on = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("composer back")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a new reset key clears the crash: switching threads recovers the pane", () => {
    const { rerender } = render(<ErrorBoundary pane="thread" label="This thread" resetKey="h-one"><Fragile text="second thread" /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    crash.on = false;
    rerender(<ErrorBoundary pane="thread" label="This thread" resetKey="h-one"><Fragile text="second thread" /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    rerender(<ErrorBoundary pane="thread" label="This thread" resetKey="h-two"><Fragile text="second thread" /></ErrorBoundary>);
    expect(screen.getByText("second thread")).toBeInTheDocument();
  });

  it("a closed pane shows nothing even after a crash", () => {
    const { container } = render(<ErrorBoundary pane="browser" label="The browser" hidden><Fragile /></ErrorBoundary>);
    expect(container).toBeEmptyDOMElement();
  });

  it("a crashed dialog becomes a dialog that closes", () => {
    const onClose = vi.fn();
    render(<ErrorBoundary pane="settings" label="Settings" onClose={onClose}><Fragile /></ErrorBoundary>);
    const dialog = screen.getByRole("dialog", { name: "Settings couldn’t be displayed" });
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveTextContent("Nothing was changed.");
    // The header ✕ and the footer button are both Close, as Cancel is in the confirm dialog.
    const [headerClose, footerClose] = screen.getAllByRole("button", { name: "Close" });
    expect(headerClose).toHaveClass("confirm-close");
    fireEvent.click(footerClose);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog).not.toHaveAttribute("open");
  });

  it("Escape closes a crashed dialog", () => {
    const onClose = vi.fn();
    render(<ErrorBoundary pane="palette" label="The command palette" onClose={onClose}><Fragile /></ErrorBoundary>);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the window-level boundary offers Try again and a real Reload window", () => {
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    render(<ErrorBoundary><Fragile text="window back" /></ErrorBoundary>);
    expect(screen.getByRole("heading", { name: "Glitter hit a display error" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reload window" }));
    expect(reload).toHaveBeenCalledTimes(1);
    crash.on = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("window back")).toBeInTheDocument();
  });
});

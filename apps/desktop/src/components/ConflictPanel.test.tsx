import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConflictPanel } from "./ConflictPanel";

describe("ConflictPanel", () => {
  const noop = () => {};

  it("renders nothing without conflicts", () => {
    const { container } = render(<ConflictPanel conflicted={[]} onOpen={noop} onAbort={noop} onHandToAgent={noop} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names the operation and lists the files", () => {
    render(<ConflictPanel operation="merge" conflicted={["a.txt", "src/b.ts"]} onOpen={noop} onAbort={noop} onHandToAgent={noop} />);
    expect(screen.getByRole("region", { name: /Merge conflicts: merge in progress/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "a.txt" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "src/b.ts" })).toBeInTheDocument();
  });

  it("opens, hands to the agent, and aborts", () => {
    const onOpen = vi.fn();
    const onAbort = vi.fn();
    const onHandToAgent = vi.fn();
    render(<ConflictPanel operation="rebase" conflicted={["a.txt"]} onOpen={onOpen} onAbort={onAbort} onHandToAgent={onHandToAgent} />);
    fireEvent.click(screen.getByRole("button", { name: "a.txt" }));
    expect(onOpen).toHaveBeenCalledWith("a.txt");
    fireEvent.click(screen.getByRole("button", { name: "Resolve with the agent" }));
    expect(onHandToAgent).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Abort rebase" }));
    expect(onAbort).toHaveBeenCalledOnce();
  });

  it("disables the actions while busy", () => {
    render(<ConflictPanel conflicted={["a.txt"]} busy onOpen={noop} onAbort={noop} onHandToAgent={noop} />);
    expect(screen.getByRole("button", { name: "Resolve with the agent" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Abort merge" })).toBeDisabled();
  });
});

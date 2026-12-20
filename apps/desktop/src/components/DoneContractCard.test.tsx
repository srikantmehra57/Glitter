import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DoneContractCard } from "./DoneContractCard";
import type { DoneContract } from "../lib/doneContract";

const contract: DoneContract = { enabled: true, checks: ["npm test", "npm run lint"], maxChangedFiles: null, protectedUntouched: true, noNewBrowserErrors: false };

function mount(props: Partial<Parameters<typeof DoneContractCard>[0]> = {}) {
  const onChange = vi.fn();
  render(<DoneContractCard workspaceName="repo" contract={contract} onChange={onChange} {...props} />);
  return { onChange };
}

const commandInput = () => screen.getByRole("textbox", { name: "Check command" });

describe("DoneContractCard", () => {
  it("names the workspace it belongs to and removes one check", () => {
    const { onChange } = mount();
    expect(screen.getByText(/Applies to Build turns in repo/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove the check npm run lint" }));
    expect(onChange).toHaveBeenCalledWith({ ...contract, checks: ["npm test"] });
  });

  it("adds a trimmed check and refuses a duplicate", () => {
    const { onChange } = mount();
    fireEvent.change(commandInput(), { target: { value: "  cargo test  " } });
    fireEvent.click(screen.getByRole("button", { name: "Add check" }));
    expect(onChange).toHaveBeenCalledWith({ ...contract, checks: ["npm test", "npm run lint", "cargo test"] });
    fireEvent.change(commandInput(), { target: { value: "npm test" } });
    fireEvent.click(screen.getByRole("button", { name: "Add check" }));
    expect(screen.getByRole("alert")).toHaveTextContent("That check is already in the list.");
  });

  it("sets the changed-files limit, keeping digits only", () => {
    const { onChange } = mount();
    fireEvent.change(screen.getByRole("textbox", { name: "Most files changed" }), { target: { value: "1a2" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...contract, maxChangedFiles: 12 });
  });

  it("clears the changed-files limit", () => {
    const { onChange } = mount({ contract: { ...contract, maxChangedFiles: 12 } });
    fireEvent.change(screen.getByRole("textbox", { name: "Most files changed" }), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...contract, maxChangedFiles: null });
  });

  it("starts off for a workspace without a contract and turns on", () => {
    const { onChange } = mount({ contract: undefined });
    const toggle = screen.getByRole("switch", { name: "Check work before it counts as done" });
    expect(toggle).not.toBeChecked();
    expect(commandInput()).toBeDisabled();
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith({ enabled: true, checks: [], maxChangedFiles: null, protectedUntouched: true, noNewBrowserErrors: false });
  });

  it("turns the browser-errors check on", () => {
    const { onChange } = mount();
    fireEvent.click(screen.getByRole("switch", { name: "No new browser errors" }));
    expect(onChange).toHaveBeenCalledWith({ ...contract, noNewBrowserErrors: true });
  });

  it("asks for a workspace when none is open", () => {
    mount({ workspaceName: undefined });
    expect(screen.getByText("No workspace is open.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

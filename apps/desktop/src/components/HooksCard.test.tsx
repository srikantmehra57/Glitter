import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { HooksCard } from "./HooksCard";
import type { UserHook } from "../lib/types";

const hooks: UserHook[] = [
  { tool: "edit_file", command: "npm run format" },
  { tool: "*", command: "echo done" },
];

function mount(props: Partial<Parameters<typeof HooksCard>[0]> = {}) {
  const onChange = vi.fn();
  render(<HooksCard hooks={hooks} onChange={onChange} {...props} />);
  return { onChange };
}

const toolInput = () => screen.getByRole("textbox", { name: "Tool to run a hook after" });
const commandInput = () => screen.getByRole("textbox", { name: "Command to run after the tool" });

describe("HooksCard", () => {
  it("shows the hooks and removes one without disturbing the rest", () => {
    const { onChange } = mount();
    expect(screen.getByText(/npm run format/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove hook after edit_file" }));
    expect(onChange).toHaveBeenCalledWith([{ tool: "*", command: "echo done" }]);
  });

  it("adds a trimmed hook and clears the fields", () => {
    const { onChange } = mount();
    fireEvent.change(toolInput(), { target: { value: "  write_file  " } });
    fireEvent.change(commandInput(), { target: { value: "  npm test  " } });
    fireEvent.click(screen.getByRole("button", { name: "Add hook" }));
    expect(onChange).toHaveBeenCalledWith([...hooks, { tool: "write_file", command: "npm test" }]);
    expect(toolInput()).toHaveValue("");
    expect(commandInput()).toHaveValue("");
  });

  it("refuses an empty command or a duplicate inline", () => {
    const { onChange } = mount();
    fireEvent.change(toolInput(), { target: { value: "bash" } });
    fireEvent.click(screen.getByRole("button", { name: "Add hook" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Write the command/);
    fireEvent.change(commandInput(), { target: { value: "npm run format" } });
    fireEvent.change(toolInput(), { target: { value: "edit_file" } });
    fireEvent.click(screen.getByRole("button", { name: "Add hook" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/already in the list/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows a sync error with a retry action", () => {
    const onRetry = vi.fn();
    mount({ syncError: "Could not apply the hooks.", onRetry });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not apply the hooks.");
    fireEvent.click(screen.getByRole("button", { name: "Retry applying hooks" }));
    expect(onRetry).toHaveBeenCalled();
  });
});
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

  it("adds a pre-tool hook with its timing, and lists it under Before tools", () => {
    const { onChange } = mount({ hooks: [] });
    fireEvent.change(screen.getByRole("combobox", { name: "Run the hook before or after the tool" }), { target: { value: "pre" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Tool to run a hook before" }), { target: { value: "bash" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Command to run before the tool" }), { target: { value: "exit 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add hook" }));
    expect(onChange).toHaveBeenCalledWith([{ tool: "bash", command: "exit 2", when: "pre" }]);
  });

  it("removes a pre-tool hook with its own label", () => {
    const pre: UserHook[] = [{ tool: "bash", command: "exit 2", when: "pre" }];
    const { onChange } = mount({ hooks: pre });
    expect(screen.getByText(/Before bash/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove hook before bash" }));
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("shows a sync error with a retry action", () => {
    const onRetry = vi.fn();
    mount({ syncError: "Could not apply the hooks.", onRetry });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not apply the hooks.");
    fireEvent.click(screen.getByRole("button", { name: "Retry applying hooks" }));
    expect(onRetry).toHaveBeenCalled();
  });
});
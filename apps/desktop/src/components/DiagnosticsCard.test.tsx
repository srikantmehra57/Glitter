import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DiagnosticsCard } from "./DiagnosticsCard";
import type { DiagnosticsSettings } from "../lib/types";

const settings: DiagnosticsSettings = {
  enabled: true,
  rules: [
    { extensions: [".ts", ".tsx"], command: "npm run typecheck" },
    { extensions: [".py"], command: "ruff check" },
  ],
};

function mount(props: Partial<Parameters<typeof DiagnosticsCard>[0]> = {}) {
  const onChange = vi.fn();
  render(<DiagnosticsCard diagnostics={settings} onChange={onChange} {...props} />);
  return { onChange };
}

const extensionsInput = () => screen.getByRole("textbox", { name: "File extensions, separated by commas" });
const commandInput = () => screen.getByRole("textbox", { name: "Diagnostics command" });

describe("DiagnosticsCard", () => {
  it("shows the rules and removes one without disturbing the rest", () => {
    const { onChange } = mount();
    expect(screen.getByText(/npm run typecheck/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove diagnostics for .py" }));
    expect(onChange).toHaveBeenCalledWith({ ...settings, rules: [{ extensions: [".ts", ".tsx"], command: "npm run typecheck" }] });
  });

  it("toggles the enabled state", () => {
    const { onChange } = mount();
    fireEvent.click(screen.getByRole("switch", { name: "Run diagnostics after edits" }));
    expect(onChange).toHaveBeenCalledWith({ ...settings, enabled: false });
  });

  it("adds a trimmed rule with lowercased extensions and clears the fields", () => {
    const { onChange } = mount();
    fireEvent.change(extensionsInput(), { target: { value: " .GO , .rs " } });
    fireEvent.change(commandInput(), { target: { value: "  go vet ./...  " } });
    fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
    expect(onChange).toHaveBeenCalledWith({ ...settings, rules: [...settings.rules, { extensions: [".go", ".rs"], command: "go vet ./..." }] });
    expect(extensionsInput()).toHaveValue("");
    expect(commandInput()).toHaveValue("");
  });

  it("refuses a missing command or a duplicate inline", () => {
    const { onChange } = mount();
    fireEvent.change(extensionsInput(), { target: { value: ".ts" } });
    fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Write the command/);
    fireEvent.change(commandInput(), { target: { value: "npm run typecheck" } });
    fireEvent.change(extensionsInput(), { target: { value: ".TS, .tsx" } });
    fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/already in the list/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("disables the form when the feature is off and shows a sync error with retry", () => {
    const onRetry = vi.fn();
    mount({ diagnostics: { enabled: false, rules: [] }, syncError: "Could not apply the diagnostics.", onRetry });
    expect(extensionsInput()).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not apply the diagnostics.");
    fireEvent.click(screen.getByRole("button", { name: "Retry applying diagnostics" }));
    expect(onRetry).toHaveBeenCalled();
  });
});

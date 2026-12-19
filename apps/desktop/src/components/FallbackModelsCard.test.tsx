import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { FallbackModelsCard } from "./FallbackModelsCard";

const entries = [
  { providerId: "anthropic", model: "claude-sonnet-5", displayName: "Claude Sonnet 5", source: "user" as const, addedAt: "2026-01-01" },
  { providerId: "openai", model: "gpt-5", displayName: "GPT-5", source: "user" as const, addedAt: "2026-01-01" },
  { providerId: "xai", model: "grok-4", displayName: "Grok 4", source: "user" as const, addedAt: "2026-01-01" },
];

describe("FallbackModelsCard", () => {
  it("adds from SelectMenu, reorders and removes fallback models", () => {
    const onChange = vi.fn();
    const view = render(<FallbackModelsCard entries={entries} value={[]} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Add a fallback model" }));
    const listbox = screen.getByRole("listbox", { name: "Add a fallback model" });
    fireEvent.click(within(listbox).getByRole("option", { name: /Claude Sonnet 5/ }));
    expect(onChange).toHaveBeenCalledWith(["anthropic/claude-sonnet-5"]);

    view.rerender(<FallbackModelsCard entries={entries} value={["anthropic/claude-sonnet-5", "openai/gpt-5"]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Move openai/gpt-5 up" }));
    expect(onChange).toHaveBeenLastCalledWith(["openai/gpt-5", "anthropic/claude-sonnet-5"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove anthropic/claude-sonnet-5" }));
    expect(onChange).toHaveBeenLastCalledWith(["openai/gpt-5"]);
  });

  it("filters out disconnected providers and flags stale chain entries", () => {
    const onChange = vi.fn();
    const configured = new Set(["anthropic"]);
    render(
      <FallbackModelsCard
        entries={entries}
        configuredProviderIds={configured}
        value={["openai/gpt-5", "anthropic/retired-model"]}
        onChange={onChange}
      />,
    );

    expect(screen.getByText("Provider disconnected")).toBeInTheDocument();
    expect(screen.getByText("Not in your library")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add a fallback model" }));
    const listbox = screen.getByRole("listbox", { name: "Add a fallback model" });
    expect(within(listbox).getByRole("option", { name: /Claude Sonnet 5/ })).toBeInTheDocument();
    expect(within(listbox).queryByRole("option", { name: /GPT-5/ })).not.toBeInTheDocument();
    expect(within(listbox).queryByRole("option", { name: /Grok 4/ })).not.toBeInTheDocument();
  });
});

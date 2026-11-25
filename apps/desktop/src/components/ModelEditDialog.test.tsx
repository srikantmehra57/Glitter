import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { resetStore, seedStore } from "../test/store";
import { ModelEditDialog } from "./ModelEditDialog";
import type { UserModelEntry } from "../lib/types";

const PROVIDERS = [
  { id: "custom-1", name: "Work gateway", detail: "", custom: true },
  { id: "anthropic", name: "Anthropic", detail: "" },
];

describe("model edit dialog", () => {
  beforeEach(() => {
    resetStore();
  });

  it("adds a model with the provider's reported details filled in from the suggestion", async () => {
    const fetchProviderModels = vi.fn(async () => [
      { modelId: "custom-1/glm-5.3", providerId: "custom-1", displayLabel: "GLM 5.3", contextLimit: 200000, outputLimit: 32000, reasoningEfforts: ["low", "high"] as UserModelEntry["efforts"], defaultReasoningEffort: "high" as const, images: true, cost: { input: "3", output: "15", currency: "USD" } },
    ]);
    const putModelEntry = vi.fn(async () => {});
    seedStore({ fetchProviderModels, putModelEntry });
    const onClose = vi.fn();
    render(<ModelEditDialog request={{ entry: null }} providers={PROVIDERS} onClose={onClose} />);

    // Smart configuration is on: the suggestion fills the reported details.
    expect(screen.getByRole("switch", { name: /Smart configuration/ })).toHaveAttribute("aria-checked", "true");
    const suggestion = await screen.findByRole("button", { name: /GLM 5.3/ });
    fireEvent.click(suggestion);
    expect(screen.getByLabelText("Model ID")).toHaveValue("glm-5.3");
    expect(screen.getByLabelText(/Context window/)).toHaveValue("200000");
    expect(screen.getByLabelText("Max output tokens")).toHaveValue("32000");
    fireEvent.click(screen.getByText("Advanced settings"));
    expect(screen.getByLabelText("Name in the picker (optional)")).toHaveValue("GLM 5.3");
    expect(screen.getByRole("button", { name: /^High \(default\)$/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Low$/ })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "Add model" }));
    await vi.waitFor(() => expect(putModelEntry).toHaveBeenCalledWith(expect.objectContaining({
      providerId: "custom-1",
      model: "glm-5.3",
      displayName: "GLM 5.3",
      contextWindow: 200000,
      maxOutputTokens: 32000,
      efforts: ["low", "high"],
      defaultEffort: "high",
      effortSource: "fetched",
    })));
    expect(onClose).toHaveBeenCalled();
  });

  it("with smart configuration off, a suggestion sets only the id", async () => {
    const putModelEntry = vi.fn(async () => {});
    seedStore({
      putModelEntry,
      fetchProviderModels: vi.fn(async () => [{ modelId: "custom-1/glm-5.3", providerId: "custom-1", displayLabel: "GLM 5.3", contextLimit: 200000 }]),
    });
    render(<ModelEditDialog request={{ entry: null }} providers={PROVIDERS} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("switch", { name: /Smart configuration/ }));
    expect(screen.getByRole("switch", { name: /Smart configuration/ })).toHaveAttribute("aria-checked", "false");
    fireEvent.click(await screen.findByRole("button", { name: /GLM 5.3/ }));
    expect(screen.getByLabelText("Model ID")).toHaveValue("glm-5.3");
    expect(screen.getByLabelText(/Context window/)).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Add model" }));
    await vi.waitFor(() => expect(putModelEntry).toHaveBeenCalledWith(expect.objectContaining({ model: "glm-5.3", contextWindow: null })));
  });

  it("offers the whole listing and preserves vendor paths when selecting a gateway model", async () => {
    const putModelEntry = vi.fn(async () => {});
    seedStore({
      putModelEntry,
      fetchProviderModels: vi.fn(async () => Array.from({ length: 12 }, (_, i) => ({
        modelId: `custom-1/vendor/model-${i}`, providerId: "custom-1", displayLabel: `Vendor model ${i}`,
      }))),
    });
    render(<ModelEditDialog request={{ entry: null, providerId: "custom-1" }} providers={PROVIDERS} onClose={vi.fn()} />);
    const last = await screen.findByRole("button", { name: /Vendor model 11/ });
    expect(within(screen.getByRole("list", { name: "Model suggestions" })).getAllByRole("button")).toHaveLength(12);
    fireEvent.click(last);
    expect(screen.getByLabelText("Model ID")).toHaveValue("vendor/model-11");
    fireEvent.click(screen.getByRole("button", { name: "Add model" }));
    await vi.waitFor(() => expect(putModelEntry).toHaveBeenCalledWith(expect.objectContaining({ providerId: "custom-1", model: "vendor/model-11" })));
  });

  it("does not reset typed values on provider status rerenders, and clears metadata for a different id", async () => {
    seedStore({ fetchProviderModels: vi.fn(async () => [{ modelId: "custom-1/first", providerId: "custom-1", contextLimit: 12345, displayLabel: "First" }]) });
    const request = { entry: null };
    const view = render(<ModelEditDialog request={request} providers={PROVIDERS} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /First/ }));
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "different" } });
    view.rerender(<ModelEditDialog request={request} providers={[...PROVIDERS]} onClose={vi.fn()} />);
    expect(screen.getByLabelText("Model ID")).toHaveValue("different");
    expect(screen.getByLabelText(/Context window/)).toHaveValue("");
    expect(screen.getByLabelText(/Context window/)).toHaveAttribute("placeholder", "Automatic");
    expect(screen.getByLabelText("Max output tokens")).toHaveValue("");
    expect(screen.getByLabelText("Max output tokens")).toHaveAttribute("placeholder", "Automatic");
  });

  it("edits a model's own metadata: context window, output cap, effort levels and modalities", async () => {
    const putModelEntry = vi.fn(async () => {});
    seedStore({ putModelEntry });
    const entry: UserModelEntry = {
      providerId: "anthropic", model: "claude-x", displayName: "Claude X",
      contextWindow: 200000, maxOutputTokens: 16000, efforts: ["low", "high"], defaultEffort: "high",
      images: true, documents: null, video: null, source: "user", addedAt: "2026-01-01T00:00:00Z",
    };
    render(<ModelEditDialog request={{ entry }} providers={PROVIDERS} onClose={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "Edit model" })).toBeInTheDocument();
    expect(screen.getByLabelText("Max output tokens")).toHaveValue("16000");
    fireEvent.change(screen.getByLabelText(/Context window/), { target: { value: "1000000" } });
    fireEvent.change(screen.getByLabelText("Max output tokens"), { target: { value: "64000" } });
    // Removing the default level clears it; a new one can be picked after.
    fireEvent.click(screen.getByRole("button", { name: /^High \(default\)$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Low$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Max$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Document support" }));
    fireEvent.click(within(screen.getByRole("listbox", { name: "Document support" })).getByRole("option", { name: "Not supported" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await vi.waitFor(() => expect(putModelEntry).toHaveBeenCalledWith(expect.objectContaining({
      providerId: "anthropic",
      model: "claude-x",
      contextWindow: 1000000,
      maxOutputTokens: 64000,
      efforts: ["high", "max"],
      effortSource: "user",
      documents: false,
    })));
  });

  it("refuses a model id with whitespace and a context window that is not a number", async () => {
    const putModelEntry = vi.fn(async () => {});
    seedStore({ putModelEntry, fetchProviderModels: vi.fn(async () => []) });
    render(<ModelEditDialog request={{ entry: null }} providers={PROVIDERS} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "two words" } });
    expect(screen.getByRole("button", { name: "Add model" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "ok-model" } });
    expect(screen.getByRole("button", { name: "Add model" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/Context window/), { target: { value: "abc" } });
    expect(screen.getByRole("button", { name: "Add model" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Add model" }));
    await vi.waitFor(() => expect(putModelEntry).toHaveBeenCalledWith(expect.objectContaining({ model: "ok-model", contextWindow: null })));
  });

  it("resets the form back to a blank addition", async () => {
    seedStore({ fetchProviderModels: vi.fn(async () => [{ modelId: "custom-1/glm-5.3", providerId: "custom-1", contextLimit: 200000, displayLabel: "GLM 5.3" }]) });
    render(<ModelEditDialog request={{ entry: null }} providers={PROVIDERS} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /GLM 5.3/ }));
    expect(screen.getByLabelText("Model ID")).toHaveValue("glm-5.3");
    fireEvent.click(screen.getByRole("button", { name: "Reset form" }));
    expect(screen.getByLabelText("Model ID")).toHaveValue("");
    expect(screen.getByLabelText(/Context window/)).toHaveValue("");
  });

  it("preserves manually typed metadata when fixing a typo in a custom Model ID", async () => {
    seedStore({ fetchProviderModels: vi.fn(async () => []) });
    render(<ModelEditDialog request={{ entry: null }} providers={PROVIDERS} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "my-modl" } });
    fireEvent.change(screen.getByLabelText(/Context window/), { target: { value: "128000" } });
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "my-model" } });
    expect(screen.getByLabelText(/Context window/)).toHaveValue("128000");
  });

  it("applies window presets, custom pricing, tests reply inline, and keeps adding with Save & add another", async () => {
    const putModelEntry = vi.fn(async () => {});
    const testModel = vi.fn(async () => ({ latencyMs: 420, firstTokenMs: 180, reply: "pong" }));
    seedStore({ fetchProviderModels: vi.fn(async () => []), putModelEntry, testModel });
    const onClose = vi.fn();
    render(<ModelEditDialog request={{ entry: null, providerId: "anthropic" }} providers={PROVIDERS} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "claude-custom" } });
    fireEvent.click(within(screen.getByRole("group", { name: "Quick context sizes" })).getByRole("button", { name: "200K" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Output cap presets" })).getByRole("button", { name: "32K" }));
    fireEvent.click(screen.getByText("Advanced settings"));
    fireEvent.change(screen.getByLabelText("Input price"), { target: { value: "3.5" } });
    fireEvent.change(screen.getByLabelText("Output price"), { target: { value: "14" } });

    fireEvent.click(screen.getByRole("button", { name: "Test reply" }));
    expect(await screen.findByText("420 ms")).toBeInTheDocument();
    expect(testModel).toHaveBeenCalledWith("harness", { modelId: "anthropic/claude-custom", providerId: "anthropic" });

    fireEvent.click(screen.getByRole("button", { name: /Save & add another/ }));
    await vi.waitFor(() => expect(putModelEntry).toHaveBeenCalledWith(expect.objectContaining({
      providerId: "anthropic",
      model: "claude-custom",
      contextWindow: 200000,
      maxOutputTokens: 32768,
      cost: { input: "3.5", output: "14", currency: "USD" },
    })));
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByText("Added claude-custom")).toBeInTheDocument();
    expect(screen.getByLabelText("Model ID")).toHaveValue("");
  });

  it("supports Multi-add batch selection and saving from the provider catalog", async () => {
    const putModelEntry = vi.fn(async () => {});
    seedStore({
      putModelEntry,
      fetchProviderModels: vi.fn(async () => [
        { modelId: "anthropic/m-1", providerId: "anthropic", displayLabel: "Model One", contextLimit: 200000 },
        { modelId: "anthropic/m-2", providerId: "anthropic", displayLabel: "Model Two", contextLimit: 128000 },
      ]),
    });
    render(<ModelEditDialog request={{ entry: null, providerId: "anthropic" }} providers={PROVIDERS} onClose={vi.fn()} />);

    const multi = await screen.findByRole("button", { name: "Multi-add" });
    fireEvent.click(multi);
    fireEvent.click(screen.getByRole("button", { name: /Model One/ }));
    fireEvent.click(screen.getByRole("button", { name: /Model Two/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add 2 selected" }));

    await vi.waitFor(() => expect(putModelEntry).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Added 2 models")).toBeInTheDocument();
  });
});

import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DEFAULT_SETTINGS, type Settings, type UserModelEntry } from "../lib/types";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";
import { ModelsPage } from "./ModelsProviders";

const opened = vi.hoisted(() => ({ openUrl: vi.fn(async () => {}) }));
vi.mock("../lib/bridge", async (original) => ({ ...(await original<typeof import("../lib/bridge")>()), openUrl: opened.openUrl }));

const noop = vi.fn();
const entry = (providerId: string, model: string, displayName?: string): UserModelEntry => ({ providerId, model, displayName, source: "user", addedAt: "2026-01-01T00:00:00Z" });

/** The page with a working sub-page stack, as the Settings shell drives it. */
function Models({ draft = DEFAULT_SETTINGS, edit = noop, stack: initial = [] }: { draft?: Settings; edit?: (patch: Partial<Settings>) => void; stack?: string[] }) {
  const [stack, setStack] = useState(initial);
  return <>
    <output data-testid="stack">{stack.join(" > ")}</output>
    <ModelsPage draft={draft} edit={edit} view={stack.length ? stack[stack.length - 1] : null} push={(page) => setStack((all) => [...all, page])} replace={setStack} notify={noop} />
  </>;
}
const stack = () => screen.getByTestId("stack").textContent;

describe("Settings → Models", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ providerStatus: [], refreshModels: vi.fn(async () => {}), refreshModelLibrary: vi.fn(async () => {}), confirm: vi.fn(async () => true) });
  });

  it("explains retired hide switches once without discarding their import exclusions", () => {
    const edit = vi.fn();
    const migration = { models: ["openai/hidden"], providers: ["anthropic"], acknowledged: false };
    const { rerender } = render(<Models draft={{ ...DEFAULT_SETTINGS, modelLibraryMigration: migration }} edit={edit} />);
    expect(screen.getByText("Your model library replaces hide switches")).toBeInTheDocument();
    expect(screen.getByText(/Hidden models and providers stay out of automatic imports/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(edit).toHaveBeenCalledWith({ modelLibraryMigration: { ...migration, acknowledged: true } });
    rerender(<Models draft={{ ...DEFAULT_SETTINGS, modelLibraryMigration: { ...migration, acknowledged: true } }} edit={edit} />);
    expect(screen.queryByText("Your model library replaces hide switches")).not.toBeInTheDocument();
  });

  it("does not claim to restore hide preferences that an earlier build already removed", () => {
    render(<Models draft={{ ...DEFAULT_SETTINGS, modelLibraryMigration: { models: [], providers: [], acknowledged: false } }} />);
    expect(screen.getByText(/Previous hide choices are not available/)).toBeInTheDocument();
    expect(screen.queryByText(/Hidden models and providers stay out/)).not.toBeInTheDocument();
  });

  it("keeps the page short: providers, what new threads start with, then one row per deeper setting", () => {
    render(<Models />);
    const headings = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    expect(headings.indexOf("Providers")).toBeLessThan(headings.indexOf("New threads"));
    for (const name of [/Fallback models/, /Orchestrator/, /Web search/]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Fallback models.*Off/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Orchestrator/ }));
    expect(stack()).toBe("orchestrator");
  });

  it("connects a provider from the gallery and lands on its page", async () => {
    render(<Models />);
    fireEvent.click(screen.getByRole("button", { name: "Connect your first provider" }));
    expect(stack()).toBe("add-provider");
    fireEvent.click(screen.getByRole("button", { name: /NVIDIA NIM/ }));
    expect(stack()).toBe("add-provider > connect:nvidia");
    expect(screen.getByRole("heading", { name: "Connect NVIDIA NIM" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Get a key at build\.nvidia\.com/ }));
    expect(opened.openUrl).toHaveBeenCalledWith("https://build.nvidia.com/settings/api-keys");

    const form = screen.getByRole("form", { name: "Connection settings" });
    const field = within(form).getByLabelText("API key");
    expect(field).toHaveAttribute("placeholder", "nvapi-…");
    expect(field).toHaveAttribute("type", "password");
    // A hosted provider's address is fixed and read-only.
    expect(within(form).getByLabelText(/Base URL/)).toHaveAttribute("readonly");
    fireEvent.change(field, { target: { value: "nvapi-secret-5678" } });
    fireEvent.click(within(form).getByRole("button", { name: "Show API key" }));
    expect(within(form).getByLabelText("API key")).toHaveAttribute("type", "text");
    fireEvent.click(within(form).getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(stack()).toBe("provider:nvidia"));
    expect(screen.getByRole("heading", { name: "NVIDIA NIM" })).toBeInTheDocument();
    expect(screen.getByText(/Connected · .*Key ••••5678/)).toBeInTheDocument();
    // The saved key is masked and Save waits for an edit.
    const editForm = screen.getByRole("form", { name: "Connection settings" });
    expect(within(editForm).getByLabelText("API key").getAttribute("placeholder")).toContain("••••5678");
    expect(within(editForm).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(document.body.textContent).not.toContain("nvapi-secret");
  });

  it("connects Meta Model API from the Labs gallery", async () => {
    render(<Models stack={["add-provider"]} />);
    const categories = screen.getByRole("radiogroup", { name: "Provider categories" });
    fireEvent.click(within(categories).getByRole("radio", { name: "Labs" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search providers" }), { target: { value: "muse" } });
    fireEvent.click(screen.getByRole("button", { name: /Meta Model API/ }));

    const form = screen.getByRole("form", { name: "Connection settings" });
    expect(within(form).getByLabelText(/Base URL/)).toHaveValue("https://api.meta.ai/v1");
    fireEvent.change(within(form).getByLabelText("API key"), { target: { value: "LLM_1234_test-key" } });
    fireEvent.click(within(form).getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(stack()).toBe("provider:meta"));
    expect(screen.getByRole("heading", { name: "Meta Model API" })).toBeInTheDocument();
  });

  it("adds a named custom endpoint, edits its address, and removes it", async () => {
    render(<Models stack={["add-provider"]} />);
    fireEvent.click(screen.getByRole("button", { name: /Custom endpoint/ }));
    expect(stack()).toBe("add-provider > connect:custom");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Work gateway" } });
    fireEvent.click(screen.getByRole("button", { name: "API format" }));
    fireEvent.click(screen.getByRole("option", { name: "Anthropic — Messages" }));
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://gateway.work.example/v1" } });
    fireEvent.change(within(screen.getByRole("form", { name: "Connection settings" })).getByLabelText("API key"), { target: { value: "gw-secret-9012" } });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));

    expect(await screen.findByRole("heading", { name: "Work gateway" })).toBeInTheDocument();
    expect(stack()).toMatch(/^provider:/);

    // Changing the address of a keyed endpoint warns that the key clears, without trapping Save.
    const form = screen.getByRole("form", { name: "Connection settings" });
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("Base URL"), { target: { value: "http://localhost:8000/v1" } });
    expect(within(form).getByText(/Changing the address clears the saved key/)).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Save" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Remove Work gateway" }));
    await waitFor(() => expect(stack()).toBe(""));
    expect(screen.queryByRole("button", { name: /Work gateway/ })).not.toBeInTheDocument();
  });

  it("filters the gallery by category", () => {
    render(<Models stack={["add-provider"]} />);
    const categories = screen.getByRole("radiogroup", { name: "Provider categories" });
    fireEvent.click(within(categories).getByRole("radio", { name: "Local" }));
    expect(screen.getByRole("button", { name: /Ollama/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Anthropic/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Custom endpoint/ })).toBeNull();
  });

  it("lists each connected provider with its model count, and flags one with none", () => {
    seedStore({
      providerStatus: [
        { id: "openai", configured: true, keyHint: null, baseUrl: null },
        { id: "anthropic", configured: true, keyHint: null, baseUrl: null },
        { id: "kilo", configured: false, keyHint: null, baseUrl: null },
      ],
      modelLibrary: [entry("anthropic", "two", "Two"), entry("anthropic", "three", "Three")],
      models: [],
    });
    render(<Models />);
    expect(screen.getByRole("button", { name: /Anthropic.*2 models/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /OpenAI.*Add a model/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Kilo/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a provider" })).toBeInTheDocument();
  });

  it("shows a provider's models with their default and fallback marks, and keeps test results", async () => {
    const testModel = vi.fn(async () => ({ latencyMs: 450, firstTokenMs: 210, reply: "ready" }));
    seedStore({
      providerStatus: [{ id: "anthropic", configured: true, keyHint: null, baseUrl: null }],
      modelLibrary: [entry("anthropic", "two", "Two"), entry("anthropic", "three", "Three")],
      models: [],
      testModel,
    });
    render(<Models draft={{ ...DEFAULT_SETTINGS, defaultModel: "anthropic/two", harnessFallbacks: ["anthropic/three"] }} stack={["provider:anthropic"]} />);
    const models = screen.getByRole("region", { name: "Models" });
    expect(within(models).getByText("Default")).toBeInTheDocument();
    expect(within(models).getByText("Fallback 1")).toBeInTheDocument();
    fireEvent.click(within(models).getByRole("button", { name: "Test Three" }));
    expect(await within(models).findByText("450 ms")).toBeInTheDocument();

    fireEvent.click(within(models).getByRole("button", { name: "Add model" }));
    expect(screen.getByRole("button", { name: "Provider" })).toHaveTextContent("Anthropic");
  });

  it("keeps model metadata visible when a reply test fails", async () => {
    seedStore({
      providerStatus: [{ id: "openai", configured: true, keyHint: null, baseUrl: null }],
      modelLibrary: [{ ...entry("openai", "gpt-5", "GPT-5"), contextWindow: 400000 }],
      models: [],
      testModel: vi.fn(async () => { throw new Error("Rate limit reached"); }),
    });
    render(<Models stack={["provider:openai"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Test GPT-5" }));
    expect(await screen.findByText("No reply")).toBeInTheDocument();
    expect(screen.getByText(/400K context/)).toBeInTheDocument();
    expect(screen.getByText(/Rate limit reached/)).toBeInTheDocument();
  });

  it("drops a removed model from the list at once", async () => {
    seedStore({
      providerStatus: [{ id: "openai", configured: true, keyHint: null, baseUrl: null }],
      modelLibrary: [entry("openai", "one", "One"), entry("openai", "two", "Two")],
      models: [],
      removeModelEntry: vi.fn(async (modelId: string) => {
        useAppStore.setState((state) => ({ modelLibrary: (state.modelLibrary ?? []).filter((item) => `${item.providerId}/${item.model}` !== modelId) }));
      }),
    });
    render(<Models stack={["provider:openai"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove One" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Edit One" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Edit Two" })).toBeInTheDocument();
  });

  it("makes a model the default in one click and adds another from the provider's catalog", async () => {
    const edit = vi.fn();
    const putModelEntry = vi.fn(async () => {});
    const fetchProviderModels = vi.fn(async () => [
      { modelId: "openai/gpt-5.5", providerId: "openai", displayLabel: "GPT-5.5", contextLimit: 400000, cost: { input: "2", output: "8", currency: "USD" } },
    ]);
    seedStore({
      providerStatus: [{ id: "openai", configured: true, keyHint: "••••1234", baseUrl: null, name: null, wire: null }],
      modelLibrary: [entry("openai", "gpt-5", "GPT-5")],
      putModelEntry,
      fetchProviderModels,
    });
    render(<Models edit={edit} stack={["provider:openai"]} />);

    fireEvent.click(screen.getByRole("button", { name: "Set GPT-5 as default" }));
    expect(edit).toHaveBeenCalledWith({ defaultModel: "openai/gpt-5", defaultProviderId: "openai" });

    fireEvent.click(screen.getByRole("button", { name: "Browse catalog" }));
    const catalog = await screen.findByRole("region", { name: "OpenAI catalog" });
    expect(await within(catalog).findByText("GPT-5.5")).toBeInTheDocument();
    fireEvent.click(within(catalog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(putModelEntry).toHaveBeenCalledWith(expect.objectContaining({ providerId: "openai", model: "gpt-5.5", displayName: "GPT-5.5" })));
  });

  it("opens the model adder from a connected provider", () => {
    seedStore({ providerStatus: [{ id: "openai", configured: true, keyHint: "••••1234", baseUrl: null, name: null, wire: null }], modelLibrary: [] });
    render(<Models stack={["provider:openai"]} />);
    expect(screen.getByText("No models yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add model" }));
    expect(screen.getByRole("heading", { name: "Model adder" })).toBeInTheDocument();
  });
});

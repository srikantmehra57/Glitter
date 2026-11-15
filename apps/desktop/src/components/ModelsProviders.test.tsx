import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DEFAULT_SETTINGS, type UserModelEntry } from "../lib/types";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";
import { ModelsProviders } from "./ModelsProviders";

const opened = vi.hoisted(() => ({ openUrl: vi.fn(async () => {}) }));
vi.mock("../lib/bridge", async (original) => ({ ...(await original<typeof import("../lib/bridge")>()), openUrl: opened.openUrl }));

const noop = vi.fn();
const entry = (providerId: string, model: string, displayName?: string): UserModelEntry => ({ providerId, model, displayName, source: "user", addedAt: "2026-01-01T00:00:00Z" });

describe("models & providers panel", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ providerStatus: [], refreshModels: vi.fn(async () => {}), refreshModelLibrary: vi.fn(async () => {}), confirm: vi.fn(async () => true) });
  });

  it("explains retired hide switches once without discarding their import exclusions", () => {
    const edit = vi.fn();
    const migration = { models: ["openai/hidden"], providers: ["anthropic"], acknowledged: false };
    const { rerender } = render(<ModelsProviders draft={{ ...DEFAULT_SETTINGS, modelLibraryMigration: migration }} edit={edit} />);
    expect(screen.getByText("Your model library replaces hide switches")).toBeInTheDocument();
    expect(screen.getByText(/Hidden models and providers stay out of automatic imports/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(edit).toHaveBeenCalledWith({ modelLibraryMigration: { ...migration, acknowledged: true } });
    rerender(<ModelsProviders draft={{ ...DEFAULT_SETTINGS, modelLibraryMigration: { ...migration, acknowledged: true } }} edit={edit} />);
    expect(screen.queryByText("Your model library replaces hide switches")).not.toBeInTheDocument();
  });

  it("does not claim to restore hide preferences that an earlier build already removed", () => {
    render(<ModelsProviders draft={{ ...DEFAULT_SETTINGS, modelLibraryMigration: { models: [], providers: [], acknowledged: false } }} edit={noop} />);
    expect(screen.getByText(/Previous hide choices are not available/)).toBeInTheDocument();
    expect(screen.queryByText(/Hidden models and providers stay out/)).not.toBeInTheDocument();
  });

  it("connects a provider from the gallery, links to where a key is made, and shows only its mask", async () => {
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    fireEvent.click(screen.getByRole("button", { name: /NVIDIA NIM/ }));

    expect(screen.getByText(/hosted by NVIDIA/)).toBeInTheDocument();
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

    const rail = await screen.findByRole("navigation", { name: "Connected providers" });
    expect(within(rail).getByRole("button", { name: /NVIDIA NIM/ })).toBeInTheDocument();
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(within(screen.getByRole("form", { name: "Connection settings" })).getByLabelText("API key").getAttribute("placeholder")).toContain("••••5678");
    expect(document.body.textContent).not.toContain("nvapi-secret");
  });

  it("adds a named custom endpoint with its API type, then another beside it, and removes only one", async () => {
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    fireEvent.click(screen.getByRole("button", { name: /Create custom endpoint/ }));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Work gateway" } });
    fireEvent.click(screen.getByRole("button", { name: "API format" }));
    fireEvent.click(screen.getByRole("option", { name: "Anthropic — Messages" }));
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://gateway.work.example/v1" } });
    fireEvent.change(within(screen.getByRole("form", { name: "Connection settings" })).getByLabelText("API key"), { target: { value: "gw-secret-9012" } });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));

    const rail = await screen.findByRole("navigation", { name: "Connected providers" });
    expect(await within(rail).findByRole("button", { name: /Work gateway/ })).toBeInTheDocument();

    // A second endpoint lands under its own name; the first is untouched.
    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    fireEvent.click(screen.getByRole("button", { name: /Create custom endpoint/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "vLLM" } });
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "http://localhost:8000/v1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));
    expect(await within(rail).findByRole("button", { name: /vLLM/ })).toBeInTheDocument();
    expect(within(rail).getByRole("button", { name: /Work gateway/ })).toBeInTheDocument();

    // Removing one removes only that one.
    fireEvent.click(within(rail).getByRole("button", { name: /vLLM/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(within(rail).queryByRole("button", { name: /vLLM/ })).not.toBeInTheDocument());
    expect(within(rail).getByRole("button", { name: /Work gateway/ })).toBeInTheDocument();
  });

  it("shows an empty rail with the add-provider action and no model action", () => {
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    expect(screen.getByText("No providers connected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add model" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add provider" })).toBeEnabled();
  });

  it("shows only connected providers, scopes the model list to the selected one, and marks readiness", () => {
    seedStore({
      providerStatus: [
        { id: "openai", configured: true, keyHint: null, baseUrl: null },
        { id: "anthropic", configured: true, keyHint: null, baseUrl: null },
        { id: "kilo", configured: false, keyHint: null, baseUrl: null },
      ],
      modelLibrary: [entry("openai", "one", "One"), entry("anthropic", "two", "Two"), entry("anthropic", "three", "Three")],
      models: [],
    });
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    const rail = screen.getByRole("navigation", { name: "Connected providers" });
    expect(within(rail).getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByText("Kilo API")).not.toBeInTheDocument();
    // OpenAI has one model (ready dot); Anthropic has two.
    expect(within(rail).getByRole("button", { name: /OpenAI/ }).querySelector(".provider-dot.ready")).not.toBeNull();
    fireEvent.click(within(rail).getByRole("button", { name: /OpenAI/ }));
    expect(screen.getByRole("button", { name: "Edit One" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Two" })).not.toBeInTheDocument();
    fireEvent.click(within(rail).getByRole("button", { name: /Anthropic/ }));
    expect(screen.getByRole("button", { name: "Edit Two" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Three" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit One" })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Add model" })[0]);
    expect(screen.getByRole("button", { name: "Provider" })).toHaveTextContent("Anthropic");
  });

  it("flags a connected provider with no models as needing one", () => {
    seedStore({
      providerStatus: [{ id: "openai", configured: true, keyHint: null, baseUrl: null }],
      modelLibrary: [],
      models: [],
    });
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    const rail = screen.getByRole("navigation", { name: "Connected providers" });
    expect(within(rail).getByRole("button", { name: /OpenAI/ }).querySelector(".provider-dot.ready")).toBeNull();
    expect(screen.getByText("No models are configured")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add model" }).length).toBeGreaterThan(0);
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
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    expect(screen.getByRole("button", { name: "Edit One" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove One" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Edit One" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Edit Two" })).toBeInTheDocument();
  });

  it("opens the add-model dialog from a connected provider", async () => {
    seedStore({ providerStatus: [{ id: "openai", configured: true, keyHint: "••••1234", baseUrl: null, name: null, wire: null }] });
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    const add = await screen.findByRole("button", { name: "Add model" });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    expect(screen.getByRole("heading", { name: "Add model" })).toBeInTheDocument();
  });
});
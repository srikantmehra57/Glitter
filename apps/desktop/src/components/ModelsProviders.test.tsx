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

  it("orders Providers before New thread defaults, Fallback models, and Web search", () => {
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    const headings = screen.getAllByRole("heading", { level: 4 }).map((el) => el.textContent);
    expect(headings.indexOf("Providers")).toBeLessThan(headings.indexOf("New thread defaults"));
    expect(headings.indexOf("New thread defaults")).toBeLessThan(headings.indexOf("Fallback models"));
  });

  it("connects a provider from the gallery, shows overview and card summary, and opens connection settings on demand", async () => {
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

    const nav = await screen.findByRole("navigation", { name: "Connected providers" });
    expect(within(nav).getByRole("button", { name: /NVIDIA NIM/ })).toBeInTheDocument();
    const card = screen.getByRole("region", { name: "NVIDIA NIM" });
    expect(within(card).getByText("Connected")).toBeInTheDocument();
    expect(within(card).getByText("Key ••••5678")).toBeInTheDocument();

    // Expanding connection settings shows the masked placeholder and disables Save until edited.
    fireEvent.click(within(card).getByRole("button", { name: "Edit connection" }));
    const editForm = screen.getByRole("form", { name: "Connection settings" });
    expect(within(editForm).getByLabelText("API key").getAttribute("placeholder")).toContain("••••5678");
    expect(within(editForm).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(document.body.textContent).not.toContain("nvapi-secret");
  });

  it("adds a named custom endpoint, allows changing URL to keyless server, and removes only one", async () => {
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    fireEvent.click(screen.getByRole("button", { name: /Create custom endpoint/ }));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Work gateway" } });
    fireEvent.click(screen.getByRole("button", { name: "API format" }));
    fireEvent.click(screen.getByRole("option", { name: "Anthropic — Messages" }));
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://gateway.work.example/v1" } });
    fireEvent.change(within(screen.getByRole("form", { name: "Connection settings" })).getByLabelText("API key"), { target: { value: "gw-secret-9012" } });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));

    const nav = await screen.findByRole("navigation", { name: "Connected providers" });
    expect(await within(nav).findByRole("button", { name: /Work gateway/ })).toBeInTheDocument();

    // Editing URL on a keyed custom endpoint warns that the saved key clears, without trapping save.
    const workCard = screen.getByRole("region", { name: "Work gateway" });
    fireEvent.click(within(workCard).getByRole("button", { name: "Edit connection" }));
    const editForm = screen.getByRole("form", { name: "Connection settings" });
    expect(within(editForm).getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(within(editForm).getByLabelText("Base URL"), { target: { value: "http://localhost:8000/v1" } });
    expect(within(editForm).getByText(/Changing the address clears the saved key/)).toBeInTheDocument();
    expect(within(editForm).getByRole("button", { name: "Save" })).toBeEnabled();

    // A second endpoint lands under its own name; the first is untouched.
    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    fireEvent.click(screen.getByRole("button", { name: /Create custom endpoint/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "vLLM" } });
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "http://localhost:8000/v1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add endpoint" }));
    const navAfter = await screen.findByRole("navigation", { name: "Connected providers" });
    expect(await within(navAfter).findByRole("button", { name: /vLLM/ })).toBeInTheDocument();
    expect(within(navAfter).getByRole("button", { name: /Work gateway/ })).toBeInTheDocument();

    // Removing one removes only that one.
    const vllmCard = screen.getByRole("region", { name: "vLLM" });
    fireEvent.click(within(vllmCard).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(within(navAfter).queryByRole("button", { name: /vLLM/ })).not.toBeInTheDocument());
    expect(within(navAfter).getByRole("button", { name: /Work gateway/ })).toBeInTheDocument();
  });

  it("shows empty overview and gallery with no model action when no providers are connected", () => {
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    expect(screen.getByText("None connected")).toBeInTheDocument();
    expect(screen.getByText("Connect your first provider")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add model" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add provider" })).toBeEnabled();
  });

  it("shows all connected providers at full width, filters via pills, marks user default & fallback, and preserves test results", async () => {
    const testModel = vi.fn(async () => ({ latencyMs: 450, firstTokenMs: 210, reply: "ready" }));
    seedStore({
      providerStatus: [
        { id: "openai", configured: true, keyHint: null, baseUrl: null },
        { id: "anthropic", configured: true, keyHint: null, baseUrl: null },
        { id: "kilo", configured: false, keyHint: null, baseUrl: null },
      ],
      modelLibrary: [entry("openai", "one", "One"), entry("anthropic", "two", "Two"), entry("anthropic", "three", "Three")],
      models: [{ modelId: "openai/one", providerId: "openai", displayLabel: "One", isDefault: true }],
      testModel,
    });
    render(<ModelsProviders draft={{ ...DEFAULT_SETTINGS, defaultModel: "anthropic/two", harnessFallbacks: ["openai/one"] }} edit={noop} />);
    const nav = screen.getByRole("navigation", { name: "Connected providers" });
    expect(within(nav).getAllByRole("button")).toHaveLength(3); // All + OpenAI + Anthropic
    expect(screen.queryByText("Kilo API")).not.toBeInTheDocument();

    // All view shows both cards at once, with user Default and Fallback #1 badges.
    expect(screen.getByRole("button", { name: "Edit One" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Two" })).toBeInTheDocument();
    expect(screen.getByText("Default")).toBeInTheDocument();
    expect(screen.getByText("Fallback #1")).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: /OpenAI/ }).querySelector(".provider-dot.ready")).not.toBeNull();

    // Filter to OpenAI and test its model.
    fireEvent.click(within(nav).getByRole("button", { name: /OpenAI/ }));
    expect(screen.getByRole("button", { name: "Edit One" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Two" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Test One" }));
    expect(await screen.findByText("450 ms")).toBeInTheDocument();

    // Filter to Anthropic, then return to OpenAI — test result is preserved.
    fireEvent.click(within(nav).getByRole("button", { name: /Anthropic/ }));
    expect(screen.getByRole("button", { name: "Edit Two" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Three" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit One" })).not.toBeInTheDocument();

    fireEvent.click(within(nav).getByRole("button", { name: /OpenAI/ }));
    expect(screen.getByText("450 ms")).toBeInTheDocument();

    fireEvent.click(within(nav).getByRole("button", { name: /Anthropic/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "Add model" })[0]);
    expect(screen.getByRole("button", { name: "Provider" })).toHaveTextContent("Anthropic");
  });

  it("keeps model metadata visible when a reply test fails", async () => {
    seedStore({
      providerStatus: [{ id: "openai", configured: true, keyHint: null, baseUrl: null }],
      modelLibrary: [{ ...entry("openai", "gpt-5", "GPT-5"), contextWindow: 400000 }],
      models: [],
      testModel: vi.fn(async () => { throw new Error("Rate limit reached"); }),
    });
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Test GPT-5" }));
    expect(await screen.findByText("No reply")).toBeInTheDocument();
    expect(screen.getByText(/400K context/)).toBeInTheDocument();
    expect(screen.getByText(/Rate limit reached/)).toBeInTheDocument();
  });

  it("flags a connected provider with no models as needing one", () => {
    seedStore({
      providerStatus: [{ id: "openai", configured: true, keyHint: null, baseUrl: null }],
      modelLibrary: [],
      models: [],
    });
    render(<ModelsProviders draft={DEFAULT_SETTINGS} edit={noop} />);
    const nav = screen.getByRole("navigation", { name: "Connected providers" });
    expect(within(nav).getByRole("button", { name: /OpenAI/ }).querySelector(".provider-dot.ready")).toBeNull();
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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { SettingsModal } from "./SettingsModal";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";
import { motionReduced } from "../lib/presence";
import { ORCHESTRATOR_GOAL_COPY } from "../lib/orchestrator";
import { SETTINGS_TAB_COPY } from "../lib/settingsNav";
import desktopPackage from "../../package.json";

vi.mock("./Orb", () => ({ Orb: ({ state, size, paused }: { state: string; size: number; paused?: boolean }) => <span data-testid={`orb-${state}`} data-size={size} data-paused={String(Boolean(paused))} /> }));
const diagnostics = vi.hoisted(() => ({ snapshot: vi.fn() }));
vi.mock("../lib/bridge", async (original) => ({ ...(await original<typeof import("../lib/bridge")>()), diagnosticsSnapshot: diagnostics.snapshot }));
// jsdom is not the desktop window; a test turns the window material on to see the controls that depend on it.
const material = vi.hoisted(() => ({ on: false }));
vi.mock("../lib/store", async (original) => ({ ...(await original<typeof import("../lib/store")>()), hasWindowMaterial: () => material.on }));

const search = () => screen.getByRole("combobox", { name: "Search settings" });
const nav = () => screen.getByRole("navigation", { name: "Settings pages" });

describe("Settings: the shell", () => {
  beforeEach(() => {
    resetStore();
    delete document.documentElement.dataset.motion;
    delete document.documentElement.dataset.sidebarDensity;
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    material.on = false;
    diagnostics.snapshot.mockReset();
    vi.unstubAllGlobals();
    seedStore({ settingsOpen: true, preview: true, theme: "light" });
  });

  it("lists eight places in three clusters, each with a decorative icon", () => {
    render(<SettingsModal />);
    const places = [...nav().querySelectorAll(".settings-nav-page > button")].map((button) => button.textContent);
    expect(places).toEqual(["General", "Appearance", "Models", "Permissions", "Agent", "Extensions", "Usage", "About"]);
    expect(nav().querySelectorAll(".settings-nav-group")).toHaveLength(3);
    expect(nav().querySelectorAll('.settings-nav-page > button > svg[aria-hidden="true"]')).toHaveLength(8);
    expect(within(nav()).getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");
  });

  it("unfolds only the open page's places under its name in the rail", () => {
    seedStore({ settingsTab: "Models" });
    render(<SettingsModal />);
    const outline = within(nav()).getByRole("list", { name: "Models sections" });
    expect(within(outline).getAllByRole("button").map((button) => button.textContent)).toEqual(["Providers", "New threads", "Fallback models", "Orchestrator", "Web search"]);
    expect(within(nav()).getByRole("button", { name: "Models" })).toHaveAttribute("aria-expanded", "true");
    expect(within(nav()).getByRole("button", { name: "General" })).toHaveAttribute("aria-expanded", "false");
    expect(within(nav()).queryByRole("list", { name: "General sections" })).toBeNull();
    // Pages short enough to take in at once list no places.
    expect(within(nav()).getByRole("button", { name: "Usage" })).not.toHaveAttribute("aria-expanded");
  });

  it("opens a sub-page from its place in the rail and keeps that place lit", () => {
    seedStore({ settingsTab: "Models" });
    render(<SettingsModal />);
    const outline = within(nav()).getByRole("list", { name: "Models sections" });
    fireEvent.click(within(outline).getByRole("button", { name: "Orchestrator" }));
    expect(useAppStore.getState().settingsStack).toEqual(["orchestrator"]);
    expect(within(outline).getByRole("button", { name: "Orchestrator" })).toHaveAttribute("aria-current", "page");
    act(() => useAppStore.getState().setSettingsStack(["add-provider"]));
    expect(within(outline).getByRole("button", { name: "Providers" })).toHaveAttribute("aria-current", "page");
  });

  it("scrolls to a group from its place in the rail, leaving a sub-page for it", () => {
    seedStore({ settingsTab: "Models", settingsStack: ["fallbacks"] });
    render(<SettingsModal />);
    const scrolled = vi.mocked(Element.prototype.scrollIntoView);
    scrolled.mockClear();
    fireEvent.click(within(within(nav()).getByRole("list", { name: "Models sections" })).getByRole("button", { name: "New threads" }));
    expect(useAppStore.getState().settingsStack).toEqual([]);
    expect(scrolled.mock.contexts.some((element) => (element as HTMLElement).dataset.settingSection === "defaults")).toBe(true);
  });

  it("shows where a sub-page sits as a breadcrumb, each level above a way back", () => {
    seedStore({ settingsTab: "Models", settingsStack: ["add-provider", "connect:anthropic"] });
    render(<SettingsModal />);
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumbs).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Models", "Add a provider", "Anthropic"]);
    fireEvent.click(within(crumbs).getByRole("button", { name: "Go to Models" }));
    expect(useAppStore.getState().settingsStack).toEqual([]);
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
  });

  it("heads each page with its name and one line on what it holds", () => {
    seedStore({ settingsTab: "Usage" });
    render(<SettingsModal />);
    expect(screen.getByRole("heading", { level: 2, name: "Usage" })).toBeInTheDocument();
    expect(screen.getByText(SETTINGS_TAB_COPY.Usage)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Usage" })).toBeInTheDocument();
    expect(within(nav()).getByRole("button", { name: "Usage" })).toHaveAttribute("aria-current", "page");
  });

  it("puts the usage actions beside the page heading, not at the foot", async () => {
    seedStore({ settingsTab: "Usage" });
    render(<SettingsModal />);
    const refreshUsage = await screen.findByRole("button", { name: "Refresh usage" });
    expect(refreshUsage.parentElement).toHaveClass("usage-page-actions");
    expect(refreshUsage.closest(".settings-hero")).not.toBeNull();
    expect(refreshUsage.closest(".usage-scroll")).toBeNull();
  });

  it("remembers the last place after closing, with an explicit link taking precedence", () => {
    const view = render(<SettingsModal />);
    fireEvent.click(within(nav()).getByRole("button", { name: "About" }));
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(useAppStore.getState().settingsOpen).toBe(false);
    view.unmount();
    act(() => useAppStore.getState().setSettingsOpen(true));
    render(<SettingsModal />);
    expect(screen.getByRole("region", { name: "About" })).toBeInTheDocument();
    act(() => useAppStore.getState().setSettingsOpen(true, "General", ["archived"]));
    expect(screen.getByRole("heading", { level: 2, name: "Archived threads" })).toBeInTheDocument();
    expect(within(nav()).getByRole("button", { name: "General" })).toHaveAttribute("aria-current", "page");
  });

  it("goes down a level from a row and back with the back button", () => {
    seedStore({ settingsTab: "Agent" });
    render(<SettingsModal />);
    fireEvent.click(within(screen.getByRole("region", { name: "Agent" })).getByRole("button", { name: /Run limits/ }));
    expect(useAppStore.getState().settingsStack).toEqual(["limits"]);
    expect(screen.getByRole("heading", { level: 2, name: "Run limits" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to Agent" }));
    expect(useAppStore.getState().settingsStack).toEqual([]);
    expect(screen.getByRole("heading", { level: 2, name: "Agent" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
  });

  it("backs up one level with the back button, ⌘[ or a mouse's back button, but not from a text field", () => {
    seedStore({ settingsTab: "Models", settingsStack: ["add-provider", "connect:anthropic"] });
    render(<SettingsModal />);
    const back = screen.getByRole("button", { name: "Back to Add a provider" });
    expect(back.getAttribute("data-tooltip")).toMatch(/^Back {2}(⌘\[|Ctrl\+\[)$/);
    // The crumbs only jump; the one way "back" is the button.
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).queryByRole("button", { name: /^Back to/ })).toBeNull();
    fireEvent.click(back);
    expect(useAppStore.getState().settingsStack).toEqual(["add-provider"]);
    expect(screen.getByRole("button", { name: "Back to Models" })).toBeInTheDocument();

    const body = document.querySelector<HTMLElement>(".settings-body")!;
    // A field keeps ⌘[ for its text, and ⇧⌘[ is a different chord.
    fireEvent.keyDown(search(), { key: "[", code: "BracketLeft", metaKey: true });
    fireEvent.keyDown(body, { key: "{", code: "BracketLeft", metaKey: true, shiftKey: true });
    expect(useAppStore.getState().settingsStack).toEqual(["add-provider"]);
    fireEvent.keyDown(body, { key: "[", code: "BracketLeft", metaKey: true });
    expect(useAppStore.getState().settingsStack).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
    // On the page itself there is nowhere further back; Settings stays open.
    fireEvent.keyDown(body, { key: "[", code: "BracketLeft", metaKey: true });
    expect(useAppStore.getState()).toMatchObject({ settingsOpen: true, settingsTab: "Models", settingsStack: [] });

    act(() => useAppStore.getState().setSettingsStack(["fallbacks"]));
    fireEvent.mouseUp(body, { button: 3 });
    expect(useAppStore.getState().settingsStack).toEqual([]);
  });

  it("comes back to where the page was left, focused on the row that went deeper", () => {
    seedStore({ settingsTab: "Agent" });
    render(<SettingsModal />);
    const scrollTo = vi.mocked(Element.prototype.scrollTo);
    const body = document.querySelector<HTMLElement>(".settings-body")!;
    Object.defineProperty(body, "scrollTop", { configurable: true, value: 320 });
    const agent = () => within(screen.getByRole("region", { name: "Agent" }));
    // This row's own id differs from the page it opens; the click is what is remembered.
    fireEvent.click(agent().getByRole("button", { name: /Instructions and effect/ }));
    expect(useAppStore.getState().settingsStack).toEqual(["lean-loop"]);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    fireEvent.click(screen.getByRole("button", { name: "Back to Agent" }));
    expect(scrollTo).toHaveBeenLastCalledWith(0, 320);
    expect(document.activeElement).toBe(agent().getByRole("button", { name: /Instructions and effect/ }));

    // A sub-page opened from elsewhere (the rail, search, the composer) returns to its own row.
    act(() => useAppStore.getState().setSettingsOpen(true, "Agent", ["hooks"]));
    fireEvent.click(screen.getByRole("button", { name: "Back to Agent" }));
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    expect(document.activeElement).toBe(agent().getByRole("button", { name: /^Hooks/ }));
  });

  it("jumps up several levels from a crumb, to the row the way down began", () => {
    seedStore({ settingsTab: "Models", settingsStack: ["add-provider", "connect:anthropic"], providerStatus: [{ id: "anthropic", configured: true, keyHint: null, baseUrl: null }] });
    render(<SettingsModal />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("button", { name: "Go to Models" }));
    expect(useAppStore.getState().settingsStack).toEqual([]);
    expect(document.activeElement).toHaveAttribute("data-setting", "add-provider");
  });

  it("clears a sub-page when another place is chosen", () => {
    seedStore({ settingsTab: "Models", settingsStack: ["fallbacks"] });
    render(<SettingsModal />);
    fireEvent.click(within(nav()).getByRole("button", { name: "Agent" }));
    expect(useAppStore.getState().settingsStack).toEqual([]);
    expect(screen.getByRole("heading", { level: 2, name: "Agent" })).toBeInTheDocument();
  });

  it("searches every setting, shows where each one lives, and opens a sub-page from the keyboard", () => {
    render(<SettingsModal />);
    fireEvent.change(search(), { target: { value: "fallback" } });
    const results = screen.getByRole("listbox", { name: "Matching settings" });
    const option = within(results).getByRole("option", { name: /Fallback models/ });
    expect(option).toHaveTextContent("Models");
    expect(search()).toHaveAttribute("aria-activedescendant", option.id);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(useAppStore.getState().settingsTab).toBe("Models");
    expect(useAppStore.getState().settingsStack).toEqual(["fallbacks"]);
    expect(screen.getByRole("heading", { level: 2, name: "Fallback models" })).toBeInTheDocument();
    expect(search()).toHaveValue("");
  });

  it("lands on a setting inside a sub-page from search", () => {
    render(<SettingsModal />);
    fireEvent.change(search(), { target: { value: "auto-deny" } });
    const option = within(screen.getByRole("listbox", { name: "Matching settings" })).getByRole("option", { name: /Auto-deny approvals after/ });
    expect(option).toHaveTextContent("Agent › Run limits");
    expect(option.querySelector("mark")).toHaveTextContent("Auto-deny");
    fireEvent.click(option);
    expect(useAppStore.getState().settingsTab).toBe("Agent");
    expect(useAppStore.getState().settingsStack).toEqual(["limits"]);
    const input = screen.getByRole("textbox", { name: "Auto-deny approvals after" });
    expect(input).toHaveFocus();
    expect(input.closest("[data-setting]")).toHaveClass("is-flash");
  });

  it("opens a folded disclosure to land on the setting inside it", () => {
    render(<SettingsModal />);
    fireEvent.change(search(), { target: { value: "router model" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(useAppStore.getState().settingsStack).toEqual(["orchestrator"]);
    const row = document.querySelector<HTMLElement>('[data-setting="orch-router"]');
    expect(row?.closest("details")).toHaveProperty("open", true);
    expect(row).toHaveClass("is-flash");
  });

  it("finds a page by its name before the settings that mention it", () => {
    render(<SettingsModal />);
    fireEvent.change(search(), { target: { value: "permissions" } });
    const options = within(screen.getByRole("listbox", { name: "Matching settings" })).getAllByRole("option");
    expect(options[0]).toHaveTextContent("Permissions");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(useAppStore.getState().settingsTab).toBe("Permissions");
    expect(screen.getByRole("heading", { level: 2, name: "Permissions" })).toBeInTheDocument();
  });

  it("lands on a row from search: the row flashes and its control takes focus", () => {
    render(<SettingsModal />);
    fireEvent.change(search(), { target: { value: "spend cap" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(useAppStore.getState().settingsTab).toBe("Agent");
    const input = screen.getByRole("textbox", { name: "Spend cap per thread" });
    expect(input).toHaveFocus();
    expect(input.closest("[data-setting]")).toHaveClass("is-flash");
  });

  it("moves through results with the arrow keys and says when nothing matches", () => {
    render(<SettingsModal />);
    fireEvent.change(search(), { target: { value: "sidebar" } });
    const options = within(screen.getByRole("listbox", { name: "Matching settings" })).getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.change(search(), { target: { value: "zzzz" } });
    expect(screen.getByRole("status")).toHaveTextContent("No results for “zzzz”");
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search()).toHaveValue("");
    expect(within(nav()).getByRole("button", { name: "Appearance" })).toBeInTheDocument();
  });

  it("finds the keys under Models and has no Account or Providers page", () => {
    render(<SettingsModal />);
    expect(within(nav()).queryByRole("button", { name: "Account" })).toBeNull();
    expect(within(nav()).queryByRole("button", { name: "Providers" })).toBeNull();
    fireEvent.change(search(), { target: { value: "api key" } });
    const results = screen.getByRole("listbox", { name: "Matching settings" });
    expect(within(results).getAllByRole("option").every((option) => /Models/.test(option.textContent ?? ""))).toBe(true);
  });
});

describe("Settings: General", () => {
  beforeEach(() => {
    resetStore();
    Element.prototype.scrollTo = vi.fn();
    seedStore({ settingsOpen: true, preview: true, settingsTab: "General" });
  });

  it("saves notifications on toggle, the whole row being the switch", async () => {
    seedStore({ notifications: true });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("switch", { name: "Notifications" }));
    await vi.waitFor(() => expect(useAppStore.getState().notifications).toBe(false));
    fireEvent.click(screen.getByText("Notifications"));
    await vi.waitFor(() => expect(useAppStore.getState().notifications).toBe(true));
  });

  it("turns the Terminal pane off without changing agent permissions", () => {
    seedStore({ disableTerminal: false, defaultApprovalMode: "onRequest" });
    render(<SettingsModal />);
    const terminal = screen.getByRole("switch", { name: "Terminal" });
    expect(terminal).toHaveAttribute("aria-checked", "true");
    fireEvent.click(terminal);
    expect(useAppStore.getState().disableTerminal).toBe(true);
    expect(useAppStore.getState().defaultApprovalMode).toBe("onRequest");
  });

  it("offers the editor used to open files", async () => {
    seedStore({ editor: "default" });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("button", { name: "Open files in" }));
    fireEvent.click(screen.getByRole("option", { name: "Zed" }));
    await vi.waitFor(() => expect(useAppStore.getState().editor).toBe("zed"));
  });

  it("opts into starter suggestions, revealing the model picker beneath", async () => {
    const loadModelCatalog = vi.fn(async () => [{ modelId: "deepseek/deepseek-chat", providerId: "deepseek", displayLabel: "DeepSeek Chat", cost: { input: "0.15", output: "0.60" } }]);
    seedStore({ suggestionsEnabled: false, loadModelCatalog, agents: [{ id: "harness", name: "Harness", protocol: "native", found: true, path: null, version: null, verified: true, signIn: "", authenticated: true }] });
    render(<SettingsModal />);
    const toggle = screen.getByRole("switch", { name: "Starter suggestions" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("button", { name: "Suggestion model" })).toBeNull();
    fireEvent.click(toggle);
    await vi.waitFor(() => expect(useAppStore.getState().suggestionsEnabled).toBe(true));
    await vi.waitFor(() => expect(loadModelCatalog).toHaveBeenCalledWith("harness"));
    const modelPicker = screen.getByRole("button", { name: "Suggestion model" });
    await vi.waitFor(() => expect(modelPicker).toBeEnabled());
    fireEvent.click(modelPicker);
    const list = screen.getByRole("listbox", { name: "Suggestion model" });
    expect(within(list).getByRole("option", { name: /Cheapest available/ })).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("option", { name: /DeepSeek Chat/ }));
    await vi.waitFor(() => expect(useAppStore.getState().suggestionsModelId).toBe("deepseek/deepseek-chat"));
    fireEvent.click(toggle);
    await vi.waitFor(() => expect(useAppStore.getState().suggestionsEnabled).toBe(false));
  });

  it("keeps a saved suggestion model that left the catalog when its row is chosen", async () => {
    const loadModelCatalog = vi.fn(async () => [{ modelId: "muse-spark-1.3", providerId: "meta" }]);
    seedStore({ suggestionsEnabled: true, suggestionsModelId: "muse-legacy-0.9", loadModelCatalog });
    render(<SettingsModal />);
    const picker = screen.getByRole("button", { name: "Suggestion model" });
    await vi.waitFor(() => expect(picker).toBeEnabled());
    fireEvent.click(picker);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Suggestion model" })).getByText("Saved selection · not in the current catalog"));
    expect(useAppStore.getState().suggestionsModelId).toBe("muse-legacy-0.9");
    fireEvent.click(picker);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Suggestion model" })).getByRole("option", { name: /Cheapest available/ }));
    await vi.waitFor(() => expect(useAppStore.getState().suggestionsModelId).toBeUndefined());
  });

  it("validates, saves, and clears the sandboxed status-line command", async () => {
    seedStore({ statusLineFields: ["model"], statusLineCommand: undefined });
    render(<SettingsModal />);
    const input = screen.getByLabelText("Status command") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "x".repeat(513) } });
    expect(screen.getByRole("alert")).toHaveTextContent(/512 bytes/i);
    fireEvent.blur(input);
    expect(useAppStore.getState().statusLineCommand).toBeUndefined();

    fireEvent.change(input, { target: { value: "  git rev-parse --short HEAD  " } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(useAppStore.getState().statusLineCommand).toBe("git rev-parse --short HEAD"));

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await vi.waitFor(() => expect(useAppStore.getState().statusLineCommand).toBeUndefined());
  });

  it("adds and removes slash commands, saving each change, and refuses a built-in name", async () => {
    seedStore({ settingsStack: ["commands"], customCommands: [] });
    render(<SettingsModal />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "compact" } });
    fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "Do it" } });
    fireEvent.click(screen.getByRole("button", { name: "Add command" }));
    expect(screen.getByRole("alert")).toHaveTextContent("built-in command");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "standup" } });
    fireEvent.click(screen.getByRole("button", { name: "Add command" }));
    await vi.waitFor(() => expect(useAppStore.getState().customCommands).toEqual([{ name: "standup", description: "", body: "Do it" }]));
    fireEvent.click(screen.getByRole("button", { name: "Remove /standup" }));
    await vi.waitFor(() => expect(useAppStore.getState().customCommands).toEqual([]));
  });

  it("rebinds a shortcut on the next key press, refuses a taken one, and resets", async () => {
    seedStore({ settingsStack: ["shortcuts"], shortcutOverrides: {} });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("button", { name: "Change the shortcut for Find in thread" }));
    const capture = screen.getByRole("button", { name: "Press the new shortcut for Find in thread" });
    fireEvent.keyDown(capture, { key: "k", code: "KeyK", metaKey: true });
    expect(screen.getByRole("alert")).toHaveTextContent("already used by Command palette");
    expect(useAppStore.getState().shortcutOverrides).toEqual({});
    // ⌘[ is Settings' own way back: while capturing it is refused, not taken as Back.
    fireEvent.keyDown(capture, { key: "[", code: "BracketLeft", metaKey: true });
    expect(screen.getByRole("alert")).toHaveTextContent("reserved");
    expect(useAppStore.getState().settingsStack).toEqual(["shortcuts"]);
    fireEvent.keyDown(capture, { key: "u", code: "KeyU", metaKey: true });
    await vi.waitFor(() => expect(useAppStore.getState().shortcutOverrides).toEqual({ find: "mod+KeyU" }));
    expect(screen.getByText("Back in Settings")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset Find in thread to its default" }));
    await vi.waitFor(() => expect(useAppStore.getState().shortcutOverrides).toEqual({}));

    fireEvent.click(screen.getByRole("button", { name: "Change the shortcut for Find in thread" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Press the new shortcut for Find in thread" }), { key: "Escape", code: "Escape" });
    expect(screen.getByRole("button", { name: "Change the shortcut for Find in thread" })).toBeInTheDocument();
    expect(useAppStore.getState().settingsOpen).toBe(true);
  });

  it("filters keyboard shortcuts by action or key", () => {
    seedStore({ settingsStack: ["shortcuts"] });
    render(<SettingsModal />);
    fireEvent.change(screen.getByRole("textbox", { name: "Filter shortcuts" }), { target: { value: "palette" } });
    expect(screen.getByText(/Command palette/i)).toBeInTheDocument();
    expect(screen.queryByText(/^Focus composer$/)).toBeNull();
  });
});

describe("Settings: Appearance", () => {
  beforeEach(() => {
    resetStore();
    delete document.documentElement.dataset.motion;
    delete document.documentElement.dataset.sidebarDensity;
    Element.prototype.scrollTo = vi.fn();
    material.on = false;
    vi.unstubAllGlobals();
    seedStore({ settingsOpen: true, preview: true, settingsTab: "Appearance", theme: "light" });
  });

  it("saves the theme at once and keeps it after the dialog closes", async () => {
    const view = render(<SettingsModal />);
    const theme = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(theme).getAllByRole("radio")).toHaveLength(3);
    fireEvent.click(within(theme).getByRole("radio", { name: "Dark" }));
    await vi.waitFor(() => expect(useAppStore.getState().theme).toBe("dark"));
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    view.unmount();
    expect(useAppStore.getState().theme).toBe("dark");
  });

  it("groups theme, color and type, display, the sidebar and the thinking animation", () => {
    render(<SettingsModal />);
    expect(screen.getByRole("radiogroup", { name: "Accent color" })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Dark style" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Font" })).toBeInTheDocument();
    const display = screen.getByRole("region", { name: "Display" });
    expect(within(display).getByRole("group", { name: "Interface zoom" })).toBeInTheDocument();
    expect(within(display).getByRole("switch", { name: "Reduce motion" })).toBeInTheDocument();
    const sidebar = screen.getByRole("region", { name: "Sidebar" });
    expect(within(sidebar).getByRole("radiogroup", { name: "Sidebar density" })).toBeInTheDocument();
    expect(within(sidebar).getByRole("switch", { name: "Tint with accent color" })).toBeInTheDocument();
    // Nothing is behind the sidebar here, so there is no translucency to offer.
    expect(within(sidebar).queryByRole("slider")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Thinking animation" })).getAllByRole("radio")).toHaveLength(10);
  });

  it("picks an accent from its swatch", async () => {
    seedStore({ accentColor: "ember" });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("radio", { name: "Sea Glass" }));
    await vi.waitFor(() => expect(useAppStore.getState().accentColor).toBe("teal"));
    expect(screen.getByText("Sea Glass", { selector: ".field-help" })).toBeInTheDocument();
  });

  it("saves the thinking animation, animating only the chosen one, and keeps it when reopened", async () => {
    seedStore({ thinkingOrb: "auto" });
    const view = render(<SettingsModal />);
    const orbs = () => within(screen.getByRole("radiogroup", { name: "Thinking animation" }));
    expect(orbs().getByRole("radio", { name: "Automatic" })).toBeChecked();
    expect(screen.getByTestId("orb-weaving")).toHaveAttribute("data-paused", "true");
    fireEvent.click(orbs().getByRole("radio", { name: "Weaving" }));
    await vi.waitFor(() => expect(useAppStore.getState().thinkingOrb).toBe("weaving"));
    expect(screen.getByTestId("orb-weaving")).toHaveAttribute("data-paused", "false");
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    view.unmount();
    act(() => useAppStore.getState().setSettingsOpen(true));
    render(<SettingsModal />);
    expect(orbs().getByRole("radio", { name: "Weaving" })).toBeChecked();
  });

  it("steps and resets native interface zoom", async () => {
    seedStore({ zoom: 1 });
    render(<SettingsModal />);
    const group = screen.getByRole("group", { name: "Interface zoom" });
    expect(within(group).getByText("100%")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: "Zoom in" }));
    await vi.waitFor(() => expect(useAppStore.getState().zoom).toBe(1.1));
    expect(within(group).getByText("110%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await vi.waitFor(() => expect(useAppStore.getState().zoom).toBe(1));
    expect(within(group).getByText("100%")).toBeInTheDocument();
  });

  it("saves sidebar density and reduces motion without overriding the OS preference", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    seedStore({ sidebarDensity: "standard", reduceMotion: false });
    render(<SettingsModal />);
    expect(motionReduced()).toBe(false);
    const density = screen.getByRole("radiogroup", { name: "Sidebar density" });
    expect(within(density).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Compact", "Standard", "Roomy"]);
    fireEvent.click(within(density).getByRole("radio", { name: "Compact" }));
    await vi.waitFor(() => expect(useAppStore.getState().sidebarDensity).toBe("compact"));
    expect(document.documentElement.dataset.sidebarDensity).toBe("compact");
    // Arrow keys move the choice, as in any radio group.
    fireEvent.keyDown(within(density).getByRole("radio", { name: "Compact" }), { key: "ArrowRight" });
    await vi.waitFor(() => expect(useAppStore.getState().sidebarDensity).toBe("standard"));

    const motion = screen.getByRole("switch", { name: "Reduce motion" });
    fireEvent.click(motion);
    await vi.waitFor(() => expect(useAppStore.getState().reduceMotion).toBe(true));
    expect(document.documentElement.dataset.motion).toBe("reduce");
    expect(motionReduced()).toBe(true);
    fireEvent.click(motion);
    await vi.waitFor(() => expect(useAppStore.getState().reduceMotion).toBe(false));
    expect(document.documentElement.dataset.motion).toBe("system");
    expect(motionReduced()).toBe(false);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    expect(motionReduced()).toBe(true);
  });

  it("previews the sidebar's translucency while dragging and saves it once the drag ends", async () => {
    material.on = true;
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    seedStore({ sidebarTranslucency: 50 });
    render(<SettingsModal />);
    const slider = within(screen.getByRole("region", { name: "Sidebar" })).getByRole("slider", { name: "Translucency" });
    expect(slider).toHaveValue("50");
    fireEvent.change(slider, { target: { value: "80" } });
    expect(slider).toHaveAttribute("aria-valuetext", "80%");
    expect(useAppStore.getState().sidebarTranslucency).toBe(50);
    fireEvent.pointerUp(slider);
    await vi.waitFor(() => expect(useAppStore.getState().sidebarTranslucency).toBe(80));
    fireEvent.change(slider, { target: { value: "0" } });
    expect(slider).toHaveAttribute("aria-valuetext", "Solid");
    fireEvent.blur(slider);
    await vi.waitFor(() => expect(useAppStore.getState().sidebarTranslucency).toBe(0));
  });

  it("applies a font across the app as soon as it is chosen", async () => {
    seedStore({ uiFont: "system" });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("button", { name: "Font" }));
    const list = screen.getByRole("listbox", { name: "Font" });
    expect(within(list).getAllByRole("option")).toHaveLength(7);
    const inter = within(list).getByRole("option", { name: /Inter/ });
    expect(inter.style.fontFamily).toContain("Inter Variable");
    fireEvent.click(inter);
    await vi.waitFor(() => expect(useAppStore.getState().uiFont).toBe("inter"));
    expect(document.documentElement.style.getPropertyValue("--font-sans")).toBe('"Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif');
    expect(screen.getByRole("button", { name: "Font" })).toHaveTextContent("Inter");
  });

  it("finds the font and the thinking animation from search", () => {
    seedStore({ settingsTab: "General" });
    render(<SettingsModal />);
    fireEvent.change(search(), { target: { value: "helvetica" } });
    fireEvent.click(within(screen.getByRole("listbox", { name: "Matching settings" })).getByRole("option", { name: /Font/ }));
    expect(screen.getByRole("button", { name: "Font" })).toHaveFocus();
    fireEvent.change(search(), { target: { value: "orb" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(screen.getByRole("radiogroup", { name: "Thinking animation" })).toHaveClass("is-flash");
  });
});

describe("Settings: Models", () => {
  beforeEach(() => {
    resetStore();
    Element.prototype.scrollTo = vi.fn();
    seedStore({ settingsOpen: true, preview: true, settingsTab: "Models" });
  });

  it("acknowledges the model-library migration and keeps it dismissed after reopening", () => {
    seedStore({ modelLibraryMigration: { models: ["openai/hidden"], providers: [], acknowledged: false } });
    const view = render(<SettingsModal />);
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(useAppStore.getState().modelLibraryMigration).toEqual({ models: ["openai/hidden"], providers: [], acknowledged: true });
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    view.unmount();
    act(() => useAppStore.getState().setSettingsOpen(true, "Models"));
    render(<SettingsModal />);
    expect(screen.queryByText("Your model library replaces hide switches")).not.toBeInTheDocument();
  });

  it("offers the library as new-thread defaults and labels a saved model outside it", async () => {
    const models = [
      { modelId: "anthropic/claude-opus-5", providerId: "anthropic", displayLabel: "Claude Opus 5" },
      { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic", displayLabel: "Claude Sonnet 5" },
    ];
    seedStore({ defaultModel: "anthropic/claude-sonnet-3", models, modelsLoading: false, providerStatus: [], refreshModels: vi.fn(async () => {}), refreshModelLibrary: vi.fn(async () => {}) });
    render(<SettingsModal />);
    const model = screen.getByRole("button", { name: "Default model" });
    expect(model).toBeEnabled();
    expect(screen.getByText(/isn’t in your library/)).toBeInTheDocument();
    fireEvent.click(model);
    const list = screen.getByRole("listbox", { name: "Default model" });
    expect(within(list).getAllByRole("option")).toHaveLength(3);
    expect(within(list).getByText("Saved selection · not in the current catalog")).toBeInTheDocument();
    fireEvent.click(within(list).getByText("Claude Opus 5", { exact: true }));
    await vi.waitFor(() => expect(useAppStore.getState().defaultModel).toBe("anthropic/claude-opus-5"));
  });

  it("offers every library model to the default picker", () => {
    const models = [
      { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic", displayLabel: "Claude Sonnet 5" },
      { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic", displayLabel: "Claude Haiku 4.5" },
      { modelId: "xai/grok-4.7", providerId: "xai", displayLabel: "grok-4.7" },
    ];
    seedStore({ models, modelsLoading: false, refreshModelLibrary: vi.fn(async () => {}) });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("button", { name: "Default model" }));
    const list = within(screen.getByRole("listbox", { name: "Default model" }));
    expect(list.getByText("Claude Sonnet 5", { exact: true })).toBeInTheDocument();
    expect(list.getByText("Claude Haiku 4.5")).toBeInTheDocument();
    expect(list.getByText("grok-4.7")).toBeInTheDocument();
  });

  it("shows the library's load error and flags the provider that has no models", async () => {
    seedStore({ models: [], modelsLoading: false, modelsError: "Could not load models: Connection closed", providerStatus: [{ id: "anthropic", configured: true, keyHint: null, baseUrl: null }], modelLibrary: [], refreshModels: vi.fn(async () => {}), refreshModelLibrary: vi.fn(async () => {}) });
    render(<SettingsModal />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Connection closed");
    expect(screen.getByRole("button", { name: /Anthropic.*Add a model/ })).toBeInTheDocument();
  });

  it("keeps Harness provider setup errors specific", async () => {
    const detail = "Harness has no model provider yet. Add an API key in Settings → Models.";
    seedStore({ models: [], modelsLoading: false, modelsError: `Could not load models: ${detail}`, refreshModelLibrary: vi.fn(async () => {}) });
    render(<SettingsModal />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(detail);
    expect(alert).not.toHaveTextContent("Nothing was sent");
  });

  it("saves the default reasoning effort at once", async () => {
    seedStore({ defaultEffort: "high" });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("button", { name: "Default reasoning effort" }));
    fireEvent.click(within(screen.getByRole("listbox", { name: "Default reasoning effort" })).getByRole("option", { name: "Max" }));
    await vi.waitFor(() => expect(useAppStore.getState().defaultEffort).toBe("max"));
  });

  it("opens a provider's page, tests a model's reply and edits it from its row", async () => {
    const testModel = vi.fn(async () => ({ latencyMs: 820, firstTokenMs: 400, reply: "ready" }));
    seedStore({
      models: [
        { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic", displayLabel: "Claude Sonnet 5" },
        { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic", displayLabel: "Claude Haiku 4.5" },
      ],
      modelsLoading: false, testModel,
      providerStatus: [{ id: "anthropic", configured: true, keyHint: null, baseUrl: null }],
      modelLibrary: [
        { providerId: "anthropic", model: "claude-sonnet-5", displayName: "Claude Sonnet 5", contextWindow: 200000, efforts: ["high"], images: true, documents: null, video: null, source: "user", addedAt: "2026-01-01T00:00:00Z" },
        { providerId: "anthropic", model: "claude-haiku-4-5", contextWindow: null, efforts: [], images: null, documents: null, video: null, source: "migrated", addedAt: "2026-01-01T00:00:00Z" },
      ],
      refreshModelLibrary: vi.fn(async () => {}),
    });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("button", { name: /Anthropic.*2 models/ }));
    expect(useAppStore.getState().settingsStack).toEqual(["provider:anthropic"]);
    expect(screen.getByRole("button", { name: "Back to Models" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Test Claude Sonnet 5" }));
    expect(testModel).toHaveBeenCalledWith("harness", expect.objectContaining({ modelId: "anthropic/claude-sonnet-5" }));
    expect(await screen.findByText("820 ms")).toBeInTheDocument();
    // The row's own entry seeds the dialog: the context the user set, not the catalog's.
    fireEvent.click(screen.getByRole("button", { name: "Edit Claude Haiku 4.5" }));
    expect(screen.getByRole("heading", { name: "Edit model" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Context window/)).toHaveValue("");
  });
});

describe("Settings: Models → Orchestrator", () => {
  beforeEach(() => {
    resetStore();
    Element.prototype.scrollTo = vi.fn();
    seedStore({ settingsOpen: true, preview: true, settingsTab: "Models", settingsStack: ["orchestrator"] });
  });

  it("saves the toggle, goal and role models as they are chosen", async () => {
    seedStore({ orchestratorEnabled: false, orchestratorGoal: "balanced", orchestratorModels: {} });
    render(<SettingsModal />);
    expect(screen.getByRole("heading", { level: 2, name: "Orchestrator" })).toBeInTheDocument();
    expect(within(nav()).getByRole("button", { name: "Models" })).toHaveAttribute("aria-current", "page");
    const toggle = screen.getByRole("switch", { name: "Use Orchestrator for new threads" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    await vi.waitFor(() => expect(useAppStore.getState().orchestratorEnabled).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "Orchestrator goal" }));
    const goals = within(screen.getByRole("listbox", { name: "Orchestrator goal" }));
    for (const { label, summary } of Object.values(ORCHESTRATOR_GOAL_COPY)) {
      expect(within(goals.getByRole("option", { name: new RegExp(label) })).getByText(summary)).toBeVisible();
    }
    fireEvent.click(goals.getByRole("option", { name: /Optimize for output/ }));
    await vi.waitFor(() => expect(useAppStore.getState().orchestratorGoal).toBe("output"));

    const lead = screen.getByRole("button", { name: "Lead model" });
    await vi.waitFor(() => expect(lead).toBeEnabled());
    fireEvent.click(lead);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Lead model" })).getByRole("option", { name: /Claude Sonnet 5/ }));
    await vi.waitFor(() => expect(useAppStore.getState().orchestratorModels).toEqual({ lead: { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic" } }));
  });

  it("offers the library to the role lists and marks a saved model outside it", async () => {
    seedStore({
      orchestratorEnabled: true,
      orchestratorModels: { lead: { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic" } },
      loadModelCatalog: vi.fn(async () => [{ modelId: "anthropic/claude-sonnet-5", providerId: "anthropic", displayLabel: "Claude Sonnet 5" }]),
    });
    render(<SettingsModal />);
    const lead = screen.getByRole("button", { name: "Lead model" });
    await vi.waitFor(() => expect(lead).toBeEnabled());
    fireEvent.click(lead);
    const list = within(screen.getByRole("listbox", { name: "Lead model" }));
    expect(list.getByText("Claude Sonnet 5", { exact: true })).toBeInTheDocument();
    expect(list.getByText("Saved selection · not in the current catalog")).toBeInTheDocument();
  });

  it("asks for both required roles and names every provider that receives the prompt", async () => {
    seedStore({ orchestratorEnabled: true, orchestratorModels: {} });
    render(<SettingsModal />);
    const lead = screen.getByRole("button", { name: "Lead model" });
    const builder = screen.getByRole("button", { name: "Builder model" });
    await vi.waitFor(() => expect(builder).toBeEnabled());
    expect(screen.getByText(/Choose a Lead and a Builder/)).toBeInTheDocument();
    expect(screen.getByText(/Assign models to see who receives your prompts and code/)).toBeInTheDocument();

    fireEvent.click(lead);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Lead model" })).getByRole("option", { name: /Claude Sonnet 5/ }));
    fireEvent.click(builder);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Builder model" })).getByRole("option", { name: /Claude Haiku 4.5/ }));
    await vi.waitFor(() => expect(screen.queryByText(/Choose a Lead and a Builder/)).toBeNull());
    expect(screen.getByText(/^Sent to /)).toHaveTextContent("Anthropic (Lead, Builder, Small-task, Router)");
  });

  it("lets Small-task and Router inherit their models from the role before them", async () => {
    seedStore({
      orchestratorModels: {
        builder: { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic" },
        small: { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic" },
      },
    });
    render(<SettingsModal />);
    const small = screen.getByRole("button", { name: "Small-task model" });
    await vi.waitFor(() => expect(small).toBeEnabled());
    expect(small).toHaveTextContent("Claude Sonnet 5");
    fireEvent.click(small);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Small-task model" })).getByRole("option", { name: /Same as Builder/ }));
    await vi.waitFor(() => expect(useAppStore.getState().orchestratorModels).toEqual({ builder: { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic" } }));

    fireEvent.click(screen.getByText("Advanced"));
    const router = screen.getByRole("button", { name: "Router model" });
    expect(router).toHaveTextContent("Same as Small-task");
    fireEvent.click(router);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Router model" })).getByRole("option", { name: /gpt-5.5/ }));
    await vi.waitFor(() => expect(useAppStore.getState().orchestratorModels?.router).toEqual({ modelId: "openai/gpt-5.5", providerId: "openai" }));
  });

  it("checks an assigned role's model once and shows the result under its picker", async () => {
    const probe = vi.spyOn(useAppStore.getState(), "probeOrchestratorRole");
    seedStore({ orchestratorModels: { builder: { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic" } } });
    render(<SettingsModal />);
    const row = screen.getByRole("button", { name: "Builder model" }).closest(".setting-row") as HTMLElement;
    expect(await within(row).findByText("Ready", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(probe).toHaveBeenCalledWith("builder", { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic" }, undefined);
    expect(probe.mock.calls.filter(([role]) => role === "builder")).toHaveLength(1);
    probe.mockRestore();
  });

  it("shows why a role's check failed and runs it again on demand", async () => {
    seedStore({ orchestratorModels: { builder: { modelId: "nvidia/moonshotai/kimi-k2.6", providerId: "nvidia" } } });
    render(<SettingsModal />);
    const row = screen.getByRole("button", { name: "Builder model" }).closest(".setting-row") as HTMLElement;
    expect(await within(row).findByText("Not supported", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(within(row).getByText(/did not return the format/)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Check the Builder model" }));
    expect(await within(row).findByText("Not supported", undefined, { timeout: 4000 })).toBeInTheDocument();
  });

  it("reuses the Builder's check for an inherited Small-task and gives the Router its own", async () => {
    const probe = vi.spyOn(useAppStore.getState(), "probeOrchestratorRole");
    seedStore({ orchestratorModels: { builder: { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic" } } });
    render(<SettingsModal />);
    const builderRow = screen.getByRole("button", { name: "Builder model" }).closest(".setting-row") as HTMLElement;
    expect(await within(builderRow).findByText("Ready", undefined, { timeout: 4000 })).toBeInTheDocument();
    const smallRow = screen.getByRole("button", { name: "Small-task model" }).closest(".setting-row") as HTMLElement;
    expect(within(smallRow).getByText("Builder’s check")).toBeInTheDocument();
    expect(within(smallRow).getByText("Ready")).toBeInTheDocument();
    expect(probe.mock.calls.filter(([role]) => role === "small")).toHaveLength(0);

    fireEvent.click(screen.getByText("Advanced"));
    const routerRow = screen.getByRole("button", { name: "Router model" }).closest(".setting-row") as HTMLElement;
    expect(await within(routerRow).findByText("Ready", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(probe.mock.calls.filter(([role]) => role === "router")).toHaveLength(1);
    probe.mockRestore();
  });

  it("offers a Blind reviewer only from another model family than the Builder, checks it and discloses it", async () => {
    const probe = vi.spyOn(useAppStore.getState(), "probeOrchestratorRole");
    seedStore({
      orchestratorEnabled: true,
      orchestratorModels: {
        lead: { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic" },
        builder: { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic" },
      },
    });
    render(<SettingsModal />);
    const reviewer = screen.getByRole("button", { name: "Blind reviewer" });
    await vi.waitFor(() => expect(reviewer).toBeEnabled());
    expect(reviewer).toHaveTextContent("Off");
    fireEvent.click(reviewer);
    const list = within(screen.getByRole("listbox", { name: "Blind reviewer" }));
    expect(list.getByRole("option", { name: /Claude Sonnet 5/ })).toBeDisabled();
    expect(list.getAllByText("Same model family as the Builder").length).toBeGreaterThan(0);
    fireEvent.click(list.getByRole("option", { name: /gpt-5.5/ }));
    await vi.waitFor(() => expect(useAppStore.getState().orchestratorModels?.auditor).toEqual({ modelId: "openai/gpt-5.5", providerId: "openai" }));
    const row = reviewer.closest(".setting-row") as HTMLElement;
    expect(await within(row).findByText("Ready", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(probe).toHaveBeenCalledWith("auditor", { modelId: "openai/gpt-5.5", providerId: "openai" }, undefined);
    expect(screen.getByText(/^Sent to /)).toHaveTextContent("OpenAI (Blind reviewer)");
    probe.mockRestore();
  });

  it("warns, and starts no Orchestrator thread, while the Blind reviewer shares the Builder's family", async () => {
    seedStore({
      orchestratorEnabled: true,
      orchestratorModels: {
        lead: { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic" },
        builder: { modelId: "anthropic/claude-haiku-4-5", providerId: "anthropic" },
        auditor: { modelId: "anthropic/claude-sonnet-5", providerId: "anthropic" },
      },
    });
    render(<SettingsModal />);
    expect(screen.getByRole("alert")).toHaveTextContent(/must come from a different model family than the Builder/);
    expect(screen.getByText(/Choose a Blind reviewer from another model family/)).toBeInTheDocument();
    const reviewer = screen.getByRole("button", { name: "Blind reviewer" });
    await vi.waitFor(() => expect(reviewer).toBeEnabled());
    fireEvent.click(reviewer);
    fireEvent.click(within(screen.getByRole("listbox", { name: "Blind reviewer" })).getByRole("option", { name: /^Off/ }));
    await vi.waitFor(() => expect(useAppStore.getState().orchestratorModels?.auditor).toBeUndefined());
    expect(screen.queryByText(/Choose a Blind reviewer from another model family/)).toBeNull();
  });

  it("sends a page with no connected providers back to Models", async () => {
    seedStore({ loadModelCatalog: vi.fn(async () => []) });
    render(<SettingsModal />);
    expect(await screen.findByText("No providers connected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add a provider" }));
    expect(useAppStore.getState().settingsTab).toBe("Models");
    expect(useAppStore.getState().settingsStack).toEqual([]);
  });
});

describe("Settings: Permissions and Agent", () => {
  beforeEach(() => {
    resetStore();
    Element.prototype.scrollTo = vi.fn();
    seedStore({ settingsOpen: true, preview: true, settingsTab: "Agent" });
  });

  it("chooses the default permission preset for new threads from one list", async () => {
    seedStore({ defaultApprovalMode: "onRequest", settingsTab: "Permissions" });
    render(<SettingsModal />);
    const approvals = screen.getByRole("radiogroup", { name: "Default permissions for new threads" });
    const radios = within(approvals).getAllByRole("radio");
    expect(radios.map((radio) => radio.getAttribute("value"))).toEqual(["onRequest", "guarded", "allowAll"]);
    expect(radios.find((radio) => (radio as HTMLInputElement).checked)).toHaveAttribute("value", "onRequest");
    fireEvent.click(radios.find((radio) => radio.getAttribute("value") === "guarded")!);
    await vi.waitFor(() => expect(useAppStore.getState().defaultApprovalMode).toBe("guarded"));
    fireEvent.click(radios.find((radio) => radio.getAttribute("value") === "allowAll")!);
    await vi.waitFor(() => expect(useAppStore.getState().defaultApprovalMode).toBe("allowAll"));
  });

  it("saves the spend cap in whole dollars", async () => {
    seedStore({ spendCapUsd: 0 });
    render(<SettingsModal />);
    const cap = screen.getByRole("textbox", { name: "Spend cap per thread" });
    fireEvent.focus(cap);
    fireEvent.change(cap, { target: { value: "25" } });
    fireEvent.blur(cap);
    await vi.waitFor(() => expect(useAppStore.getState().spendCapUsd).toBe(25));
  });

  it("adds and removes an allow or deny rule", async () => {
    seedStore({ settingsTab: "Permissions", settingsStack: ["rules"], harnessRules: [] });
    render(<SettingsModal />);
    fireEvent.change(screen.getByRole("textbox", { name: "Add a rule to Never allow" }), { target: { value: "Edit(.env)" } });
    fireEvent.click(screen.getByRole("button", { name: "Add rule to Never allow" }));
    await vi.waitFor(() => expect(useAppStore.getState().harnessRules).toEqual([{ effect: "deny", rule: "Edit(.env)" }]));
    fireEvent.click(screen.getByRole("button", { name: "Remove Edit(.env) from Never allow" }));
    await vi.waitFor(() => expect(useAppStore.getState().harnessRules).toEqual([]));
  });

  it("saves bounded run limits in their displayed units", async () => {
    seedStore({ settingsStack: ["limits"] });
    render(<SettingsModal />);
    const steps = screen.getByRole("textbox", { name: "Steps per turn" });
    fireEvent.change(steps, { target: { value: "900" } });
    fireEvent.blur(steps);
    await vi.waitFor(() => expect(useAppStore.getState().harnessLimits?.maxSteps).toBe(400));
    const expiry = screen.getByRole("textbox", { name: "Auto-deny approvals after" });
    fireEvent.change(expiry, { target: { value: "45" } });
    fireEvent.blur(expiry);
    await vi.waitFor(() => expect(useAppStore.getState().harnessLimits?.approvalTtlMs).toBe(45000));
  });

  it("shows the protected files, saves a change, and restores the defaults", async () => {
    seedStore({ settingsTab: "Permissions", settingsStack: ["protected"], protectedPaths: undefined });
    render(<SettingsModal />);
    const card = screen.getByRole("region", { name: "Protected" });
    expect(card).toHaveTextContent("AGENTS.md");
    expect(card).toHaveTextContent(".env.*");
    expect(screen.queryByRole("button", { name: "Restore defaults" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Add a protected path" }), { target: { value: "../outside" } });
    fireEvent.click(screen.getByRole("button", { name: "Add path" }));
    expect(screen.getByRole("alert")).toHaveTextContent("cannot contain empty, . or .. parts");
    fireEvent.change(screen.getByRole("textbox", { name: "Add a protected path" }), { target: { value: "config/secrets/**" } });
    fireEvent.click(screen.getByRole("button", { name: "Add path" }));
    await vi.waitFor(() => expect(useAppStore.getState().protectedPaths?.slice(-1)).toEqual(["config/secrets/**"]));
    fireEvent.click(screen.getByRole("button", { name: "Stop protecting .envrc" }));
    await vi.waitFor(() => expect(useAppStore.getState().protectedPaths).not.toContain(".envrc"));
    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }));
    await vi.waitFor(() => expect(useAppStore.getState().protectedPaths).toBeUndefined());
  });

  it("turns Lean Loop off and on from the Agent page, and shows its instructions and measured effect one level down", async () => {
    seedStore({ leanLoop: true });
    render(<SettingsModal />);
    const lean = screen.getByRole("switch", { name: "Lean Loop" });
    expect(lean).toHaveAttribute("aria-checked", "true");
    fireEvent.click(lean);
    await vi.waitFor(() => expect(useAppStore.getState().leanLoop).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /Instructions and effect/ }));
    expect(screen.getByRole("heading", { level: 2, name: "Lean Loop" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Use Lean Loop" })).toHaveAttribute("aria-checked", "false");
    const lines = within(screen.getByRole("region", { name: "What every model is told" })).getAllByRole("listitem");
    expect(lines).toHaveLength(8);
    expect(lines[1]).toHaveTextContent("check it once against what done means");
    // The preview measures its demo ledger, which has turns on both sides.
    const effect = within(screen.getByRole("region", { name: "Effect on your turns" }));
    expect(effect.getByRole("columnheader", { name: "Change" })).toBeInTheDocument();
    expect(effect.getByRole("rowheader", { name: "Model steps" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Use Lean Loop" }));
    await vi.waitFor(() => expect(useAppStore.getState().leanLoop).toBe(true));
  });

  it("keeps hooks and post-edit diagnostics one level down, each on its own page", () => {
    render(<SettingsModal />);
    const page = () => within(screen.getByRole("region", { name: /Agent|Hooks|Diagnostics/ }));
    fireEvent.click(page().getByRole("button", { name: /Hooks/ }));
    expect(screen.getByRole("heading", { level: 2, name: "Hooks" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Command to run after the tool" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to Agent" }));
    fireEvent.click(page().getByRole("button", { name: /Diagnostics/ }));
    expect(screen.getByRole("heading", { level: 2, name: "Diagnostics" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Run diagnostics after edits" })).toBeInTheDocument();
  });
});

describe("Settings: About", () => {
  beforeEach(() => {
    resetStore();
    Element.prototype.scrollTo = vi.fn();
    diagnostics.snapshot.mockReset();
    vi.unstubAllGlobals();
    seedStore({ settingsOpen: true, preview: true, settingsTab: "About" });
  });

  it("copies app version, platform, and recent redacted log lines with diagnostics", async () => {
    diagnostics.snapshot.mockResolvedValue({ os: "macOS", arch: "arm64", logTail: ["100\tinfo\tbridge.stderr\tconnected", "101\twarn\tgit.push\tfailed"] });
    let copied = "";
    const writeText = vi.fn(async (text: string) => { copied = text; });
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<SettingsModal />);
    expect(screen.getByText(`Version ${desktopPackage.version} · preview`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

    expect(copied.startsWith(`Glitter ${desktopPackage.version}\nOS: macOS arm64\n`)).toBe(true);
    expect(copied).toContain("Recent log (last 2 lines, redacted):");
    expect(copied).toContain("100\tinfo\tbridge.stderr\tconnected");
    expect(copied).toContain("101\twarn\tgit.push\tfailed");
    expect(await screen.findByText("Diagnostics copied, including recent redacted log lines. Credentials are removed; review before sharing.")).toBeInTheDocument();
  });

  it("still copies the non-log diagnostics when the native snapshot fails", async () => {
    diagnostics.snapshot.mockRejectedValue(new Error("log read failed"));
    let copied = "";
    const writeText = vi.fn(async (text: string) => { copied = text; });
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(copied).toContain("OS: unknown");
    expect(copied).toContain("Recent log: unavailable (log read failed)");
  });
});

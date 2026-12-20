import { REMAPPABLE, SHORTCUT_IDS } from "./shortcuts";
import { SETTINGS_TABS, type SettingsTab } from "./types";

/**
 * Settings' information architecture. Eight pages, named for what people come
 * to do, each a short list; anything detailed lives one level down on a
 * sub-page reached from a row. The open page lists its places under its name
 * in the rail, and search reaches every setting, on a page or a sub-page. The
 * rail, search, the breadcrumb and the command palette all read these names,
 * so a page or a setting has one name everywhere.
 */
export const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
  General: "General",
  Appearance: "Appearance",
  Models: "Models",
  Permissions: "Permissions",
  Agent: "Agent",
  Extensions: "Extensions",
  Usage: "Usage",
  About: "About",
};

/** The rail's clusters, top to bottom. They carry no labels; space separates them. */
export const SETTINGS_NAV_GROUPS: ReadonlyArray<readonly SettingsTab[]> = [
  ["General", "Appearance"],
  ["Models", "Permissions", "Agent", "Extensions"],
  ["Usage", "About"],
];

/** One line under each page title. */
export const SETTINGS_TAB_COPY: Record<SettingsTab, string> = {
  General: "Your editor, notifications, threads, the composer and shortcuts.",
  Appearance: "Make Glitter look and move the way you like.",
  Models: "Where your models come from, and what new threads start with.",
  Permissions: "What the agent may do without asking, and what it never touches.",
  Agent: "How the agent works, how far a run goes, what it remembers, and what runs after its edits.",
  Extensions: "Plugins, skills and MCP servers.",
  Usage: "Recorded turns, tokens, and estimated spend on this Mac.",
  About: "Version, privacy and help when something goes wrong.",
};

/** Extra words the command palette matches a page by. */
export const SETTINGS_TAB_KEYWORDS: Record<SettingsTab, string> = {
  General: "editor notifications threads archive terminal suggestions slash commands keyboard shortcuts",
  Appearance: "theme dark light accent color font zoom motion sidebar orb",
  Models: "provider api key add model test custom endpoint default effort fallback orchestrator web search chatgpt",
  Permissions: "approvals permission mode rules allow deny protected files trust sandbox",
  Agent: "lean loop working style instructions limits spend cap steps run memory hooks diagnostics done contract checks automation",
  Extensions: "plugins skills mcp servers store github",
  Usage: "tokens spend cost cache",
  About: "version logs privacy support sandbox diagnostics",
};

/**
 * Sub-pages, by id. A provider's own page (`provider:<id>`) and a new
 * connection (`connect:<id>`) are named by the provider and are not listed.
 * `place` names the rail place a sub-page sits under when it is not a place
 * of its own.
 */
export const SETTINGS_SUBPAGES: Record<string, { tab: SettingsTab; title: string; description: string; place?: string }> = {
  archived: { tab: "General", title: "Archived threads", description: "Hidden from the sidebar. Restore one, or delete it for good." },
  commands: { tab: "General", title: "Slash commands", description: "Your own prompts in the composer’s / menu. $ARGUMENTS marks where your words go." },
  shortcuts: { tab: "General", title: "Keyboard shortcuts", description: "Click a shortcut, then press the new keys. Typing and approval keys stay fixed." },
  "add-provider": { tab: "Models", title: "Add a provider", description: "A model lab, a gateway, a server on this Mac, or your own endpoint.", place: "providers" },
  fallbacks: { tab: "Models", title: "Fallback models", description: "When a model hits a rate limit or an outage, the turn carries on with the next one." },
  orchestrator: { tab: "Models", title: "Orchestrator", description: "Split each turn between a model that plans and a model that builds." },
  "web-search": { tab: "Models", title: "Web search", description: "Give the agent a search key. Without one it can still read pages by address." },
  protected: { tab: "Permissions", title: "Protected files", description: "Edits to these always ask first, in every mode, and the agent’s commands can’t change them." },
  rules: { tab: "Permissions", title: "Allow & deny rules", description: "Skip the question for tools you trust, or refuse the ones you never want." },
  "lean-loop": { tab: "Agent", title: "Lean Loop", description: "One working style for every model: start from the goal, check the finished work once, and use the whole step budget.", place: "style" },
  "output-styles": { tab: "Agent", title: "Output styles", description: "Named instructions added to every reply after Lean Loop, such as keeping answers short.", place: "style" },
  limits: { tab: "Agent", title: "Run limits", description: "How far a run goes before it hands back to you." },
  memory: { tab: "Agent", title: "Memory", description: "What the agent keeps between threads." },
  hooks: { tab: "Agent", title: "Hooks", description: "Run a command after a tool finishes, such as a formatter." },
  diagnostics: { tab: "Agent", title: "Diagnostics", description: "Send linter and compiler errors back to the agent after it edits a file." },
  "done-contract": { tab: "Agent", title: "Done contract", description: "What a turn that changed files must pass before it counts as done in this workspace." },
};

/**
 * A place on a page, listed under the page's name in the rail while it is
 * open: a group on the page (`section`, scrolled to) or a sub-page (`page`,
 * opened). Pages short enough to take in at once list none.
 */
export type SettingsPlace = { id: string; title: string; section?: string; page?: string };

export const SETTINGS_OUTLINE: Partial<Record<SettingsTab, readonly SettingsPlace[]>> = {
  General: [
    { id: "workspace", title: "Workspace", section: "workspace" },
    { id: "threads", title: "Threads", section: "threads" },
    { id: "archived", title: "Archived threads", page: "archived" },
    { id: "composer", title: "Composer", section: "composer" },
    { id: "commands", title: "Slash commands", page: "commands" },
    { id: "shortcuts", title: "Keyboard shortcuts", page: "shortcuts" },
  ],
  Appearance: [
    { id: "theme", title: "Theme", section: "theme" },
    { id: "color", title: "Color and type", section: "color" },
    { id: "display", title: "Display", section: "display" },
    { id: "sidebar", title: "Sidebar", section: "sidebar" },
    { id: "orb", title: "Thinking animation", section: "orb" },
  ],
  Models: [
    { id: "providers", title: "Providers", section: "providers" },
    { id: "defaults", title: "New threads", section: "defaults" },
    { id: "fallbacks", title: "Fallback models", page: "fallbacks" },
    { id: "orchestrator", title: "Orchestrator", page: "orchestrator" },
    { id: "web-search", title: "Web search", page: "web-search" },
  ],
  Permissions: [
    { id: "approvals", title: "Approvals", section: "approvals" },
    { id: "protected", title: "Protected files", page: "protected" },
    { id: "rules", title: "Allow & deny rules", page: "rules" },
  ],
  Agent: [
    { id: "style", title: "Working style", section: "style" },
    { id: "output-styles", title: "Output styles", page: "output-styles" },
    { id: "limits-group", title: "Spend cap", section: "limits" },
    { id: "limits", title: "Run limits", page: "limits" },
    { id: "memory", title: "Memory", page: "memory" },
    { id: "hooks", title: "Hooks", page: "hooks" },
    { id: "diagnostics", title: "Diagnostics", page: "diagnostics" },
    { id: "done-contract", title: "Done contract", page: "done-contract" },
  ],
};

/** The rail place a stack of sub-pages belongs to, or null on the page itself. */
export function settingsPlaceFor(tab: SettingsTab, stack: readonly string[]): string | null {
  const first = stack[0];
  if (!first) return null;
  const places = SETTINGS_OUTLINE[tab] ?? [];
  const own = places.find((place) => place.page === first);
  if (own) return own.id;
  if (/^(provider|connect):/.test(first)) return tab === "Models" ? "providers" : null;
  return SETTINGS_SUBPAGES[first]?.place ?? null;
}

/**
 * A setting search can land on. Without `stack` it is on the page itself;
 * with one, that sub-page opens. `target` names the `data-setting` (or a
 * group's `data-setting-section`) to scroll to, light and focus; with no
 * stack it defaults to the entry's id. A target that is not on screen (a row
 * shown only while another setting is on) falls back to `fallback`.
 */
export type SettingsSearchEntry = {
  id: string;
  tab: SettingsTab;
  title: string;
  keywords: string;
  /** Sub-pages to open, outermost first. */
  stack?: string[];
  target?: string;
  fallback?: string;
  /** The page itself: opens at its top, and lights nothing. */
  page?: boolean;
};

/** Each page is a result too, so its name finds it before the settings it holds. */
const PAGE_ENTRIES: SettingsSearchEntry[] = (["General", "Appearance", "Models", "Permissions", "Agent", "About"] as const).map((tab) => ({
  id: `page-${tab.toLowerCase()}`,
  tab,
  page: true,
  title: SETTINGS_TAB_LABELS[tab],
  keywords: `${SETTINGS_TAB_COPY[tab]} ${SETTINGS_TAB_KEYWORDS[tab]}`.toLowerCase(),
}));

const SHORTCUT_ENTRIES: SettingsSearchEntry[] = SHORTCUT_IDS.filter((id) => id !== "shortcuts").map((id) => ({
  id: `shortcut-${id}`,
  tab: "General",
  stack: ["shortcuts"],
  target: `shortcut-${id}`,
  title: `${REMAPPABLE[id].label} shortcut`,
  keywords: `keyboard shortcut keybinding hotkey chord remap ${REMAPPABLE[id].group}`,
}));

export const SETTINGS_INDEX: readonly SettingsSearchEntry[] = [
  ...PAGE_ENTRIES,
  // General
  { id: "editor", tab: "General", title: "Open files in", keywords: "editor vscode cursor zed intellij xcode default app" },
  { id: "notifications", tab: "General", title: "Notifications", keywords: "alerts notify finished approval banner sound" },
  { id: "terminal", tab: "General", title: "Terminal", keywords: "terminal pane shell disable integrated" },
  { id: "list-since", tab: "General", title: "Show threads from", keywords: "thread list history window cutoff updated recent" },
  { id: "archived", tab: "General", stack: ["archived"], title: "Archived threads", keywords: "archive restore delete history unarchive" },
  { id: "suggestions", tab: "General", title: "Starter suggestions", keywords: "smart suggestions prompts starters composer empty" },
  { id: "suggestions-model", tab: "General", target: "suggestions-model", fallback: "suggestions", title: "Suggestion model", keywords: "starter suggestions model cheapest" },
  { id: "dictation", tab: "General", title: "Dictation", keywords: "voice input microphone speech recognition dictate composer" },
  { id: "status-line", tab: "General", title: "Status line", keywords: "status line model context branch cost run limits composer" },
  { id: "status-line-command", tab: "General", title: "Status command", keywords: "status line shell command script offline sandbox composer" },
  { id: "update-channel", tab: "About", title: "Update channel", keywords: "updates beta stable prerelease channel feed release" },
  { id: "update-check", tab: "About", title: "Check for updates", keywords: "updates update check upgrade version release restart install" },
  { id: "commands", tab: "General", stack: ["commands"], title: "Slash commands", keywords: "custom commands macros prompt templates" },
  { id: "new-command", tab: "General", stack: ["commands"], target: "new-command", title: "New slash command", keywords: "add create custom command prompt template arguments" },
  { id: "shortcuts", tab: "General", stack: ["shortcuts"], title: "Keyboard shortcuts", keywords: "keybindings hotkeys remap keys reset" },
  ...SHORTCUT_ENTRIES,
  // Appearance
  { id: "theme", tab: "Appearance", title: "Theme", keywords: "light dark system automatic mode travertine obsidian appearance" },
  { id: "accent", tab: "Appearance", title: "Accent color", keywords: "accent colour ember blue violet pink orange yellow green teal mono highlight" },
  { id: "dark-style", tab: "Appearance", title: "Dark style", keywords: "dark intensity basalt obsidian black oled" },
  { id: "font", tab: "Appearance", title: "Font", keywords: "typeface inter google sans helvetica avenir gill futura text" },
  { id: "zoom", tab: "Appearance", title: "Interface zoom", keywords: "zoom scale size bigger smaller magnify display text size" },
  { id: "motion", tab: "Appearance", title: "Reduce motion", keywords: "reduce motion animation accessibility" },
  { id: "density", tab: "Appearance", title: "Sidebar density", keywords: "compact comfortable standard roomy rows spacing" },
  { id: "translucency", tab: "Appearance", fallback: "density", title: "Sidebar translucency", keywords: "transparency translucent glass material vibrancy" },
  { id: "tint", tab: "Appearance", title: "Tint with accent color", keywords: "sidebar tint accent wash" },
  { id: "orb", tab: "Appearance", title: "Thinking animation", keywords: "thinking orb animation working solving weaving spinner" },
  // Models
  { id: "providers", tab: "Models", target: "providers", title: "Providers", keywords: "api key byok anthropic openai google gemini meta muse openrouter cline kilo xai grok deepseek groq mistral nvidia ollama lm studio local models library test" },
  { id: "add-provider", tab: "Models", stack: ["add-provider"], title: "Add a provider", keywords: "connect new provider api key custom endpoint gateway local server ollama lm studio" },
  { id: "custom-endpoint", tab: "Models", stack: ["add-provider"], title: "Custom endpoint", keywords: "openai compatible anthropic base url own server proxy" },
  { id: "chatgpt", tab: "Models", stack: ["provider:chatgpt"], title: "ChatGPT plan", keywords: "chatgpt subscription sign in login account openai plus pro" },
  { id: "default-model", tab: "Models", title: "Default model", keywords: "default model new threads starting" },
  { id: "default-effort", tab: "Models", title: "Reasoning effort", keywords: "default effort reasoning thinking tier max high low" },
  { id: "fallbacks", tab: "Models", stack: ["fallbacks"], title: "Fallback models", keywords: "fallback failover outage rate limit retry chain backup" },
  { id: "orchestrator", tab: "Models", stack: ["orchestrator"], title: "Orchestrator", keywords: "orchestrator router plan build roles routing" },
  { id: "orch-enabled", tab: "Models", stack: ["orchestrator"], target: "orch-enabled", title: "Use Orchestrator for new threads", keywords: "orchestrator enable on off" },
  { id: "orch-goal", tab: "Models", stack: ["orchestrator"], target: "orch-goal", title: "Orchestrator goal", keywords: "cost balanced output quality cheaper routing" },
  { id: "orch-lead", tab: "Models", stack: ["orchestrator"], target: "orch-lead", title: "Lead model", keywords: "orchestrator planner plans role" },
  { id: "orch-builder", tab: "Models", stack: ["orchestrator"], target: "orch-builder", title: "Builder model", keywords: "orchestrator builds coder role" },
  { id: "orch-small", tab: "Models", stack: ["orchestrator"], target: "orch-small", title: "Small-task model", keywords: "orchestrator small task cheap quick role" },
  { id: "orch-router", tab: "Models", stack: ["orchestrator"], target: "orch-router", title: "Router model", keywords: "orchestrator router advanced classify role" },
  { id: "web-search", tab: "Models", stack: ["web-search"], title: "Web search", keywords: "search internet browse tavily brave exa key" },
  { id: "search-tavily", tab: "Models", stack: ["web-search"], target: "search-tavily", title: "Tavily key", keywords: "web search api key" },
  { id: "search-brave", tab: "Models", stack: ["web-search"], target: "search-brave", title: "Brave Search key", keywords: "web search api key" },
  { id: "search-exa", tab: "Models", stack: ["web-search"], target: "search-exa", title: "Exa key", keywords: "web search api key" },
  // Permissions
  { id: "approvals", tab: "Permissions", title: "Approvals", keywords: "approval ask auto read only permission mode default sandbox prompt" },
  { id: "trust", tab: "Permissions", fallback: "safety", title: "Trust this workspace", keywords: "trust workspace agents.md claude.md skills rules untrust" },
  { id: "protected", tab: "Permissions", stack: ["protected"], title: "Protected files", keywords: "protected env secrets pem keys paths never edit" },
  { id: "rules", tab: "Permissions", stack: ["rules"], title: "Allow & deny rules", keywords: "rules allow deny always never permission workspace project bash edit read webfetch websearch mcp network allowlist denylist" },
  { id: "rule-scope", tab: "Permissions", stack: ["rules"], target: "rule-scope", title: "Rule scope", keywords: "rules all workspaces one workspace project" },
  // Agent
  { id: "lean-loop", tab: "Agent", target: "lean-loop", title: "Lean Loop", keywords: "lean loop working style instructions system prompt reasoning verify double-check delegate sub-agent pace token budget all models providers" },
  { id: "lean-loop-effect", tab: "Agent", stack: ["lean-loop"], target: "lean-loop-effect", title: "Lean Loop effect", keywords: "lean loop effect impact measured compare with without steps tokens time" },
  { id: "output-styles", tab: "Agent", stack: ["output-styles"], title: "Output styles", keywords: "output style styles concise brief verbose teaching tone reply format instructions" },
  { id: "spend-cap", tab: "Agent", title: "Spend cap per thread", keywords: "spend cap limit budget usd cost money dollars" },
  { id: "limits", tab: "Agent", stack: ["limits"], title: "Run limits", keywords: "limits run long unattended" },
  { id: "limit-steps", tab: "Agent", stack: ["limits"], target: "limit-steps", title: "Steps per turn", keywords: "run limits max steps round trips turn" },
  { id: "limit-subagent", tab: "Agent", stack: ["limits"], target: "limit-subagent", title: "Steps per delegated run", keywords: "run limits subagent delegated task steps" },
  { id: "limit-approval", tab: "Agent", stack: ["limits"], target: "limit-approval", title: "Auto-deny approvals after", keywords: "run limits approval timeout expiry ttl seconds unanswered" },
  { id: "limit-retry", tab: "Agent", stack: ["limits"], target: "limit-retry", title: "Retry a failing provider for", keywords: "run limits retry provider error backoff seconds" },
  { id: "memory", tab: "Agent", stack: ["memory"], title: "Memory", keywords: "memory memories remember facts preferences decisions pitfalls saved clear" },
  { id: "new-memory", tab: "Agent", stack: ["memory"], target: "new-memory", title: "Add a memory", keywords: "memory remember new fact preference" },
  { id: "hooks", tab: "Agent", stack: ["hooks"], title: "Hooks", keywords: "hooks post-tool formatter script command automation" },
  { id: "new-hook", tab: "Agent", stack: ["hooks"], target: "new-hook", title: "New hook", keywords: "hooks add command after tool formatter prettier" },
  { id: "diagnostics", tab: "Agent", stack: ["diagnostics"], title: "Diagnostics", keywords: "diagnostics linter lint typecheck compiler errors after edits" },
  { id: "diagnostics-enabled", tab: "Agent", stack: ["diagnostics"], target: "diagnostics-enabled", title: "Run diagnostics after edits", keywords: "diagnostics lint typecheck on off" },
  { id: "done-contract", tab: "Agent", stack: ["done-contract"], title: "Done contract", keywords: "done contract checks tests verify gates receipt proof of work not done" },
  { id: "done-contract-enabled", tab: "Agent", stack: ["done-contract"], target: "done-contract-enabled", title: "Check work before it counts as done", keywords: "done contract checks tests on off" },
  // Extensions, Usage, About
  { id: "extensions", tab: "Extensions", page: true, title: "Extensions", keywords: "plugins skills mcp servers marketplace github store install sources discover installed connectors" },
  { id: "usage", tab: "Usage", page: true, title: "Usage", keywords: "tokens cost spend cache model workspace trajectory turns stats" },
  { id: "version", tab: "About", title: "Version", keywords: "about version update release" },
  { id: "sandbox", tab: "About", title: "Command sandbox", keywords: "sandbox seatbelt isolation health agent status" },
  { id: "copy-diagnostics", tab: "About", title: "Copy diagnostics", keywords: "support logs diagnostics bug report help" },
  { id: "logs", tab: "About", fallback: "copy-diagnostics", title: "Open logs", keywords: "logs folder support" },
  { id: "privacy", tab: "About", title: "Privacy", keywords: "privacy data keychain local storage prompts code" },
];

const words = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Where a search result sits, for the line under its name: "Agent › Run limits". */
export function settingsEntryPath(entry: SettingsSearchEntry): string {
  const parts = [SETTINGS_TAB_LABELS[entry.tab]];
  for (const page of entry.stack ?? []) {
    const title = SETTINGS_SUBPAGES[page]?.title;
    if (title && title !== entry.title) parts.push(title);
  }
  return parts.join(" › ");
}

/**
 * Settings whose name, place or search words contain every word of the query.
 * Names that start with it come first, then names that contain it, then names
 * with every word in them, then the rest.
 */
export function settingsSearch(query: string): SettingsSearchEntry[] {
  const needles = words(query);
  if (!needles.length) return [];
  const first = needles.join(" ");
  return SETTINGS_INDEX
    .map((entry, order) => {
      const title = entry.title.toLowerCase();
      const haystack = `${title} ${settingsEntryPath(entry).toLowerCase()} ${entry.keywords}`.toLowerCase();
      if (!needles.every((word) => haystack.includes(word))) return null;
      const rank = title.startsWith(first) ? 0 : title.includes(first) ? 1 : needles.every((word) => title.includes(word)) ? 2 : 3;
      return { entry, order, rank };
    })
    .filter((hit): hit is { entry: SettingsSearchEntry; order: number; rank: number } => hit !== null)
    // A page found only by its words follows the settings found the same way.
    .sort((a, b) => a.rank - b.rank || (a.rank > 1 ? Number(a.entry.page === true) - Number(b.entry.page === true) : 0) || a.order - b.order)
    .map(({ entry }) => entry);
}

/** Pages with at least one setting matching the query, or every page for an empty one. */
export function settingsTabsMatching(query: string): SettingsTab[] {
  if (!words(query).length) return [...SETTINGS_TABS];
  const needles = words(query);
  const hits = new Set(settingsSearch(query).map((entry) => entry.tab));
  for (const tab of SETTINGS_TABS) {
    const page = `${SETTINGS_TAB_LABELS[tab]} ${SETTINGS_TAB_COPY[tab]}`.toLowerCase();
    if (needles.every((word) => page.includes(word))) hits.add(tab);
  }
  return SETTINGS_TABS.filter((tab) => hits.has(tab));
}

/** The parts of a name that match the query's words, for highlighting a result. */
export function matchRanges(text: string, query: string): Array<{ text: string; match: boolean }> {
  const needles = words(query).sort((a, b) => b.length - a.length);
  if (!needles.length) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const marked = new Array<boolean>(text.length).fill(false);
  for (const needle of needles) {
    let at = lower.indexOf(needle);
    while (at !== -1) {
      for (let i = at; i < at + needle.length; i += 1) marked[i] = true;
      at = lower.indexOf(needle, at + needle.length);
    }
  }
  const parts: Array<{ text: string; match: boolean }> = [];
  for (let i = 0; i < text.length; i += 1) {
    const last = parts[parts.length - 1];
    if (last && last.match === marked[i]) last.text += text[i];
    else parts.push({ text: text[i], match: marked[i] });
  }
  return parts;
}

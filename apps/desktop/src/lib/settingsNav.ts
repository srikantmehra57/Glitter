import { SETTINGS_TABS, type SettingsTab } from "./types";

/**
 * Settings' information architecture. Seven pages, named for what people come
 * to do, each a short list; anything detailed lives one level down on a
 * sub-page reached from a row. The rail, search and the command palette all
 * read these names, so a page or a setting has one name everywhere.
 */
export const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
  General: "General",
  Appearance: "Appearance",
  Models: "Models",
  Agent: "Agent",
  Extensions: "Extensions",
  Usage: "Usage",
  About: "About",
};

/** The rail's clusters, top to bottom. They carry no labels; space separates them. */
export const SETTINGS_NAV_GROUPS: ReadonlyArray<readonly SettingsTab[]> = [
  ["General", "Appearance"],
  ["Models", "Agent", "Extensions"],
  ["Usage", "About"],
];

/** One line under each page title. */
export const SETTINGS_TAB_COPY: Record<SettingsTab, string> = {
  General: "Your editor, notifications, threads and the composer.",
  Appearance: "Make Glitter look and move the way you like.",
  Models: "Where your models come from, and what new threads start with.",
  Agent: "What the agent may do on its own, and what it remembers.",
  Extensions: "Plugins, skills and MCP servers.",
  Usage: "Tokens and estimated spend, counted on this Mac.",
  About: "Version, privacy and help when something goes wrong.",
};

/** Extra words the command palette matches a page by. */
export const SETTINGS_TAB_KEYWORDS: Record<SettingsTab, string> = {
  General: "editor notifications threads archive terminal suggestions slash commands keyboard shortcuts",
  Appearance: "theme dark light accent color font zoom motion sidebar orb",
  Models: "provider api key add model test custom endpoint default effort fallback orchestrator web search chatgpt",
  Agent: "approvals permissions rules protected files limits spend cap memory hooks diagnostics trust",
  Extensions: "plugins skills mcp servers store github",
  Usage: "tokens spend cost cache",
  About: "version logs privacy support sandbox diagnostics",
};

/**
 * Sub-pages, by id. A provider's own page (`provider:<id>`) and a new
 * connection (`connect:<id>`) are named by the provider and are not listed.
 */
export const SETTINGS_SUBPAGES: Record<string, { tab: SettingsTab; title: string; description: string }> = {
  archived: { tab: "General", title: "Archived threads", description: "Hidden from the sidebar. Restore one, or delete it for good." },
  commands: { tab: "General", title: "Slash commands", description: "Your own prompts in the composer’s / menu. $ARGUMENTS marks where your words go." },
  shortcuts: { tab: "General", title: "Keyboard shortcuts", description: "Click a shortcut, then press the new keys. Typing and approval keys stay fixed." },
  "add-provider": { tab: "Models", title: "Add a provider", description: "A model lab, a gateway, a server on this Mac, or your own endpoint." },
  fallbacks: { tab: "Models", title: "Fallback models", description: "When a model hits a rate limit or an outage, the turn carries on with the next one." },
  orchestrator: { tab: "Models", title: "Orchestrator", description: "Split each turn between a model that plans and a model that builds." },
  "web-search": { tab: "Models", title: "Web search", description: "Give the agent a search key. Without one it can still read pages by address." },
  protected: { tab: "Agent", title: "Protected files", description: "Edits to these always ask first, in every mode, and the agent’s commands can’t change them." },
  rules: { tab: "Agent", title: "Allow & deny rules", description: "Skip the question for tools you trust, or refuse the ones you never want." },
  limits: { tab: "Agent", title: "Run limits", description: "How far a run goes before it hands back to you." },
  memory: { tab: "Agent", title: "Memory", description: "What the agent keeps between threads." },
  hooks: { tab: "Agent", title: "Hooks", description: "Run a command after a tool finishes, such as a formatter." },
  diagnostics: { tab: "Agent", title: "Diagnostics", description: "Send linter and compiler errors back to the agent after it edits a file." },
};

/** A setting search can land on: a row on a page (flashed when reached) or a sub-page. */
export type SettingsSearchEntry = {
  id: string;
  tab: SettingsTab;
  title: string;
  keywords: string;
  /** Sub-pages to open, outermost first. */
  stack?: string[];
};

export const SETTINGS_INDEX: readonly SettingsSearchEntry[] = [
  { id: "editor", tab: "General", title: "Open files in", keywords: "editor vscode cursor zed intellij xcode" },
  { id: "notifications", tab: "General", title: "Notifications", keywords: "alerts notify finished approval" },
  { id: "list-since", tab: "General", title: "Show threads from", keywords: "thread list history window cutoff updated" },
  { id: "archived", tab: "General", stack: ["archived"], title: "Archived threads", keywords: "archive restore delete history" },
  { id: "suggestions", tab: "General", title: "Starter suggestions", keywords: "smart suggestions prompts starters" },
  { id: "commands", tab: "General", stack: ["commands"], title: "Slash commands", keywords: "custom commands macros prompt templates" },
  { id: "shortcuts", tab: "General", stack: ["shortcuts"], title: "Keyboard shortcuts", keywords: "keybindings hotkeys remap keys" },
  { id: "terminal", tab: "General", title: "Terminal", keywords: "terminal pane shell disable" },
  { id: "theme", tab: "Appearance", title: "Theme", keywords: "light dark system mode travertine obsidian" },
  { id: "accent", tab: "Appearance", title: "Accent color", keywords: "accent colour ember blue violet pink orange yellow green teal mono" },
  { id: "dark-style", tab: "Appearance", title: "Dark style", keywords: "dark intensity basalt obsidian black oled" },
  { id: "font", tab: "Appearance", title: "Font", keywords: "typeface inter google sans helvetica avenir gill futura" },
  { id: "zoom", tab: "Appearance", title: "Interface zoom", keywords: "zoom scale size bigger smaller magnify display" },
  { id: "motion", tab: "Appearance", title: "Reduce motion", keywords: "reduce motion animation accessibility" },
  { id: "density", tab: "Appearance", title: "Sidebar density", keywords: "compact comfortable standard rows spacing" },
  { id: "translucency", tab: "Appearance", title: "Sidebar translucency", keywords: "transparency translucent glass material" },
  { id: "tint", tab: "Appearance", title: "Tint with accent color", keywords: "sidebar tint accent wash" },
  { id: "orb", tab: "Appearance", title: "Thinking animation", keywords: "thinking orb animation working solving weaving" },
  { id: "providers", tab: "Models", title: "Providers", keywords: "api key byok anthropic openai google gemini meta muse openrouter cline kilo xai grok deepseek groq mistral nvidia ollama lm studio local custom endpoint models library test" },
  { id: "add-provider", tab: "Models", stack: ["add-provider"], title: "Add a provider", keywords: "connect new provider api key custom endpoint gateway local server" },
  { id: "chatgpt", tab: "Models", stack: ["provider:chatgpt"], title: "ChatGPT plan", keywords: "chatgpt subscription sign in login account openai" },
  { id: "default-model", tab: "Models", title: "Default model", keywords: "default model new threads" },
  { id: "default-effort", tab: "Models", title: "Reasoning effort", keywords: "default effort reasoning thinking tier" },
  { id: "fallbacks", tab: "Models", stack: ["fallbacks"], title: "Fallback models", keywords: "fallback failover outage rate limit retry chain" },
  { id: "orchestrator", tab: "Models", stack: ["orchestrator"], title: "Orchestrator", keywords: "orchestrator lead builder router small task roles goal routing cost" },
  { id: "web-search", tab: "Models", stack: ["web-search"], title: "Web search", keywords: "search tavily brave exa key" },
  { id: "approvals", tab: "Agent", title: "Approvals", keywords: "approval ask auto read only permission mode sandbox" },
  { id: "trust", tab: "Agent", title: "Trust this workspace", keywords: "trust workspace agents.md claude.md skills rules" },
  { id: "spend-cap", tab: "Agent", title: "Spend cap per thread", keywords: "spend cap limit budget usd cost money dollars" },
  { id: "protected", tab: "Agent", stack: ["protected"], title: "Protected files", keywords: "protected env secrets pem keys" },
  { id: "rules", tab: "Agent", stack: ["rules"], title: "Allow & deny rules", keywords: "rules allow deny always permission workspace project bash edit read webfetch websearch mcp network allowlist denylist" },
  { id: "limits", tab: "Agent", stack: ["limits"], title: "Run limits", keywords: "steps limit delegated retry approval timeout expiry unattended" },
  { id: "memory", tab: "Agent", stack: ["memory"], title: "Memory", keywords: "memory memories remember facts preferences decisions pitfalls" },
  { id: "hooks", tab: "Agent", stack: ["hooks"], title: "Hooks", keywords: "hooks post-tool formatter script command" },
  { id: "diagnostics", tab: "Agent", stack: ["diagnostics"], title: "Diagnostics", keywords: "diagnostics linter lint typecheck compiler errors after edits" },
  { id: "extensions", tab: "Extensions", title: "Extensions", keywords: "plugins skills mcp servers marketplace github store install sources" },
  { id: "usage", tab: "Usage", title: "Usage", keywords: "tokens cost spend cache model workspace trajectory turns" },
  { id: "version", tab: "About", title: "Version", keywords: "about version update release" },
  { id: "copy-diagnostics", tab: "About", title: "Copy diagnostics", keywords: "support logs diagnostics bug report help" },
  { id: "logs", tab: "About", title: "Open logs", keywords: "logs folder support" },
  { id: "sandbox", tab: "About", title: "Command sandbox", keywords: "sandbox seatbelt isolation health agent status" },
  { id: "privacy", tab: "About", title: "Privacy", keywords: "privacy data keychain local storage" },
];

const words = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** Settings whose name, page or search words contain every word of the query, names that start with it first. */
export function settingsSearch(query: string): SettingsSearchEntry[] {
  const needles = words(query);
  if (!needles.length) return [];
  const first = needles.join(" ");
  return SETTINGS_INDEX
    .filter((entry) => {
      const haystack = `${entry.title} ${SETTINGS_TAB_LABELS[entry.tab]} ${entry.keywords}`.toLowerCase();
      return needles.every((word) => haystack.includes(word));
    })
    .map((entry, order) => ({ entry, order, rank: entry.title.toLowerCase().startsWith(first) ? 0 : entry.title.toLowerCase().includes(first) ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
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

/** Where a search result sits, for the line under its name: "Agent › Run limits". */
export function settingsEntryPath(entry: SettingsSearchEntry): string {
  const parts = [SETTINGS_TAB_LABELS[entry.tab]];
  for (const page of entry.stack ?? []) {
    const title = SETTINGS_SUBPAGES[page]?.title;
    if (title && title !== entry.title) parts.push(title);
  }
  return parts.join(" › ");
}

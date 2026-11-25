import { SETTINGS_TABS, type SettingsTab } from "./types";

/**
 * Settings' information architecture: what each page is called, which group it
 * sits in, the line under its title, the words a search finds it by, and the
 * setting-level jump targets so searching lands straight on the right section.
 * The command palette and the Settings navigation both read these, so a page
 * has one name everywhere.
 */
export const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
  "Models & providers": "Models & providers",
  Orchestrator: "Orchestrator",
  Extensions: "Extensions",
  Permissions: "Safety & permissions",
  Automation: "Hooks & diagnostics",
  Threads: "Threads & memory",
  General: "General",
  Theme: "Appearance",
  Shortcuts: "Commands & shortcuts",
  Usage: "Usage",
  Diagnostics: "Diagnostics & about",
};

export const SETTINGS_NAV_GROUPS: ReadonlyArray<{ label: string; tabs: readonly SettingsTab[] }> = [
  { label: "AI", tabs: ["Models & providers", "Orchestrator"] },
  { label: "Workspace", tabs: ["Extensions", "Permissions", "Automation", "Threads"] },
  { label: "App", tabs: ["General", "Theme", "Shortcuts", "Usage"] },
  { label: "System", tabs: ["Diagnostics"] },
];

export const SETTINGS_TAB_COPY: Record<SettingsTab, string> = {
  "Models & providers": "Connect your ChatGPT plan, an API provider, or a local server. Build your model library and set thread defaults.",
  Orchestrator: "Route turns across a Lead that plans, a Builder that executes, and a Small-task model. Off by default.",
  Extensions: "Plugins, skills and MCP servers, from the built-in store, GitHub or your own.",
  Permissions: "Approval boundaries, protected paths, allow/deny rules, run limits and spend caps.",
  Automation: "Sandboxed post-tool hooks and post-edit compiler or linter diagnostics.",
  Threads: "Sidebar thread cutoff, durable cross-session memory, and your archived threads.",
  General: "Default editor, desktop notifications and smart starter suggestions.",
  Theme: "Theme depth, zoom, motion, typography, accent colour, sidebar shell and thinking orb.",
  Shortcuts: "Custom slash prompt templates and every keyboard shortcut.",
  Usage: "Tokens and estimated spend, counted on this Mac as each turn finishes.",
  Diagnostics: "Runtime and sandbox health, workspace trust, support logs, version and privacy.",
};

export type SettingsSectionTarget = {
  id: string;
  tab: SettingsTab;
  title: string;
  description: string;
  keywords: string;
};

export const SETTINGS_SECTIONS: readonly SettingsSectionTarget[] = [
  { id: "mp-providers", tab: "Models & providers", title: "Providers & endpoints", description: "Connect a ChatGPT plan, a model provider, or a local server", keywords: "chatgpt subscription sign in login account api key byok anthropic openai google gemini openrouter cline kilo xai grok deepseek groq mistral nvidia nim ollama lm studio local custom endpoint" },
  { id: "mp-models", tab: "Models & providers", title: "Model library & adder", description: "Add models, context windows, output caps, effort tiers, modalities and pricing", keywords: "add model edit remove library test latency context window max output tokens pricing cost vision images documents video" },
  { id: "mp-defaults", tab: "Models & providers", title: "New thread defaults", description: "Default model and reasoning effort for new threads", keywords: "default model reasoning effort tier" },
  { id: "mp-fallbacks", tab: "Models & providers", title: "Fallback models", description: "Ordered failover chain on transient outages or rate limits", keywords: "fallback chain failover retry outage rate limit" },
  { id: "mp-search", tab: "Models & providers", title: "Web search keys", description: "Optional Tavily, Brave Search or Exa keys", keywords: "web search tavily brave exa" },
  { id: "orch-mode", tab: "Orchestrator", title: "Orchestrator & goal", description: "Enable multi-model routing and set cost vs output goal", keywords: "orchestrator goal cost balanced output" },
  { id: "orch-roles", tab: "Orchestrator", title: "Role assignments & checks", description: "Lead, Builder, Small-task and Router models with live probes", keywords: "lead builder small task router roles probes capability check" },
  { id: "orch-disclosure", tab: "Orchestrator", title: "Data disclosure", description: "Providers receiving prompts and code across roles", keywords: "data disclosure privacy providers" },
  { id: "perm-approvals", tab: "Permissions", title: "Default approvals & terminal", description: "Ask, Auto or Read only mode and integrated terminal access", keywords: "approval sandbox read only ask auto full access terminal disable" },
  { id: "perm-protected", tab: "Permissions", title: "Protected files", description: "Files edits always ask about and shell commands cannot touch", keywords: "protected files env secrets agents.md claude.md" },
  { id: "perm-rules", tab: "Permissions", title: "Tool allow & deny rules", description: "Global and per-workspace Tool(pattern) allowlists and denylists", keywords: "rules workspace project global scope allow deny always never allowlist denylist bash edit read webfetch websearch mcp" },
  { id: "perm-limits", tab: "Permissions", title: "Run limits & spend cap", description: "Step caps, approval timeout, retry budget and USD spend cap", keywords: "steps limit max steps delegated retry expiry timeout spend cap usd budget unattended" },
  { id: "auto-hooks", tab: "Automation", title: "Post-tool hooks", description: "Run sandboxed formatters or scripts after matching tools", keywords: "hooks hook post-tool formatter script command" },
  { id: "auto-diagnostics", tab: "Automation", title: "Post-edit diagnostics", description: "Feed linter, typecheck or compiler errors back after edits", keywords: "diagnostics diagnostic linter lint typecheck compiler language server errors after edits" },
  { id: "threads-list", tab: "Threads", title: "Thread list window", description: "How far back the sidebar lists active threads", keywords: "thread list cutoff window updated within" },
  { id: "threads-memory", tab: "Threads", title: "Durable memory", description: "Cross-session project and global memories", keywords: "memory memories cross-session facts preferences decisions pitfalls" },
  { id: "threads-archive", tab: "Threads", title: "Archived threads", description: "Restore or permanently delete archived threads", keywords: "archive restore delete history" },
  { id: "gen-workspace", tab: "General", title: "Editor & notifications", description: "External editor choice and completion alerts", keywords: "editor vscode cursor zed intellij notifications alerts" },
  { id: "gen-suggestions", tab: "General", title: "Smart suggestions", description: "Predict starter prompts from workspace state", keywords: "suggestions smart starters prompt" },
  { id: "theme-mode", tab: "Theme", title: "Interface theme & depth", description: "System, Light (Travertine) or Dark (Basalt / Obsidian / True black)", keywords: "light dark system intensity subtle mid pure black oled travertine obsidian basalt" },
  { id: "theme-display", tab: "Theme", title: "Display & accessibility", description: "Native interface zoom and reduced motion", keywords: "display interface zoom scale magnify enlarge shrink reduce motion accessibility animation" },
  { id: "theme-font", tab: "Theme", title: "Font", description: "Interface typeface (System, Inter, Google Sans, macOS sans)", keywords: "font typeface inter google sans helvetica avenir gill futura" },
  { id: "theme-accent", tab: "Theme", title: "Accent color", description: "Nine accent palettes for dark and light themes", keywords: "accent color colour ember mono blue violet pink orange yellow green teal" },
  { id: "theme-sidebar", tab: "Theme", title: "Sidebar shell", description: "Row density, translucency and accent tint", keywords: "sidebar density standard comfortable compact rows spacing tint translucent translucency transparency" },
  { id: "theme-orb", tab: "Theme", title: "Thinking orb", description: "Live thinking animation style and preview", keywords: "thinking orb animation working solving weaving" },
  { id: "short-commands", tab: "Shortcuts", title: "Custom slash commands", description: "Reusable prompt templates in the composer slash menu", keywords: "custom commands slash macros prompts templates" },
  { id: "short-keys", tab: "Shortcuts", title: "Keyboard shortcuts", description: "Remap or inspect app, thread, composer and approval keys", keywords: "keybindings hotkeys remap shortcuts" },
  { id: "usage-telemetry", tab: "Usage", title: "Tokens & spend", description: "Tokens per day, by model and workspace, tools and recent turns", keywords: "tokens cost spend cache daily model workspace tools trajectory turns calls" },
  { id: "diag-health", tab: "Diagnostics", title: "Runtime & sandbox health", description: "Agent status, OS sandbox, workspace trust and log bundle", keywords: "logs health protocol sandbox trust diagnostics copy" },
  { id: "diag-about", tab: "Diagnostics", title: "About & privacy", description: "App version, local-first storage and provider privacy", keywords: "about version update cli privacy data" },
];

const SEARCH_TERMS: Record<SettingsTab, string> = {
  "Models & providers": SETTINGS_SECTIONS.filter((s) => s.tab === "Models & providers").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" ") + " picker hide show",
  Orchestrator: SETTINGS_SECTIONS.filter((s) => s.tab === "Orchestrator").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" ") + " model mixing delegation sub-agents subagents",
  Extensions: "skills mcp servers plugins import store install github marketplace source repository update",
  Permissions: SETTINGS_SECTIONS.filter((s) => s.tab === "Permissions").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" "),
  Automation: SETTINGS_SECTIONS.filter((s) => s.tab === "Automation").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" "),
  Threads: SETTINGS_SECTIONS.filter((s) => s.tab === "Threads").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" "),
  General: SETTINGS_SECTIONS.filter((s) => s.tab === "General").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" "),
  Theme: SETTINGS_SECTIONS.filter((s) => s.tab === "Theme").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" "),
  Shortcuts: SETTINGS_SECTIONS.filter((s) => s.tab === "Shortcuts").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" "),
  Usage: SETTINGS_SECTIONS.filter((s) => s.tab === "Usage").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" "),
  Diagnostics: SETTINGS_SECTIONS.filter((s) => s.tab === "Diagnostics").map((s) => `${s.title} ${s.description} ${s.keywords}`).join(" "),
};

/** Pages whose name, description or search words contain every word of the query. */
export function settingsTabsMatching(query: string): SettingsTab[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...SETTINGS_TABS];
  return SETTINGS_TABS.filter((tab) => {
    const haystack = `${tab} ${SETTINGS_TAB_LABELS[tab]} ${SETTINGS_TAB_COPY[tab]} ${SEARCH_TERMS[tab]}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** Setting-level jump targets matching a non-empty query. */
export function settingsSectionsMatching(query: string): SettingsSectionTarget[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return SETTINGS_SECTIONS.filter((section) => {
    const tabMeta = `${section.tab} ${SETTINGS_TAB_LABELS[section.tab]}`;
    const haystack = `${section.title} ${section.description} ${section.keywords} ${tabMeta}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

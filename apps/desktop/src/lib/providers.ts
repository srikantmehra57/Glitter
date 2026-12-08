/**
 * The model providers the built-in harness can use, as Settings shows them.
 * The bridge (`packages/glitter-harness/src/harness/providers.ts`) holds the wire
 * details and the native shell the list of ids it will store keys for; a test
 * keeps the three in step. Custom endpoints are not listed here: the native
 * shell mints their ids (`custom-1`…) and they arrive with the keychain
 * status, so any number of them can coexist.
 */

import { activeChatGptPlan, CHATGPT_API_ROOT, CHATGPT_PROVIDER_ID, type ChatGptStatus } from "../../../../packages/glitter-harness/src/chatgpt-plan";

/** The two wires a model provider can speak. */
export type ProviderWire = "openai" | "anthropic";

export type ProviderEntry = {
  id: string;
  name: string;
  detail: string;
  /** Format hint for the key field. */
  placeholder?: string;
  /** Runs on this Mac: no key needed, and the address can change. */
  local?: boolean;
  /** The user supplies the address (a custom endpoint). */
  custom?: boolean;
  /** The wire a custom endpoint speaks; absent for providers with a fixed one. */
  wire?: ProviderWire;
  defaultUrl?: string;
  /** Where the user creates a key, opened from the key form. */
  keyUrl?: string;
};

export const PROVIDERS: ProviderEntry[] = [
  { id: "anthropic", name: "Anthropic", detail: "Claude models, with extended thinking for effort levels.", placeholder: "sk-ant-…", keyUrl: "https://platform.claude.com/settings/keys", defaultUrl: "https://api.anthropic.com/v1" },
  { id: "openai", name: "OpenAI", detail: "GPT and reasoning models.", placeholder: "sk-…", keyUrl: "https://platform.openai.com/api-keys", defaultUrl: "https://api.openai.com/v1" },
  { id: "google", name: "Google Gemini", detail: "Gemini models, with a key from Google AI Studio.", placeholder: "AIza…", keyUrl: "https://aistudio.google.com/apikey", defaultUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { id: "openrouter", name: "OpenRouter", detail: "Hundreds of models from many labs behind one key.", placeholder: "sk-or-…", keyUrl: "https://openrouter.ai/settings/keys", defaultUrl: "https://openrouter.ai/api/v1" },
  { id: "cline", name: "Cline API", detail: "Anthropic, OpenAI, Google and more behind one Cline key.", placeholder: "sk-…", keyUrl: "https://app.cline.bot/dashboard/account", defaultUrl: "https://api.cline.bot/api/v1" },
  { id: "kilo", name: "Kilo API", detail: "Anthropic, OpenAI, Google and more behind one Kilo key.", placeholder: "eyJ…", keyUrl: "https://app.kilo.ai/profile", defaultUrl: "https://ai-gateway.kilo.ai/api/v1" },
  { id: "meta", name: "Meta Model API", detail: "Muse Wonder, Spark and Ember models from Meta.", placeholder: "LLM_…", keyUrl: "https://dev.meta.ai/docs/authentication#get-an-api-key", defaultUrl: "https://api.meta.ai/v1" },
  { id: "xai", name: "xAI", detail: "Grok models through the xAI API.", placeholder: "xai-…", keyUrl: "https://console.x.ai/", defaultUrl: "https://api.x.ai/v1" },
  { id: "deepseek", name: "DeepSeek", detail: "DeepSeek chat and reasoner models.", placeholder: "sk-…", keyUrl: "https://platform.deepseek.com/api_keys", defaultUrl: "https://api.deepseek.com/v1" },
  { id: "groq", name: "Groq", detail: "Open models on fast inference hardware.", placeholder: "gsk_…", keyUrl: "https://console.groq.com/keys", defaultUrl: "https://api.groq.com/openai/v1" },
  { id: "mistral", name: "Mistral", detail: "Mistral and Codestral models.", keyUrl: "https://console.mistral.ai/api-keys", defaultUrl: "https://api.mistral.ai/v1" },
  { id: "nvidia", name: "NVIDIA NIM", detail: "Open models such as Kimi, GLM and Nemotron, hosted by NVIDIA.", placeholder: "nvapi-…", keyUrl: "https://build.nvidia.com/settings/api-keys", defaultUrl: "https://integrate.api.nvidia.com/v1" },
  { id: "ollama", name: "Ollama", detail: "Models running on this Mac. No key needed.", local: true, defaultUrl: "http://localhost:11434/v1" },
  { id: "lmstudio", name: "LM Studio", detail: "Models served by LM Studio on this Mac. No key needed.", local: true, defaultUrl: "http://localhost:1234/v1" },
];

export const CHATGPT_PROVIDER: ProviderEntry = { id: CHATGPT_PROVIDER_ID, name: "ChatGPT plan", detail: "Use the model access included in your ChatGPT plan.", defaultUrl: CHATGPT_API_ROOT };

/** The wire a built-in provider speaks; custom endpoints carry their own. */
export function providerFixedWire(id: string): ProviderWire {
  return id === "anthropic" ? "anthropic" : "openai";
}

export const PROVIDER_IDS = PROVIDERS.map((provider) => provider.id);

/**
 * Web search providers for the built-in agent's `web_search` tool. Keys are
 * stored like model keys and sent only to their own provider; the first one
 * saved, in this order, is the one the agent uses.
 */
export const SEARCH_PROVIDERS: ProviderEntry[] = [
  { id: "tavily", name: "Tavily", detail: "Search built for agents, with page summaries.", placeholder: "tvly-…", keyUrl: "https://app.tavily.com/home" },
  { id: "brave", name: "Brave Search", detail: "Brave's independent web index.", keyUrl: "https://api-dashboard.search.brave.com/app/keys" },
  { id: "exa", name: "Exa", detail: "Neural search with page text.", keyUrl: "https://dashboard.exa.ai/api-keys" },
];

export const SEARCH_PROVIDER_IDS = SEARCH_PROVIDERS.map((provider) => provider.id);

/** Every fixed id the keychain stores a key for: model providers, then search providers. */
export const KEYED_PROVIDER_IDS = [...PROVIDER_IDS, ...SEARCH_PROVIDER_IDS];

export function isSearchProviderId(id: string): boolean {
  return SEARCH_PROVIDER_IDS.includes(id);
}

/** A minted custom-endpoint id, as the native keychain stores it. */
export function isCustomProviderId(id: string): boolean {
  return /^custom-\d{1,4}$/.test(id);
}

/** What the renderer may know about a saved provider credential: never the key itself. */
export type ProviderStatus = { id: string; configured: boolean; keyHint: string | null; baseUrl: string | null; name?: string | null; wire?: string | null };

export function withChatGptProvider(rows: ProviderStatus[], status: ChatGptStatus | null): ProviderStatus[] {
  const keys = rows.filter((row) => row.id !== CHATGPT_PROVIDER_ID);
  if (!activeChatGptPlan(status)) return keys;
  return [...keys, { id: CHATGPT_PROVIDER_ID, configured: true, keyHint: null, baseUrl: CHATGPT_API_ROOT }];
}

const WIRE_LABEL: Record<ProviderWire, string> = { openai: "OpenAI-compatible", anthropic: "Anthropic Messages" };

/** The wire a status row names, narrowed from the string the keychain sends. */
export function providerWire(wire?: string | null): ProviderWire | undefined {
  return wire === "anthropic" || wire === "openai" ? wire : undefined;
}

/** The label for a wire, as the Providers page names it. */
export function providerWireLabel(wire?: ProviderWire): string {
  return wire ? WIRE_LABEL[wire] : "";
}

/** Custom endpoints the keychain holds, as Settings and the pickers show them. */
export function customProviders(status: ReadonlyArray<Pick<ProviderStatus, "id" | "name" | "wire" | "baseUrl">>): ProviderEntry[] {
  return status.filter((row) => isCustomProviderId(row.id)).map((row) => {
    const wire = providerWire(row.wire);
    return {
      id: row.id,
      name: row.name?.trim() || "Custom endpoint",
      detail: [wire ? providerWireLabel(wire) : null, row.baseUrl].filter(Boolean).join(" · "),
      custom: true as const,
      ...(wire ? { wire } : {}),
    };
  });
}

/** Labs a catalog names that are not providers in the list above. */
const LAB_NAMES: Record<string, string> = { opencode: "OpenCode Zen", grok: "xAI", "x-ai": "xAI", "z-ai": "Z.ai", moonshotai: "Moonshot AI", mistralai: "Mistral", "meta-llama": "Meta", "deepseek-ai": "DeepSeek", qwen: "Qwen", "cline-free": "Cline" };

/** A provider's or lab's display name; a custom endpoint takes the name the user gave it. */
export function providerName(id?: string, customs: ReadonlyArray<{ id: string; name: string }> = []): string {
  if (!id) return "Models";
  if (id === CHATGPT_PROVIDER_ID) return CHATGPT_PROVIDER.name;
  const custom = customs.find((row) => row.id === id);
  if (custom) return custom.name;
  return PROVIDERS.find((provider) => provider.id === id)?.name ?? LAB_NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** The provider ids a catalog uses: Settings order, other labs, then custom endpoints by minted id. */
export function providerIds(models: ReadonlyArray<{ providerId?: string }>): string[] {
  const ids = [...new Set(models.map((model) => model.providerId).filter((id): id is string => Boolean(id)))];
  const order = [...PROVIDER_IDS, CHATGPT_PROVIDER_ID];
  const rank = (id: string) => {
    const at = order.indexOf(id);
    if (at >= 0) return at;
    const custom = isCustomProviderId(id) ? Number(id.slice("custom-".length)) : 0;
    // Custom endpoints follow everything the catalog might name, in minted order.
    return custom ? order.length + 1000 + custom : order.length;
  };
  return ids.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

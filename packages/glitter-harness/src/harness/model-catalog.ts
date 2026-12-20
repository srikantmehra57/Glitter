import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { CHATGPT_API_ROOT, CHATGPT_PROVIDER_ID } from "../chatgpt-plan.js";
import { excludedFromModelImports, normalizeModelLibraryImport, type ModelLibraryImport } from "../model-library-migration.js";
import { modelCapabilities } from "./capabilities.js";
import { HARNESS_NAME } from "./identity.js";
import { entryKey, libraryFile, loadLibrary, MAX_LIBRARY_MODELS, normalizeEntry, saveLibrary, seedFromSessions, type UserModelEntry } from "./library.js";
import { builtInPrice, mergeModelCost, type ModelPrice } from "./pricing.js";
import { TIERS, configuredProviders, defaultEffortTier, effortTiers, isCustomProvider, providerSpec, resolveProvider, splitModelId, type ProviderCredentials, type ResolvedProvider, type Tier } from "./providers.js";
import type { SessionStore } from "./store.js";
import { ProviderError } from "./wire.js";

type Json = Record<string, unknown>;

export type ModelCatalogDeps = {
  /** The host's current keys and endpoints; read on every call, so a change applies at once. */
  credentials: () => ProviderCredentials;
  fetch: () => typeof fetch;
  emit: (event: string, payload: unknown) => void;
  /** The library file lives beside the session store, so the app and the CLI share one. */
  store: SessionStore;
};

export function missingProvider(providerId: string, hint = "") {
  if (providerId === CHATGPT_PROVIDER_ID) return new ProviderError("Connect a ChatGPT plan in Settings → Models.", undefined, "CHATGPT_AUTH_REQUIRED");
  return new ProviderError(`${providerSpec(providerId)?.name ?? (providerId || "That provider")} has no key.${hint ? ` ${hint}` : ""}`, undefined, "MISSING_CREDENTIAL");
}

export type HarnessModel = {
  modelId: string;
  displayLabel?: string;
  providerId: string;
  description?: string | null;
  contextLimit?: number | null;
  /** The completion cap the wire requests, when the user or the catalog set one. */
  outputLimit?: number | null;
  /** Per-million token prices; a user entry, a live listing or the built-in family table, in that order. */
  cost?: ModelPrice | null;
  reasoningEfforts?: string[];
  defaultReasoningEffort?: string;
  effortSource?: "host";
  isDefault?: boolean;
  isActive?: boolean;
  /** The library's own modality record; only images gate a request today. */
  documents?: boolean | null;
  video?: boolean | null;
  /** True when the entry's provider has no key, so the model is listed but cannot run. */
  unavailable?: boolean;
};

export type CatalogModel = HarnessModel & { listedReasoning?: boolean; listedImages?: boolean | null; listedOutput?: number | null };

const CATALOG_TTL_MS = 10 * 60 * 1000;
const LIST_TIMEOUT_MS = 15_000;

/** Known context windows for the default families; others report none. */
function contextWindow(providerId: string, model: string, listed?: number | null): number | null {
  return modelCapabilities({ providerId, model, listedContext: listed }).context.value;
}

const NOT_CHAT = /embed|whisper|tts|dall-e|davinci|babbage|moderation|image|audio|realtime|transcribe|search|imagen|veo|aqa|guard|safety|reward|rerank|parse|nvclip|detector|computer-use|sora/i;
/**
 * Rows in Cline's catalog that are not chat. `:batch` has no chat-completions
 * route. Lyria generates music and Nano Banana generates images. The picker
 * must not offer a model a turn would fail on.
 */
const NOT_CLINE_CHAT = /:batch$|nano-banana|lyria/i;
/**
 * Rows in Kilo's catalog that are not chat. Lyria generates music and Nano
 * Banana generates images. A listed model whose parameters omit `tools` cannot
 * run a turn: every turn sends the harness tools.
 */
const NOT_KILO_CHAT = /nano-banana|lyria/i;

/**
 * The models a host can offer: each provider's live listing (cached per
 * credential set), the user's model library layered over it, and the context
 * windows providers state in overflow rejections. `HarnessHost` owns one and
 * reads every model fact through it.
 */
export class ModelCatalog {
  private catalog: { key: string; at: number; models: CatalogModel[]; providers: Set<string> } | null = null;
  /** The listing in flight and the keys it was started with; a newly added key starts a new one. */
  private catalogLoading: { key: string; scope: string; run: Promise<CatalogModel[]> } | null = null;
  /** The model library, read once and rewritten on each change. */
  private libraryCache: UserModelEntry[] | null = null;
  private libraryLoading: Promise<UserModelEntry[]> | null = null;
  private libraryWrites: Promise<unknown> = Promise.resolve();
  /** The add-model dialog's scoped listings, keyed by provider; dropped when the credential set changes. */
  private suggestions: { key: string; at: number; models: Map<string, CatalogModel[]> } | null = null;
  /** Windows the providers themselves stated in overflow rejections, keyed `providerId/model`. Host-lifetime memory, like the probes: a restart re-learns at the cost of one retry. Bounded oldest-first (D5.1): a custom endpoint can mint unbounded distinct model ids. */
  private readonly learnedWindows = new Map<string, number>();
  private static readonly LEARNED_WINDOW_LIMIT = 256;
  /** The credential set the learned windows were learned under. */
  private learnedKey: string | null = null;

  constructor(private readonly deps: ModelCatalogDeps) {}

  rememberWindow(key: string, window: number): void {
    this.learnedWindows.delete(key);
    this.learnedWindows.set(key, window);
    while (this.learnedWindows.size > ModelCatalog.LEARNED_WINDOW_LIMIT) {
      const oldest = this.learnedWindows.keys().next().value;
      if (oldest === undefined) break;
      this.learnedWindows.delete(oldest);
    }
  }

  /**
   * A learned window describes one endpoint. A changed credential set — a
   * different address, wire or key — invalidates it the same way it
   * invalidates the catalog.
   */
  credentialsChanged(): void {
    const key = this.credentialKey();
    if (key !== this.learnedKey) {
      this.learnedWindows.clear();
      this.learnedKey = key;
    }
  }

  /** Settles once every queued library write has; a listing waits on it. */
  get writes(): Promise<unknown> { return this.libraryWrites; }

  /** The last listing, without fetching. */
  get cachedModels(): readonly CatalogModel[] { return this.catalog?.models ?? []; }

  /** A library entry from the in-memory copy `start()` filled; no disk read. */
  cachedEntry(modelId: string): UserModelEntry | undefined {
    return this.libraryCache?.find((item) => entryKey(item) === modelId);
  }

  private credentialKey() {
    const hash = createHash("sha256");
    // Name and wire count too: a renamed or retyped custom endpoint changes the catalog.
    for (const [id, credential] of Object.entries(this.deps.credentials()).sort(([a], [b]) => a.localeCompare(b))) hash.update(`${id}\u0000${credential.key ?? ""}\u0000${credential.baseUrl ?? ""}\u0000${credential.name ?? ""}\u0000${credential.wire ?? ""}\u0000${credential.chatGpt?.id ?? ""}\u0001`);
    return hash.digest("hex");
  }

  /** The window to fit against: the provider's own stated limit wins, then the catalog row, then the family table. */
  windowFor(providerId: string, model: string, listed?: number | null): number | null {
    return this.learnedWindows.get(`${providerId}/${model}`) ?? listed ?? contextWindow(providerId, model);
  }

  private async fetchJson(provider: ResolvedProvider, path: string): Promise<Json> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIST_TIMEOUT_MS);
    timer.unref?.();
    try {
      const bearer = provider.chatGpt ? await provider.chatGpt.accessToken() : provider.apiKey;
      const headers: Record<string, string> = provider.wire === "anthropic"
        ? { "x-api-key": provider.apiKey, "anthropic-version": "2023-06-01" }
        : bearer ? { authorization: `Bearer ${bearer}` } : {};
      const signal = provider.chatGpt ? AbortSignal.any([controller.signal, provider.chatGpt.signal]) : controller.signal;
      const response = await this.deps.fetch()(`${provider.chatGpt ? CHATGPT_API_ROOT : provider.root}${path}`, { headers, signal, ...(provider.chatGpt ? { redirect: "error" } : {}) });
      if (!response.ok) {
        const refused = response.status === 401 || response.status === 403;
        const hint = provider.chatGpt ? " Check your ChatGPT account in Settings → Models." : " The key was refused.";
        throw new Error(`${provider.name} returned ${response.status} listing models.${refused ? hint : ""}`);
      }
      return await response.json() as Json;
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`${provider.name} did not answer in ${LIST_TIMEOUT_MS / 1000}s.`);
      throw error instanceof Error && error.message.startsWith(provider.name) ? error : new Error(`Could not reach ${provider.name}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private async providerModels(provider: ResolvedProvider): Promise<CatalogModel[]> {
    const catalog = await this.fetchJson(provider, provider.wire === "anthropic" ? "/models?limit=1000" : "/models");
    const data = provider.chatGpt ? catalog.models : catalog.data;
    const rows = Array.isArray(data) ? data as Json[] : [];
    return rows.map((row): CatalogModel | null => {
      if (!row || typeof row !== "object" || (provider.chatGpt && row.visibility !== "list")) return null;
      const raw = provider.chatGpt ? row.slug : typeof row.id === "string" ? row.id.replace(/^models\//, "") : "";
      if (typeof raw !== "string" || (provider.chatGpt && /\s/.test(raw))) return null;
      const parameters = Array.isArray(row.supported_parameters) ? row.supported_parameters.filter((item): item is string => typeof item === "string") : null;
      const capabilities = row.capabilities as { reasoning?: unknown } | undefined;
      const listedReasoning = typeof capabilities?.reasoning === "boolean" ? capabilities.reasoning : undefined;
      // OpenRouter names each model's input modalities ("text+image->text"). A model that
      // lists no image input is marked imageless; a catalog without the field says nothing.
      const architecture = row.architecture as { modality?: unknown } | undefined;
      const inputModalities = typeof architecture?.modality === "string" ? architecture.modality.split("->")[0] ?? "" : "";
      const listedImages = provider.chatGpt && Array.isArray(row.input_modalities) ? row.input_modalities.includes("image") : inputModalities ? inputModalities.split("+").includes("image") : undefined;
      // OpenRouter names each model's accepted levels. `null` means all gateway
      // levels are accepted; an omitted key means the model exposes no effort
      // selection, so the family fallback must not invent one.
      const reasoning = row.reasoning as { supported_efforts?: unknown; default_effort?: unknown } | undefined;
      const listedEfforts = provider.chatGpt && Array.isArray(row.supported_reasoning_levels)
        ? row.supported_reasoning_levels.flatMap((level: unknown) => level && typeof level === "object" && "effort" in level && typeof level.effort === "string" ? [level.effort] : [])
        : !reasoning
        ? undefined
        : reasoning.supported_efforts === null
          ? [...TIERS]
          : Array.isArray(reasoning.supported_efforts)
            ? reasoning.supported_efforts.filter((item): item is string => typeof item === "string")
            : [];
      const kiloUntooled = provider.id === "kilo" && parameters != null && !parameters.includes("tools");
      if (!raw || (!provider.chatGpt && NOT_CHAT.test(raw)) || (provider.id === "cline" && NOT_CLINE_CHAT.test(raw)) || (provider.id === "kilo" && (NOT_KILO_CHAT.test(raw) || kiloUntooled))) return null;
      if (provider.id === "meta" && /^sam(?:-|$)/i.test(raw)) return null;
      const pricing = row.pricing as { prompt?: string; completion?: string } | undefined;
      // A negative price is a sentinel (Kilo's auto routers), not a rate.
      const perMillion = (value?: string) => {
        const amount = Number(value);
        if (typeof value !== "string" || value.trim() === "" || !Number.isFinite(amount) || amount < 0) return null;
        const scaled = amount * 1_000_000;
        return Number.isFinite(scaled) ? String(Number(scaled.toPrecision(12))) : null;
      };
      const inputPrice = perMillion(pricing?.prompt);
      const outputPrice = perMillion(pricing?.completion);
      const listedCost = inputPrice != null || outputPrice != null ? { ...(inputPrice != null ? { input: inputPrice } : {}), ...(outputPrice != null ? { output: outputPrice } : {}), currency: "USD" } : null;
      const tiers = effortTiers(provider.id, raw, provider.wire, listedReasoning, listedEfforts);
      const listedDefault = typeof reasoning?.default_effort === "string" && (tiers as string[]).includes(reasoning.default_effort) ? reasoning.default_effort : undefined;
      const positiveLimit = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
      // Anthropic reports a maximum input size instead of a total context window.
      // Treating it as the window keeps the output reserve conservative.
      const listedWindow = positiveLimit(row.context_length) ?? positiveLimit(row.max_input_tokens) ?? (provider.chatGpt ? positiveLimit(row.context_window) : null);
      return {
        modelId: `${provider.id}/${raw}`,
        displayLabel: typeof row.display_name === "string" ? row.display_name : typeof row.name === "string" ? row.name : raw,
        providerId: provider.id,
        description: provider.name,
        contextLimit: contextWindow(provider.id, raw, listedWindow),
        cost: provider.chatGpt ? null : listedCost ?? builtInPrice(provider.id, raw),
        reasoningEfforts: TIERS.filter((tier) => (tiers as string[]).includes(tier)),
        ...(tiers.length ? { defaultReasoningEffort: listedDefault ?? defaultEffortTier(raw, tiers, provider.id) } : {}),
        effortSource: "host",
        ...(listedReasoning !== undefined ? { listedReasoning } : {}),
        ...(listedImages !== undefined ? { listedImages, images: listedImages } : {}),
      };
    }).filter((model): model is CatalogModel => Boolean(model));
  }

  /** A sensible first model: the newest mainstream coding model from the first provider that has one. */
  private markDefault<T extends { modelId: string }>(models: readonly T[]): T[] {
    const preferences = [/anthropic\/claude-sonnet/, /anthropic\/claude-opus/, /anthropic\/claude/, /openai\/gpt-5(?!.*(nano|mini))/, /openai\/gpt-4\.1$/, /google\/gemini-.*pro/, /xai\/grok-4/, /deepseek\/deepseek-chat/, /nvidia\/moonshotai\/kimi-k[\d.]+$/, /nvidia\/z-ai\/glm-[\d.]+$/, /nvidia\/nvidia\/nemotron-[\d.]+-super/, /./];
    let pick: T | undefined;
    for (const pattern of preferences) {
      const hits = models.filter((model) => pattern.test(model.modelId));
      // A gateway's `~vendor/…-latest` alias is a pointer, not a release. Prefer a named model when one matches.
      const named = hits.filter((model) => !model.modelId.includes("/~"));
      const pool = named.length ? named : hits;
      if (pool.length) { pick = pool.sort((a, b) => b.modelId.localeCompare(a.modelId, undefined, { numeric: true }))[0]; break; }
    }
    return models.map((model) => ({ ...model, isDefault: model === pick }));
  }

  private async loadCatalog(refresh: boolean, providerIds?: ReadonlySet<string>): Promise<CatalogModel[]> {
    const key = this.credentialKey();
    const configured = configuredProviders(this.deps.credentials());
    if (!configured.length) throw new Error(`${HARNESS_NAME} has no model provider yet. Add an API key in Settings → Models.`);
    const wanted = providerIds ? configured.filter((provider) => providerIds.has(provider.id)) : configured;
    if (!wanted.length) return [];
    const fresh = this.catalog && this.catalog.key === key && Date.now() - this.catalog.at < CATALOG_TTL_MS ? this.catalog : null;
    if (!refresh && fresh && wanted.every((provider) => fresh.providers.has(provider.id))) return fresh.models;
    const toFetch = !refresh && fresh ? wanted.filter((provider) => !fresh.providers.has(provider.id)) : wanted;
    const scope = toFetch.map((provider) => provider.id).sort().join(",");
    if (this.catalogLoading?.key === key && this.catalogLoading.scope === scope && !refresh) return this.catalogLoading.run;
    const run = (async () => {
      const results = await Promise.allSettled(toFetch.map((provider) => this.providerModels(provider)));
      const fetched = results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
      const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : []);
      const fetchedIds = new Set(toFetch.map((provider) => provider.id));
      const prior = !refresh && this.catalog && this.catalog.key === key && Date.now() - this.catalog.at < CATALOG_TTL_MS ? this.catalog : null;
      const kept = prior ? prior.models.filter((model) => !fetchedIds.has(model.providerId)) : [];
      const combined = [...kept, ...fetched];
      if (!combined.length) throw new Error(failures.join(" ") || "No chat models were listed.");
      if (failures.length) this.deps.emit("agentNotice", { level: "warning", message: failures.join(" ") });
      const marked = this.markDefault(combined);
      if (this.credentialKey() === key) {
        const providers = new Set([...(prior?.providers ?? []), ...fetchedIds]);
        this.catalog = { key, at: Date.now(), models: marked, providers };
      }
      return marked;
    })();
    this.catalogLoading = { key, scope, run };
    try { return await run; } finally { if (this.catalogLoading?.run === run) this.catalogLoading = null; }
  }

  // ─── Model library ────────────────────────────────────────────────────────

  /** The library on disk, seeded once from past threads when the file does not exist yet. */
  async library(): Promise<UserModelEntry[]> {
    if (this.libraryCache) return this.libraryCache;
    this.libraryLoading ??= this.loadLibraryOnce();
    const loaded = await this.libraryLoading;
    this.libraryCache = loaded;
    this.libraryLoading = null;
    return loaded;
  }

  private async loadLibraryOnce(): Promise<UserModelEntry[]> {
    // The library lives beside the session store, so the app and the CLI see the same one.
    const root = this.deps.store.root;
    if (!existsSync(libraryFile(root))) {
      const seeded = seedFromSessions(await this.deps.store.list().catch(() => []));
      // A failed seed write still yields the in-memory library; the next change saves it.
      await saveLibrary(seeded, root).catch(() => {});
      return seeded;
    }
    return loadLibrary(root);
  }

  /**
   * The catalog row for a model with the library's own choices layered over it.
   * What the user set wins; what they left open comes from the live catalog
   * row, and a model the catalog no longer lists still resolves from its entry.
   */
  withLibrary(rows: readonly CatalogModel[], modelId: string): CatalogModel | undefined {
    const entry = this.libraryCache?.find((item) => entryKey(item) === modelId);
    const row = rows.find((item) => item.modelId === modelId);
    if (!entry) return row;
    const { providerId, model } = splitModelId(modelId);
    const efforts: Tier[] = entry.efforts !== undefined
      ? TIERS.filter((tier) => entry.efforts!.includes(tier))
      : (row?.reasoningEfforts ?? []).filter((tier): tier is Tier => (TIERS as readonly string[]).includes(tier));
    const fallbackDefault = row?.defaultReasoningEffort && (efforts as string[]).includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : undefined;
    const images = entry.images ?? row?.listedImages ?? undefined;
    const outputLimit = entry.maxOutputTokens ?? row?.listedOutput ?? null;
    return {
      modelId,
      displayLabel: entry.displayName ?? row?.displayLabel ?? model,
      providerId,
      description: row?.description ?? providerSpec(providerId)?.name ?? providerId,
      contextLimit: entry.contextWindow ?? row?.contextLimit ?? null,
      outputLimit,
      cost: mergeModelCost(entry.cost, row?.cost ?? builtInPrice(providerId, model)),
      reasoningEfforts: efforts,
      ...(efforts.length ? { defaultReasoningEffort: entry.defaultEffort ?? fallbackDefault ?? defaultEffortTier(model, efforts, providerId) } : {}),
      effortSource: "host",
      ...(row?.listedReasoning !== undefined ? { listedReasoning: row.listedReasoning } : {}),
      ...(outputLimit != null ? { listedOutput: outputLimit } : {}),
      ...(images !== undefined ? { listedImages: images, images } : {}),
    };
  }

  /** The listed row call sites fit against: catalog metadata with the library's choices on top. */
  async listedFor(modelId: string): Promise<CatalogModel | undefined> {
    // Load the library here rather than trust the cache: a turn can run before
    // `start()` (or anything else) has read it, and an unread library would drop
    // the user's saved window and output cap for the provisional budget.
    await this.library().catch(() => []);
    const { providerId } = splitModelId(modelId);
    const rows = await this.loadCatalog(false, providerId ? new Set([providerId]) : undefined).catch(() => [] as CatalogModel[]);
    return this.withLibrary(rows, modelId);
  }

  /** The user or catalog maximum; requestOutputTokens also accounts for the context window. */
  outputLimitFor(modelId: string): number | null | undefined {
    const entry = this.libraryCache?.find((item) => entryKey(item) === modelId);
    if (entry?.maxOutputTokens != null) return entry.maxOutputTokens;
    return this.catalog?.models.find((row) => row.modelId === modelId)?.listedOutput ?? undefined;
  }

  /** The picker's rows: the library, with fresh catalog metadata where the user left a field open. */
  async libraryModels(refresh = false): Promise<HarnessModel[]> {
    const library = await this.library();
    if (!library.length) return [];
    const referenced = new Set(library.map((entry) => entry.providerId));
    const rows = await this.loadCatalog(refresh, referenced).catch(() => [] as CatalogModel[]);
    const planModels = new Set(rows.filter((row) => row.providerId === CHATGPT_PROVIDER_ID).map((row) => row.modelId));
    const models = library.filter((entry) => entry.providerId === CHATGPT_PROVIDER_ID
      ? planModels.has(entryKey(entry)) && Boolean(this.deps.credentials()[CHATGPT_PROVIDER_ID]?.chatGpt)
      : resolveProvider(entry.providerId, this.deps.credentials())).map((entry) => {
      const row = this.withLibrary(rows, entryKey(entry))!;
      return {
        ...row,
        documents: entry.documents ?? null,
        video: entry.video ?? null,
      };
    });
    return this.markDefault(models);
  }


  private changeLibrary<T>(work: (entries: UserModelEntry[]) => Promise<T>): Promise<T> {
    const run = this.libraryWrites.then(async () => work(await this.library()));
    this.libraryWrites = run.catch(() => {});
    return run;
  }

  modelLibraryList(options: ModelLibraryImport = {}): Promise<{ entries: UserModelEntry[] }> {
    const { migration, defaults } = normalizeModelLibraryImport(options);
    return this.changeLibrary(async (library) => {
      const updated = library.filter((entry) => entry.source === "user" || !excludedFromModelImports(migration, entryKey(entry), entry.providerId));
      const known = new Set(updated.map(entryKey));
      for (const id of defaults ?? []) {
        const { providerId, model } = splitModelId(id);
        if (!providerId || known.has(id) || excludedFromModelImports(migration, id, providerId)) continue;
        if (!providerSpec(providerId) && !isCustomProvider(providerId)) continue;
        const entry = normalizeEntry({ providerId, model, source: "migrated", addedAt: new Date().toISOString() });
        if (entry && entryKey(entry) === id && updated.length < MAX_LIBRARY_MODELS) { updated.push(entry); known.add(id); }
      }
      if (JSON.stringify(updated) !== JSON.stringify(library)) {
        await saveLibrary(updated, this.deps.store.root);
        this.libraryCache = updated;
      }
      return { entries: updated };
    });
  }

  /** Add or update one library entry. Editing keeps the entry's place and added date. */
  async modelLibraryPut(entry: {
    providerId: string;
    model: string;
    displayName?: string | null;
    contextWindow?: number | null;
    maxOutputTokens?: number | null;
    efforts?: string[];
    defaultEffort?: string;
    images?: boolean | null;
    documents?: boolean | null;
    video?: boolean | null;
    cost?: HarnessModel["cost"];
    effortSource?: "fetched" | "user";
  }): Promise<{ entries: UserModelEntry[] }> {
    return this.changeLibrary(async (library) => {
      const existing = library.find((item) => entryKey(item) === `${entry.providerId.trim()}/${entry.model.trim()}`);
      const normalized = normalizeEntry({ ...entry, source: "user", addedAt: existing?.addedAt ?? new Date().toISOString() });
      if (!normalized) throw new Error("The model entry is invalid.");
      if (!providerSpec(normalized.providerId) && !isCustomProvider(normalized.providerId)) throw new Error(`${normalized.providerId} is not a model provider.`);
      const updated = library.some((item) => entryKey(item) === entryKey(normalized))
        ? library.map((item) => entryKey(item) === entryKey(normalized) ? normalized : item)
        : [...library, normalized];
      await saveLibrary(updated, this.deps.store.root);
      this.libraryCache = updated;
      return { entries: updated };
    });
  }

  async modelLibraryRemove(modelId: string): Promise<{ entries: UserModelEntry[] }> {
    return this.changeLibrary(async (library) => {
      const updated = library.filter((item) => entryKey(item) !== modelId);
      if (updated.length === library.length) throw new Error(`${modelId} is not in the model library.`);
      await saveLibrary(updated, this.deps.store.root);
      this.libraryCache = updated;
      return { entries: updated };
    });
  }

  /**
   * One provider's own listing for the add-model dialog: suggestions to pick
   * from, not entries in the library. Cached per credential set like the catalog.
   */
  async listProviderModels(providerId: string, refresh = false): Promise<{ models: HarnessModel[] }> {
    const id = providerId.trim();
    const provider = resolveProvider(id, this.deps.credentials());
    if (!provider) throw missingProvider(id, "Add it in Settings → Models.");
    const key = this.credentialKey();
    if (!this.suggestions || this.suggestions.key !== key || Date.now() - this.suggestions.at >= CATALOG_TTL_MS) this.suggestions = { key, at: Date.now(), models: new Map() };
    if (refresh || !this.suggestions.models.has(id)) {
      const cache = this.suggestions;
      const models = await this.providerModels(provider);
      // A response for an old address/key must never populate the new cache.
      if (this.suggestions === cache && this.credentialKey() === key) cache.models.set(id, models);
      return { models };
    }
    return { models: this.suggestions.models.get(id)! };
  }

  async defaultModel(): Promise<string | undefined> {
    const models = await this.libraryModels(false).catch(() => [] as HarnessModel[]);
    return models.find((model) => model.isDefault && !model.unavailable)?.modelId ?? models.find((model) => !model.unavailable)?.modelId;
  }
}

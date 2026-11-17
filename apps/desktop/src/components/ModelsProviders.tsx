import { useEffect, useId, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Activity, Check, ChevronRight, ExternalLink, Eye, EyeOff, FileText, Globe, Image as ImageIcon, Info, KeyRound, LoaderCircle, Pencil, Plus, RefreshCw, RotateCcw, Search, SlidersHorizontal, Trash2, TriangleAlert, Video, X } from "lucide-react";
import { openUrl } from "../lib/bridge";
import { modelPriceParts } from "../lib/cost";
import { mergeModelCost } from "../../../../packages/glitter-harness/src/harness/pricing";
import { describeError } from "../lib/errors";
import { humanizeModelLabel } from "../lib/format";
import { normalizeHarnessFallbacks } from "../lib/harnessFallbacks";
import { EFFORT_LABELS, type AgentId, type Model, type ModelTestResult, type ReasoningEffort, type Settings, type UserModelEntry } from "../lib/types";
import { VOCABULARY } from "../lib/effort";
import { PROVIDERS, SEARCH_PROVIDERS, customProviders, providerFixedWire, providerName, providerWireLabel, type ProviderEntry, type ProviderStatus, type ProviderWire } from "../lib/providers";
import { useAppStore } from "../lib/store";
import { AgentMark, ModelIcon, ProviderMark } from "./AgentPicker";
import { ModelEditDialog, type ModelEditRequest } from "./ModelEditDialog";
import { modelKey } from "./ModelPicker";
import { Collapse } from "./Presence";
import { SectionHead, SettingRow } from "./SettingsSection";
import { FallbackModelsCard } from "./FallbackModelsCard";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";

type TestState = { state: "running" } | { state: "ok"; result: ModelTestResult } | { state: "failed"; error: string };
type SaveChange = { key?: string; baseUrl?: string; name?: string; wire?: string; clear?: boolean };

/**
 * Settings → Models & providers: full-column workspace with an at-a-glance
 * readiness overview, filterable provider cards, full-width model rows,
 * new-thread defaults, fallback chain, and optional web search keys.
 */
export function ModelsProviders({ draft, edit }: { draft: Settings; edit: (patch: Partial<Settings>) => void }) {
  const s = useAppStore(useShallow((state) => ({
    providerStatus: state.providerStatus,
    providerStatusError: state.providerStatusError,
    refreshProviders: state.refreshProviders,
    changeProvider: state.changeProvider,
    modelLibrary: state.modelLibrary,
    modelLibraryError: state.modelLibraryError,
    models: state.models,
    modelsLoading: state.modelsLoading,
    modelsError: state.modelsError,
    refreshModelLibrary: state.refreshModelLibrary,
    testModel: state.testModel,
    removeModelEntry: state.removeModelEntry,
    harnessFallbacksError: state.harnessFallbacksError,
    applyHarnessFallbacks: state.applyHarnessFallbacks,
    confirm: state.confirm,
  })));

  const [editRequest, setEditRequest] = useState<ModelEditRequest | null>(null);
  // "all" shows every connected provider stacked at full width; a provider id focuses that one.
  const [filterId, setFilterId] = useState<string>("all");
  const [adding, setAdding] = useState(false);
  const [candidate, setCandidate] = useState<ProviderEntry | null>(null);
  const [providerQuery, setProviderQuery] = useState("");
  const [modelQuery, setModelQuery] = useState("");
  const [openConnections, setOpenConnections] = useState<Record<string, boolean>>({});
  const [savedNoticeId, setSavedNoticeId] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});

  const migration = draft.modelLibraryMigration;
  useEffect(() => { if (!s.providerStatus) void s.refreshProviders(); }, [s.providerStatus, s.refreshProviders]);
  useEffect(() => { void s.refreshModelLibrary(); }, [s.refreshModelLibrary]);

  const customs = useMemo(() => customProviders(s.providerStatus ?? []), [s.providerStatus]);
  const modelProviders = useMemo(
    () => [...PROVIDERS, ...customs].filter((provider) => s.providerStatus?.some((row) => row.id === provider.id && row.configured)),
    [customs, s.providerStatus],
  );
  const configuredProviderIds = useMemo(() => new Set(modelProviders.map((provider) => provider.id)), [modelProviders]);

  const libraryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const entry of s.modelLibrary ?? []) counts[entry.providerId] = (counts[entry.providerId] ?? 0) + 1;
    return counts;
  }, [s.modelLibrary]);

  const totalModels = useMemo(
    () => (s.modelLibrary ?? []).filter((entry) => configuredProviderIds.has(entry.providerId)).length,
    [s.modelLibrary, configuredProviderIds],
  );

  const fallbackRank = useMemo(() => {
    const map = new Map<string, number>();
    normalizeHarnessFallbacks(draft.harnessFallbacks).forEach((id, index) => map.set(id, index + 1));
    return map;
  }, [draft.harnessFallbacks]);

  const activeFilter = modelProviders.length === 1
    ? modelProviders[0].id
    : filterId !== "all" && configuredProviderIds.has(filterId)
      ? filterId
      : "all";

  const visibleProviders = activeFilter === "all"
    ? modelProviders
    : modelProviders.filter((provider) => provider.id === activeFilter);

  const gallery = adding || (Boolean(s.providerStatus) && modelProviders.length === 0);

  const clearTestsForProvider = (providerId: string) => {
    setTests((all) => {
      const next: Record<string, TestState> = {};
      for (const [key, value] of Object.entries(all)) {
        try {
          const [rowProviderId] = JSON.parse(key) as [string, string];
          if (rowProviderId !== providerId) next[key] = value;
        } catch {
          next[key] = value;
        }
      }
      return next;
    });
  };

  const saveProvider = async (providerId: string, change: SaveChange) => {
    const wasConfigured = configuredProviderIds.has(providerId);
    const id = await s.changeProvider(providerId, change);
    clearTestsForProvider(id);
    if (change.clear) {
      if (filterId === providerId) setFilterId("all");
      setOpenConnections((all) => ({ ...all, [providerId]: false }));
      setSavedNoticeId(null);
      return;
    }
    setFilterId(id);
    setAdding(false);
    setCandidate(null);
    setOpenConnections((all) => ({ ...all, [id]: false }));
    setSavedNoticeId(wasConfigured ? id : null);
  };

  const removeProvider = async (provider: ProviderEntry) => {
    if (!await s.confirm({
      title: `Remove ${provider.name}?`,
      body: "Its models leave the picker. Saved model settings and existing threads are kept; reconnect the provider to use them again.",
      confirmLabel: "Remove",
      danger: true,
    })) return;
    await saveProvider(provider.id, { clear: true });
  };

  const runTest = async (model: Model) => {
    const key = modelKey(model);
    setTests((all) => ({ ...all, [key]: { state: "running" } }));
    try {
      const result = await s.testModel("harness", model);
      setTests((all) => ({ ...all, [key]: { state: "ok", result } }));
    } catch (error) {
      setTests((all) => ({ ...all, [key]: { state: "failed", error: describeError("Test failed", error) } }));
    }
  };

  const runTestAll = async (modelsToTest: Model[]) => {
    for (const model of modelsToTest) {
      await runTest(model);
    }
  };

  const removeModel = (model: Model) => {
    const name = humanizeModelLabel(model.modelId, model.displayLabel);
    void s.confirm({
      title: `Remove ${name} from your library?`,
      body: "It leaves the model picker and new threads cannot start on it. Threads already using it keep their model until you change it.",
      confirmLabel: "Remove",
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      try {
        await s.removeModelEntry(model.modelId);
        const key = modelKey(model);
        setTests((all) => {
          if (!(key in all)) return all;
          const next = { ...all };
          delete next[key];
          return next;
        });
      } catch (error) {
        setTests((all) => ({ ...all, [modelKey(model)]: { state: "failed", error: describeError("Could not remove the model", error) } }));
      }
    });
  };

  const defaultSummary = draft.defaultModel
    ? `${humanizeModelLabel(draft.defaultModel)}${draft.defaultEffort ? ` · ${EFFORT_LABELS[draft.defaultEffort]}` : ""}`
    : draft.defaultEffort
      ? `Agent default · ${EFFORT_LABELS[draft.defaultEffort]}`
      : "Agent default";

  return (
    <div className="providers-panel">
      {migration && !migration.acknowledged ? (
        <div className="settings-callout" role="status">
          <Info size={15} aria-hidden="true" />
          <div>
            <strong>Your model library replaces hide switches</strong>
            <span>{migration.models.length || migration.providers.length
              ? "Hidden models and providers stay out of automatic imports. Models you added yourself and existing threads are unchanged. Use Add model below to bring a hidden model back."
              : "The library replaces the old model and provider hide switches. Previous hide choices are not available in your saved settings. Review the models below and remove any you do not want in the picker. Existing threads keep their models."}</span>
            <button type="button" className="text-btn" onClick={() => edit({ modelLibraryMigration: { ...migration, acknowledged: true } })}>Got it</button>
          </div>
        </div>
      ) : null}

      <div className="mp-overview">
        <div className="mp-stats">
          <div className="mp-stat">
            <span className="mp-stat-label">Providers</span>
            <strong className="mp-stat-value">
              {!s.providerStatus ? "Loading…" : modelProviders.length ? `${modelProviders.length} connected` : "None connected"}
            </strong>
          </div>
          <div className="mp-stat">
            <span className="mp-stat-label">Models in picker</span>
            <strong className="mp-stat-value">
              {s.modelLibrary === null ? "Loading…" : totalModels ? `${totalModels} configured` : "None yet"}
            </strong>
          </div>
          <div className="mp-stat">
            <span className="mp-stat-label">Thread default</span>
            <strong className="mp-stat-value">{defaultSummary}</strong>
          </div>
        </div>
        <button
          type="button"
          className="primary small"
          disabled={!s.providerStatus}
          onClick={() => { setAdding(true); setCandidate(null); setProviderQuery(""); }}
        >
          <Plus size={13} aria-hidden="true" />Add provider
        </button>
      </div>

      <SectionHead
        title="Providers"
        help="Connect model providers with your own keys or local servers, then choose which models appear in the picker."
      />
      {s.providerStatusError ? <p className="settings-note danger" role="alert">{s.providerStatusError}</p> : null}

      {!s.providerStatus ? (
        <div className="settings-card">
          <p className="library-empty" role="status"><LoaderCircle size={12} className="spin" aria-hidden="true" />Reading saved providers…</p>
        </div>
      ) : gallery ? (
        <section className="mp-gallery-panel" aria-label="Add a provider">
          {candidate ? (
            <>
              <div className="provider-detail-head">
                <h4>
                  <ProviderMark id={candidate.id} size={24} name={candidate.custom ? candidate.name : undefined} />
                  <span>{candidate.custom ? "New custom endpoint" : candidate.name}</span>
                </h4>
                <button type="button" className="ghost-btn small" onClick={() => setCandidate(null)}>Back</button>
              </div>
              {candidate.detail ? <p className="field-help provider-candidate-detail">{candidate.detail}</p> : null}
              <ConnectionForm
                key={`candidate-${candidate.id}`}
                provider={candidate}
                onSave={(change) => saveProvider(candidate.custom ? "custom" : candidate.id, change)}
              />
            </>
          ) : (
            <>
              <div className="provider-detail-head">
                <div>
                  <h4>{modelProviders.length ? "Add provider" : "Connect your first provider"}</h4>
                  <p className="field-help provider-gallery-sub">
                    {modelProviders.length
                      ? "Choose a model lab, gateway, local server, or custom API endpoint."
                      : "Pick a provider to enter your API key or connect a local model server on this Mac."}
                  </p>
                </div>
                {modelProviders.length ? <button type="button" className="ghost-btn small" onClick={() => setAdding(false)}>Back</button> : null}
              </div>
              <ProviderGallery query={providerQuery} onQuery={setProviderQuery} connected={modelProviders} onPick={setCandidate} />
            </>
          )}
        </section>
      ) : (
        <div className="mp-providers-section">
          <div className="mp-toolbar">
            <nav className="mp-provider-nav" aria-label="Connected providers">
              {modelProviders.length > 1 ? (
                <button
                  type="button"
                  className="mp-provider-pill"
                  aria-current={activeFilter === "all" ? "true" : undefined}
                  onClick={() => setFilterId("all")}
                >
                  <span>All</span>
                  <span className="mp-pill-count">{totalModels}</span>
                </button>
              ) : null}
              {modelProviders.map((provider) => {
                const count = libraryCounts[provider.id] ?? 0;
                const current = activeFilter === provider.id;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    className="mp-provider-pill"
                    aria-current={current ? "true" : undefined}
                    onClick={() => setFilterId(current && modelProviders.length > 1 ? "all" : provider.id)}
                  >
                    <ProviderMark id={provider.id} size={16} name={provider.name} />
                    <span>{provider.name}</span>
                    <span className="mp-pill-count">{count}</span>
                    <i
                      className={`provider-dot${count ? " ready" : ""}`}
                      role="img"
                      aria-label={count ? `${count} ${count === 1 ? "model" : "models"} ready` : "No models yet"}
                      data-tooltip={count ? `${count} ${count === 1 ? "model" : "models"} in the picker` : "Add a model to use this provider"}
                    />
                  </button>
                );
              })}
            </nav>
            {totalModels > 3 ? (
              <label className="search-field mp-model-search">
                <Search size={13} aria-hidden="true" />
                <input
                  value={modelQuery}
                  placeholder="Filter models…"
                  aria-label="Search your models"
                  spellCheck={false}
                  onChange={(event) => setModelQuery(event.target.value)}
                />
                {modelQuery ? <button type="button" className="search-clear" aria-label="Clear model search" onClick={() => setModelQuery("")}><X size={12} aria-hidden="true" /></button> : null}
              </label>
            ) : null}
          </div>

          <div className="mp-provider-stack">
            {visibleProviders.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                status={s.providerStatus?.find((row) => row.id === provider.id)}
                modelCount={libraryCounts[provider.id] ?? 0}
                connectionOpen={Boolean(openConnections[provider.id])}
                onToggleConnection={() => {
                  setOpenConnections((all) => ({ ...all, [provider.id]: !all[provider.id] }));
                  setSavedNoticeId(null);
                }}
                savedNotice={savedNoticeId === provider.id}
                defaultModelId={draft.defaultModel}
                fallbackRank={fallbackRank}
                modelQuery={modelQuery}
                tests={tests}
                onTest={runTest}
                onTestAll={runTestAll}
                onRemoveModel={removeModel}
                onRemove={() => void removeProvider(provider)}
                onSave={(change) => saveProvider(provider.id, change)}
                onAddModel={() => setEditRequest({ entry: null, providerId: provider.id })}
                onEditModel={(entry) => setEditRequest({ entry })}
              />
            ))}
          </div>
        </div>
      )}

      <p className="settings-note mp-keychain-note"><KeyRound size={12} aria-hidden="true" /> Keys stay in your Mac’s keychain and go only to their provider. Each provider bills your account.</p>
      {s.modelLibraryError || s.modelsError ? <p className="settings-note danger" role="alert">{s.modelLibraryError ?? s.modelsError}</p> : null}

      <DefaultsSection draft={draft} edit={edit} />

      <FallbackModelsCard
        entries={s.modelLibrary ?? []}
        configuredProviderIds={configuredProviderIds}
        customProviders={customs}
        value={draft.harnessFallbacks ?? []}
        onChange={(harnessFallbacks) => edit({ harnessFallbacks })}
        syncError={s.harnessFallbacksError}
        onRetry={() => void s.applyHarnessFallbacks(true)}
      />

      <SearchProviderRows />

      <ModelEditDialog
        request={editRequest}
        providers={modelProviders}
        onClose={() => {
          if (editRequest?.entry) {
            const editedKey = modelKey({ providerId: editRequest.entry.providerId, modelId: `${editRequest.entry.providerId}/${editRequest.entry.model}` });
            setTests((all) => {
              if (!(editedKey in all)) return all;
              const next = { ...all };
              delete next[editedKey];
              return next;
            });
          }
          setEditRequest(null);
        }}
      />
    </div>
  );
}

// ─── Add-provider gallery ────────────────────────────────────────────────────

const GALLERY_GROUPS: Array<{ label: string; ids: string[] }> = [
  { label: "Model labs", ids: ["anthropic", "openai", "google", "xai", "deepseek", "mistral"] },
  { label: "Gateways & hosting", ids: ["openrouter", "cline", "kilo", "groq", "nvidia"] },
  { label: "On this Mac", ids: ["ollama", "lmstudio"] },
];

function ProviderGallery({ query, onQuery, connected, onPick }: {
  query: string;
  onQuery: (value: string) => void;
  connected: ProviderEntry[];
  onPick: (provider: ProviderEntry) => void;
}) {
  const needle = query.trim().toLowerCase();
  const matches = (provider: ProviderEntry) => `${provider.name} ${provider.detail} ${provider.id}`.toLowerCase().includes(needle);
  const available = PROVIDERS.filter((provider) => !connected.some((row) => row.id === provider.id));
  const groups = GALLERY_GROUPS
    .map((group) => ({ ...group, providers: available.filter((provider) => group.ids.includes(provider.id) && matches(provider)) }))
    .filter((group) => group.providers.length);
  const customMatch = !needle || "custom endpoint create your own gateway openai anthropic".includes(needle);

  return (
    <>
      <label className="search-field provider-gallery-search">
        <Search size={13} aria-hidden="true" />
        <input aria-label="Search providers" placeholder="Search providers" value={query} onChange={(event) => onQuery(event.target.value)} />
        {query ? <button type="button" className="search-clear" aria-label="Clear provider search" onClick={() => onQuery("")}><X size={12} aria-hidden="true" /></button> : null}
      </label>
      {customMatch ? (
        <div className="provider-gallery">
          <button type="button" onClick={() => onPick({ id: "custom", name: "Custom endpoint", detail: "", custom: true })}>
            <span className="gallery-add"><Plus size={18} aria-hidden="true" /></span>
            <span className="gallery-copy"><strong>Create custom endpoint</strong><span>Any OpenAI-compatible or Anthropic API</span></span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {groups.map((group) => (
        <div className="provider-gallery-group" key={group.label}>
          <h5>{group.label}</h5>
          <div className="provider-gallery">
            {group.providers.map((provider) => (
              <button key={provider.id} type="button" onClick={() => onPick(provider)}>
                <ProviderMark id={provider.id} size={24} />
                <span className="gallery-copy"><strong>{provider.name}</strong><span>{provider.detail}</span></span>
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      ))}
      {!needle && !available.length ? <p className="settings-note provider-gallery-note">Every built-in provider is connected. You can still create custom endpoints above.</p> : null}
      {needle && !groups.length && !customMatch ? <p className="settings-note provider-gallery-note">No providers match “{query}”.</p> : null}
    </>
  );
}

// ─── Full-width Provider Card ────────────────────────────────────────────────

function ProviderCard({
  provider,
  status,
  modelCount,
  connectionOpen,
  onToggleConnection,
  savedNotice,
  defaultModelId,
  fallbackRank,
  modelQuery,
  tests,
  onTest,
  onTestAll,
  onRemoveModel,
  onSave,
  onRemove,
  onAddModel,
  onEditModel,
}: {
  provider: ProviderEntry;
  status?: ProviderStatus;
  modelCount: number;
  connectionOpen: boolean;
  onToggleConnection: () => void;
  savedNotice: boolean;
  defaultModelId: string;
  fallbackRank: ReadonlyMap<string, number>;
  modelQuery: string;
  tests: Record<string, TestState>;
  onTest: (model: Model) => Promise<void>;
  onTestAll: (models: Model[]) => Promise<void>;
  onRemoveModel: (model: Model) => void;
  onSave: (change: SaveChange) => Promise<void>;
  onRemove: () => void;
  onAddModel: () => void;
  onEditModel: (entry: UserModelEntry) => void;
}) {
  const s = useAppStore(useShallow((state) => ({
    models: state.models,
    modelLibrary: state.modelLibrary,
    providerStatus: state.providerStatus,
  })));

  const customs = customProviders(s.providerStatus ?? []);
  const configured = Boolean(status?.configured);
  const wire = provider.custom ? provider.wire : providerFixedWire(provider.id);
  const endpointUrl = status?.baseUrl ?? provider.defaultUrl ?? "";
  const credentialSummary = provider.local
    ? "Local · No key needed"
    : status?.keyHint
      ? `Key ${status.keyHint}`
      : provider.custom
        ? "No key set"
        : "Key saved";

  const rows = useMemo(() => {
    const entries = (s.modelLibrary ?? []).filter((entry) => entry.providerId === provider.id);
    return entries.map((entry) => {
      const modelId = `${entry.providerId}/${entry.model}`;
      const live = s.models.find((model) => model.modelId === modelId);
      const model: Model = {
        modelId,
        providerId: entry.providerId,
        displayLabel: entry.displayName ?? live?.displayLabel,
        contextLimit: entry.contextWindow ?? live?.contextLimit ?? null,
        outputLimit: entry.maxOutputTokens ?? live?.outputLimit ?? null,
        reasoningEfforts: entry.efforts ?? live?.reasoningEfforts,
        defaultReasoningEffort: entry.defaultEffort ?? live?.defaultReasoningEffort,
        images: entry.images ?? live?.images ?? null,
        documents: entry.documents ?? null,
        video: entry.video ?? null,
        cost: mergeModelCost(entry.cost, live?.cost),
      };
      return { entry, model };
    });
  }, [s.modelLibrary, s.models, provider.id]);

  const needle = modelQuery.trim().toLowerCase();
  const matches = rows.filter(({ entry, model }) => !needle || `${model.modelId} ${entry.model} ${model.displayLabel ?? ""} ${humanizeModelLabel(model.modelId, model.displayLabel)}`.toLowerCase().includes(needle));
  const anyTesting = rows.some(({ model }) => tests[modelKey(model)]?.state === "running");

  return (
    <section className="mp-provider-card" aria-label={provider.name}>
      <header className="mp-card-head">
        <div className="mp-card-identity">
          <ProviderMark id={provider.id} size={26} name={provider.custom ? provider.name : undefined} />
          <div className="mp-card-title-group">
            <div className="mp-card-title-row">
              <h4>{provider.name}</h4>
              <span className={`provider-status${configured ? " on" : ""}`}>
                <i className={`provider-dot${modelCount ? " ready" : ""}`} aria-hidden="true" />
                {configured ? "Connected" : "Not connected"}
              </span>
              {savedNotice ? <span className="provider-saved-chip" role="status"><Check size={11} strokeWidth={2.5} aria-hidden="true" />Saved</span> : null}
            </div>
            <div className="mp-card-subtitle">
              <span>{providerWireLabel(wire)}</span>
              {endpointUrl ? <code title={endpointUrl}>{endpointUrl.replace(/^https?:\/\//, "")}</code> : null}
              <span>{credentialSummary}</span>
              <span className="mp-card-count">{rows.length} {rows.length === 1 ? "model" : "models"} in the picker</span>
            </div>
          </div>
        </div>
        <div className="mp-card-actions">
          {rows.length > 1 ? (
            <button type="button" className="ghost-btn small" disabled={anyTesting || !matches.length} onClick={() => void onTestAll(matches.map((row) => row.model))}>
              {anyTesting ? <><LoaderCircle size={12} className="spin" aria-hidden="true" />Testing…</> : <><Activity size={12} aria-hidden="true" />Test all</>}
            </button>
          ) : null}
          {s.modelLibrary === null || rows.length > 0 ? (
            <button type="button" className="secondary small" onClick={onAddModel}>
              <Plus size={12} aria-hidden="true" />Add model
            </button>
          ) : null}
          <button type="button" className="ghost-btn small" aria-expanded={connectionOpen} onClick={onToggleConnection}>
            <SlidersHorizontal size={12} aria-hidden="true" />
            {connectionOpen ? "Hide connection" : "Edit connection"}
          </button>
          {configured ? (
            <button type="button" className="ghost-btn small danger-text" onClick={onRemove}>
              <Trash2 size={12} aria-hidden="true" />Remove
            </button>
          ) : null}
        </div>
      </header>

      <Collapse open={connectionOpen}>
        {() => (
          <div className="mp-connection-drawer">
            <ConnectionForm
              key={`${provider.id}-${configured ? "on" : "off"}-${status?.baseUrl ?? ""}-${status?.name ?? ""}-${status?.wire ?? ""}-${status?.keyHint ?? ""}`}
              provider={provider}
              status={status}
              onSave={onSave}
            />
          </div>
        )}
      </Collapse>

      {s.modelLibrary === null ? (
        <p className="library-empty" role="status"><LoaderCircle size={12} className="spin" aria-hidden="true" />Loading your models…</p>
      ) : !rows.length ? (
        <div className="mp-card-empty">
          <div className="mp-card-empty-copy">
            <strong>No models are configured</strong>
            <span>Add a model to use {provider.name} in chat.</span>
          </div>
          <button type="button" className="primary small" onClick={onAddModel}>
            <Plus size={12} aria-hidden="true" />Add model
          </button>
        </div>
      ) : !matches.length ? (
        <p className="mp-card-no-match">No {provider.name} models match “{modelQuery}”.</p>
      ) : (
        <ul className="mp-model-list">
          {matches.map(({ entry, model }) => {
            const key = modelKey(model);
            const name = humanizeModelLabel(model.modelId, model.displayLabel);
            const isUserDefault = Boolean(defaultModelId && defaultModelId === model.modelId);
            const fallbackPos = fallbackRank.get(model.modelId);
            const test = tests[key];
            const price = modelPriceParts(model.cost);
            const tiers = effortSummary(model);
            const specs = [
              contextLabel(model.contextLimit),
              outputLabel(model.outputLimit),
              tiers ? `${tiers} effort` : null,
              price ? `${price[0]} / ${price[1]} per 1M` : null,
            ].filter(Boolean).join(" · ");

            const testTitle = test?.state === "ok"
              ? [
                  test.result.reply ? `Replied “${test.result.reply}”` : "Replied",
                  test.result.firstTokenMs != null ? `First token ${seconds(test.result.firstTokenMs)}` : null,
                ].filter(Boolean).join(" · ")
              : undefined;

            return (
              <li key={key} className="mp-model-row">
                <ModelIcon modelId={model.modelId} providerId={model.providerId} size={22} hostName={providerName(model.providerId, customs)} fallback={<AgentMark id="harness" size={22} />} />
                <div className="mp-model-main">
                  <div className="mp-model-name-line">
                    <strong title={model.modelId}>{name}</strong>
                    {name !== entry.model ? <code className="library-raw-id">{entry.model}</code> : null}
                    {isUserDefault ? <span className="picker-tag accent">Default</span> : null}
                    {fallbackPos ? <span className="picker-tag">Fallback #{fallbackPos}</span> : null}
                    {model.images === true ? <span className="picker-tag" title="Supports images" aria-label="Supports images"><ImageIcon size={10} aria-hidden="true" /></span> : null}
                    {model.documents === true ? <span className="picker-tag" title="Supports documents" aria-label="Supports documents"><FileText size={10} aria-hidden="true" /></span> : null}
                    {model.video === true ? <span className="picker-tag" title="Supports video" aria-label="Supports video"><Video size={10} aria-hidden="true" /></span> : null}
                  </div>
                  {specs ? <span className="mp-model-specs">{specs}</span> : null}
                  {test?.state === "failed" ? <span className="library-meta danger" role="alert">{test.error}</span> : null}
                </div>
                <div className="library-test">
                  {test?.state === "ok" ? <span className="test-chip ok" title={testTitle}><Check size={10} strokeWidth={3} aria-hidden="true" />{seconds(test.result.latencyMs)}</span> : null}
                  {test?.state === "failed" ? <span className="test-chip failed"><TriangleAlert size={10} aria-hidden="true" />No reply</span> : null}
                  <button type="button" className="icon-btn small" aria-label={`Edit ${name}`} data-tooltip="Edit" onClick={() => onEditModel(entry)}><Pencil size={14} aria-hidden="true" /></button>
                  <button type="button" className="icon-btn small" aria-label={`Test ${name}`} data-tooltip={test?.state === "running" ? "Testing…" : test ? "Test again" : "Test the reply"} disabled={test?.state === "running"} onClick={() => void onTest(model)}>
                    {test?.state === "running" ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Activity size={14} aria-hidden="true" />}
                  </button>
                  <button type="button" className="icon-btn small" aria-label={`Remove ${name}`} data-tooltip="Remove" onClick={() => onRemoveModel(model)}><Trash2 size={14} aria-hidden="true" /></button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The connection form: name, address, API format and key, saved in one action with dirty tracking. */
function ConnectionForm({ provider, status, onSave }: {
  provider: ProviderEntry;
  status?: ProviderStatus;
  onSave: (change: SaveChange) => Promise<void>;
}) {
  const id = useId();
  const configured = Boolean(status?.configured);
  const initialName = provider.custom ? (status?.name?.trim() || provider.name) : "";
  const initialWire: ProviderWire = provider.custom && (status?.wire === "anthropic" || status?.wire === "openai")
    ? status.wire
    : provider.custom && provider.wire
      ? provider.wire
      : "openai";
  const initialUrl = status?.baseUrl ?? provider.defaultUrl ?? "";

  const [name, setName] = useState(initialName);
  const [wire, setWire] = useState<ProviderWire>(initialWire);
  const [url, setUrl] = useState(initialUrl);
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsUrl = Boolean(provider.custom || provider.local);
  const urlChanged = needsUrl && url.trim() !== initialUrl.trim();
  const nameChanged = Boolean(provider.custom && name.trim() !== initialName.trim());
  const wireChanged = Boolean(provider.custom && wire !== initialWire);
  const hasNewKey = Boolean(key.trim());
  const dirty = hasNewKey || urlChanged || nameChanged || wireChanged;

  const canSave = provider.local
    ? Boolean(url.trim()) && (!configured || dirty)
    : provider.custom
      ? Boolean(name.trim() && url.trim()) && (!configured || dirty)
      : hasNewKey;

  const submit = async () => {
    if (!canSave || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        ...(hasNewKey ? { key: key.trim() } : {}),
        ...(needsUrl && url.trim() ? { baseUrl: url.trim() } : {}),
        ...(provider.custom && name.trim() ? { name: name.trim() } : {}),
        ...(provider.custom ? { wire } : {}),
      });
      setKey("");
      setShowKey(false);
    } catch (cause) {
      setError(describeError("Could not save", cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="provider-form" aria-label="Connection settings" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {provider.custom ? (
        <label className="field">
          <span>Name</span>
          <input type="text" value={name} placeholder="Work gateway" spellCheck={false} autoComplete="off" maxLength={40} onChange={(event) => setName(event.target.value)} />
        </label>
      ) : null}

      <div className="mp-form-grid">
        <div className="field">
          <div className="field-label-row">
            <label htmlFor={`${id}-url`}>Base URL</label>
            {provider.local && provider.defaultUrl && url.trim() !== provider.defaultUrl ? (
              <button type="button" className="text-btn" onClick={() => setUrl(provider.defaultUrl!)}>
                <RotateCcw size={11} aria-hidden="true" />Reset default
              </button>
            ) : null}
          </div>
          {needsUrl ? (
            <input
              id={`${id}-url`}
              type="text"
              inputMode="url"
              value={url}
              placeholder={provider.defaultUrl ?? "https://api.example.com/v1"}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setUrl(event.target.value)}
            />
          ) : (
            <input id={`${id}-url`} type="url" value={provider.defaultUrl ?? ""} readOnly aria-readonly="true" className="readonly" tabIndex={-1} />
          )}
          {!needsUrl ? (
            <span className="field-help">Fixed address — your key is only ever sent here.</span>
          ) : (
            <span className="field-help">Use https://, or http://localhost on this Mac.</span>
          )}
        </div>

        <div className="field">
          <span id={`${id}-wire`}>API format</span>
          {provider.custom ? (
            <SelectMenu
              id={`${id}-wire-select`}
              ariaLabel="API format"
              placeholder="Choose API format"
              value={wire}
              options={[
                { value: "openai", label: "OpenAI-compatible — Chat Completions" },
                { value: "anthropic", label: "Anthropic — Messages" },
              ]}
              onChange={(value) => setWire(value === "anthropic" ? "anthropic" : "openai")}
            />
          ) : (
            <div className="provider-readonly" aria-labelledby={`${id}-wire`}>{providerWireLabel(providerFixedWire(provider.id))}</div>
          )}
        </div>
      </div>

      {provider.local ? null : (
        <label className="field">
          <span>API key</span>
          <div className="provider-key-field">
            <input
              type={showKey ? "text" : "password"}
              value={key}
              placeholder={configured
                ? status?.keyHint
                  ? `Saved ${status.keyHint} — enter a new key to replace`
                  : "Optional — leave empty to stay keyless"
                : provider.placeholder ?? "API key"}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setKey(event.target.value)}
            />
            <button type="button" className="icon-btn small" aria-label={showKey ? "Hide API key" : "Show API key"} onClick={() => setShowKey((value) => !value)}>
              {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </button>
          </div>
          {provider.custom && configured && urlChanged && status?.keyHint && !hasNewKey ? (
            <span className="field-help warn">Changing the address clears the saved key unless you enter a new one, so a key is never sent to a new server.</span>
          ) : provider.custom && configured ? (
            <span className="field-help">Changing the address clears the old key, so a saved key is never sent to a new server.</span>
          ) : null}
        </label>
      )}

      {error ? <p className="settings-note danger" role="alert">{error}</p> : null}

      <div className="provider-form-actions">
        {provider.keyUrl ? (
          <button
            type="button"
            className="text-btn provider-key-link"
            onClick={() => void openUrl(provider.keyUrl!).catch((cause) => setError(describeError("Could not open the browser", cause)))}
          >
            Get a key at {new URL(provider.keyUrl).hostname}<ExternalLink size={11} aria-hidden="true" />
          </button>
        ) : <span />}
        <button type="submit" className="primary" disabled={!canSave || busy}>
          {busy ? <><LoaderCircle size={13} className="spin" aria-hidden="true" />Saving…</> : configured ? "Save" : provider.custom ? "Add endpoint" : provider.local ? "Enable" : "Connect"}
        </button>
      </div>
    </form>
  );
}

// ─── New thread defaults ─────────────────────────────────────────────────────

function DefaultsSection({ draft, edit }: { draft: Settings; edit: (patch: Partial<Settings>) => void }) {
  const s = useAppStore(useShallow((state) => ({
    models: state.models,
    modelsLoading: state.modelsLoading,
    modelsError: state.modelsError,
    providerStatus: state.providerStatus,
    refreshModelLibrary: state.refreshModelLibrary,
  })));
  const [refreshing, setRefreshing] = useState(false);
  const agentId: AgentId = "harness";
  const customs = customProviders(s.providerStatus ?? []);
  const models = s.models.filter((model) => !model.unavailable);
  const distinctProviders = new Set(models.map((model) => model.providerId).filter(Boolean)).size;

  const modelOptions: SelectMenuOption[] = models.map((model) => ({
    value: modelKey(model),
    label: humanizeModelLabel(model.modelId, model.displayLabel),
    description: providerName(model.providerId, customs),
    icon: <ModelIcon modelId={model.modelId} providerId={model.providerId} size={18} badge={distinctProviders > 1} hostName={providerName(model.providerId, customs)} fallback={<AgentMark id={agentId} size={18} />} />,
  }));

  const selected = models.find((model) => model.modelId === draft.defaultModel && (!draft.defaultProviderId || (model.providerId ?? "") === draft.defaultProviderId));
  const defaultModelValue = draft.defaultModel ? modelKey(selected ?? { modelId: draft.defaultModel, providerId: draft.defaultProviderId }) : undefined;
  // A saved default that left the library stays visible and labelled, never silently dropped.
  if (draft.defaultModel && !selected && defaultModelValue) {
    modelOptions.push({ value: defaultModelValue, label: humanizeModelLabel(draft.defaultModel), description: "Saved selection · not in the current catalog" });
  }

  const supportedEfforts = selected?.reasoningEfforts?.length ? new Set(selected.reasoningEfforts) : null;
  const effortOptions: SelectMenuOption[] = VOCABULARY.map((effort) => ({
    value: effort,
    label: EFFORT_LABELS[effort],
    ...(supportedEfforts && supportedEfforts.has(effort) ? { tag: selected?.defaultReasoningEffort === effort ? "Model default" : "Supported" } : {}),
  }));

  const refresh = () => {
    setRefreshing(true);
    void s.refreshModelLibrary().finally(() => setRefreshing(false));
  };

  return (
    <>
      <SectionHead
        title="New thread defaults"
        help="The composer can change both for any thread."
        action={
          <button type="button" className="ghost-btn small" disabled={s.modelsLoading || refreshing} onClick={refresh}>
            <RefreshCw size={11} className={s.modelsLoading || refreshing ? "spin" : ""} aria-hidden="true" />
            {s.modelsLoading ? "Loading…" : "Refresh details"}
          </button>
        }
      />
      <section className="settings-card" aria-label="New thread defaults">
        <SettingRow
          label={<label htmlFor="default-model">Default model</label>}
          help={<>
            {draft.defaultModel && !selected && !s.modelsLoading && !s.modelsError ? <span>This saved model is not in your library. Choose a current model. </span> : null}
            {draft.defaultModel ? (
              <button className="text-btn" type="button" onClick={() => edit({ defaultModel: "", defaultProviderId: undefined })}>Use the agent’s default</button>
            ) : "New threads start on the agent’s own default."}
          </>}
        >
          <SelectMenu
            id="default-model"
            ariaLabel="Default model"
            icon={draft.defaultModel && selected ? <ModelIcon modelId={selected.modelId} providerId={selected.providerId} size={15} badge={distinctProviders > 1} hostName={providerName(selected.providerId, customs)} fallback={<AgentMark id={agentId} size={15} />} /> : undefined}
            value={defaultModelValue}
            placeholder={s.modelsLoading ? "Loading models…" : models.length ? "Agent default" : "Add a model to choose one"}
            options={modelOptions}
            disabled={s.modelsLoading || (!models.length && !draft.defaultModel)}
            onChange={(value) => {
              const model = models.find((row) => modelKey(row) === value);
              if (model) edit({ defaultModel: model.modelId, defaultProviderId: model.providerId });
            }}
          />
        </SettingRow>
        <SettingRow
          label={<label htmlFor="default-effort">Default reasoning effort</label>}
          help={supportedEfforts && draft.defaultEffort && !supportedEfforts.has(draft.defaultEffort)
            ? `${humanizeModelLabel(selected!.modelId, selected!.displayLabel)} does not accept ${EFFORT_LABELS[draft.defaultEffort]}; threads will start on its closest level.`
            : "More effort gives the model longer on hard problems; less suits quick edits and questions."}
        >
          <SelectMenu
            id="default-effort"
            ariaLabel="Default reasoning effort"
            value={draft.defaultEffort}
            placeholder="Agent default"
            options={effortOptions}
            onChange={(value) => edit({ defaultEffort: value as ReasoningEffort })}
          />
        </SettingRow>
      </section>
    </>
  );
}

// ─── Web search keys ─────────────────────────────────────────────────────────

function SearchProviderRows() {
  const s = useAppStore(useShallow((state) => ({ providerStatus: state.providerStatus, changeProvider: state.changeProvider })));
  const activeSearch = SEARCH_PROVIDERS.find((provider) => s.providerStatus?.some((row) => row.id === provider.id && row.configured));
  return (
    <details className="settings-card search-providers-card">
      <summary>
        <span>Web search · optional</span>
        <span className={`search-summary-status${activeSearch ? " active" : ""}`}>
          {activeSearch ? `Searching with ${activeSearch.name}` : "No key saved"}
        </span>
      </summary>
      <div className="search-providers-body">
        <p className="search-providers-intro">
          {activeSearch
            ? `The built-in agent searches with ${activeSearch.name} (first saved provider in priority order). Each search goes to that provider with your key.`
            : "Optional. Add a key and the built-in agent can search the web. Without one it can still fetch pages you or it name."}
        </p>
        <div className="provider-list">
          {SEARCH_PROVIDERS.map((provider) => (
            <SearchKeyRow
              key={provider.id}
              provider={provider}
              status={s.providerStatus?.find((row) => row.id === provider.id)}
              isActive={activeSearch?.id === provider.id}
              onSave={async (change) => { await s.changeProvider(provider.id, change); }}
            />
          ))}
        </div>
      </div>
    </details>
  );
}

function SearchKeyRow({ provider, status, isActive, onSave }: {
  provider: ProviderEntry;
  status?: ProviderStatus;
  isActive: boolean;
  onSave: (change: SaveChange) => Promise<void>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const configured = Boolean(status?.configured);

  const run = async (change: SaveChange) => {
    setBusy(true);
    setError(null);
    try {
      await onSave(change);
      setKey("");
      setShowKey(false);
      setOpen(false);
    } catch (cause) {
      setError(describeError(change.clear ? "Could not remove the key" : "Could not save", cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`provider-row${configured ? " configured" : ""}`}>
      <div className="setting-row">
        <div className="setting-copy">
          <span className="setting-label">
            <Globe size={15} aria-hidden="true" />
            {provider.name}
            {configured ? <span className={`provider-badge${isActive ? " active" : ""}`}>{isActive ? "Active" : "Saved"}</span> : null}
          </span>
          <span className="field-help">{configured && status?.keyHint ? `Key ${status.keyHint}` : provider.detail}</span>
        </div>
        <div className="setting-control">
          <button type="button" className="ghost-btn small" aria-expanded={open} onClick={() => { setOpen((value) => !value); setError(null); }}>
            {open ? "Cancel" : configured ? "Replace key" : "Add key"}
          </button>
          {configured ? (
            <button type="button" className="ghost-btn small danger-text" disabled={busy} onClick={() => void run({ clear: true })}>
              Remove
            </button>
          ) : null}
        </div>
      </div>
      <Collapse open={open}>
        {() => (
          <form className="provider-form" onSubmit={(event) => { event.preventDefault(); if (key.trim() && !busy) void run({ key: key.trim() }); }}>
            <label className="field">
              <span>{configured ? "New API key" : "API key"}</span>
              <div className="provider-key-field">
                <input
                  id={`${id}-key`}
                  type={showKey ? "text" : "password"}
                  value={key}
                  placeholder={provider.placeholder ?? "API key"}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setKey(event.target.value)}
                />
                <button type="button" className="icon-btn small" aria-label={showKey ? `Hide ${provider.name} API key` : `Show ${provider.name} API key`} onClick={() => setShowKey((value) => !value)}>
                  {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                </button>
              </div>
            </label>
            {error ? <p className="settings-note danger" role="alert">{error}</p> : null}
            <div className="provider-form-actions">
              {provider.keyUrl ? (
                <button type="button" className="text-btn provider-key-link" onClick={() => void openUrl(provider.keyUrl!).catch((cause) => setError(describeError("Could not open the browser", cause)))}>
                  Get a key at {new URL(provider.keyUrl).hostname}<ExternalLink size={11} aria-hidden="true" />
                </button>
              ) : <span />}
              <button type="submit" className="primary small" disabled={!key.trim() || busy}>
                {busy ? <><LoaderCircle size={12} className="spin" aria-hidden="true" />Saving…</> : "Save"}
              </button>
            </div>
          </form>
        )}
      </Collapse>
    </div>
  );
}

// ─── Formatting helpers ──────────────────────────────────────────────────────

function contextLabel(limit?: number | null) {
  if (!limit) return "Context unknown";
  return limit >= 1_000_000 ? `${Math.round(limit / 100_000) / 10}M context`.replace(".0M", "M") : `${Math.round(limit / 1000)}K context`;
}

function outputLabel(limit?: number | null) {
  if (!limit) return null;
  return limit >= 1_000_000 ? `${Math.round(limit / 100_000) / 10}M out`.replace(".0M", "M") : `${Math.round(limit / 1000)}K out`;
}

function seconds(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

function effortSummary(model: Model): string | null {
  const tiers = model.reasoningEfforts ?? [];
  if (!tiers.length) return null;
  return tiers.length === 1 ? EFFORT_LABELS[tiers[0]] : `${EFFORT_LABELS[tiers[0]]} – ${EFFORT_LABELS[tiers[tiers.length - 1]]}`;
}

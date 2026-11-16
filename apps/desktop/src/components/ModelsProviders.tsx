import { useEffect, useId, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Activity, Check, ChevronRight, ExternalLink, Eye, EyeOff, FileText, Globe, Image as ImageIcon, Info, KeyRound, LoaderCircle, Pencil, Plus, RefreshCw, Search, Trash2, TriangleAlert, Video, X } from "lucide-react";
import { openUrl } from "../lib/bridge";
import { modelPriceParts } from "../lib/cost";
import { mergeModelCost } from "../../../../packages/glitter-harness/src/harness/pricing";
import { describeError } from "../lib/errors";
import { humanizeModelLabel } from "../lib/format";
import { EFFORT_LABELS, type AgentId, type Model, type ModelTestResult, type ReasoningEffort, type Settings, type UserModelEntry } from "../lib/types";
import { VOCABULARY } from "../lib/effort";
import { PROVIDERS, SEARCH_PROVIDERS, customProviders, providerFixedWire, providerName, providerWireLabel, type ProviderEntry, type ProviderStatus, type ProviderWire } from "../lib/providers";
import { useAppStore } from "../lib/store";
import { AgentMark, ModelIcon, ProviderMark } from "./AgentPicker";
import { ModelEditDialog, type ModelEditRequest } from "./ModelEditDialog";
import { modelKey } from "./ModelPicker";
import { SectionHead, SettingRow } from "./SettingsSection";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";

/**
 * Settings → Models & providers, laid out like a connection manager: a rail of
 * connected providers on the left, the selected provider's connection settings
 * and model list on the right. Add provider opens a grouped gallery; each
 * provider keeps its own models, and only those models reach the chat picker.
 * Keys go straight to the native keychain — this page only ever reads back
 * whether one is saved and its last four characters.
 */
export function ModelsProviders({ draft, edit }: { draft: Settings; edit: (patch: Partial<Settings>) => void }) {
  const s = useAppStore(useShallow((state) => ({
    providerStatus: state.providerStatus,
    providerStatusError: state.providerStatusError,
    refreshProviders: state.refreshProviders,
    changeProvider: state.changeProvider,
    modelLibrary: state.modelLibrary,
    modelLibraryError: state.modelLibraryError,
    modelsError: state.modelsError,
    refreshModelLibrary: state.refreshModelLibrary,
    confirm: state.confirm,
  })));
  const [editRequest, setEditRequest] = useState<ModelEditRequest | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [candidate, setCandidate] = useState<ProviderEntry | null>(null);
  const [providerQuery, setProviderQuery] = useState("");
  const migration = draft.modelLibraryMigration;
  useEffect(() => { if (!s.providerStatus) void s.refreshProviders(); }, [s.providerStatus, s.refreshProviders]);
  useEffect(() => { void s.refreshModelLibrary(); }, [s.refreshModelLibrary]);

  const modelProviders = useMemo(() => [...PROVIDERS, ...customProviders(s.providerStatus ?? [])]
    .filter((provider) => s.providerStatus?.some((row) => row.id === provider.id && row.configured)), [s.providerStatus]);
  const libraryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const entry of s.modelLibrary ?? []) counts[entry.providerId] = (counts[entry.providerId] ?? 0) + 1;
    return counts;
  }, [s.modelLibrary]);
  const selected = modelProviders.find((provider) => provider.id === selectedId) ?? modelProviders[0];
  const gallery = adding || !selected;

  const saveProvider = async (provider: string, change: SaveChange) => {
    const id = await s.changeProvider(provider, change);
    if (change.clear) { if (selectedId === provider) setSelectedId(null); return; }
    setSelectedId(id); setAdding(false); setCandidate(null);
  };
  const removeProvider = async (provider: ProviderEntry) => {
    if (!await s.confirm({
      title: `Remove ${provider.name}?`,
      body: "Its models leave the picker. Saved model settings and existing threads are kept; reconnect the provider to use them again.",
      confirmLabel: "Remove", danger: true,
    })) return;
    await saveProvider(provider.id, { clear: true });
  };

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
      <SectionHead title="Providers" help="Connect a provider, then add the models you want to use."
        action={<button type="button" className="primary small" disabled={!s.providerStatus} onClick={() => { setAdding(true); setCandidate(null); setProviderQuery(""); }}><Plus size={13} aria-hidden="true" />Add provider</button>} />
      {s.providerStatusError ? <p className="settings-note" role="alert">{s.providerStatusError}</p> : null}
      <div className="provider-workspace">
        <nav className="provider-rail" aria-label="Connected providers">
          {!s.providerStatus ? <p className="field-help" role="status">Reading saved providers…</p> : null}
          {(["Providers", "Custom endpoints"] as const).map((label) => {
            const providers = modelProviders.filter((provider) => Boolean(provider.custom) === (label === "Custom endpoints"));
            if (!providers.length) return null;
            return <div className="provider-rail-group" key={label}><h4>{label}</h4>{providers.map((provider) => {
              const count = libraryCounts[provider.id] ?? 0;
              return (
                <button key={provider.id} type="button" aria-current={!gallery && selected?.id === provider.id ? "true" : undefined}
                  onClick={() => { setSelectedId(provider.id); setAdding(false); setCandidate(null); }}>
                  <ProviderMark id={provider.id} size={18} name={provider.name} />
                  <span>{provider.name}</span>
                  <i className={`provider-dot${count ? " ready" : ""}`} role="img" aria-label={count ? `${count} ${count === 1 ? "model" : "models"} ready` : "No models yet"} data-tooltip={count ? `${count} ${count === 1 ? "model" : "models"} in the picker` : "Add a model to use this provider"} />
                </button>
              );
            })}</div>;
          })}
          {s.providerStatus && !modelProviders.length ? <p className="field-help">No providers connected</p> : null}
        </nav>
        <div className="provider-detail">
          {gallery ? (
            candidate ? <>
              <div className="provider-detail-head">
                <h4><ProviderMark id={candidate.id} size={20} name={candidate.custom ? candidate.name : undefined} />{candidate.custom ? "New custom endpoint" : candidate.name}</h4>
                <button type="button" className="ghost-btn small" onClick={() => setCandidate(null)}>Back</button>
              </div>
              {candidate.detail ? <p className="field-help provider-candidate-detail">{candidate.detail}</p> : null}
              <ConnectionForm key={candidate.id} provider={candidate} onSave={(change) => saveProvider(candidate.custom ? "custom" : candidate.id, change)} />
            </> : <>
              <div className="provider-detail-head">
                <h4>Add provider</h4>
                {selected ? <button type="button" className="ghost-btn small" onClick={() => setAdding(false)}>Back</button> : null}
              </div>
              <ProviderGallery query={providerQuery} onQuery={setProviderQuery} connected={modelProviders} onPick={setCandidate} />
            </>
          ) : selected ? (
            <ProviderDetail key={selected.id} provider={selected} status={s.providerStatus?.find((row) => row.id === selected.id)}
              modelCount={libraryCounts[selected.id] ?? 0} onRemove={() => void removeProvider(selected)}
              onSave={(change) => saveProvider(selected.id, change)} onAddModel={() => setEditRequest({ entry: null, providerId: selected.id })}
              onEditModel={(entry) => setEditRequest({ entry })} />
          ) : null}
        </div>
      </div>
      <p className="settings-note"><KeyRound size={12} aria-hidden="true" /> Keys stay in your Mac’s keychain and go only to their provider. Each provider bills your account.</p>
      {s.modelLibraryError || s.modelsError ? <p className="settings-note" role="alert">{s.modelLibraryError ?? s.modelsError}</p> : null}
      <SectionHead title="New thread defaults" help="The composer can change both for any thread." />
      <DefaultsCard draft={draft} edit={edit} />
      <details className="settings-card orchestrator-advanced"><summary>Web search · optional</summary><SearchProviderRows /></details>
      <ModelEditDialog request={editRequest} providers={modelProviders} onClose={() => setEditRequest(null)} />
    </div>
  );
}

// ─── Add-provider gallery ────────────────────────────────────────────────────

const GALLERY_GROUPS: Array<{ label: string; ids: string[] }> = [
  { label: "Model labs", ids: ["anthropic", "openai", "google", "xai", "deepseek", "mistral"] },
  { label: "Gateways & hosting", ids: ["openrouter", "cline", "kilo", "groq", "nvidia"] },
  { label: "On this Mac", ids: ["ollama", "lmstudio"] },
];

function ProviderGallery({ query, onQuery, connected, onPick }: { query: string; onQuery: (value: string) => void; connected: ProviderEntry[]; onPick: (provider: ProviderEntry) => void }) {
  const needle = query.trim().toLowerCase();
  const matches = (provider: ProviderEntry) => `${provider.name} ${provider.detail}`.toLowerCase().includes(needle);
  const available = PROVIDERS.filter((provider) => !connected.some((row) => row.id === provider.id));
  const groups = GALLERY_GROUPS.map((group) => ({ ...group, providers: available.filter((provider) => group.ids.includes(provider.id) && matches(provider)) })).filter((group) => group.providers.length);
  const customMatch = !needle || "custom endpoint create your own gateway".includes(needle);
  return <>
    <label className="search-field"><Search size={13} aria-hidden="true" /><input aria-label="Search providers" placeholder="Search providers" value={query} onChange={(event) => onQuery(event.target.value)} /></label>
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
    {!groups.length && !customMatch ? <p className="settings-note">No providers match “{query}”.</p> : null}
  </>;
}

// ─── Provider detail: connection settings + model list ───────────────────────

type SaveChange = { key?: string; baseUrl?: string; name?: string; wire?: string; clear?: boolean };

function ProviderDetail({ provider, status, modelCount, onSave, onRemove, onAddModel, onEditModel }: {
  provider: ProviderEntry; status?: ProviderStatus; modelCount: number;
  onSave: (change: SaveChange) => Promise<void>; onRemove: () => void; onAddModel: () => void; onEditModel: (entry: UserModelEntry) => void;
}) {
  const configured = Boolean(status?.configured);
  return <>
    <div className="provider-detail-head">
      <h4><ProviderMark id={provider.id} size={22} name={provider.custom ? provider.name : undefined} />{provider.name}
        <span className={`provider-status${configured ? " on" : ""}`}><i className={`provider-dot${modelCount ? " ready" : ""}`} aria-hidden="true" />{configured ? "Connected" : "Not connected"}</span>
      </h4>
      {configured ? <button type="button" className="ghost-btn small danger-text" onClick={onRemove}><Trash2 size={12} aria-hidden="true" />Remove</button> : null}
    </div>
    <ConnectionForm key={`${provider.id}-${configured ? "on" : "off"}`} provider={provider} status={status} onSave={onSave} />
    <SectionHead title="Model list" help="Only models you add here appear in the chat picker."
      action={<button type="button" className="ghost-btn small" onClick={onAddModel}><Plus size={12} aria-hidden="true" />Add model</button>} />
    <ModelLibraryRows providerId={provider.id} onAdd={onAddModel} onEdit={onEditModel} />
  </>;
}

/** The connection form: name, address, API format and key, saved in one action. */
function ConnectionForm({ provider, status, onSave }: { provider: ProviderEntry; status?: ProviderStatus; onSave: (change: SaveChange) => Promise<void> }) {
  const id = useId();
  const configured = Boolean(status?.configured);
  const [name, setName] = useState(provider.custom ? provider.name : "");
  const [wire, setWire] = useState<ProviderWire>(provider.custom && provider.wire ? provider.wire : "openai");
  const [url, setUrl] = useState(status?.baseUrl ?? provider.defaultUrl ?? "");
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsUrl = provider.custom || provider.local;
  const urlChanged = Boolean(url.trim() && url.trim() !== status?.baseUrl);
  // A saved key is never re-pointed: a changed address asks for the key again.
  const keyNeeded = provider.custom ? urlChanged && Boolean(status?.keyHint) : !provider.local && !configured;
  const canSave = provider.local ? Boolean(url.trim())
    : provider.custom ? Boolean(name.trim() && url.trim()) && (!keyNeeded || Boolean(key.trim()))
    : configured || Boolean(key.trim());

  const submit = async () => {
    if (!canSave || busy) return;
    setBusy(true); setError(null);
    try {
      await onSave({
        ...(key.trim() ? { key: key.trim() } : {}),
        ...(needsUrl && url.trim() ? { baseUrl: url.trim() } : {}),
        ...(provider.custom && name.trim() ? { name: name.trim() } : {}),
        ...(provider.custom ? { wire } : {}),
      });
      setKey(""); setShowKey(false);
    } catch (cause) {
      setError(describeError("Could not save", cause));
    } finally { setBusy(false); }
  };

  return (
    <form className="provider-form" aria-label="Connection settings" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {provider.custom ? (
        <label className="field">
          <span>Name</span>
          <input type="text" value={name} placeholder="Work gateway" spellCheck={false} autoComplete="off" maxLength={40} onChange={(event) => setName(event.target.value)} />
        </label>
      ) : null}
      <label className="field">
        <span>Base URL</span>
        {needsUrl ? (
          <input type="url" value={url} placeholder={provider.defaultUrl ?? "https://api.example.com/v1"} spellCheck={false} autoComplete="off" onChange={(event) => setUrl(event.target.value)} />
        ) : (
          <input type="url" value={provider.defaultUrl ?? ""} readOnly aria-readonly="true" className="readonly" tabIndex={-1} />
        )}
        {!needsUrl ? <span className="field-help">Fixed address — your key is only ever sent here.</span> : null}
      </label>
      <div className="field">
        <span id={`${id}-wire`}>API format</span>
        {provider.custom ? (
          <SelectMenu id={`${id}-wire-select`} ariaLabel="API format" placeholder="Choose API format" value={wire}
            options={[{ value: "openai", label: "OpenAI-compatible — Chat Completions" }, { value: "anthropic", label: "Anthropic — Messages" }]}
            onChange={(value) => setWire(value === "anthropic" ? "anthropic" : "openai")} />
        ) : (
          <div className="provider-readonly" aria-labelledby={`${id}-wire`}>{providerWireLabel(providerFixedWire(provider.id))}</div>
        )}
      </div>
      {provider.local ? null : (
        <label className="field">
          <span>API key</span>
          <div className="provider-key-field">
            <input type={showKey ? "text" : "password"} value={key}
              placeholder={configured ? status?.keyHint ? `Saved ${status.keyHint} — enter a new key to replace` : "Optional — leave empty to keep the saved key" : provider.placeholder ?? "API key"}
              spellCheck={false} autoComplete="off" onChange={(event) => setKey(event.target.value)} />
            <button type="button" className="icon-btn small" aria-label={showKey ? "Hide API key" : "Show API key"} onClick={() => setShowKey((value) => !value)}>
              {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </button>
          </div>
          {provider.custom && configured ? <span className="field-help">Changing the address needs the key again, so a saved key is never sent to a new server.</span> : null}
        </label>
      )}
      {error ? <p className="settings-note danger" role="alert">{error}</p> : null}
      <div className="provider-form-actions">
        {provider.keyUrl ? (
          <button type="button" className="text-btn provider-key-link" onClick={() => void openUrl(provider.keyUrl!).catch((cause) => setError(describeError("Could not open the browser", cause)))}>
            Get a key at {new URL(provider.keyUrl).hostname}<ExternalLink size={11} aria-hidden="true" />
          </button>
        ) : <span />}
        <button type="submit" className="primary" disabled={!canSave || busy}>{busy ? <><LoaderCircle size={13} className="spin" aria-hidden="true" />Saving…</> : configured ? "Save" : provider.custom ? "Add endpoint" : provider.local ? "Enable" : "Connect"}</button>
      </div>
    </form>
  );
}

// ─── New thread defaults ─────────────────────────────────────────────────────

function DefaultsCard({ draft, edit }: { draft: Settings; edit: (patch: Partial<Settings>) => void }) {
  const s = useAppStore(useShallow((state) => ({
    models: state.models,
    modelsLoading: state.modelsLoading,
    providerStatus: state.providerStatus,
    refreshModelLibrary: state.refreshModelLibrary,
  })));
  const [refreshing, setRefreshing] = useState(false);
  const agentId: AgentId = "harness";
  const customs = customProviders(s.providerStatus ?? []);
  const models = s.models.filter((model) => !model.unavailable);
  const modelOptions: SelectMenuOption[] = models.map((model) => ({
    value: modelKey(model),
    label: humanizeModelLabel(model.modelId, model.displayLabel),
    description: providerName(model.providerId, customs),
    icon: <ModelIcon modelId={model.modelId} providerId={model.providerId} size={18} fallback={<AgentMark id={agentId} size={18} />} />,
  }));
  const selected = models.find((model) => model.modelId === draft.defaultModel && (model.providerId ?? "") === (draft.defaultProviderId ?? ""));
  const defaultModelValue = draft.defaultModel ? modelKey(selected ?? { modelId: draft.defaultModel, providerId: draft.defaultProviderId }) : undefined;
  // A saved default that left the library stays visible and labelled, never silently dropped.
  if (draft.defaultModel && !selected && defaultModelValue) {
    modelOptions.push({ value: defaultModelValue, label: humanizeModelLabel(draft.defaultModel), description: "Saved selection · not in the current catalog" });
  }
  const refresh = () => {
    setRefreshing(true);
    void s.refreshModelLibrary().finally(() => setRefreshing(false));
  };
  return <>
    <section className="settings-card" aria-label="New thread defaults">
      <SettingRow label={<label htmlFor="default-model">Default model</label>} help={<>{draft.defaultModel && !selected ? <span>This saved model is not in your library. Choose a current model. </span> : null}{draft.defaultModel ? <button className="text-btn" type="button" onClick={() => edit({ defaultModel: "", defaultProviderId: undefined })}>Use the agent’s default</button> : "New threads start on the agent’s own default."}</>}>
        <SelectMenu
          id="default-model"
          ariaLabel="Default model"
          icon={draft.defaultModel && selected ? <ModelIcon modelId={selected.modelId} providerId={selected.providerId} size={15} fallback={<AgentMark id={agentId} size={15} />} /> : undefined}
          value={defaultModelValue}
          placeholder={s.modelsLoading ? "Loading models…" : models.length ? "Agent default" : "Add a model to choose one"}
          options={modelOptions}
          disabled={s.modelsLoading || !models.length}
          onChange={(value) => { const model = models.find((row) => modelKey(row) === value); if (model) edit({ defaultModel: model.modelId, defaultProviderId: model.providerId }); }}
        />
      </SettingRow>
      <SettingRow label={<label htmlFor="default-effort">Default reasoning effort</label>} help="More effort gives the model longer on hard problems; less suits quick edits and questions.">
        <SelectMenu id="default-effort" ariaLabel="Default reasoning effort" value={draft.defaultEffort} placeholder="Agent default" options={VOCABULARY.map((effort) => ({ value: effort, label: EFFORT_LABELS[effort] }))} onChange={(value) => edit({ defaultEffort: value as ReasoningEffort })} />
      </SettingRow>
    </section>
    <p className="settings-note">{s.modelsLoading ? "Loading models…" : <button type="button" className="text-btn" onClick={refresh}><RefreshCw size={11} className={refreshing ? "spin" : ""} aria-hidden="true" />Refresh the library’s details</button>}</p>
  </>;
}

// ─── Web search keys ─────────────────────────────────────────────────────────

function SearchProviderRows() {
  const s = useAppStore(useShallow((state) => ({ providerStatus: state.providerStatus, changeProvider: state.changeProvider })));
  const searchKey = SEARCH_PROVIDERS.find((provider) => s.providerStatus?.some((row) => row.id === provider.id && row.configured));
  return <>
    <div className="settings-card-heading"><h4>Web search</h4><p>{searchKey ? `The built-in agent searches with ${searchKey.name}. Each search goes to that provider with your key.` : "Optional. Add a key and the built-in agent can search the web. Without one it can still fetch pages you or it name."}</p></div>
    <div className="settings-card provider-list">
      {SEARCH_PROVIDERS.map((provider) => <SearchKeyRow key={provider.id} provider={provider} status={s.providerStatus?.find((row) => row.id === provider.id)} onSave={async (change) => { await s.changeProvider(provider.id, change); }} />)}
    </div>
  </>;
}

function SearchKeyRow({ provider, status, onSave }: { provider: ProviderEntry; status?: ProviderStatus; onSave: (change: SaveChange) => Promise<void> }) {
  const id = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const configured = Boolean(status?.configured);
  const run = async (change: SaveChange) => {
    setBusy(true); setError(null);
    try { await onSave(change); setKey(""); }
    catch (cause) { setError(describeError(change.clear ? "Could not remove the key" : "Could not save", cause)); }
    finally { setBusy(false); }
  };
  return (
    <div className={`provider-row${configured ? " configured" : ""}`}>
      <div className="setting-row">
        <div className="setting-copy">
          <span className="setting-label"><Globe size={16} aria-hidden="true" />{provider.name}{configured ? <span className="provider-badge">Connected</span> : null}</span>
          <span className="field-help">{configured && status?.keyHint ? `Key ${status.keyHint}` : provider.detail}</span>
        </div>
        <div className="setting-control">
          {configured ? <button type="button" className="ghost-btn small danger-text" disabled={busy} onClick={() => void run({ clear: true })}>Remove</button> : null}
        </div>
      </div>
      <form className="provider-form" onSubmit={(event) => { event.preventDefault(); if (key.trim() && !busy) void run({ key: key.trim() }); }}>
        <label className="field">
          <span>{configured ? "Replace key" : "API key"}</span>
          <input id={`${id}-key`} type="password" value={key} placeholder={provider.placeholder ?? "API key"} spellCheck={false} autoComplete="off" onChange={(event) => setKey(event.target.value)} />
        </label>
        {error ? <p className="settings-note danger" role="alert">{error}</p> : null}
        <div className="provider-form-actions">
          {provider.keyUrl ? <button type="button" className="text-btn provider-key-link" onClick={() => void openUrl(provider.keyUrl!).catch((cause) => setError(describeError("Could not open the browser", cause)))}>Get a key at {new URL(provider.keyUrl).hostname}<ExternalLink size={11} aria-hidden="true" /></button> : <span />}
          <button type="submit" className="primary" disabled={!key.trim() || busy}>{busy ? <><LoaderCircle size={13} className="spin" aria-hidden="true" />Saving…</> : "Save"}</button>
        </div>
      </form>
    </div>
  );
}

// ─── The model library, scoped to one provider ───────────────────────────────

type TestState = { state: "running" } | { state: "ok"; result: ModelTestResult } | { state: "failed"; error: string };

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

/** One provider's library rows. The library is the source of truth; the live catalog only fills metadata the user left open. */
function ModelLibraryRows({ providerId, onAdd, onEdit }: { providerId: string; onAdd: () => void; onEdit: (entry: UserModelEntry) => void }) {
  const s = useAppStore(useShallow((state) => ({
    models: state.models,
    modelLibrary: state.modelLibrary,
    modelsLoading: state.modelsLoading,
    testModel: state.testModel,
    confirm: state.confirm,
    removeModelEntry: state.removeModelEntry,
    providerStatus: state.providerStatus,
  })));
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [query, setQuery] = useState("");
  const customs = customProviders(s.providerStatus ?? []);
  const needle = query.trim().toLowerCase();

  const rows = useMemo(() => {
    const entries = (s.modelLibrary ?? []).filter((entry) => entry.providerId === providerId);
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
        isDefault: live?.isDefault,
      };
      return { entry, model };
    });
  }, [s.modelLibrary, s.models, providerId]);

  const matches = rows.filter(({ model }) => !needle || `${model.modelId} ${model.displayLabel ?? ""} ${humanizeModelLabel(model.modelId, model.displayLabel)}`.toLowerCase().includes(needle));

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
  const remove = (model: Model) => {
    const name = humanizeModelLabel(model.modelId, model.displayLabel);
    void s.confirm({
      title: `Remove ${name} from your library?`,
      body: "It leaves the model picker and new threads cannot start on it. Threads already using it keep their model until you change it.",
      confirmLabel: "Remove", danger: true,
    }).then(async (ok) => { if (ok) try { await s.removeModelEntry(model.modelId); } catch (error) { setTests((all) => ({ ...all, [modelKey(model)]: { state: "failed", error: describeError("Could not remove the model", error) } })); } });
  };

  if (s.modelLibrary === null) {
    return <div className="settings-card"><p className="library-empty" role="status"><LoaderCircle size={12} className="spin" aria-hidden="true" />Loading your models…</p></div>;
  }
  if (!rows.length) {
    return (
      <div className="settings-empty model-list-empty">
        <ModelIcon modelId="" providerId="" size={18} fallback={<AgentMark id="harness" size={18} />} />
        <div><strong>No models are configured</strong><span>Add a model to use this provider in chat.</span></div>
        <button type="button" className="ghost-btn small" onClick={onAdd}><Plus size={12} aria-hidden="true" />Add model</button>
      </div>
    );
  }

  return <div className="model-library">
    {rows.length > 6 ? (
      <div className="model-library-tools">
        <label className="search-field">
          <Search size={13} aria-hidden="true" />
          <input value={query} placeholder="Search your models" aria-label="Search your models" spellCheck={false} onChange={(event) => setQuery(event.target.value)} />
          {query ? <button type="button" className="search-clear" aria-label="Clear model search" onClick={() => setQuery("")}><X size={12} /></button> : null}
        </label>
        <span className="model-library-count" aria-live="polite">{rows.length} in the picker</span>
      </div>
    ) : <p className="model-library-count standalone" aria-live="polite">{rows.length} {rows.length === 1 ? "model" : "models"} in the picker</p>}
    <ul className="library-list flat">
      {matches.map(({ entry, model }) => {
        const key = modelKey(model);
        const name = humanizeModelLabel(model.modelId, model.displayLabel);
        const test = tests[key];
        const price = modelPriceParts(model.cost);
        const tiers = effortSummary(model);
        const meta = [
          contextLabel(model.contextLimit),
          outputLabel(model.outputLimit),
          tiers ? `${tiers} effort` : null,
          price ? `${price[0]} / ${price[1]} per 1M` : null,
        ].filter(Boolean).join(" · ");
        return (
          <li key={key}>
            <ModelIcon modelId={model.modelId} providerId={model.providerId} size={20} hostName={providerName(model.providerId, customs)} fallback={<AgentMark id="harness" size={20} />} />
            <span className="library-copy">
              <span className="library-name">
                <span title={model.modelId}>{name}</span>
                {model.isDefault ? <span className="picker-tag">Default</span> : null}
                {model.images === true ? <span className="picker-tag" title="Supports images"><ImageIcon size={10} aria-hidden="true" /></span> : null}
                {model.documents === true ? <span className="picker-tag" title="Supports documents"><FileText size={10} aria-hidden="true" /></span> : null}
                {model.video === true ? <span className="picker-tag" title="Supports video"><Video size={10} aria-hidden="true" /></span> : null}
              </span>
              {test?.state === "failed" ? <span className="library-meta danger" role="alert">{test.error}</span> : meta ? <span className="library-meta">{meta}</span> : null}
            </span>
            <span className="library-test">
              {test?.state === "ok" ? <span className="test-chip ok" title={test.result.reply ? `Replied “${test.result.reply}”` : "Replied"}><Check size={10} strokeWidth={3} aria-hidden="true" />{seconds(test.result.latencyMs)}</span> : null}
              {test?.state === "failed" ? <span className="test-chip failed"><TriangleAlert size={10} aria-hidden="true" />No reply</span> : null}
              <button type="button" className="icon-btn small" aria-label={`Edit ${name}`} data-tooltip="Edit" onClick={() => onEdit(entry)}><Pencil size={14} aria-hidden="true" /></button>
              <button type="button" className="icon-btn small" aria-label={`Test ${name}`} data-tooltip={test?.state === "running" ? "Testing…" : test ? "Test again" : "Test the reply"} disabled={test?.state === "running"} onClick={() => void runTest(model)}>
                {test?.state === "running" ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Activity size={14} aria-hidden="true" />}
              </button>
              <button type="button" className="icon-btn small" aria-label={`Remove ${name}`} data-tooltip="Remove" onClick={() => remove(model)}><Trash2 size={14} aria-hidden="true" /></button>
            </span>
          </li>
        );
      })}
    </ul>
    {needle && !matches.length ? <p className="settings-note">No models match “{query}”.</p> : null}
  </div>;
}
import { useEffect, useId, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Activity, Check, ExternalLink, Eye, EyeOff, FileText, Globe, Image as ImageIcon, Info, KeyRound, LibraryBig, LoaderCircle, Pencil, Plus, RefreshCw, RotateCcw, Route, Search, Star, Trash2, TriangleAlert, Video, X } from "lucide-react";
import { openUrl } from "../lib/bridge";
import { modelPriceParts } from "../lib/cost";
import { CHATGPT_PROVIDER_ID } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { mergeModelCost } from "../../../../packages/glitter-harness/src/harness/pricing";
import { describeError } from "../lib/errors";
import { humanizeModelLabel } from "../lib/format";
import { normalizeHarnessFallbacks } from "../lib/harnessFallbacks";
import { orchestratorReady } from "../lib/orchestrator";
import { EFFORT_LABELS, type AgentId, type Model, type ModelTestResult, type ReasoningEffort, type Settings, type UserModelEntry } from "../lib/types";
import { VOCABULARY } from "../lib/effort";
import { CHATGPT_PROVIDER, PROVIDERS, SEARCH_PROVIDERS, customProviders, providerFixedWire, providerName, providerWireLabel, type ProviderEntry, type ProviderStatus, type ProviderWire } from "../lib/providers";
import { useAppStore } from "../lib/store";
import { AgentMark, ModelIcon, ProviderMark } from "./AgentPicker";
import { ChatGptPlanCard } from "./ChatGptPlan";
import { ModelEditDialog, type ModelEditRequest } from "./ModelEditDialog";
import { modelKey } from "./ModelPicker";
import { Collapse } from "./Presence";
import { FallbackModelsCard } from "./FallbackModelsCard";
import { OrchestratorPanel } from "./OrchestratorPanel";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { Group, NavRow, Row, Segmented } from "./SettingsSection";
import { PageHero, providerPage, type SettingsPageProps } from "./SettingsModal";

type TestState = { state: "running" } | { state: "ok"; result: ModelTestResult } | { state: "failed"; error: string };
type SaveChange = { key?: string; baseUrl?: string; name?: string; wire?: string; clear?: boolean };
type GalleryCategory = "all" | "Model labs" | "Gateways & hosting" | "On this Mac";

/** Every provider the user has connected, ChatGPT and custom endpoints included, in the gallery's order. */
function useConnectedProviders() {
  const providerStatus = useAppStore((state) => state.providerStatus);
  const customs = useMemo(() => customProviders(providerStatus ?? []), [providerStatus]);
  const connected = useMemo(
    () => [...PROVIDERS, CHATGPT_PROVIDER, ...customs].filter((provider) => providerStatus?.some((row) => row.id === provider.id && row.configured)),
    [customs, providerStatus],
  );
  return { providerStatus, customs, connected };
}

/**
 * Settings → Models. The page itself is short: your providers as rows, what
 * new threads start with, and three rows into the rest. A provider opens to
 * its models and connection; adding one is a gallery a level down.
 */
export function ModelsPage({ draft, edit, view, push, replace, notify }: SettingsPageProps) {
  const s = useAppStore(useShallow((state) => ({ refreshProviders: state.refreshProviders, refreshModelLibrary: state.refreshModelLibrary, providerStatus: state.providerStatus })));
  const { providerStatus, refreshProviders, refreshModelLibrary } = s;
  useEffect(() => { if (!providerStatus) void refreshProviders(); }, [providerStatus, refreshProviders]);
  useEffect(() => { void refreshModelLibrary(); }, [refreshModelLibrary]);
  const provider = providerPage(view);
  if (provider?.kind === "provider") return <ProviderPage id={provider.id} draft={draft} edit={edit} replace={replace} notify={notify} />;
  if (provider?.kind === "connect") return <ConnectPage id={provider.id} replace={replace} />;
  if (view === "add-provider") return <AddProviderPage push={push} />;
  if (view === "fallbacks") return <FallbacksPage draft={draft} edit={edit} />;
  if (view === "orchestrator") return <OrchestratorPanel draft={draft} onChange={edit} customProviders={customProviders(s.providerStatus ?? [])} onManageProviders={() => replace([])} />;
  if (view === "web-search") return <WebSearchPage />;
  return <ModelsRoot draft={draft} edit={edit} push={push} />;
}

function ModelsRoot({ draft, edit, push }: Pick<SettingsPageProps, "draft" | "edit" | "push">) {
  const s = useAppStore(useShallow((state) => ({
    providerStatusError: state.providerStatusError,
    chatGptStatus: state.chatGptStatus,
    modelLibrary: state.modelLibrary,
    modelLibraryError: state.modelLibraryError,
    modelsError: state.modelsError,
  })));
  const { providerStatus, connected } = useConnectedProviders();
  const migration = draft.modelLibraryMigration;
  const counts = useMemo(() => {
    const result: Record<string, number> = {};
    for (const entry of s.modelLibrary ?? []) result[entry.providerId] = (result[entry.providerId] ?? 0) + 1;
    return result;
  }, [s.modelLibrary]);
  const chatGpt = s.chatGptStatus?.accounts.find((account) => account.id === s.chatGptStatus?.activeId);
  const chatGptConnected = connected.some((provider) => provider.id === CHATGPT_PROVIDER_ID);
  const fallbacks = normalizeHarnessFallbacks(draft.harnessFallbacks).length;
  const orchestrator = draft.orchestratorEnabled === true;
  const search = SEARCH_PROVIDERS.find((provider) => providerStatus?.some((row) => row.id === provider.id && row.configured));
  const modelsLine = (count: number | undefined) => s.modelLibrary === null ? "" : count ? `${count} ${count === 1 ? "model" : "models"}` : "No models yet";

  return <>
    {migration && !migration.acknowledged ? <div className="settings-callout" role="status">
      <Info size={15} aria-hidden="true" />
      <div>
        <strong>Your model library replaces hide switches</strong>
        <span>{migration.models.length || migration.providers.length
          ? "Hidden models and providers stay out of automatic imports. Models you added yourself and existing threads are unchanged. Use Add model on a provider to bring a hidden model back."
          : "The library replaces the old model and provider hide switches. Previous hide choices are not available in your saved settings. Review your providers’ models and remove any you do not want in the picker. Existing threads keep their models."}</span>
        <button type="button" className="text-btn" onClick={() => edit({ modelLibraryMigration: { ...migration, acknowledged: true } })}>Got it</button>
      </div>
    </div> : null}

    <Group title="Providers" dataSection="providers" footer={<span className="foot-with-icon"><KeyRound size={12} aria-hidden="true" />Keys stay in your Mac’s keychain and go only to their provider, which bills your account.</span>}>
      {!providerStatus ? <Row icon={<LoaderCircle size={16} className="spin" />} label="Reading your providers…" /> : <>
        <NavRow setting="chatgpt" icon={<ProviderMark id={CHATGPT_PROVIDER_ID} size={26} />} label="ChatGPT"
          help={chatGptConnected ? [chatGpt?.label, modelsLine(counts[CHATGPT_PROVIDER_ID])].filter(Boolean).join(" · ") : "Use the models in your ChatGPT plan"}
          value={chatGptConnected ? undefined : <span className="row-pill">Sign in</span>}
          onClick={() => push(`provider:${CHATGPT_PROVIDER_ID}`)} />
        {connected.filter((provider) => provider.id !== CHATGPT_PROVIDER_ID).map((provider) => {
          const count = counts[provider.id];
          return <NavRow key={provider.id} setting={`provider:${provider.id}`} icon={<ProviderMark id={provider.id} size={26} name={provider.custom ? provider.name : undefined} />} label={provider.name}
            help={modelsLine(count)}
            value={s.modelLibrary !== null && !count ? <span className="row-attention"><TriangleAlert size={12} aria-hidden="true" />Add a model</span> : undefined}
            onClick={() => push(`provider:${provider.id}`)} />;
        })}
        <NavRow setting="add-provider" tone="accent" icon={<span className="row-add"><Plus size={14} aria-hidden="true" /></span>} label={connected.length ? "Add a provider" : "Connect your first provider"} onClick={() => push("add-provider")} />
      </>}
    </Group>
    {s.providerStatusError || s.modelLibraryError || s.modelsError ? <p className="settings-error" role="alert">{s.providerStatusError ?? s.modelLibraryError ?? s.modelsError}</p> : null}

    <DefaultsGroup draft={draft} edit={edit} />

    <Group label="More model settings">
      <NavRow setting="fallbacks" icon={<RotateCcw size={16} />} label="Fallback models" help="Carry on when a model is down" value={fallbacks ? `${fallbacks} ${fallbacks === 1 ? "model" : "models"}` : "Off"} onClick={() => push("fallbacks")} />
      <NavRow setting="orchestrator" icon={<Route size={16} />} label="Orchestrator" help="One model plans, another builds" value={orchestrator ? orchestratorReady(draft.orchestratorModels ?? {}) ? "On" : <span className="row-attention"><TriangleAlert size={12} aria-hidden="true" />Needs roles</span> : "Off"} onClick={() => push("orchestrator")} />
      <NavRow setting="web-search" icon={<Globe size={16} />} label="Web search" help="Let the agent search the web" value={search ? search.name : "Off"} onClick={() => push("web-search")} />
    </Group>
  </>;
}

/** What a new thread starts with. A saved model that left the library stays visible, labelled. */
function DefaultsGroup({ draft, edit }: { draft: Settings; edit: (patch: Partial<Settings>) => void }) {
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
    void s.refreshModelLibrary(true).finally(() => setRefreshing(false));
  };
  const busy = s.modelsLoading || refreshing;
  return <Group title="New threads" dataSection="defaults" footer="The composer can change both for any thread."
    action={<button type="button" className="icon-btn small" aria-label="Refresh model details" data-tooltip={busy ? "Refreshing…" : "Refresh model details"} data-tooltip-align="end" disabled={busy} onClick={refresh}><RefreshCw size={13} className={busy ? "spin" : ""} aria-hidden="true" /></button>}>
    <Row setting="default-model" label={<label htmlFor="default-model">Model</label>}
      help={draft.defaultModel && !selected && !s.modelsLoading && !s.modelsError ? "This saved model isn’t in your library. Choose a current one."
        : draft.defaultModel ? <button className="text-btn" type="button" onClick={() => edit({ defaultModel: "", defaultProviderId: undefined })}>Use the agent’s default</button>
        : "The agent’s own default until you choose one."}>
      <SelectMenu id="default-model" ariaLabel="Default model"
        icon={draft.defaultModel && selected ? <ModelIcon modelId={selected.modelId} providerId={selected.providerId} size={15} badge={distinctProviders > 1} hostName={providerName(selected.providerId, customs)} fallback={<AgentMark id={agentId} size={15} />} /> : undefined}
        value={defaultModelValue}
        placeholder={s.modelsLoading ? "Loading models…" : models.length ? "Agent default" : "Add a model first"}
        options={modelOptions}
        disabled={s.modelsLoading || (!models.length && !draft.defaultModel)}
        onChange={(value) => {
          const model = models.find((row) => modelKey(row) === value);
          if (model) edit({ defaultModel: model.modelId, defaultProviderId: model.providerId });
        }} />
    </Row>
    <Row setting="default-effort" label={<label htmlFor="default-effort">Reasoning effort</label>}
      help={supportedEfforts && draft.defaultEffort && !supportedEfforts.has(draft.defaultEffort)
        ? `${humanizeModelLabel(selected!.modelId, selected!.displayLabel)} doesn’t accept ${EFFORT_LABELS[draft.defaultEffort]}; threads start on its closest level.`
        : "More effort suits hard problems; less suits quick edits."}>
      <SelectMenu id="default-effort" ariaLabel="Default reasoning effort" value={draft.defaultEffort} placeholder="Agent default" options={effortOptions} onChange={(value) => edit({ defaultEffort: value as ReasoningEffort })} />
    </Row>
  </Group>;
}

// ─── One provider ────────────────────────────────────────────────────────────

function ProviderPage({ id, draft, edit, replace, notify }: { id: string; draft: Settings; edit: (patch: Partial<Settings>) => void; replace: (stack: string[]) => void; notify: (text: string) => void }) {
  const s = useAppStore(useShallow((state) => ({
    models: state.models,
    modelLibrary: state.modelLibrary,
    chatGptAccountId: state.chatGptStatus?.activeId,
    changeProvider: state.changeProvider,
    fetchProviderModels: state.fetchProviderModels,
    putModelEntry: state.putModelEntry,
    removeModelEntry: state.removeModelEntry,
    testModel: state.testModel,
    confirm: state.confirm,
  })));
  const { providerStatus, customs, connected } = useConnectedProviders();
  const provider = [...PROVIDERS, CHATGPT_PROVIDER, ...customs].find((entry) => entry.id === id);
  const status = providerStatus?.find((row) => row.id === id);
  const configured = Boolean(status?.configured);
  const chatGpt = id === CHATGPT_PROVIDER_ID;
  const [editRequest, setEditRequest] = useState<ModelEditRequest | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const fallbackRank = useMemo(() => {
    const map = new Map<string, number>();
    normalizeHarnessFallbacks(draft.harnessFallbacks).forEach((modelId, index) => map.set(modelId, index + 1));
    return map;
  }, [draft.harnessFallbacks]);

  const rows = useMemo(() => (s.modelLibrary ?? []).filter((entry) => entry.providerId === id).map((entry) => {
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
  }), [s.modelLibrary, s.models, id]);

  if (!provider) return <>
    <PageHero title="Provider" description="This provider is no longer connected." />
    <Group label="Provider"><NavRow label="Choose another provider" onClick={() => replace([])} /></Group>
  </>;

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
  const forget = (key: string) => setTests((all) => {
    if (!(key in all)) return all;
    const next = { ...all };
    delete next[key];
    return next;
  });
  const removeModel = (model: Model) => {
    const name = humanizeModelLabel(model.modelId, model.displayLabel);
    void s.confirm({ title: `Remove ${name} from your library?`, body: "It leaves the model picker and new threads cannot start on it. Threads already using it keep their model until you change it.", confirmLabel: "Remove", danger: true }).then(async (ok) => {
      if (!ok) return;
      try {
        await s.removeModelEntry(model.modelId);
        forget(modelKey(model));
      } catch (error) {
        setTests((all) => ({ ...all, [modelKey(model)]: { state: "failed", error: describeError("Could not remove the model", error) } }));
      }
    });
  };
  const removeProvider = async () => {
    if (!await s.confirm({ title: `Remove ${provider.name}?`, body: "Its models leave the picker. Saved model settings and existing threads are kept; reconnect the provider to use them again.", confirmLabel: "Remove", danger: true })) return;
    await s.changeProvider(id, { clear: true });
    replace([]);
  };
  const quickAdd = async (row: Model) => {
    const prefix = `${id}/`;
    const bare = row.modelId.startsWith(prefix) ? row.modelId.slice(prefix.length) : row.modelId;
    await s.putModelEntry({
      providerId: id,
      model: bare,
      ...(row.displayLabel && row.displayLabel !== bare ? { displayName: row.displayLabel } : {}),
      contextWindow: row.contextLimit ?? null,
      maxOutputTokens: row.outputLimit ?? null,
      ...(row.reasoningEfforts?.length ? { efforts: row.reasoningEfforts, ...(row.defaultReasoningEffort ? { defaultEffort: row.defaultReasoningEffort } : {}) } : {}),
      images: row.images ?? null,
      documents: row.documents ?? null,
      video: row.video ?? null,
      cost: row.cost ? { input: row.cost.input, output: row.cost.output, currency: row.cost.currency ?? null } : null,
      effortSource: row.reasoningEfforts?.length ? "fetched" : "user",
    });
  };

  const wire = provider.custom ? provider.wire : providerFixedWire(provider.id);
  const endpoint = (status?.baseUrl ?? provider.defaultUrl ?? "").replace(/^https?:\/\//, "").replace(/\/$/, "");
  const credential = chatGpt ? null : provider.local ? "No key needed" : status?.keyHint ? `Key ${status.keyHint}` : provider.custom ? "No key" : configured ? "Key saved" : null;
  const summary = chatGpt
    ? configured ? "Signed in. Your plan’s models run through the Responses API." : "Sign in to use the models included in your ChatGPT plan."
    : [configured ? "Connected" : "Not connected", providerWireLabel(wire), endpoint, credential].filter(Boolean).join(" · ");
  const anyTesting = rows.some(({ model }) => tests[modelKey(model)]?.state === "running");
  const canAdd = configured || !chatGpt;

  return <>
    <PageHero title={chatGpt ? "ChatGPT" : provider.name} description={summary} mark={<span className="hero-mark"><ProviderMark id={provider.id} size={40} name={provider.custom ? provider.name : undefined} /></span>} />
    {chatGpt ? <ChatGptPlanCard key={s.chatGptAccountId ?? "none"} /> : null}

    {canAdd ? <Group title="Models" label={`${provider.name} models`}
      action={<>
        {rows.length > 1 ? <button type="button" className="icon-btn small" aria-label="Test all" data-tooltip={anyTesting ? "Testing…" : "Test every model"} disabled={anyTesting} onClick={() => void (async () => { for (const { model } of rows) await runTest(model); })()}>
          {anyTesting ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Activity size={13} aria-hidden="true" />}
        </button> : null}
        <button type="button" className={`text-btn${catalogOpen ? " is-on" : ""}`} aria-expanded={catalogOpen} onClick={() => setCatalogOpen((open) => !open)}><LibraryBig size={12} aria-hidden="true" />{catalogOpen ? "Hide catalog" : "Browse catalog"}</button>
        <button type="button" className="text-btn" onClick={() => setEditRequest({ entry: null, providerId: id })}><Plus size={12} aria-hidden="true" />Add model</button>
      </>}>
      {s.modelLibrary === null ? <Row icon={<LoaderCircle size={16} className="spin" />} label="Loading your models…" />
        : !rows.length ? <div className="settings-empty-row">
          <strong>No models yet</strong>
          <span>Browse the catalog or add a model by its ID to use {provider.name} in threads.</span>
        </div>
        : rows.map(({ entry, model }) => <ModelRow key={modelKey(model)} entry={entry} model={model} customs={customs}
          isDefault={Boolean(draft.defaultModel && draft.defaultModel === model.modelId)} fallback={fallbackRank.get(model.modelId)} test={tests[modelKey(model)]}
          onSetDefault={() => edit({ defaultModel: model.modelId, defaultProviderId: model.providerId })}
          onEdit={() => setEditRequest({ entry })} onTest={() => void runTest(model)} onRemove={() => removeModel(model)} />)}
    </Group> : null}

    <Collapse open={catalogOpen && canAdd}>
      {() => <CatalogGroup provider={provider} added={new Set(rows.map((row) => row.model.modelId))} onFetch={(refresh) => s.fetchProviderModels(id, refresh)} onAdd={quickAdd} />}
    </Collapse>

    {!chatGpt ? <Group title="Connection" className="settings-form-card">
      <ConnectionForm key={`${id}-${configured ? "on" : "off"}-${status?.baseUrl ?? ""}-${status?.name ?? ""}-${status?.wire ?? ""}-${status?.keyHint ?? ""}`} provider={provider} status={status}
        onSave={async (change) => { await s.changeProvider(id, change); setTests({}); notify(`${provider.name} saved.`); }} />
    </Group> : null}

    {configured && !chatGpt ? <Group label="Remove provider">
      <NavRow tone="danger" label={`Remove ${provider.name}`} onClick={() => void removeProvider()} />
    </Group> : null}

    <ModelEditDialog request={editRequest} providers={connected} onClose={() => {
      if (editRequest?.entry) forget(modelKey({ providerId: editRequest.entry.providerId, modelId: `${editRequest.entry.providerId}/${editRequest.entry.model}` }));
      setEditRequest(null);
    }} />
  </>;
}

function ModelRow({ entry, model, customs, isDefault, fallback, test, onSetDefault, onEdit, onTest, onRemove }: {
  entry: UserModelEntry;
  model: Model;
  customs: ProviderEntry[];
  isDefault: boolean;
  fallback?: number;
  test?: TestState;
  onSetDefault: () => void;
  onEdit: () => void;
  onTest: () => void;
  onRemove: () => void;
}) {
  const name = humanizeModelLabel(model.modelId, model.displayLabel);
  const price = modelPriceParts(model.cost);
  const tiers = effortSummary(model);
  const specs = [contextLabel(model.contextLimit), outputLabel(model.outputLimit), tiers ? `${tiers} effort` : null, price ? `${price[0]} / ${price[1]} per 1M` : null].filter(Boolean).join(" · ");
  const testTitle = test?.state === "ok" ? [test.result.reply ? `Replied “${test.result.reply}”` : "Replied", test.result.firstTokenMs != null ? `First token ${seconds(test.result.firstTokenMs)}` : null].filter(Boolean).join(" · ") : undefined;
  return <div className="setting-row model-row">
    <span className="row-icon" aria-hidden="true"><ModelIcon modelId={model.modelId} providerId={model.providerId} size={22} hostName={providerName(model.providerId, customs)} fallback={<AgentMark id="harness" size={22} />} /></span>
    <div className="setting-copy">
      <span className="setting-label model-name-line">
        <span title={model.modelId}>{name}</span>
        {name !== entry.model ? <code className="library-raw-id">{entry.model}</code> : null}
        {isDefault ? <span className="picker-tag accent">Default</span> : null}
        {fallback ? <span className="picker-tag">Fallback {fallback}</span> : null}
        {model.images === true ? <span className="picker-tag" title="Supports images" aria-label="Supports images"><ImageIcon size={10} aria-hidden="true" /></span> : null}
        {model.documents === true ? <span className="picker-tag" title="Supports documents" aria-label="Supports documents"><FileText size={10} aria-hidden="true" /></span> : null}
        {model.video === true ? <span className="picker-tag" title="Supports video" aria-label="Supports video"><Video size={10} aria-hidden="true" /></span> : null}
      </span>
      {specs ? <span className="field-help">{specs}</span> : null}
      {test?.state === "failed" ? <span className="field-help danger" role="alert">{test.error}</span> : null}
    </div>
    <div className="setting-control model-actions">
      {test?.state === "ok" ? <span className="test-chip ok" title={testTitle}><Check size={10} strokeWidth={3} aria-hidden="true" />{seconds(test.result.latencyMs)}</span> : null}
      {test?.state === "failed" ? <span className="test-chip failed"><TriangleAlert size={10} aria-hidden="true" />No reply</span> : null}
      <span className="model-hover-actions">
        {!isDefault ? <button type="button" className="icon-btn small" aria-label={`Set ${name} as default`} data-tooltip="Make default" onClick={onSetDefault}><Star size={13} aria-hidden="true" /></button> : null}
        <button type="button" className="icon-btn small" aria-label={`Test ${name}`} data-tooltip={test?.state === "running" ? "Testing…" : test ? "Test again" : "Test the reply"} disabled={test?.state === "running"} onClick={onTest}>
          {test?.state === "running" ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Activity size={13} aria-hidden="true" />}
        </button>
        <button type="button" className="icon-btn small" aria-label={`Edit ${name}`} data-tooltip="Edit" onClick={onEdit}><Pencil size={13} aria-hidden="true" /></button>
        <button type="button" className="icon-btn small danger-hover" aria-label={`Remove ${name}`} data-tooltip="Remove" data-tooltip-align="end" onClick={onRemove}><Trash2 size={13} aria-hidden="true" /></button>
      </span>
    </div>
  </div>;
}

/** The provider's own model listing, with a one-click Add for each. */
function CatalogGroup({ provider, added, onFetch, onAdd }: { provider: ProviderEntry; added: ReadonlySet<string>; onFetch: (refresh: boolean) => Promise<Model[]>; onAdd: (model: Model) => Promise<void> }) {
  const [rows, setRows] = useState<Model[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const load = async (refresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      setRows(await onFetch(refresh));
    } catch (cause) {
      setError(describeError("Could not list models", cause));
    } finally {
      setLoading(false);
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetch once when the catalog opens
  useEffect(() => { void load(false); }, []);
  const needle = filter.trim().toLowerCase();
  const matches = (rows ?? []).filter((row) => !needle || row.modelId.toLowerCase().includes(needle) || (row.displayLabel ?? "").toLowerCase().includes(needle));
  return <Group title={`${provider.name} catalog`} label={`Quick add ${provider.name} models`}
    action={<button type="button" className="icon-btn small" aria-label="Refresh catalog" data-tooltip="Refresh" data-tooltip-align="end" disabled={loading} onClick={() => void load(true)}><RefreshCw size={13} className={loading ? "spin" : undefined} aria-hidden="true" /></button>}>
    <div className="card-search">
      <Search size={13} aria-hidden="true" />
      <input value={filter} placeholder={`Search ${provider.name} models`} aria-label={`Search ${provider.name} catalog`} spellCheck={false} onChange={(event) => setFilter(event.target.value)} />
      {filter ? <button type="button" className="search-clear" aria-label="Clear catalog filter" onClick={() => setFilter("")}><X size={11} aria-hidden="true" /></button> : null}
    </div>
    {loading ? <Row icon={<LoaderCircle size={16} className="spin" />} label={`Fetching ${provider.name} models…`} />
      : error ? <p className="settings-error card-message" role="alert">{error}</p>
      : !matches.length ? <p className="card-message">{rows?.length ? `No models match “${filter}”.` : "This provider didn’t return a catalog. Use Add model to enter an ID."}</p>
      : <div className="catalog-rows">{matches.slice(0, 40).map((row) => {
        const isAdded = added.has(row.modelId);
        const busy = adding === row.modelId;
        const price = modelPriceParts(row.cost);
        return <Row key={row.modelId} icon={<ModelIcon modelId={row.modelId} providerId={row.providerId} size={20} fallback={<ProviderMark id={provider.id} size={20} name={provider.name} />} />}
          label={humanizeModelLabel(row.modelId, row.displayLabel)} help={[contextLabel(row.contextLimit), price ? `${price[0]} / ${price[1]}` : null].filter(Boolean).join(" · ")}>
          <button type="button" className={`ghost-btn small${isAdded ? " is-added" : ""}`} disabled={isAdded || busy} onClick={() => { setAdding(row.modelId); void onAdd(row).finally(() => setAdding(null)); }}>
            {isAdded ? <><Check size={11} aria-hidden="true" />Added</> : busy ? <LoaderCircle size={11} className="spin" aria-hidden="true" /> : <><Plus size={11} aria-hidden="true" />Add</>}
          </button>
        </Row>;
      })}</div>}
  </Group>;
}

// ─── Adding a provider ───────────────────────────────────────────────────────

const GALLERY_GROUPS: Array<{ label: Exclude<GalleryCategory, "all">; ids: string[] }> = [
  { label: "Model labs", ids: ["anthropic", "openai", "google", "meta", "xai", "deepseek", "mistral"] },
  { label: "Gateways & hosting", ids: ["openrouter", "cline", "kilo", "groq", "nvidia"] },
  { label: "On this Mac", ids: ["ollama", "lmstudio"] },
];

function AddProviderPage({ push }: { push: (page: string) => void }) {
  const { connected } = useConnectedProviders();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<GalleryCategory>("all");
  const needle = query.trim().toLowerCase();
  const matches = (provider: ProviderEntry) => `${provider.name} ${provider.detail} ${provider.id}`.toLowerCase().includes(needle);
  const available = PROVIDERS.filter((provider) => !connected.some((row) => row.id === provider.id));
  const groups = GALLERY_GROUPS
    .filter((group) => category === "all" || category === group.label)
    .map((group) => ({ ...group, providers: available.filter((provider) => group.ids.includes(provider.id) && matches(provider)) }))
    .filter((group) => group.providers.length);
  const customMatch = category === "all" && (!needle || "custom endpoint create your own gateway openai anthropic".includes(needle));
  return <>
    <div className="settings-toolbar">
      <label className="search-field">
        <Search size={13} aria-hidden="true" />
        <input aria-label="Search providers" placeholder="Search providers" value={query} onChange={(event) => setQuery(event.target.value)} />
        {query ? <button type="button" className="search-clear" aria-label="Clear provider search" onClick={() => setQuery("")}><X size={12} aria-hidden="true" /></button> : null}
      </label>
      <Segmented ariaLabel="Provider categories" value={category} onChange={setCategory} options={[
        { value: "all", label: "All" },
        { value: "Model labs", label: "Labs" },
        { value: "Gateways & hosting", label: "Gateways" },
        { value: "On this Mac", label: "Local" },
      ]} />
    </div>
    {customMatch ? <Group label="Custom endpoint">
      <NavRow setting="connect:custom" icon={<span className="row-add"><Plus size={14} aria-hidden="true" /></span>} label="Custom endpoint" help="Any OpenAI-compatible or Anthropic Messages API" value={<span className="row-pill">Your URL</span>} onClick={() => push("connect:custom")} />
    </Group> : null}
    {groups.map((group) => <Group key={group.label} title={group.label}>
      {group.providers.map((provider) => <NavRow key={provider.id} setting={`connect:${provider.id}`} icon={<ProviderMark id={provider.id} size={26} />} label={provider.name} help={provider.detail}
        value={<span className="row-pill">{provider.local ? "Local" : providerFixedWire(provider.id) === "anthropic" ? "Anthropic" : "OpenAI"}</span>}
        onClick={() => push(`connect:${provider.id}`)} />)}
    </Group>)}
    {!needle && !available.length ? <p className="settings-empty-line">Every built-in provider is connected. You can still add custom endpoints.</p> : null}
    {needle && !groups.length && !customMatch ? <p className="settings-empty-line">No providers match “{query}”.</p> : null}
  </>;
}

function ConnectPage({ id, replace }: { id: string; replace: (stack: string[]) => void }) {
  const changeProvider = useAppStore((state) => state.changeProvider);
  const candidate: ProviderEntry | undefined = id === "custom" ? { id: "custom", name: "Custom endpoint", detail: "", custom: true } : PROVIDERS.find((provider) => provider.id === id);
  if (!candidate) return <PageHero title="Provider" description="This provider isn’t available." />;
  return <>
    <PageHero title={candidate.custom ? "New custom endpoint" : `Connect ${candidate.name}`}
      description={candidate.custom ? "Any OpenAI-compatible or Anthropic Messages API, at an address you choose." : candidate.detail}
      mark={<span className="hero-mark">{candidate.custom ? <span className="row-add is-lg"><Plus size={20} aria-hidden="true" /></span> : <ProviderMark id={candidate.id} size={40} />}</span>} />
    <Group title="Connection" className="settings-form-card" footer={candidate.local ? "Glitter talks to the server on this Mac; nothing leaves it." : "The key is saved in your Mac’s keychain and sent only to this provider."}>
      <ConnectionForm provider={candidate} onSave={async (change) => {
        const saved = await changeProvider(candidate.custom ? "custom" : candidate.id, change);
        replace([`provider:${saved}`]);
      }} />
    </Group>
  </>;
}

// ─── Fallbacks and web search ────────────────────────────────────────────────

function FallbacksPage({ draft, edit }: { draft: Settings; edit: (patch: Partial<Settings>) => void }) {
  const s = useAppStore(useShallow((state) => ({ modelLibrary: state.modelLibrary, harnessFallbacksError: state.harnessFallbacksError, applyHarnessFallbacks: state.applyHarnessFallbacks })));
  const { customs, connected } = useConnectedProviders();
  const ids = useMemo(() => new Set(connected.map((provider) => provider.id)), [connected]);
  return <FallbackModelsCard entries={s.modelLibrary ?? []} configuredProviderIds={ids} customProviders={customs} value={draft.harnessFallbacks ?? []} onChange={(harnessFallbacks) => edit({ harnessFallbacks })} syncError={s.harnessFallbacksError} onRetry={() => void s.applyHarnessFallbacks(true)} />;
}

function WebSearchPage() {
  const s = useAppStore(useShallow((state) => ({ providerStatus: state.providerStatus, changeProvider: state.changeProvider })));
  const active = SEARCH_PROVIDERS.find((provider) => s.providerStatus?.some((row) => row.id === provider.id && row.configured));
  return <Group title="Search providers" label="Web search keys" footer={active ? `The agent searches with ${active.name}, the first saved key. Each search goes to that provider with your key.` : "Optional. Without a key the agent can still fetch pages you or it name."}>
    {SEARCH_PROVIDERS.map((provider) => <SearchKeyRow key={provider.id} provider={provider} status={s.providerStatus?.find((row) => row.id === provider.id)} isActive={active?.id === provider.id} onSave={async (change) => { await s.changeProvider(provider.id, change); }} />)}
  </Group>;
}

function SearchKeyRow({ provider, status, isActive, onSave }: { provider: ProviderEntry; status?: ProviderStatus; isActive: boolean; onSave: (change: SaveChange) => Promise<void> }) {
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
  return <div className="row-stack">
    <Row setting={`search-${provider.id}`} icon={<Globe size={16} />} label={<span className="setting-label">{provider.name}{configured ? <em className={`row-badge${isActive ? " is-active" : ""}`}>{isActive ? "Active" : "Saved"}</em> : null}</span>} help={configured && status?.keyHint ? `Key ${status.keyHint}` : provider.detail}>
      {configured ? <button type="button" className="ghost-btn small danger-text" disabled={busy} onClick={() => void run({ clear: true })}>Remove</button> : null}
      <button type="button" className="ghost-btn small" aria-expanded={open} onClick={() => { setOpen((value) => !value); setError(null); }}>{open ? "Cancel" : configured ? "Replace key" : "Add key"}</button>
    </Row>
    <Collapse open={open}>
      {() => <form className="provider-form row-drawer" onSubmit={(event) => { event.preventDefault(); if (key.trim() && !busy) void run({ key: key.trim() }); }}>
        <label className="field">
          <span>{configured ? "New API key" : "API key"}</span>
          <div className="provider-key-field">
            <input id={`${id}-key`} type={showKey ? "text" : "password"} value={key} placeholder={provider.placeholder ?? "API key"} spellCheck={false} autoComplete="off" onChange={(event) => setKey(event.target.value)} />
            <button type="button" className="icon-btn small" aria-label={showKey ? `Hide ${provider.name} API key` : `Show ${provider.name} API key`} onClick={() => setShowKey((value) => !value)}>
              {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </button>
          </div>
        </label>
        {error ? <p className="settings-error" role="alert">{error}</p> : null}
        <div className="provider-form-actions">
          {provider.keyUrl ? <button type="button" className="text-btn provider-key-link" onClick={() => void openUrl(provider.keyUrl!).catch((cause) => setError(describeError("Could not open the browser", cause)))}>Get a key at {new URL(provider.keyUrl).hostname}<ExternalLink size={11} aria-hidden="true" /></button> : <span />}
          <button type="submit" className="primary small" disabled={!key.trim() || busy}>{busy ? <><LoaderCircle size={12} className="spin" aria-hidden="true" />Saving…</> : "Save"}</button>
        </div>
      </form>}
    </Collapse>
  </div>;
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

      <div className="settings-form-grid">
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

      {error ? <p className="settings-error" role="alert">{error}</p> : null}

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

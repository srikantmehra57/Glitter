import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, Coins, FileText, Image as ImageIcon, LoaderCircle, RefreshCw, Sparkles, Video, X, Zap } from "lucide-react";
import { TIER_COPY, VOCABULARY } from "../lib/effort";
import { modelPriceParts } from "../lib/cost";
import { useModalDialog } from "../lib/dialogFocus";
import { describeError } from "../lib/errors";
import { humanizeModelLabel } from "../lib/format";
import { useRetained } from "../lib/presence";
import { providerName, type ProviderEntry } from "../lib/providers";
import { useAppStore } from "../lib/store";
import { EFFORT_LABELS, type Model, type ModelTestResult, type ReasoningEffort, type UserModelEntry } from "../lib/types";
import { AgentMark, ModelIcon, ProviderMark } from "./AgentPicker";
import { SelectMenu } from "./SelectMenu";

/** What one dialog run edits: an existing entry, or null to add one. */
export type ModelEditRequest = { entry: UserModelEntry | null; providerId?: string };

type Modality = "unknown" | "yes" | "no";
type CatalogFilter = "all" | "vision" | "reasoning" | "free";
type ProbeState = { status: "running" } | { status: "ok"; result: ModelTestResult } | { status: "failed"; error: string };

const toModality = (value: boolean | null | undefined): Modality => value === true ? "yes" : value === false ? "no" : "unknown";
const fromModality = (value: Modality): boolean | null => value === "yes" ? true : value === "no" ? false : null;
const MODALITY_OPTIONS: Array<{ value: Modality; label: string }> = [
  { value: "unknown", label: "Unknown" },
  { value: "yes", label: "Supported" },
  { value: "no", label: "Not supported" },
];

const TIER_CHOICES = VOCABULARY;
const NO_MODELS: Model[] = [];
const MAX_WINDOW = 100_000_000;
const CONTEXT_PRESETS = [
  { label: "32K", value: "32768" },
  { label: "128K", value: "128000" },
  { label: "200K", value: "200000" },
  { label: "400K", value: "400000" },
  { label: "1M", value: "1000000" },
];
const OUTPUT_PRESETS = [
  { label: "8K", value: "8192" },
  { label: "16K", value: "16384" },
  { label: "32K", value: "32768" },
  { label: "64K", value: "65536" },
];

const formatTokenShorthand = (raw: string) => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`.replace(".0M", "M");
  if (n >= 1_000) return `${Math.round(n / 100) / 10}K`.replace(".0K", "K");
  return String(n);
};

const sanitizePrice = (raw: string) => raw.replace(/[^\d.]/g, "").replace(/^(\d*\.\d*).*$/, "$1");

/**
 * Add or edit one model library entry — a split-pane Model Adder Studio when
 * adding (live provider catalog browser on the left, model configuration,
 * presets, pricing, live picker preview and reply test on the right), and a
 * focused configuration studio when editing.
 */
export function ModelEditDialog({ request, providers, onClose }: {
  request: ModelEditRequest | null;
  /** The configured providers a new model can come from. */
  providers: ProviderEntry[];
  onClose: () => void;
}) {
  const shown = useRetained(request);
  const open = Boolean(request);
  const editing = shown?.entry ?? null;
  const node = useRef<HTMLDialogElement>(null);
  useModalDialog(open, node);
  const putModelEntry = useAppStore((state) => state.putModelEntry);
  const fetchProviderModels = useAppStore((state) => state.fetchProviderModels);
  const testModel = useAppStore((state) => state.testModel);
  const modelLibrary = useAppStore((state) => state.modelLibrary);

  const [providerId, setProviderId] = useState("");
  const [model, setModel] = useState("");
  const [smart, setSmart] = useState(true);
  const [displayName, setDisplayName] = useState("");
  const [contextWindow, setContextWindow] = useState("");
  const [maxOutputTokens, setMaxOutputTokens] = useState("");
  const [efforts, setEfforts] = useState<ReasoningEffort[]>([]);
  const [defaultEffort, setDefaultEffort] = useState<ReasoningEffort | undefined>(undefined);
  const [images, setImages] = useState<Modality>("unknown");
  const [documents, setDocuments] = useState<Modality>("unknown");
  const [video, setVideo] = useState<Modality>("unknown");
  const [effortSource, setEffortSource] = useState<"fetched" | "user">("user");
  const [inputPrice, setInputPrice] = useState("");
  const [outputPrice, setOutputPrice] = useState("");
  const [currency, setCurrency] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Record<string, Model[]>>({});
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>("all");
  const [batchMode, setBatchMode] = useState(false);
  const [batchKeys, setBatchKeys] = useState<string[]>([]);
  const [probe, setProbe] = useState<ProbeState | null>(null);
  const [addedNotice, setAddedNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [listingVersion, setListingVersion] = useState(0);
  const smartPopulated = useRef(false);

  const seed = (keepProvider?: string) => {
    const entry = editing;
    smartPopulated.current = false;
    setProviderId(keepProvider ?? entry?.providerId ?? request?.providerId ?? providers[0]?.id ?? "");
    setModel(entry?.model ?? "");
    setSmart(true);
    setDisplayName(entry?.displayName ?? "");
    setContextWindow(entry?.contextWindow ? String(entry.contextWindow) : "");
    setMaxOutputTokens(entry?.maxOutputTokens ? String(entry.maxOutputTokens) : "");
    setEfforts(entry?.efforts ?? []);
    setDefaultEffort(entry?.defaultEffort);
    setImages(toModality(entry?.images));
    setDocuments(toModality(entry?.documents));
    setVideo(toModality(entry?.video));
    setEffortSource(entry?.effortSource ?? "user");
    setInputPrice(entry?.cost?.input ?? "");
    setOutputPrice(entry?.cost?.output ?? "");
    setCurrency(entry?.cost?.currency ?? null);
    if (!keepProvider) {
      setSuggestions({});
      setSuggestionsLoading(false);
      setSuggestionsError(null);
      setCatalogFilter("all");
      setBatchMode(false);
      setBatchKeys([]);
      setAddedNotice(null);
    }
    setProbe(null);
    setBusy(false);
    setError(null);
    setAdvanced(Boolean(entry));
  };

  useEffect(() => {
    if (!open) return;
    seed();
  }, [request]); // eslint-disable-line react-hooks/exhaustive-deps -- seed once per request

  useEffect(() => {
    if (!open || !providerId) return;
    if (suggestions[providerId]) return;
    let live = true;
    setSuggestionsLoading(true);
    setSuggestionsError(null);
    fetchProviderModels(providerId, listingVersion > 0).then(
      (models) => { if (live) setSuggestions((all) => ({ ...all, [providerId]: models })); },
      (cause) => { if (live) setSuggestionsError(describeError("Could not list this provider's models", cause)); },
    ).finally(() => { if (live) setSuggestionsLoading(false); });
    return () => { live = false; };
  }, [open, providerId, fetchProviderModels, listingVersion]); // eslint-disable-line react-hooks/exhaustive-deps -- the cache check keeps one fetch per provider

  const listed = providerId ? suggestions[providerId] ?? NO_MODELS : NO_MODELS;
  const bareId = (row: Model) => {
    const prefix = `${providerId}/`;
    return row.modelId.startsWith(prefix) ? row.modelId.slice(prefix.length) : row.modelId;
  };
  const librarySet = useMemo(
    () => new Set((modelLibrary ?? []).map((item) => `${item.providerId}/${item.model}`)),
    [modelLibrary],
  );
  const needle = model.trim().toLowerCase();
  const matches = useMemo(() => {
    return listed.filter((row) => {
      if (catalogFilter === "vision" && row.images !== true) return false;
      if (catalogFilter === "reasoning" && !row.reasoningEfforts?.length) return false;
      if (catalogFilter === "free" && !(row.free || row.description === "Free" || (row.cost?.input === "0" && row.cost?.output === "0"))) return false;
      if (!needle) return true;
      return row.modelId.toLowerCase().includes(needle) || (row.displayLabel ?? "").toLowerCase().includes(needle);
    });
  }, [listed, needle, catalogFilter]);

  const clearMetadata = () => {
    smartPopulated.current = false;
    setDisplayName("");
    setContextWindow("");
    setMaxOutputTokens("");
    setEfforts([]);
    setDefaultEffort(undefined);
    setInputPrice("");
    setOutputPrice("");
    setCurrency(null);
    setEffortSource("user");
    setImages("unknown");
    setDocuments("unknown");
    setVideo("unknown");
    setProbe(null);
  };

  const fillFrom = (row: Model) => {
    smartPopulated.current = true;
    setDisplayName(row.displayLabel && row.displayLabel !== bareId(row) ? row.displayLabel : "");
    setContextWindow(row.contextLimit ? String(row.contextLimit) : "");
    setMaxOutputTokens(row.outputLimit ? String(row.outputLimit) : "");
    setEfforts(row.reasoningEfforts ?? []);
    setDefaultEffort(row.defaultReasoningEffort);
    setInputPrice(row.cost?.input ?? "");
    setOutputPrice(row.cost?.output ?? "");
    setCurrency(row.cost?.currency ?? null);
    setEffortSource("fetched");
    setImages(toModality(row.images));
    setDocuments(toModality(row.documents));
    setVideo(toModality(row.video));
    setProbe(null);
    setError(null);
  };

  const applySuggestion = (row: Model) => {
    setModel(bareId(row));
    setAddedNotice(null);
    if (smart) fillFrom(row); else clearMetadata();
  };

  const onModelText = (value: string) => {
    setModel(value);
    setProbe(null);
    setAddedNotice(null);
    const match = smart ? listed.find((row) => bareId(row) === value.trim()) : undefined;
    if (match) fillFrom(match);
    else if (smartPopulated.current) clearMetadata();
  };

  const toggleSmart = () => {
    setSmart((value) => {
      const next = !value;
      if (next) {
        const match = listed.find((row) => bareId(row) === model.trim());
        if (match) fillFrom(match);
      }
      return next;
    });
  };

  const toggleEffort = (tier: ReasoningEffort) => {
    setEffortSource("user");
    setEfforts((all) => {
      const removing = all.includes(tier);
      if (removing && defaultEffort === tier) setDefaultEffort(undefined);
      return removing ? all.filter((item) => item !== tier) : [...TIER_CHOICES.filter((item) => all.includes(item) || item === tier)];
    });
  };

  const toggleBatchItem = (rowId: string) => {
    setBatchKeys((all) => all.includes(rowId) ? all.filter((id) => id !== rowId) : [...all, rowId]);
  };

  const windowNumber = Number(contextWindow.trim());
  const outputNumber = Number(maxOutputTokens.trim());
  const validWindow = !contextWindow.trim() || Number.isInteger(windowNumber) && windowNumber > 0 && windowNumber <= MAX_WINDOW;
  const validOutput = !maxOutputTokens.trim() || Number.isInteger(outputNumber) && outputNumber > 0 && outputNumber <= MAX_WINDOW;
  const validInPrice = !inputPrice.trim() || (Number.isFinite(Number(inputPrice.trim())) && Number(inputPrice.trim()) >= 0);
  const validOutPrice = !outputPrice.trim() || (Number.isFinite(Number(outputPrice.trim())) && Number(outputPrice.trim()) >= 0);
  const validModelId = providers.some((provider) => provider.id === providerId) && Boolean(model.trim()) && !/\s/.test(model.trim());
  const canSave = validModelId && validWindow && validOutput && validInPrice && validOutPrice;

  const builtCost: UserModelEntry["cost"] = inputPrice.trim() || outputPrice.trim()
    ? {
        ...(inputPrice.trim() ? { input: inputPrice.trim() } : {}),
        ...(outputPrice.trim() ? { output: outputPrice.trim() } : {}),
        currency: currency ?? "USD",
      }
    : null;

  const runProbe = async () => {
    if (!validModelId || busy) return;
    setProbe({ status: "running" });
    try {
      const fullId = `${providerId.trim()}/${model.trim()}`;
      const result = await testModel("harness", { modelId: fullId, providerId: providerId.trim() });
      setProbe({ status: "ok", result });
    } catch (cause) {
      setProbe({ status: "failed", error: describeError("Test failed", cause) });
    }
  };

  const save = async (keepOpen = false) => {
    if (!canSave || busy) return;
    setBusy(true);
    setError(null);
    try {
      const savedName = displayName.trim() || model.trim();
      await putModelEntry({
        providerId: providerId.trim(),
        model: model.trim(),
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        contextWindow: contextWindow.trim() && Number.isFinite(windowNumber) && windowNumber > 0 ? Math.trunc(windowNumber) : null,
        maxOutputTokens: maxOutputTokens.trim() && Number.isFinite(outputNumber) && outputNumber > 0 ? Math.trunc(outputNumber) : null,
        ...(efforts.length ? { efforts, ...(defaultEffort && efforts.includes(defaultEffort) ? { defaultEffort } : {}) } : editing || effortSource === "fetched" ? { efforts: [] } : {}),
        images: fromModality(images),
        documents: fromModality(documents),
        video: fromModality(video),
        cost: builtCost,
        effortSource,
      });
      if (keepOpen) {
        seed(providerId);
        setAddedNotice(`Added ${savedName}`);
      } else {
        onClose();
      }
    } catch (cause) {
      setError(describeError("Could not save the model", cause));
      setBusy(false);
    }
  };

  const saveBatch = async () => {
    if (!batchKeys.length || busy) return;
    setBusy(true);
    setError(null);
    try {
      const chosen = listed.filter((row) => batchKeys.includes(row.modelId));
      for (const row of chosen) {
        const bare = bareId(row);
        await putModelEntry({
          providerId: providerId.trim(),
          model: bare,
          ...(smart && row.displayLabel && row.displayLabel !== bare ? { displayName: row.displayLabel } : {}),
          contextWindow: smart ? (row.contextLimit ?? null) : null,
          maxOutputTokens: smart ? (row.outputLimit ?? null) : null,
          ...(smart && row.reasoningEfforts?.length ? { efforts: row.reasoningEfforts, ...(row.defaultReasoningEffort ? { defaultEffort: row.defaultReasoningEffort } : {}) } : {}),
          images: smart ? (row.images ?? null) : null,
          documents: smart ? (row.documents ?? null) : null,
          video: smart ? (row.video ?? null) : null,
          cost: smart && row.cost ? { input: row.cost.input, output: row.cost.output, currency: row.cost.currency ?? null } : null,
          effortSource: smart && row.reasoningEfforts?.length ? "fetched" : "user",
        });
      }
      setAddedNotice(`Added ${chosen.length} ${chosen.length === 1 ? "model" : "models"}`);
      setBatchKeys([]);
      setBatchMode(false);
      setBusy(false);
    } catch (cause) {
      setError(describeError("Could not add selected models", cause));
      setBusy(false);
    }
  };

  const currentProvider = providers.find((provider) => provider.id === providerId);
  const fullId = providerId && model.trim() ? `${providerId}/${model.trim()}` : "";
  const alreadyInLibrary = Boolean(fullId && !editing && librarySet.has(fullId));
  const previewTitle = model.trim()
    ? (displayName.trim() || humanizeModelLabel(`${providerId}/${model.trim()}`))
    : "Model preview";
  const previewPrice = modelPriceParts(builtCost);
  const hasVisionCount = listed.filter((row) => row.images === true).length;
  const hasReasoningCount = listed.filter((row) => Boolean(row.reasoningEfforts?.length)).length;
  const hasFreeCount = listed.filter((row) => row.free || row.description === "Free" || (row.cost?.input === "0" && row.cost?.output === "0")).length;

  const catalogPane = !editing ? (
    <section className="model-studio-catalog" aria-label="Provider catalog">
      <div className="model-catalog-head">
        <div>
          <h3>{currentProvider ? `${currentProvider.name} catalog` : "Provider catalog"}</h3>
          <span className="model-catalog-count">
            {suggestionsLoading ? "Refreshing…" : listed.length ? `${matches.length} of ${listed.length} models` : "Enter a model ID manually"}
          </span>
        </div>
        <div className="model-catalog-actions">
          {listed.length > 1 ? (
            <button
              type="button"
              className={`ghost-btn small${batchMode ? " is-active" : ""}`}
              aria-pressed={batchMode}
              onClick={() => { setBatchMode((on) => !on); setBatchKeys([]); }}
            >
              {batchMode ? "Done selecting" : "Multi-add"}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-btn small"
            aria-label="Refresh provider catalog"
            data-tooltip="Refresh"
            disabled={suggestionsLoading || busy || !providerId}
            onClick={() => { setSuggestions((all) => { const next = { ...all }; delete next[providerId]; return next; }); setListingVersion((version) => version + 1); }}
          >
            <RefreshCw size={13} className={suggestionsLoading ? "spin" : undefined} aria-hidden="true" />
          </button>
        </div>
      </div>

      {listed.length > 0 && (hasVisionCount || hasReasoningCount || hasFreeCount) ? (
        <div className="model-catalog-filters" role="group" aria-label="Filter suggestions">
          <button type="button" className={catalogFilter === "all" ? "on" : ""} onClick={() => setCatalogFilter("all")}>All</button>
          {hasVisionCount ? <button type="button" className={catalogFilter === "vision" ? "on" : ""} onClick={() => setCatalogFilter("vision")}>Vision ({hasVisionCount})</button> : null}
          {hasReasoningCount ? <button type="button" className={catalogFilter === "reasoning" ? "on" : ""} onClick={() => setCatalogFilter("reasoning")}>Reasoning ({hasReasoningCount})</button> : null}
          {hasFreeCount ? <button type="button" className={catalogFilter === "free" ? "on" : ""} onClick={() => setCatalogFilter("free")}>Free ({hasFreeCount})</button> : null}
        </div>
      ) : null}

      {suggestionsLoading ? (
        <p className="model-edit-note" role="status"><LoaderCircle size={12} className="spin" aria-hidden="true" />Listing {currentProvider?.name ?? "provider"} models…</p>
      ) : null}
      {suggestionsError ? (
        <p className="model-edit-note" role="alert">{suggestionsError} Type the model id instead.</p>
      ) : null}

      {!suggestionsLoading && !suggestionsError && matches.length ? (
        <ul className="model-suggestions" aria-label="Model suggestions">
          {matches.map((row) => {
            const bare = bareId(row);
            const chosen = batchMode ? batchKeys.includes(row.modelId) : model.trim() === bare;
            const inLibrary = librarySet.has(row.modelId);
            const rowPrice = modelPriceParts(row.cost);
            const ctxShort = row.contextLimit ? formatTokenShorthand(String(row.contextLimit)) : null;
            return (
              <li key={row.modelId}>
                <button type="button" className={chosen ? "on" : ""} onClick={() => batchMode ? toggleBatchItem(row.modelId) : applySuggestion(row)}>
                  <ModelIcon modelId={row.modelId} providerId={row.providerId} size={18} fallback={<ProviderMark id={row.providerId ?? providerId} size={18} />} />
                  <span className="model-suggestion-copy">
                    <span className="model-suggestion-title">
                      <strong>{humanizeModelLabel(row.modelId, row.displayLabel)}</strong>
                      {inLibrary ? <em className="model-in-lib">In library</em> : null}
                    </span>
                    <span className="model-suggestion-sub">
                      <code>{bare}</code>
                      {ctxShort ? <span>{ctxShort}</span> : null}
                      {rowPrice ? <span>{rowPrice[0]}/{rowPrice[1]}</span> : null}
                      {row.images === true ? <ImageIcon size={10} aria-hidden="true" /> : null}
                      {row.reasoningEfforts?.length ? <Sparkles size={10} aria-hidden="true" /> : null}
                    </span>
                  </span>
                  {chosen ? <Check size={13} aria-hidden="true" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : !suggestionsLoading && !suggestionsError ? (
        <div className="model-suggestions-empty">
          {listed.length
            ? "No catalog models match this filter. Clear the filter or type any custom ID."
            : "This provider did not list a catalog. Type any model ID on the right to add it."}
        </div>
      ) : null}

      {batchMode && batchKeys.length > 0 ? (
        <div className="model-batch-bar">
          <span>{batchKeys.length} {batchKeys.length === 1 ? "model" : "models"} selected</span>
          <button type="button" className="primary small" disabled={busy} onClick={() => void saveBatch()}>
            {busy ? <LoaderCircle size={12} className="spin" aria-hidden="true" /> : null}
            Add {batchKeys.length} selected
          </button>
        </div>
      ) : null}
    </section>
  ) : null;

  return <dialog ref={node} className={`modal model-edit-dialog${!editing ? " studio" : ""}`} aria-labelledby="model-edit-title" aria-hidden={!open} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <header className="model-edit-head">
      <div className="model-edit-title-wrap">
        <h2 id="model-edit-title">{editing ? "Edit model" : "Model adder"}</h2>
        {addedNotice ? <span className="provider-saved-chip" role="status"><Check size={11} strokeWidth={2.5} aria-hidden="true" />{addedNotice}</span> : null}
      </div>
      <button type="button" className="icon-btn" aria-label="Close" disabled={busy} onClick={onClose}><X size={16} /></button>
    </header>

    <div className={`model-edit-body${!editing ? " is-studio" : ""}`}>
      {catalogPane}

      <div className="model-studio-form">
        <div className="model-smart-row">
          <span className="model-smart-copy">
            <span id="model-smart-label">Smart configuration</span>
            <span className="field-help">Fill in what the provider reports for this model id.</span>
          </span>
          <button type="button" role="switch" aria-checked={smart} aria-labelledby="model-smart-label" className={`toggle${smart ? " on" : ""}`} onClick={toggleSmart}><i /></button>
        </div>

        <div className="model-preview-card" aria-label="Live picker preview">
          <ModelIcon
            modelId={fullId || `${providerId}/model`}
            providerId={providerId}
            size={24}
            hostName={currentProvider?.custom ? currentProvider.name : undefined}
            fallback={<AgentMark id="harness" size={24} />}
          />
          <div className="model-preview-copy">
            <div className="model-preview-head">
              <strong>{previewTitle}</strong>
              {alreadyInLibrary ? <span className="picker-tag">Updates existing</span> : null}
            </div>
            <span className="model-preview-meta">
              {[
                currentProvider?.name ?? "Provider",
                contextWindow.trim() ? `${formatTokenShorthand(contextWindow) ?? contextWindow} ctx` : "Auto ctx",
                maxOutputTokens.trim() ? `${formatTokenShorthand(maxOutputTokens) ?? maxOutputTokens} out` : null,
                efforts.length ? `${efforts.length} efforts` : null,
                previewPrice ? `${previewPrice[0]}/${previewPrice[1]}` : null,
              ].filter(Boolean).join(" · ")}
            </span>
          </div>
          <div className="model-preview-test">
            {probe?.status === "ok" ? (
              <span className="test-chip ok" title={probe.result.reply ? `Replied “${probe.result.reply}”` : "Replied"}>
                <Check size={10} strokeWidth={3} aria-hidden="true" />
                {probe.result.latencyMs < 1000 ? `${probe.result.latencyMs} ms` : `${(probe.result.latencyMs / 1000).toFixed(1)} s`}
              </span>
            ) : probe?.status === "failed" ? (
              <span className="test-chip failed" title={probe.error}>Failed</span>
            ) : null}
            <button
              type="button"
              className="ghost-btn small"
              disabled={!validModelId || busy || probe?.status === "running"}
              onClick={() => void runProbe()}
            >
              {probe?.status === "running" ? <><LoaderCircle size={12} className="spin" aria-hidden="true" />Testing…</> : <><Zap size={12} aria-hidden="true" />Test reply</>}
            </button>
          </div>
        </div>
        {probe?.status === "failed" ? <p className="model-edit-note danger" role="alert">{probe.error}</p> : null}

        <div className="model-id-grid">
          <label className="field">
            <span>Provider</span>
            <SelectMenu
              id="model-edit-provider"
              ariaLabel="Provider"
              value={providerId}
              placeholder={providers.length ? "Choose a provider" : "No provider connected"}
              icon={providerId ? <ProviderMark id={providerId} size={15} name={currentProvider?.custom ? currentProvider.name : undefined} /> : undefined}
              options={providers.map((provider) => ({ value: provider.id, label: provider.name, icon: <ProviderMark id={provider.id} size={16} name={provider.custom ? provider.name : undefined} /> }))}
              disabled={Boolean(editing) || !providers.length || busy}
              onChange={(value) => { setProviderId(String(value)); setModel(""); clearMetadata(); setBatchKeys([]); setCatalogFilter("all"); }}
            />
          </label>

          <label className="field">
            <span>Model ID</span>
            <input
              type="text"
              value={model}
              placeholder={providerId ? "Pick a suggestion or type the model id" : "Choose a provider first"}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              disabled={Boolean(editing) || busy}
              aria-invalid={Boolean(model.trim()) && /\s/.test(model.trim())}
              onChange={(event) => onModelText(event.target.value)}
            />
          </label>
        </div>

        <div className="model-window-grid">
          <div className="field">
            <label htmlFor="model-context-window">Context window <em>(tokens)</em></label>
            <input
              id="model-context-window"
              type="text"
              inputMode="numeric"
              value={contextWindow}
              placeholder="Automatic"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={Boolean(contextWindow.trim()) && !validWindow}
              onChange={(event) => setContextWindow(event.target.value.replace(/[^\d_]/g, "").replace(/_/g, ""))}
            />
            <div className="model-presets" role="group" aria-label="Quick context sizes">
              {CONTEXT_PRESETS.map((preset) => (
                <button key={preset.value} type="button" className={contextWindow === preset.value ? "on" : ""} onClick={() => setContextWindow(preset.value)}>{preset.label}</button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="model-max-output">Max output tokens</label>
            <input
              id="model-max-output"
              type="text"
              inputMode="numeric"
              value={maxOutputTokens}
              placeholder="Automatic"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={Boolean(maxOutputTokens.trim()) && !validOutput}
              onChange={(event) => setMaxOutputTokens(event.target.value.replace(/[^\d_]/g, "").replace(/_/g, ""))}
            />
            <div className="model-presets" role="group" aria-label="Output cap presets">
              {OUTPUT_PRESETS.map((preset) => (
                <button key={preset.value} type="button" className={maxOutputTokens === preset.value ? "on" : ""} onClick={() => setMaxOutputTokens(preset.value)}>{preset.label}</button>
              ))}
            </div>
          </div>
        </div>

        <details className="model-advanced" open={advanced} onToggle={(event) => setAdvanced(event.currentTarget.open)}>
          <summary><ChevronRight size={14} aria-hidden="true" />Advanced settings</summary>
          <label className="field">
            <span>Name in the picker <em>(optional)</em></span>
            <input type="text" value={displayName} placeholder={model.trim() ? humanizeModelLabel(`${providerId}/${model.trim()}`) : "Shown instead of the model id"} spellCheck={false} autoComplete="off" maxLength={120} onChange={(event) => setDisplayName(event.target.value)} />
          </label>

          <div className="field">
            <span id="model-efforts-label">Reasoning levels</span>
            <div className="model-effort-chips" role="group" aria-labelledby="model-efforts-label">
              {TIER_CHOICES.map((tier) => {
                const on = efforts.includes(tier);
                const isDefault = on && defaultEffort === tier;
                return (
                  <button key={tier} type="button" className={`model-effort-chip${on ? " on" : ""}`} aria-pressed={on} aria-label={isDefault ? `${TIER_COPY[tier].label} (default)` : undefined} onClick={() => { if (isDefault) setDefaultEffort(undefined); else toggleEffort(tier); }}>
                    {TIER_COPY[tier].label}
                    {isDefault ? <em aria-hidden="true">Default</em> : null}
                  </button>
                );
              })}
            </div>
            <p className="field-help">{efforts.length
              ? (effortSource === "fetched" ? "Fetched from the provider. Toggle levels on or off, then pick the default below." : "Your own set. Toggle levels on or off, then pick the default below.")
              : "No levels means the model exposes no effort choice. Add the ones it accepts."}</p>
            {efforts.length ? (
              <SelectMenu
                id="model-edit-default-effort"
                ariaLabel="Default reasoning level"
                value={defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : undefined}
                placeholder="Pick the default level"
                options={efforts.map((tier) => ({ value: tier, label: EFFORT_LABELS[tier], ...(tier === "medium" ? { tag: "Common" } : {}) }))}
                onChange={(value) => setDefaultEffort(value as ReasoningEffort)}
              />
            ) : null}
          </div>

          <div className="field">
            <span id="model-supports-label">Supports</span>
            <p className="field-help">Text is always supported. Anything left unknown follows what the provider reports.</p>
            <div className="model-support-grid" role="group" aria-labelledby="model-supports-label">
              <label htmlFor="model-support-images"><ImageIcon size={12} aria-hidden="true" /> Images</label>
              <SelectMenu id="model-support-images" ariaLabel="Image support" value={images} placeholder="Unknown" options={MODALITY_OPTIONS} onChange={(value) => setImages(value as Modality)} />
              <label htmlFor="model-support-documents"><FileText size={12} aria-hidden="true" /> Documents</label>
              <SelectMenu id="model-support-documents" ariaLabel="Document support" value={documents} placeholder="Unknown" options={MODALITY_OPTIONS} onChange={(value) => setDocuments(value as Modality)} />
              <label htmlFor="model-support-video"><Video size={12} aria-hidden="true" /> Video</label>
              <SelectMenu id="model-support-video" ariaLabel="Video support" value={video} placeholder="Unknown" options={MODALITY_OPTIONS} onChange={(value) => setVideo(value as Modality)} />
            </div>
          </div>

          <div className="field">
            <div className="field-label-row">
              <span id="model-pricing-label"><Coins size={12} aria-hidden="true" /> Pricing <em>(USD per 1M tokens)</em></span>
              <span className="model-price-helpers">
                <button type="button" className="text-btn" onClick={() => { setInputPrice("0"); setOutputPrice("0"); setCurrency("USD"); }}>Free ($0)</button>
                {(inputPrice || outputPrice) ? <button type="button" className="text-btn" onClick={() => { setInputPrice(""); setOutputPrice(""); }}>Clear</button> : null}
              </span>
            </div>
            <div className="model-window-grid" role="group" aria-labelledby="model-pricing-label">
              <label className="field">
                <span>Input price</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={inputPrice}
                  placeholder="Automatic"
                  spellCheck={false}
                  aria-invalid={Boolean(inputPrice.trim()) && !validInPrice}
                  onChange={(event) => setInputPrice(sanitizePrice(event.target.value))}
                />
              </label>
              <label className="field">
                <span>Output price</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={outputPrice}
                  placeholder="Automatic"
                  spellCheck={false}
                  aria-invalid={Boolean(outputPrice.trim()) && !validOutPrice}
                  onChange={(event) => setOutputPrice(sanitizePrice(event.target.value))}
                />
              </label>
            </div>
            <p className="field-help">Used for Spend Cap and Usage cost estimates. Leave blank to use the provider catalog or built-in family rates.</p>
          </div>
        </details>

        {error ? <p className="model-edit-note danger" role="alert">{error}</p> : null}
      </div>
    </div>

    <footer className="model-edit-foot">
      <button type="button" className="text-btn model-edit-reset" disabled={busy} onClick={() => seed()}>Reset form</button>
      <span className="model-edit-foot-note">{providerId ? `${providerName(providerId, providers)} · ${model.trim() || "no model id yet"}` : "Pick a provider"}</span>
      <button type="button" className="ghost-btn" disabled={busy} onClick={onClose}>Cancel</button>
      {!editing ? (
        <button type="button" className="secondary" disabled={!canSave || busy} onClick={() => void save(true)}>
          Save &amp; add another
        </button>
      ) : null}
      <button type="button" className="primary" disabled={!canSave || busy} onClick={() => void save(false)}>
        {busy ? <><LoaderCircle size={13} className="spin" aria-hidden="true" />Saving…</> : editing ? "Save changes" : "Add model"}
      </button>
    </footer>
  </dialog>;
}

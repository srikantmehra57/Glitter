import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { EXIT_FAST_MS, usePresence } from "../lib/presence";
import { Activity, Check, ChevronDown, Info, KeyRound, Search, SlidersHorizontal, Sparkles, X, Zap } from "lucide-react";
import { isFastModel } from "../lib/effort";
import { freeModelCost, modelPriceParts } from "../lib/cost";
import { humanizeModelLabel } from "../lib/format";
import { menuPosition } from "../lib/menuPosition";
import { leadingBrandSlug, modelBrand } from "../lib/brands";
import { ORCHESTRATOR_GOAL_COPY } from "../lib/orchestrator";
import { providerIds, providerName, type ProviderEntry } from "../lib/providers";
import { AGENT_LABELS, type Model, type OrchestratorConfig } from "../lib/types";
import { AgentMark, ModelIcon, ModelMark, ProviderMark, SourceRail, type RailSource } from "./AgentPicker";

export function modelKey(model: { modelId: string; providerId?: string }) {
  return JSON.stringify([model.providerId ?? "", model.modelId]);
}

const CONTRIBUTOR = /[-\s]contributor([-:]free)?$/i;
const CONTRIBUTOR_NOTE = "Contributor model: discounted tokens in exchange for data. Your content, including inter-session messages, may be used for product improvement.";

/** The service's own description when it has one, else the known contributor terms. */
function dataNote(model: Model) {
  const description = model.description?.trim();
  return description && description !== "Free" ? description : CONTRIBUTOR_NOTE;
}

function modelName(model: Model) {
  const name = humanizeModelLabel(model.modelId.replace(CONTRIBUTOR, ""), model.displayLabel?.replace(CONTRIBUTOR, ""));
  return CONTRIBUTOR.test(model.modelId) ? `${name} · Contributor` : name;
}

/** Why a model the catalog leaves out is still offered. */
function unlistedNote(names: string[]) {
  const many = names.length > 1;
  return `${names.join(" and ")} ${many ? "are" : "is"} not in the current model list. ${many ? "They stay" : "It stays"} here because this thread or your default model uses ${many ? "them" : "it"}.`;
}

function isFree(model: Model) {
  return model.free === true || model.description === "Free" || /[-:]free$/i.test(model.modelId) || freeModelCost(model.cost);
}

function searchText(model: Model, source: string, customs: ProviderEntry[]) {
  return `${model.modelId} ${modelName(model)} ${providerName(model.providerId, customs)} ${source}${isFree(model) ? " free" : ""}`;
}

function contextLabel(limit?: number | null) {
  if (!limit) return "Context unknown";
  return limit >= 1_000_000 ? `${Math.round(limit / 100_000) / 10}M context`.replace(".0M", "M") : `${Math.round(limit / 1000)}K context`;
}

type Catalog = { models: Model[]; loading: boolean; error?: string | null };

/** One provider in the rail: the agent calling that provider with the user's key. */
type Source = RailSource & { providerId?: string; catalog: Catalog; models: Model[]; hidden: number; unavailable?: boolean };

type Props = {
  models: Model[];
  /** The custom endpoints the keychain holds, so their names and marks are the user's own. */
  customProviders?: ProviderEntry[];
  value?: string;
  loading: boolean;
  disabled: boolean;
  applying?: boolean;
  title?: string;
  onChange: (model: Model) => void;
  onRescan?: () => Promise<void>;
  onManageModels?: () => void;
  /** The thread's Orchestrator block; null keeps the picker on manual models. */
  orchestrator?: OrchestratorConfig | null;
  /** False while Settings holds no Lead and Builder, so the row leads there first. */
  orchestratorReady?: boolean;
  /** Turns Orchestrator on or off for this thread. */
  onOrchestratorChange?: (enabled: boolean) => void;
  /** Settings → Models → Orchestrator, opened when the roles are incomplete. */
  onManageOrchestrator?: () => void;
};

const NO_CUSTOMS: ProviderEntry[] = [];
const SIZE = { width: 472, height: 468 };
const PLAIN_SIZE = { width: 396, height: 448 };

/**
 * The model chip in the composer. One click opens it; one click on a row picks
 * it and closes. The rail lists providers and the list shows that provider's
 * models — two levels, nothing nested. Effort is its own control (EffortPicker).
 */
export function ModelPicker({ models, customProviders: customs = NO_CUSTOMS, value, loading, disabled, applying, title, onChange, onRescan, onManageModels, orchestrator, orchestratorReady = false, onOrchestratorChange, onManageOrchestrator }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const dialogId = useId();
  const [open, setOpen] = useState(false);
  const pop = usePresence(open, EXIT_FAST_MS);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState<string | null>(null);
  const [position, setPosition] = useState<ReturnType<typeof menuPosition> | null>(null);
  const selected = models.find((model) => modelKey(model) === value);
  const needle = query.trim().toLowerCase();
  const selectionLocked = disabled || loading || applying;
  const orchestratorOn = Boolean(orchestrator);

  const sources: Source[] = useMemo(() => {
     const available = models.filter((model) => !model.unavailable);
     const catalog: Catalog = { models: available, loading };
     const providers = providerIds(available);
    // With no key yet, the agent still gets a row that leads to Models.
    if (!providers.length) return [{ id: "harness:", name: loading ? "Your providers" : "Add a provider", mark: <span className="rail-key"><KeyRound size={12} aria-hidden="true" /></span>, catalog, models: [], hidden: 0 }];
    return providers.map((providerId) => {
      const own = available.filter((model) => model.providerId === providerId);
      const providerLabel = providerName(providerId, customs);
      return { id: `harness:${providerId}`, providerId, name: providerLabel, mark: <ProviderMark id={providerId} size={18} name={providerLabel} />, count: own.length, catalog, models: own, hidden: 0, unavailable: own.length > 0 && own.every((model) => model.unavailable), live: selected?.providerId === providerId };
    });
  }, [models, loading, selected, customs]);

  const homeId = `harness:${selected?.providerId ?? ""}`;
  const sourceId = pinned && sources.some((source) => source.id === pinned) ? pinned : sources.some((source) => source.id === homeId) ? homeId : sources[0]?.id;
  const source = sources.find((item) => item.id === sourceId);

  const railed = sources.length > 1 || Boolean(onRescan);
  const searchable = sources.reduce((total, item) => total + item.models.length, 0) > 6;
  const maxSourceModels = Math.max(1, ...sources.map((item) => item.models.length));
  const hasOrchestrator = Boolean(onOrchestratorChange);
  const hasManage = Boolean(onManageModels);

  // A search looks through every provider, not only the open one.
  const rows = useMemo(() => {
    const pool = needle ? sources : source ? [source] : [];
    const out: Array<{ model: Model; source: Source }> = [];
    for (const item of pool) {
      const matches = item.models.filter((model) => !needle || searchText(model, item.name, customs).toLowerCase().includes(needle));
      const order = [...new Set([selected?.providerId, ...matches.map((model) => model.providerId)])];
      const sorted = matches.slice().sort((a, b) => {
        const unavailable = Number(Boolean(a.unavailable)) - Number(Boolean(b.unavailable));
        return unavailable || order.indexOf(a.providerId) - order.indexOf(b.providerId);
      });
      for (const model of sorted) out.push({ model, source: item });
    }
    return out;
  }, [sources, source, needle, selected?.providerId, customs]);
  const isSelected = (row: { model: Model; source: Source }) => modelKey(row.model) === value;
  const selectedIndex = rows.findIndex(isSelected);
  const activeIndex = Math.max(0, Math.min(active, rows.length - 1));
  const listModels = rows.map((row) => row.model);
  const unlisted = listModels.filter((model) => model.unlisted);
  // Headings: per provider while searching.
  const groupOf = (row: { model: Model; source: Source }) => needle ? row.source.id : row.model.providerId ?? "";
  const grouped = new Set(rows.map(groupOf)).size > 1;
  // A list that mixes providers marks each row's provider in the corner of its icon.
  const mixed = new Set(listModels.map((item) => item.providerId)).size > 1;
  const freeCount = rows.filter((row) => isFree(row.model)).length;
  const sourceLoading = Boolean(source?.catalog.loading && !source.models.length);
  const contains = (target: Node | null) => Boolean(root.current?.contains(target) || panel.current?.contains(target));

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => { if (!contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const anchor = trigger.current;
    const popover = panel.current;
    const update = () => {
      const bounds = root.current?.closest("dialog")?.getBoundingClientRect() ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      // Size to the tallest provider so short libraries stay compact while switching providers never jumps.
      const anyPriced = sources.some((item) => item.models.some((model) => modelPriceParts(model.cost)));
      const railHeight = sources.length * 42 + (onRescan ? 44 : 12) + 20;
      const listHeight = 48 + (searchable ? 40 : 0) + (hasOrchestrator ? 70 : 0) + maxSourceModels * 52 + (anyPriced ? 24 : 0) + (hasManage ? 40 : 10) + 12;
      const height = railed
        ? Math.min(SIZE.height, Math.max(196, railHeight, listHeight))
        : Math.min(PLAIN_SIZE.height, popover.scrollHeight + popover.offsetHeight - popover.clientHeight);
      setPosition(menuPosition(anchor.getBoundingClientRect(), { width: railed ? SIZE.width : PLAIN_SIZE.width, height }, bounds, false));
    };
    const dismissOnScroll = (event: Event) => { if (!contains(event.target as Node)) setOpen(false); };
    update();
    window.addEventListener("resize", update);
    document.addEventListener("scroll", dismissOnScroll, true);
    return () => {
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", dismissOnScroll, true);
    };
  // sources derives from models (listed) and is rebuilt whenever the caller passes a new
  // list; depending on the array itself would re-position, and re-render, every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- sources.length and models cover it
  }, [open, models, value, query, railed, sources.length, maxSourceModels, searchable, hasOrchestrator, hasManage, onRescan]);

  // Once positioned, focus lands in the list: the search field, or the selected row.
  useEffect(() => {
    if (!open) { setQuery(""); return; }
    if (!position || disabled) return;
    (searchable ? search.current : items.current[activeIndex])?.focus();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- focus once the menu is positioned, not on every move or highlight change
  }, [open, loading, searchable, disabled, position !== null]);

  useEffect(() => { if (!open) setPinned(null); }, [open]);
  useEffect(() => {
    if (!open) return;
    // Scroll the catalog only; scrollIntoView can move the anchor's thread.
    const item = items.current[activeIndex];
    const catalog = panel.current?.querySelector(".model-catalog");
    if (!item || !catalog) return;
    const row = item.getBoundingClientRect();
    const viewport = catalog.getBoundingClientRect();
    if (row.top < viewport.top) catalog.scrollTop -= viewport.top - row.top;
    else if (row.bottom > viewport.bottom) catalog.scrollTop += row.bottom - viewport.bottom;
  }, [open, activeIndex]);

  const close = () => { setOpen(false); trigger.current?.focus(); };
  const choose = (row: { model: Model; source: Source }) => {
    if (selectionLocked || row.source.disabled || row.model.unavailable) return;
    if (orchestratorOn || modelKey(row.model) !== value) onChange(row.model);
    close();
  };
  const openPanel = () => {
    setActive(Math.max(0, selectedIndex));
    setPosition(null);
    setOpen(true);
  };
  const pickSource = (id: string) => {
    setPinned(id);
    setQuery("");
    setActive(0);
    const catalog = panel.current?.querySelector(".model-catalog");
    if (catalog) catalog.scrollTop = 0;
  };

  const chipProvider = selected?.providerId;
  const label = selected ? modelName(selected) : loading ? "Loading…" : !models.length ? "No models" : "Choose model";
  const selectedBrand = selected ? modelBrand(selected.modelId, selected.providerId) : null;
  const showModelIcon = Boolean(selected && selectedBrand && "slug" in selectedBrand && selectedBrand.slug !== leadingBrandSlug(chipProvider));
  const chipSource = chipProvider ? providerName(chipProvider, customs) : AGENT_LABELS.harness;
  const headTitle = needle ? "All providers" : source?.name ?? chipSource;
  const headMark: ReactNode = needle ? <span className="rail-key"><Search size={13} aria-hidden="true" /></span> : source?.mark ?? <AgentMark size={28} />;
  const summary = sourceLoading ? "Loading…" : needle ? `${rows.length} ${rows.length === 1 ? "match" : "matches"}` : `${rows.length} ${rows.length === 1 ? "model" : "models"}${freeCount ? ` · ${freeCount} free` : ""}`;
  const emptyText = query ? `No models match “${query}”.`
    : source?.catalog.error ? `${source.name} could not list its models. ${source.catalog.error}`
    : source?.unavailable ? "This provider needs its key again. Reconnect it in Settings → Models."
    : "No models yet. Add a model in Settings → Models.";

  return (
    <div ref={root} className="picker model-picker" title={title}>
      <button
        ref={trigger}
        id="model-picker"
        type="button"
        className="picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={pop.mounted ? dialogId : undefined}
        aria-label="Model"
        aria-description={orchestrator ? `Orchestrator · ${ORCHESTRATOR_GOAL_COPY[orchestrator.goal].label}` : `${chipSource} · ${label}`}
        disabled={disabled}
        onClick={() => { if (open) setOpen(false); else openPanel(); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); openPanel(); }
        }}
      >
        {orchestrator ? <span className="model-orchestrator-mark"><Activity size={15} aria-hidden="true" /></span>
          : chipProvider ? <ProviderMark id={chipProvider} size={16} name={providerName(chipProvider, customs)} /> : <AgentMark size={16} />}
        {!orchestrator && showModelIcon && selected ? <ModelMark modelId={selected.modelId} providerId={selected.providerId} size={16} /> : null}
        <span className="picker-value">{orchestrator ? "Orchestrator" : label}</span>
        {!orchestrator && selected && isFastModel(selected) ? <Zap size={12} className="model-fast" aria-label="Fast" /> : null}
        <ChevronDown size={12} className="select-chevron" data-open={open || undefined} aria-hidden="true" />
      </button>
      {pop.mounted ? createPortal(
        <div
          ref={panel}
          id={dialogId}
          className={`picker-pop model-pop model-picker-pop${railed ? " railed" : ""}${pop.closing ? " closing" : ""}`}
          role="dialog"
          aria-label="Choose a model"
          style={position ? { ...position, ...(railed ? { height: position.maxHeight } : {}) } : { visibility: "hidden" }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault(); event.stopPropagation();
              setOpen(false); trigger.current?.focus();
            } else if (event.key === "Tab") {
              const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input:not(:disabled)')];
              const end = event.shiftKey ? controls[0] : controls[controls.length - 1];
              if (event.target === end) { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
            }
          }}
        >
          {railed ? (
            <SourceRail
              sources={sources}
              sourceId={needle ? undefined : sourceId}
              onSourceChange={pickSource}
              onRescan={onRescan}
            />
          ) : null}
          <div className="model-main">
            <div className="model-picker-head">
              <span className="model-head-mark" key={needle ? "search" : sourceId ?? ""}>{headMark}</span>
              <span className="model-head-copy">
                <span className="model-picker-title">{headTitle}</span>
                <span className="model-head-summary" aria-live="polite">{summary}</span>
              </span>
              <button type="button" className="icon-btn" aria-label="Close model picker" onClick={close}><X size={13} aria-hidden="true" /></button>
            </div>
            {searchable ? <label className="picker-search model-picker-search">
              <Search size={14} aria-hidden="true" />
              <input
                ref={search}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={rows.length ? `${listId}-${activeIndex}` : undefined}
                value={query}
                placeholder={railed ? "Search every provider’s models" : "Search models"}
                aria-label="Search models"
                disabled={disabled || loading}
                onChange={(event) => { setQuery(event.target.value); setActive(0); }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(rows.length - 1, index + 1)); }
                  else if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
                  else if (event.key === "Enter" && rows[activeIndex]) { event.preventDefault(); choose(rows[activeIndex]); }
                }}
              />
              {query ? <button type="button" className="icon-btn" aria-label="Clear model search" onClick={() => { setQuery(""); setActive(0); search.current?.focus(); }}><X size={12} aria-hidden="true" /></button> : null}
            </label> : null}
            <div className="model-catalog">
              <div key={needle ? "search" : sourceId ?? ""} id={listId} role="listbox" aria-label="Model" aria-busy={Boolean(sourceLoading || applying)}>
                {sourceLoading && !needle ? <p className="picker-empty" role="status">Loading {source?.name ?? "models"}…</p> : !rows.length ? <p className="picker-empty">{emptyText}</p> : null}
                {rows.map((row, index) => {
                  const { model } = row;
                  const price = modelPriceParts(model.cost);
                  const contributor = CONTRIBUTOR.test(model.modelId);
                  const specs = [contextLabel(model.contextLimit), !contributor && model.description !== "Free" && model.description !== providerName(model.providerId, customs) ? model.description : null].filter(Boolean).join(" · ");
                  const free = isFree(model);
                  const name = modelName(model);
                  const group = groupOf(row);
                  const heading = grouped && (index === 0 || groupOf(rows[index - 1]) !== group);
                  const rowSelected = isSelected(row);
                  return (
                    <div key={`${row.source.id}\u0000${modelKey(model)}`} role="presentation" className="model-row" style={{ "--i": Math.min(index, 12) } as React.CSSProperties}>
                      {heading ? (
                        <div className={`menu-heading group${group === "free" ? " free" : ""}`}>
                          {needle ? <>{row.source.mark}{row.source.name}</> : group === "free" ? <><Sparkles size={12} aria-hidden="true" />Free right now</> : <>{model.providerId ? <ProviderMark id={model.providerId} size={14} name={providerName(model.providerId, customs)} /> : null}{providerName(model.providerId, customs)}</>}
                        </div>
                      ) : null}
                      <button
                        ref={(node) => { items.current[index] = node; }}
                        id={`${listId}-${index}`}
                        type="button"
                        role="option"
                        aria-selected={rowSelected}
                        aria-description={[model.unlisted ? unlistedNote([name]) : "", contributor ? dataNote(model) : model.description ?? ""].filter(Boolean).join(" ") || undefined}
                        tabIndex={index === activeIndex ? 0 : -1}
                        disabled={Boolean(selectionLocked || row.source.disabled)}
                        className={`model-option ${index === activeIndex ? "active" : ""} ${model.unavailable ? "unavailable" : ""}`}
                        onMouseEnter={() => setActive(index)}
                        onClick={() => choose(row)}
                        onKeyDown={(event) => {
                          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                          const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : step ? (index + step + rows.length) % rows.length : -1;
                          if (next < 0) return;
                          event.preventDefault(); setActive(next); items.current[next]?.focus();
                        }}
                      >
                        <span className="model-icon"><ModelIcon modelId={model.modelId} providerId={model.providerId} size={22} badge={mixed} hostName={providerName(model.providerId, customs)} fallback={<AgentMark size={22} />} /></span>
                        <span className="model-copy">
                          <span className="model-name">
                            <span className="model-label" title={name}>{name}</span>
                            {isFastModel(model) ? <span className="picker-tag fast"><Zap size={10} aria-hidden="true" />Fast</span> : null}
                            {model.isDefault ? <span className="picker-tag">Default</span> : null}
                            {model.unavailable ? <span className="picker-tag warm">Unavailable</span> : model.unlisted ? <span className="picker-tag">Not listed</span> : free ? <span className="picker-tag free">Free</span> : null}
                          </span>
                          {specs ? <span className="model-meta" title={specs}>{specs}</span> : null}
                        </span>
                        {price ? <span className="model-price" title="Price per 1M tokens"><span><strong>{price[0]}</strong> in</span><span><strong>{price[1]}</strong> out</span></span> : null}
                        <span className="model-check" aria-hidden="true">{rowSelected ? <Check size={13} strokeWidth={3} /> : null}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
              {listModels.some((model) => modelPriceParts(model.cost)) ? <p className="model-pricing-note">Prices per 1M tokens</p> : null}
              {unlisted.length ? <p className="picker-note"><Info size={11} aria-hidden="true" />{unlistedNote(unlisted.map((model) => modelName(model)))}</p> : null}
              {listModels.some((model) => CONTRIBUTOR.test(model.modelId)) ? <p className="picker-note"><Info size={11} aria-hidden="true" />Contributor models are discounted because your content, including inter-session messages, may be used for product improvement.</p> : null}
            </div>
            {onOrchestratorChange && !needle ? (
              <div className={`model-orchestrator${orchestratorOn ? " on" : ""}`}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={orchestratorOn}
                  className="model-option model-orchestrator-row"
                  disabled={Boolean(disabled || applying)}
                  onClick={() => {
                    // Incomplete roles cannot route a turn: the row leads to Settings instead of switching.
                    if (!orchestratorOn && !orchestratorReady) { close(); onManageOrchestrator?.(); return; }
                    onOrchestratorChange(!orchestratorOn);
                    close();
                  }}
                >
                  <span className="model-icon orchestrator-icon"><span className="model-orchestrator-mark"><Activity size={16} aria-hidden="true" /></span></span>
                  <span className="model-copy">
                    <span className="model-name">
                      <span className="model-label">Orchestrator</span>
                      {!orchestratorOn && !orchestratorReady ? <span className="picker-tag">Set up</span> : null}
                    </span>
                    <span className="model-meta">
                      {orchestrator ? `${ORCHESTRATOR_GOAL_COPY[orchestrator.goal].label} · Lead, Builder and Small-task come from Settings`
                        : orchestratorReady ? "Route each message across the role models in Settings"
                        : "Choose a Lead and a Builder in Settings first"}
                    </span>
                  </span>
                  <span className={`orchestrator-switch${orchestratorOn ? " on" : ""}`} aria-hidden="true"><i /></span>
                </button>
              </div>
            ) : null}
            {onManageModels ? (
              <div className="model-picker-foot">
                <span />
                <span className="model-picker-foot-actions">
                  <button type="button" className="ghost-btn small" onClick={() => { close(); onManageModels(); }}><SlidersHorizontal size={11} aria-hidden="true" />Manage models & providers</button>
                </span>
              </div>
            ) : null}
          </div>
        </div>,
        root.current?.closest("dialog") ?? document.body,
      ) : null}
    </div>
  );
}

import { ArrowDown, ArrowUp, Trash2, TriangleAlert } from "lucide-react";
import { CHATGPT_PROVIDER_ID } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { humanizeModelLabel } from "../lib/format";
import { MAX_FALLBACK_MODELS, normalizeHarnessFallbacks } from "../lib/harnessFallbacks";
import { providerName, type ProviderEntry } from "../lib/providers";
import type { UserModelEntry } from "../lib/types";
import { AgentMark, ModelIcon } from "./AgentPicker";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { Group, Row } from "./SettingsSection";

/**
 * Settings → Models → Fallback models: the ordered chain tried after a transient
 * call failure. Uses SelectMenu with humanized labels, filters available picks
 * to connected providers, and flags any saved entry whose model or provider
 * is no longer available.
 */
export function FallbackModelsCard({
  entries,
  configuredProviderIds,
  customProviders = [],
  value,
  onChange,
  syncError,
  onRetry,
}: {
  entries: readonly UserModelEntry[];
  configuredProviderIds?: ReadonlySet<string>;
  customProviders?: readonly ProviderEntry[];
  value: string[];
  onChange: (value: string[]) => void;
  syncError?: string | null;
  onRetry?: () => void;
}) {
  const chain = normalizeHarnessFallbacks(value);
  const entryMap = new Map<string, UserModelEntry>();
  for (const entry of entries) entryMap.set(`${entry.providerId}/${entry.model}`, entry);

  const commit = (next: string[]) => onChange(normalizeHarnessFallbacks(next));
  const move = (index: number, delta: number) => {
    const next = [...chain];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    commit(next);
  };

  const atLimit = chain.length >= MAX_FALLBACK_MODELS;
  const keyAndLocalEntries = entries.filter((entry) => entry.providerId !== CHATGPT_PROVIDER_ID);
  const availableEntries = keyAndLocalEntries.filter((entry) => {
    const id = `${entry.providerId}/${entry.model}`;
    if (chain.includes(id)) return false;
    return !configuredProviderIds || configuredProviderIds.has(entry.providerId);
  });

  const options: SelectMenuOption[] = availableEntries.map((entry) => {
    const id = `${entry.providerId}/${entry.model}`;
    const host = providerName(entry.providerId, customProviders);
    return {
      value: id,
      label: humanizeModelLabel(id, entry.displayName),
      description: host,
      icon: <ModelIcon modelId={id} providerId={entry.providerId} size={18} badge hostName={host} fallback={<AgentMark size={18} />} />,
    };
  });

  const placeholder = atLimit
    ? `Maximum ${MAX_FALLBACK_MODELS} models`
    : options.length
      ? "Add a fallback model…"
      : keyAndLocalEntries.length
        ? "All ready models added"
        : "Add a model first";

  return <Group title="Order" label="Fallback models" footer="After a rate limit or an outage, Glitter moves to the next model for the rest of that turn. API and local models only; the glitter CLI reads the same list.">
    {chain.length ? <ol className="fallback-list">
      {chain.map((id, index) => {
        const slash = id.indexOf("/");
        const providerId = slash > 0 ? id.slice(0, slash) : undefined;
        const entry = entryMap.get(id);
        const host = providerName(providerId, customProviders);
        const disconnected = Boolean(configuredProviderIds && providerId && !configuredProviderIds.has(providerId));
        const label = humanizeModelLabel(id, entry?.displayName);
        const issue = disconnected ? "Provider disconnected" : !entry ? "Not in your library" : null;
        return <li key={id} className={`setting-row fallback-row${issue ? " stale" : ""}`}>
          <span className="fallback-rank" aria-hidden="true">{index + 1}</span>
          <span className="row-icon" aria-hidden="true"><ModelIcon modelId={id} providerId={providerId} size={22} badge hostName={host} fallback={<AgentMark size={22} />} /></span>
          <span className="setting-copy">
            <span className="setting-label">{label}</span>
            <span className="field-help">{issue ? <span className="row-attention"><TriangleAlert size={11} aria-hidden="true" />{issue}</span> : host}{label !== id ? <code className="fallback-id">{id}</code> : null}</span>
          </span>
          <span className="setting-control fallback-actions">
            <button type="button" className="icon-btn small" aria-label={`Move ${id} up`} data-tooltip="Move up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={12} aria-hidden="true" /></button>
            <button type="button" className="icon-btn small" aria-label={`Move ${id} down`} data-tooltip="Move down" disabled={index === chain.length - 1} onClick={() => move(index, 1)}><ArrowDown size={12} aria-hidden="true" /></button>
            <button type="button" className="icon-btn small danger-hover" aria-label={`Remove ${id}`} data-tooltip="Remove" data-tooltip-align="end" onClick={() => commit(chain.filter((item) => item !== id))}><Trash2 size={12} aria-hidden="true" /></button>
          </span>
        </li>;
      })}
    </ol> : <div className="settings-empty-row">
      <strong>No fallbacks yet</strong>
      <span>Without one, a failed model call ends the turn.</span>
    </div>}
    <Row label={<label htmlFor="fallback-model-add" className="setting-label">Add a model</label>} help={`Up to ${MAX_FALLBACK_MODELS}, tried in order.`}>
      <SelectMenu
        id="fallback-model-add"
        ariaLabel="Add a fallback model"
        value={undefined}
        placeholder={placeholder}
        options={options}
        disabled={atLimit || !options.length}
        onChange={(picked) => { if (picked && !atLimit) commit([...chain, picked]); }}
      />
    </Row>
    {syncError ? <Row label={<span className="field-help danger" role="alert">{syncError}</span>}>
      <button type="button" className="ghost-btn small" onClick={onRetry}>Retry</button>
    </Row> : null}
  </Group>;
}

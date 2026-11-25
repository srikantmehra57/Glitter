import { ArrowDown, ArrowUp, Trash2, TriangleAlert } from "lucide-react";
import { CHATGPT_PROVIDER_ID } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { humanizeModelLabel } from "../lib/format";
import { MAX_FALLBACK_MODELS, normalizeHarnessFallbacks } from "../lib/harnessFallbacks";
import { providerName, type ProviderEntry } from "../lib/providers";
import type { UserModelEntry } from "../lib/types";
import { AgentMark, ModelIcon } from "./AgentPicker";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { SectionHead, SettingRow } from "./SettingsSection";

/**
 * Settings → Models & providers: the ordered chain tried after a transient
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

  return <>
    <SectionHead
      title="Fallback models"
      help="For API providers and local models, Glitter tries the next model after a rate limit or outage. The fallback lasts for that turn."
    />
    <section className="settings-card" aria-label="Fallback models">
      <SettingRow
        label={<label htmlFor="fallback-model-add">Chain</label>}
        help="At most five models, tried in order. The CLI reads the same list."
      >
        <SelectMenu
          id="fallback-model-add"
          ariaLabel="Add a fallback model"
          value={undefined}
          placeholder={placeholder}
          options={options}
          disabled={atLimit || !options.length}
          onChange={(picked) => { if (picked && !atLimit) commit([...chain, picked]); }}
        />
      </SettingRow>
      {chain.length ? (
        <ol className="fallback-list">
          {chain.map((id, index) => {
            const slash = id.indexOf("/");
            const providerId = slash > 0 ? id.slice(0, slash) : undefined;
            const entry = entryMap.get(id);
            const host = providerName(providerId, customProviders);
            const disconnected = Boolean(configuredProviderIds && providerId && !configuredProviderIds.has(providerId));
            const missingFromLibrary = !entry;
            const label = humanizeModelLabel(id, entry?.displayName);
            const issue = disconnected ? "Provider disconnected" : missingFromLibrary ? "Not in your library" : null;
            return (
              <li key={id} className={issue ? "stale" : undefined}>
                <span className="fallback-rank" aria-hidden="true">{index + 1}</span>
                <ModelIcon modelId={id} providerId={providerId} size={18} badge hostName={host} fallback={<AgentMark size={18} />} />
                <span className="fallback-copy">
                  <span className="fallback-name">
                    <strong>{label}</strong>
                    <span className="fallback-provider">{host}</span>
                    {issue ? (
                      <span className="fallback-status warn">
                        <TriangleAlert size={11} aria-hidden="true" />
                        {issue}
                      </span>
                    ) : null}
                  </span>
                  {label !== id ? <span className="fallback-id">{id}</span> : null}
                </span>
                <span className="fallback-actions">
                  <button type="button" className="icon-btn small" aria-label={`Move ${id} up`} data-tooltip="Move up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={12} aria-hidden="true" /></button>
                  <button type="button" className="icon-btn small" aria-label={`Move ${id} down`} data-tooltip="Move down" disabled={index === chain.length - 1} onClick={() => move(index, 1)}><ArrowDown size={12} aria-hidden="true" /></button>
                  <button type="button" className="icon-btn small" aria-label={`Remove ${id}`} data-tooltip="Remove" onClick={() => commit(chain.filter((item) => item !== id))}><Trash2 size={12} aria-hidden="true" /></button>
                </span>
              </li>
            );
          })}
        </ol>
      ) : <p className="fallback-empty">No fallbacks configured. A failed model call ends the turn.</p>}
      {syncError ? (
        <div className="setting-row">
          <span className="field-help danger" role="alert">{syncError}</span>
          <button type="button" className="ghost-btn small" onClick={onRetry}>Retry</button>
        </div>
      ) : null}
    </section>
  </>;
}

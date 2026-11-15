/** Frozen upgrade receipt, not another set of live model-picker switches. */
export type ModelLibraryMigration = {
  models: string[];
  providers: string[];
  acknowledged: boolean;
};

export type ModelLibraryImport = {
  migration?: Pick<ModelLibraryMigration, "models" | "providers">;
  defaults?: string[];
};

const MAX_KEYS = 2_000;
const MAX_KEY_LENGTH = 600;

function keys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string =>
    typeof item === "string" && item.length > 0 && item.length <= MAX_KEY_LENGTH && !/[\u0000-\u001f]/.test(item),
  ))].slice(0, MAX_KEYS);
}

export function normalizeModelLibraryMigration(value: unknown): ModelLibraryMigration | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.models) || !Array.isArray(row.providers)) return undefined;
  return { models: keys(row.models), providers: keys(row.providers), acknowledged: row.acknowledged === true };
}

/** Read the old agent/provider/model key format before the settings loader retires it. */
export function modelLibraryMigrationFromSettings(saved: Record<string, unknown>): ModelLibraryMigration | undefined {
  const previous = normalizeModelLibraryMigration(saved.modelLibraryMigration);
  const hiddenModels = keys(saved.hiddenModels).filter((key) => key.split("|").length === 3);
  const hiddenProviders = keys(saved.hiddenProviders).filter((key) => key.includes(":"));
  if (!previous && !hiddenModels.length && !hiddenProviders.length) {
    const lists = [saved.hiddenModels, saved.hiddenProviders].filter((value) => value !== undefined);
    const unused = lists.length > 0 && lists.every((value) => Array.isArray(value) && value.length === 0);
    return { models: [], providers: [], acknowledged: Object.keys(saved).length === 0 || unused };
  }
  const models = new Set(previous?.models);
  const providers = new Set(previous?.providers);
  for (const key of hiddenModels) {
    const [agent, provider, model] = key.split("|");
    if (agent !== "harness" || !model) continue;
    const id = provider && !model.startsWith(`${provider}/`) ? `${provider}/${model}` : model;
    if (id.includes("/") && id.length <= MAX_KEY_LENGTH) models.add(id);
  }
  for (const key of hiddenProviders) {
    if (key.startsWith("harness:") && key.length > "harness:".length) providers.add(key.slice("harness:".length));
  }
  const changed = models.size !== previous?.models.length || providers.size !== previous?.providers.length;
  return { models: [...models].slice(0, MAX_KEYS), providers: [...providers].slice(0, MAX_KEYS), acknowledged: previous?.acknowledged === true && !changed };
}

/** Strip the UI acknowledgement before crossing the strict native DTO. */
export function modelLibraryExclusions(migration: ModelLibraryMigration | undefined): ModelLibraryImport["migration"] {
  return migration && (migration.models.length || migration.providers.length) ? { models: migration.models, providers: migration.providers } : undefined;
}

export function normalizeModelLibraryImport(value: unknown): ModelLibraryImport {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const row = value as Record<string, unknown>;
  const migration = normalizeModelLibraryMigration(row.migration);
  return {
    ...(migration ? { migration: modelLibraryExclusions(migration) } : {}),
    ...(Array.isArray(row.defaults) ? { defaults: keys(row.defaults).slice(0, 8) } : {}),
  };
}

export function excludedFromModelImports(migration: ModelLibraryImport["migration"], modelId: string, providerId: string): boolean {
  return Boolean(migration?.models.includes(modelId) || migration?.providers.includes(providerId));
}

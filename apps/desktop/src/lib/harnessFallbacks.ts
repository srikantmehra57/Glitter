/** Settings → Models & providers' ordered fallback chain, bounded like the host's list. */
export const MAX_FALLBACK_MODELS = 5;
export const FALLBACK_MODEL_LIMIT = 200;

export function normalizeHarnessFallbacks(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const id = entry.trim();
    if (!id || id.length > FALLBACK_MODEL_LIMIT || seen.has(id)) continue;
    seen.add(id);
    models.push(id);
    if (models.length >= MAX_FALLBACK_MODELS) break;
  }
  return models;
}

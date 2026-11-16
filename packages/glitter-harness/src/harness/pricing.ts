/**
 * Approximate first-party list prices, in USD per 1M tokens, recorded
 * 2026-11-16. Families are priced rather than individual releases, so a newer
 * model inherits its family's rate; a live catalog price or a user-entered
 * price always wins, and an unknown family stays unpriced rather than guessed.
 */
export type ModelPrice = { input?: string; output?: string; cached?: string; cacheWrite?: string; currency?: string | null };

type PriceLeg = "input" | "output" | "cached" | "cacheWrite";

type FamilyPrice = {
  match: RegExp;
  input: string;
  output: string;
  cached?: string;
  cacheWrite?: string;
};

const FIRST_PARTY = new Set(["anthropic", "openai", "google"]);

const ANTHROPIC: FamilyPrice[] = [
  { match: /opus/, input: "15", output: "75", cached: "1.5", cacheWrite: "18.75" },
  { match: /sonnet/, input: "3", output: "15", cached: "0.30", cacheWrite: "3.75" },
  { match: /haiku/, input: "1", output: "5", cached: "0.10", cacheWrite: "1.25" },
];

const OPENAI: FamilyPrice[] = [
  { match: /^gpt-5(?:\.\d+)?-pro/, input: "15", output: "120", cached: "1.50" },
  { match: /^gpt-5(?:\.\d+)?-mini/, input: "0.25", output: "2", cached: "0.025" },
  { match: /^gpt-5(?:\.\d+)?-nano/, input: "0.05", output: "0.40", cached: "0.005" },
  { match: /^gpt-5/, input: "1.25", output: "10", cached: "0.125" },
  { match: /^gpt-4\.1-mini/, input: "0.40", output: "1.60", cached: "0.10" },
  { match: /^gpt-4\.1-nano/, input: "0.10", output: "0.40", cached: "0.025" },
  { match: /^gpt-4\.1/, input: "2", output: "8", cached: "0.50" },
  { match: /^gpt-4o-mini/, input: "0.15", output: "0.60", cached: "0.075" },
  { match: /^gpt-4o/, input: "2.50", output: "10", cached: "1.25" },
  { match: /^o4-mini/, input: "1.10", output: "4.40", cached: "0.275" },
  { match: /^o3/, input: "2", output: "8", cached: "0.50" },
];

const GOOGLE: FamilyPrice[] = [
  { match: /^gemini-.*-flash-lite/, input: "0.10", output: "0.40", cached: "0.025" },
  { match: /^gemini-.*-flash/, input: "0.30", output: "2.50", cached: "0.075" },
  { match: /^gemini-.*-pro/, input: "1.25", output: "10", cached: "0.31" },
];

const TABLES: Record<string, FamilyPrice[]> = { anthropic: ANTHROPIC, openai: OPENAI, google: GOOGLE };

/** The built-in family price for a first-party model, or null when unknown. */
export function builtInPrice(providerId: string, model: string): ModelPrice | null {
  if (!FIRST_PARTY.has(providerId)) return null;
  const id = model.trim().toLowerCase();
  if (!id) return null;
  const family = TABLES[providerId]?.find((row) => row.match.test(id));
  if (!family) return null;
  return {
    input: family.input,
    output: family.output,
    ...(family.cached ? { cached: family.cached } : {}),
    ...(family.cacheWrite ? { cacheWrite: family.cacheWrite } : {}),
    currency: "USD",
  };
}

function set(value: string | null | undefined): value is string {
  return value != null && value.trim() !== "";
}

/**
 * A user's per-leg prices win over a catalog row's, while cached legs (which a
 * user price does not carry) fall back to the catalog. Null when neither side
 * prices anything.
 */
export function mergeModelCost(primary: ModelPrice | null | undefined, fallback: ModelPrice | null | undefined): ModelPrice | null {
  if (!primary && !fallback) return null;
  const leg = (key: PriceLeg): string | undefined => set(primary?.[key]) ? primary![key] : set(fallback?.[key]) ? fallback![key] : undefined;
  const input = leg("input");
  const output = leg("output");
  const cached = leg("cached");
  const cacheWrite = leg("cacheWrite");
  if (input == null && output == null && cached == null && cacheWrite == null) return null;
  const currency = set(primary?.currency) ? primary!.currency : set(fallback?.currency) ? fallback!.currency : "USD";
  return {
    ...(input != null ? { input } : {}),
    ...(output != null ? { output } : {}),
    ...(cached != null ? { cached } : {}),
    ...(cacheWrite != null ? { cacheWrite } : {}),
    currency,
  };
}

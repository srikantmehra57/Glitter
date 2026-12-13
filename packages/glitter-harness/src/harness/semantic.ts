/**
 * Local semantic code search (D4.8): a repository map with lexical embeddings.
 *
 * `grep` answers "where does this exact pattern occur"; this answers "where is
 * the thing about X described in words" — over a workspace too large to read,
 * with none of the exact strings known in advance. The index is built fresh
 * from the files `walk` yields (the same `.gitignore`-aware walk `grep` and
 * `list_files` use, so ignored and binary files never enter it), every token
 * is local, no provider is called, and nothing is persisted: a stale index
 * returned as current would be worse than a fresh, slightly slower scan.
 *
 * Ranking is TF-IDF cosine over a split-token vocabulary — identifiers are
 * camelCase- and snake-split so "retryConnection" matches the query
 * "connection retry" — plus a path match, which is how repositories actually
 * name their modules. It is deliberately not a neural embedding: it needs no
 * model download, no network and no spend, and a query term the corpus never
 * uses simply scores zero instead of a confident near-miss.
 */

/** A file reduced to the lines that carry its meaning, for ranking and snippets. */
export type SemanticDocument = {
  /** Workspace-relative path, forward slashes. */
  path: string;
  /** 1-based line numbers and their trimmed text (≤300 chars), in file order. */
  lines: Array<{ line: number; text: string }>;
  /** Token counts over the path and the lines considered. */
  termFreq: Map<string, number>;
  length: number;
};

/** One ranked hit: the file, the score that put it here, and its best excerpt. */
export type SemanticHit = { path: string; score: number; lines: Array<{ line: number; text: string }> };

/** Scores at or below this are a file that shares a stopword, not an answer. */
const MIN_SCORE = 0.01;
/** Lines kept per file for ranking; a file's tail cannot outrank its head. */
const MAX_RANK_LINES = 400;
/** Lines kept per file for the excerpt, and the most per hit. */
const MAX_SNIPPET_LINES = 3;
const SNIPPET_CHARS = 300;
/** Path tokens count this much against body tokens: `auth/login.ts` is about login. */
const PATH_WEIGHT = 3;
/** The whole index is rebuilt per call; past this many files the map stops at a note, not a freeze. */
export const SEMANTIC_MAX_FILES = 20_000;

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it", "of", "on", "or",
  "that", "the", "this", "to", "with", "you", "your",
]);

/**
 * Split text into index terms: lowercase runs of letters and digits, with
 * camelCase and snake_case boundaries also kept as their parts, so
 * `retryConnection` indexes as `retryconnection`, `retry` and `connection`.
 * Underscores, dots and dashes separate. Short and stopword terms drop out —
 * they cannot rank anything, and the vocabulary is a memory bound.
 */
export function tokenize(text: string): string[] {
  const terms: string[] = [];
  for (const run of text.match(/[A-Za-z0-9]+(?:[_.-][A-Za-z0-9]+)*/g) ?? []) {
    const parts = run
      .split(/[_.-]+/)
      .flatMap((piece) => piece.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(" "));
    for (const part of parts) {
      const term = part.toLowerCase();
      if (term.length >= 2 && !STOPWORDS.has(term)) terms.push(term);
    }
    if (parts.length > 1) terms.push(run.replace(/[_.-]/g, "").toLowerCase());
  }
  return terms;
}

function termFreqOf(tokens: readonly string[], weight = 1): Map<string, number> {
  const freq = new Map<string, number>();
  for (const token of tokens) freq.set(token, (freq.get(token) ?? 0) + weight);
  return freq;
}

/**
 * Reduce one file's text to a document. Blank lines and very long lines are
 * dropped (a minified bundle has no ranking lines worth ranking), as is a
 * leading `#!` line. Lines past `MAX_RANK_LINES` stop contributing, which
 * bounds both memory and the excerpt.
 */
export function semanticDocument(path: string, text: string): SemanticDocument {
  const lines: SemanticDocument["lines"] = [];
  const raw = text.split("\n");
  for (let index = 0; index < raw.length && lines.length < MAX_RANK_LINES; index += 1) {
    const trimmed = raw[index].trim();
    if (!trimmed || trimmed.length > 1000 || (index === 0 && trimmed.startsWith("#!"))) continue;
    lines.push({ line: index + 1, text: trimmed.slice(0, SNIPPET_CHARS) });
  }
  const termFreq = termFreqOf(tokenize(path), PATH_WEIGHT);
  let length = termFreq.size * PATH_WEIGHT;
  for (const { text: line } of lines) {
    for (const term of tokenize(line)) {
      termFreq.set(term, (termFreq.get(term) ?? 0) + 1);
      length += 1;
    }
  }
  return { path, lines, termFreq, length: Math.max(length, 1) };
}

/** IDF of every term in the corpus: log((N + 1)/(df) + 1), so a term in every file weighs ~nothing. */
function idfOf(docs: readonly SemanticDocument[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const doc of docs) for (const term of doc.termFreq.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  const idf = new Map<string, number>();
  for (const [term, count] of df) idf.set(term, Math.log((docs.length + 1) / (count + 1) + 1) + 1);
  return idf;
}

/** Best `MAX_SNIPPET_LINES` lines of a document by query-term density, in file order. */
function snippetOf(doc: SemanticDocument, queryTerms: ReadonlySet<string>): SemanticHit["lines"] {
  const scored = doc.lines
    .map((line) => ({ line, hits: tokenize(line.text).filter((term) => queryTerms.has(term)).length }))
    .filter((entry) => entry.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.line.line - b.line.line)
    .slice(0, MAX_SNIPPET_LINES);
  return scored.map(({ line }) => line).sort((a, b) => a.line - b.line);
}

/**
 * Rank documents against a natural-language query by TF-IDF cosine, with the
 * path sketch above. A query with no terms, or a corpus with no document
 * scoring above `MIN_SCORE`, ranks nothing — the caller says so rather than
 * presenting stopword neighbours as answers.
 */
export function rankSemantic(docs: readonly SemanticDocument[], query: string, limit: number): SemanticHit[] {
  const queryFreq = termFreqOf(tokenize(query));
  const queryTerms = new Set(queryFreq.keys());
  if (!queryTerms.size || !docs.length) return [];
  const idf = idfOf(docs);
  // Query vector, normalised once. A term absent from the corpus keeps weight
  // 1 so it lengthens the vector (and so lowers every cosine) instead of vanishing.
  const queryVector = new Map<string, number>();
  let queryNorm = 0;
  for (const [term, count] of queryFreq) {
    const weight = (1 + Math.log(count)) * (idf.get(term) ?? 1);
    queryVector.set(term, weight);
    queryNorm += weight * weight;
  }
  queryNorm = Math.sqrt(queryNorm) || 1;
  const hits: SemanticHit[] = [];
  for (const doc of docs) {
    let dot = 0;
    let docNorm = 0;
    for (const [term, count] of doc.termFreq) {
      const weight = (1 + Math.log(count)) * (idf.get(term) ?? 1);
      docNorm += weight * weight;
      const queryWeight = queryVector.get(term);
      if (queryWeight) dot += weight * queryWeight;
    }
    const score = dot / (Math.sqrt(docNorm) * queryNorm || 1);
    if (score <= MIN_SCORE) continue;
    hits.push({ path: doc.path, score, lines: snippetOf(doc, queryTerms) });
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return hits.slice(0, Math.max(0, limit));
}

/**
 * The repository map: a bounded, ranked sketch of the codebase for a query —
 * one line per hit file, its score, and the map of its directory. This is the
 * "repository map" half of D4.8: the shape of a large codebase around a
 * question, without reading any of it in full.
 */
export function repositoryMap(hits: readonly SemanticHit[], query: string): string {
  if (!hits.length) return `No files match "${query}" semantically. Try different words, or use grep for an exact pattern.`;
  const rows = hits.map((hit) => `${hit.path} (${hit.score.toFixed(2)})`);
  const dirs = [...new Set(hits.map((hit) => hit.path.split("/").slice(0, -1).join("/") || "."))].sort();
  return [
    `${hits.length} file${hits.length === 1 ? "" : "s"} ranked for "${query}" (local lexical search, not exact matches):`,
    ...rows,
    `Directories: ${dirs.join(", ")}`,
  ].join("\n");
}

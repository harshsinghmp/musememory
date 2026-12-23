/**
 * T-616: Zero-content search abstention.
 *
 * For a non-empty text query, a memory row must carry a positive content-similarity
 * signal (content/title/graph-symbol lexical overlap, an explicit query file-path
 * match, or a caller-supplied dense semantic score clearing the existing scorer
 * gate). Recency, salience/importance, reinforcement, project tags, or task
 * context cannot by themselves admit a row.
 *
 * IMPORTANT: This removes zero-content matches only. It is NOT a calibrated
 * confidence threshold.
 */
import type { MemoryEntry } from "../types.ts";
import { STOPWORDS, tokenize } from "./scoring.ts";

export const INSUFFICIENT_EVIDENCE_REASON = "insufficient_evidence" as const;
export const INSUFFICIENT_EVIDENCE_MESSAGE =
  "No matches: there is not enough evidence for this query.";
export const INSUFFICIENT_EVIDENCE_HINT =
  "Try fewer or different words, or list recent entries with `memory recall --recent`.";
export const INSUFFICIENT_EVIDENCE_TEXT =
  `${INSUFFICIENT_EVIDENCE_MESSAGE}\n${INSUFFICIENT_EVIDENCE_HINT}`;

/**
 * Matches the existing dense-embedding noise floor in `computeFactors`
 * (`src/retrieval/scoring.ts`). Reused rather than inventing a new threshold.
 */
const EXISTING_SEMANTIC_GATE = 0.3;

const contentTokenCache = new WeakMap<MemoryEntry, Set<string>>();

/** Minimal ASCII trailing-`s` singular/plural fold (e.g. `connections` -> `connection`). */
function foldSimplePlural(token: string): string {
  const lower = token.toLowerCase();
  if (lower.length > 4 && lower.endsWith("s") && !lower.endsWith("ss")) {
    return lower.slice(0, -1);
  }
  return lower;
}

function getContentTokenSet(entry: MemoryEntry): Set<string> {
  let set = contentTokenCache.get(entry);
  if (!set) {
    const graphSymbols = (entry.graph?.symbol_names ?? []).join(" ");
    // Intentionally excludes `entry.project` and `entry.tags` so project-tag
    // overlap alone cannot masquerade as content evidence.
    const raw = tokenize(`${entry.content ?? ""} ${entry.title ?? ""} ${graphSymbols}`);
    set = new Set<string>();
    for (const t of raw) {
      set.add(t.toLowerCase());
      set.add(foldSimplePlural(t));
    }
    contentTokenCache.set(entry, set);
  }
  return set;
}

export interface ContentSimilarityOptions {
  /** Precomputed dense semantic score (from an external embedder), if available. */
  semanticScore?: number;
}

/**
 * Returns `true` when `entry` carries at least one positive content-similarity
 * signal for `queryTokens`. Empty `queryTokens` always returns `true` so
 * list/browse mode is unchanged.
 *
 * This removes zero-content matches only; it is not a calibrated confidence
 * threshold.
 */
export function hasContentSimilaritySignal(
  entry: MemoryEntry,
  queryTokens: string[],
  options: ContentSimilarityOptions = {},
): boolean {
  if (queryTokens.length === 0) return true;

  if (options.semanticScore !== undefined && options.semanticScore >= EXISTING_SEMANTIC_GATE) {
    return true;
  }

  const lowerTokens = queryTokens.map((t) => t.toLowerCase());
  const nonStop = lowerTokens.filter((t) => !STOPWORDS.has(t));
  const checkTokens = nonStop.length > 0 ? nonStop : lowerTokens;

  const contentTokens = getContentTokenSet(entry);
  for (const t of checkTokens) {
    if (contentTokens.has(t) || contentTokens.has(foldSimplePlural(t))) {
      return true;
    }
  }

  // Explicit file-path tokens typed in the query (not caller task context such
  // as activeFilePath) count when they match recorded affected_paths or evidence.
  const hasPathToken = lowerTokens.some((t) => t.includes("/") || /\.(ts|js|py)$/.test(t));
  if (hasPathToken) {
    const paths: string[] = [];
    for (const p of entry.graph?.affected_paths ?? []) paths.push(p.toLowerCase());
    for (const ev of entry.evidence ?? []) if (ev.source) paths.push(ev.source.toLowerCase());
    for (const token of lowerTokens) {
      if (token.includes("/") || /\.(ts|js|py)$/.test(token)) {
        if (paths.some((p) => p.includes(token))) return true;
      }
    }
  }

  return false;
}

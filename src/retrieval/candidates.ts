/**
 * Issue #506 (refactor half): the candidate stage — the lexical (FTS5/BM25) ∪
 * semantic (sqlite-vec KNN) over-fetch window that both the `prefilter` option
 * and `hybridSearch` draw from. Moved verbatim out of `src/retrieval.ts`; the
 * facade re-exports it and neither entry point changes how it is called.
 *
 * The embedder is still required lazily: `src/vector.ts` imports `tokenize`
 * from the facade, so a static import here would close a module cycle.
 */
import type { Store } from "../store.ts";
import type { MemoryEntry } from "../types.ts";
import { getMemoriesByIds, searchMemoriesFts } from "../sqlite.ts";
import { getVecIndex, vecCount, vecKnn } from "../vector/vec-index.ts";

/** Issue #502: candidates pulled per query before the gates narrow the page. */
const PREFILTER_OVERFETCH_MULTIPLIER = 20;
const PREFILTER_MIN_CANDIDATES = 200;

/**
 * Issue #502 / #498: gather the lexical ∪ semantic candidate rows — the
 * `prefilter` stage's pool, and now also the opt-in `candidateSource: "union"`
 * stage of `hybridSearch`.
 *
 * Candidate generation is deliberately permissive: both retrievers are asked
 * for superseded and conflicted rows as well, because every lifecycle,
 * project, veracity and read-path gate still runs afterwards — inside
 * `narrow()` on the `queryContext` path, and in `passesRowFilter` /
 * `gateFusedResults` on the hybrid path. THE RETURNED ROWS ARE NOT SERVABLE
 * AS-IS: superseded, conflicted, archived, expired, cross-project and
 * untrusted entries are all included on purpose. What this function must NOT
 * do is drop a memory the gates would have kept — which is exactly the recall
 * risk the option is opt-in for.
 *
 * Duplicate ids across the two retrievers are collapsed, so a row both
 * retrievers surfaced is returned once.
 *
 * Returns an empty array when no index can answer, which is what makes the
 * caller fall back to the full-store scan.
 */
export function collectUnionCandidates(store: Store, query: string, limit: number): MemoryEntry[] {
  const overfetch = Math.max(
    Math.floor(limit * PREFILTER_OVERFETCH_MULTIPLIER),
    PREFILTER_MIN_CANDIDATES,
  );
  const ids = new Set<string>();

  // 1. FTS5/BM25 lexical candidates.
  if (store.db) {
    try {
      const hits = searchMemoriesFts(store.db, query, {
        limit: overfetch,
        includeSuperseded: true,
        includeConflicted: true,
      });
      for (const hit of hits) ids.add(hit.entry.id);
    } catch {}
  }

  // 2. vec0 KNN semantic candidates, when the sqlite-vec index is live.
  //
  // The embedder is loaded lazily on purpose: `vector.ts` imports `tokenize`
  // from this module, so a static import here would close a module cycle at
  // evaluation time. An absent or empty vec0 table simply contributes nothing
  // — no backfill, because a read path must not write (#497 made the backfill
  // a first-search side effect of hybridSearch, not of recall).
  try {
    const vector = require("../vector.ts") as typeof import("../vector.ts");
    const vec = getVecIndex(store.db ?? null, vector.DIMS);
    if (vec && vecCount(vec) > 0) {
      for (const hit of vecKnn(vec, vector.embed(query), overfetch)) ids.add(hit.id);
    }
  } catch {}

  if (!store.db || ids.size === 0) return [];
  return getMemoriesByIds(store.db, [...ids]);
}

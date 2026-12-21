import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Store } from "./store.ts";
import { list } from "./store.ts";
import { gateCandidates } from "./orchestrator/freshness.ts";
import { collectUnionCandidates, sortCandidates, tokenize, safeMax } from "./retrieval.ts";
import { sanitizeSearchQuery } from "./retrieval/query_sanitize.ts";
import { rowGateVerdict, trustGateVerdict } from "./retrieval/serving.ts";
import { softOrFusion } from "./retrieval/ranking.ts";
import { startSpan } from "./observability/trace.ts";
import { buildFusionExplain, type HitExplain } from "./retrieval/explain.ts";
import { hasContentSimilaritySignal } from "./retrieval/search_abstention.ts";
import {
  type RrfConfig,
  type RrfVariant,
  RRF_PRESETS,
  calculateRrfItemScore,
  resolveRrfConfig,
} from "./retrieval/rrf.ts";
import type { MemoryEntry, VeracityClass } from "./types.ts";
import type { SqliteDatabase } from "./sqlite.ts";
import { getContentGeneration } from "./sqlite.ts";
import { getSettings } from "./settings/loader.ts";
import { cosineTopK } from "./native/index.ts";
import { DIMS, embed, cosineSimilarity } from "./retrieval/trigram.ts";
import {
  getVecIndex,
  vecCount,
  vecDelete,
  vecKnn,
  vecMetaGet,
  vecMetaSet,
  vecUpsert,
  vecUpsertMany,
  type VecIndex,
} from "./vector/vec-index.ts";

export { DIMS, embed, cosineSimilarity } from "./retrieval/trigram.ts";

/** BM25 parameters (standard defaults). */
const K1 = 1.5;
const B = 0.75;

export interface IndexedEntry {
  /** L2-normalized hashed trigram embedding. */
  vector: number[];
  /** Term frequencies over word tokens. */
  tf: Record<string, number>;
  /** Total term count (for BM25 length normalization). */
  len?: number;
  magnitude?: number;
  tokens?: string[];
}

export interface VectorIndex {
  version: 1;
  updated_at?: string;
  dimension?: number;
  entries: Record<string, IndexedEntry>;
}

export function indexFilePath(memoryDir: string): string {
  return join(memoryDir, "index.json");
}

export function termFrequencies(text: string): { tf: Record<string, number>; len: number } {
  const tf: Record<string, number> = {};
  let len = 0;
  for (const t of tokenize(text)) {
    tf[t] = (tf[t] ?? 0) + 1;
    len++;
  }
  return { tf, len };
}

/** The exact text a memory is indexed by: title, body and tags. */
export function indexedText(entry: Pick<MemoryEntry, "title" | "content" | "tags">): string {
  return `${entry.title} ${entry.content} ${(entry.tags ?? []).join(" ")}`;
}

/** Build a full index over the store. ponytail: O(n) full rebuild every time — fine to ~10k entries; switch to incremental per-entry upserts if stores grow past that. */
export function rebuildIndex(store: Store): VectorIndex {
  const index: VectorIndex = { version: 1, updated_at: new Date().toISOString(), entries: {} };
  for (const e of list(store)) {
    const text = indexedText(e);
    const { tf, len } = termFrequencies(text);
    index.entries[e.id] = { vector: embed(text), tf, len };
  }
  return index;
}

export function saveIndex(index: VectorIndex, memoryDir: string): void {
  if (!existsSync(memoryDir)) mkdirSync(memoryDir, { recursive: true });
  writeFileSync(indexFilePath(memoryDir), JSON.stringify(index), "utf8");
}

/**
 * Issue #497 — portability surface. `index.json` is no longer a read path: it is
 * an export/snapshot a human (or another tool) can inspect, diff or carry to a
 * store that cannot load the extension. Regenerating it is always safe because
 * every field is derived from the entries themselves.
 */
export function exportVectorSnapshot(store: Store, memoryDir: string): VectorIndex {
  const index = rebuildIndex(store);
  saveIndex(index, memoryDir);
  return index;
}

/**
 * Issue #497 — is a vector index actually usable for this store?
 * True when the vec0 table holds rows, or when the JSON snapshot exists.
 * Callers use this to gate the hybrid path without knowing which backend won.
 */
export function hasVectorIndex(store: Store, memoryDir: string): boolean {
  const vec = getVecIndex(store.db ?? null, DIMS);
  if (vec && vecCount(vec) > 0) return true;
  return existsSync(indexFilePath(memoryDir));
}

/**
 * Issue #497 — how many vectors the active backend holds, or null when there is
 * no index at all. Lets callers detect a stale index without loading index.json.
 */
export function vectorIndexSize(store: Store, memoryDir: string): number | null {
  const vec = getVecIndex(store.db ?? null, DIMS);
  if (vec) {
    const count = vecCount(vec);
    if (count > 0) return count;
  }
  const index = loadIndex(memoryDir);
  return index ? Object.keys(index.entries).length : null;
}

/**
 * T-304 / Issue #497: keep the vector index in step with one written entry.
 *
 * With the extension loaded this is a single `vec0` upsert and `index.json` is
 * left alone (it is a snapshot, not the read path). Without it, the previous
 * read-modify-write of `index.json` runs unchanged — the fallback stays
 * functional rather than becoming a second-class crash path.
 */
export function upsertIndexEntry(entry: MemoryEntry, memoryDir: string, db?: SqliteDatabase | null): boolean {
  const vec = getVecIndex(db, DIMS);
  if (vec && vecUpsert(vec, entry.id, embed(indexedText(entry)))) return true;

  const p = indexFilePath(memoryDir);
  if (!existsSync(p)) return false;
  try {
    const index = loadIndex(memoryDir);
    if (!index) return false;
    const text = indexedText(entry);
    const { tf, len } = termFrequencies(text);
    index.entries[entry.id] = { vector: embed(text), tf, len };
    index.updated_at = new Date().toISOString();
    saveIndex(index, memoryDir);
    return true;
  } catch {
    return false;
  }
}

/**
 * T-304 / Issue #497: drop one entry's vector on delete or tombstone.
 * vec0 mode deletes the row and does not rewrite the JSON snapshot.
 */
export function removeIndexEntry(id: string, memoryDir: string, db?: SqliteDatabase | null): boolean {
  const vec = getVecIndex(db, DIMS);
  let removedFromVec = false;
  if (vec) removedFromVec = vecDelete(vec, id);

  const p = indexFilePath(memoryDir);
  if (!existsSync(p)) return removedFromVec;
  try {
    const index = loadIndex(memoryDir);
    if (!index || !index.entries[id]) return removedFromVec;
    // vec0 owns the live index; the JSON file is a snapshot and is left as-is.
    if (vec) return removedFromVec;
    delete index.entries[id];
    index.updated_at = new Date().toISOString();
    saveIndex(index, memoryDir);
    return true;
  } catch {
    return removedFromVec;
  }
}

export function loadIndex(memoryDir: string): VectorIndex | null {
  const p = indexFilePath(memoryDir);
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8")) as VectorIndex;
    return parsed.version === 1 ? parsed : null;
  } catch {
    return null;
  }
}

/** Classic BM25 of the query against one indexed entry, given corpus stats. */
export function bm25Score(queryTf: Record<string, number>, entry: Pick<IndexedEntry, "tf" | "len">, idf: Record<string, number>, avgLen: number): number {
  let score = 0;
  for (const [term, qCount] of Object.entries(queryTf)) {
    const f = entry.tf[term];
    if (!f) continue;
    const idfTerm = idf[term] ?? 0;
    score += idfTerm * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * ((entry.len ?? 0) / Math.max(1, avgLen)))));
    void qCount;
  }
  return score;
}

interface IdfCacheEntry {
  updated_at?: string;
  count: number;
  result: { idf: Record<string, number>; avgLen: number };
}

const idfCache = new WeakMap<VectorIndex, IdfCacheEntry>();

export function inverseDocumentFrequencies(index: VectorIndex): { idf: Record<string, number>; avgLen: number } {
  const cached = idfCache.get(index);
  const entryCount = Object.keys(index.entries).length;
  if (cached && cached.updated_at === index.updated_at && cached.count === entryCount) {
    return cached.result;
  }

  const total = entryCount || 1;
  const df: Record<string, number> = {};
  let lenSum = 0;
  for (const e of Object.values(index.entries)) {
    lenSum += e.len ?? 0;
    for (const term of Object.keys(e.tf)) df[term] = (df[term] ?? 0) + 1;
  }
  const idf: Record<string, number> = {};
  for (const [term, count] of Object.entries(df)) {
    idf[term] = Math.log(1 + (total - count + 0.5) / (count + 0.5));
  }
  const result = { idf, avgLen: lenSum / total };
  idfCache.set(index, {
    updated_at: index.updated_at,
    count: entryCount,
    result,
  });
  return result;
}

export interface HybridResult {
  entry: MemoryEntry;
  score: number;
  cosine: number;
  bm25: number;
  /** T-615: Per-signal breakdown when `explain: true`. */
  explain?: HitExplain;
}

export interface HybridSearchOptions {
  limit?: number;
  /** Restrict candidate rows to this project (undefined = cross-project search). */
  project?: string;
  includeSuperseded?: boolean;
  /** T-405: include conflicted rows in hybrid search candidates (excluded by default). */
  includeConflicted?: boolean;
  includeArchived?: boolean;
  includeExpired?: boolean;
  /** Clock for expiry evaluation; defaults to Date.now(). */
  now?: number;
  /** Fusion strategy: 'linear' (default for legacy compatibility), 'soft_or' (T-114), or 'rrf' (T-120). */
  fusion?: "linear" | "soft_or" | "rrf";
  /** T-120: RRF configuration when fusion === 'rrf'. */
  rrfConfig?: RrfConfig;
  /** T-120: A/B variant for RRF presets ('A'/'control' vs 'B'/'treatment'). */
  rrfVariant?: RrfVariant;
  /**
   * GAP-3 safety parity with `get_context`: serve memories whose code anchors
   * have drifted from the live workspace (default false — they are withheld and
   * therefore cannot occupy a result slot). The gate itself stamps the
   * provenance warning on the entries it returns, so nothing is duplicated here.
   */
  includeDrifted?: boolean;
  /**
   * Workspace root the freshness gate resolves cited file paths against.
   * Defaults to the repo that owns the store: `dirname(store.memoryDir ?? memoryDir)`.
   */
  workspaceRoot?: string;
  /**
   * T-075 parity with `get_context`: serve memories whose provenance is
   * `untrusted` (default false — withheld, so they cannot occupy a slot).
   */
  includeUntrusted?: boolean;
  /**
   * T-089 parity with `get_context`: minimum provenance veracity, given either
   * as a class name or as its numeric weight. Undefined means no filter, exactly
   * as `queryContext` treats it.
   */
  minVeracity?: number | VeracityClass;
  /**
   * Issue #498: where candidate ROWS come from before scoring.
   *
   * - `"vec"` (default, unchanged behaviour): the vec0 KNN query when the
   *   extension is live, else the whole `index.json`/cosine scan. A memory the
   *   vector index never received — no index.json row, no `memory_vec` row —
   *   simply cannot be a candidate.
   * - `"union"`: the lexical ∪ semantic union gathered by
   *   `collectUnionCandidates` (FTS5/BM25 hits plus vec0 KNN hits), scored with
   *   the same cosine + BM25 inputs the index path uses. A row a lexical match
   *   reaches but the vector index never saw now competes for a slot.
   *
   * Opt-in because the union narrows the corpus to an over-fetch window
   * instead of scanning it: on a store where neither index surfaces a memory
   * the full scan would have ranked, the union cannot either.
   */
  candidateSource?: "vec" | "union";
  /**
   * Issue #498: which scorer ranks the candidate rows.
   *
   * - `"fusion"` (default, unchanged behaviour): this module's own fusion of two
   *   signals — cosine similarity and BM25 — via `fuseCandidates` (linear,
   *   soft-OR or RRF).
   * - `"additive"`: `sortCandidates` from `src/retrieval.ts` — the ONE additive
   *   multi-factor scorer `queryContext` uses (recency, lexical overlap,
   *   project/type/tag affinity, veracity, access history, … assembled by
   *   `computeFactors`), including its `conditionalRerank` tie-break pass. No
   *   factor math is duplicated here; this path only supplies rows and maps the
   *   result back to `HybridResult`.
   *
   * Opt-in because the two modes trade cost against quality in opposite
   * directions. `"fusion"` is index-bounded: it only scores what `vec0` (or the
   * `index.json` scan) produced. `"additive"` mirrors `queryContext`'s cost
   * profile — it is a FULL-STORE path, scoring every row `list(store)` returns —
   * unless `candidateSource: "union"` narrows the pool to the FTS5 ∪ vec0
   * over-fetch window. Neither mode changes the servability gates: the row gate
   * still runs before scoring and `gateFusedResults` (trust + freshness) still
   * runs before the page is cut.
   */
  scoring?: "fusion" | "additive";
  /** T-615: Attach deterministic per-signal score breakdowns without changing ranking. */
  explain?: boolean;
  /**
   * T-616: For non-empty queries, drop rows with zero content-similarity signal
   * (excluding project/tags and task context) before `limit` is applied.
   */
  requireContentMatch?: boolean;
}

/**
 * Row-level lifecycle/project gate (T-303). Applied to candidate rows BEFORE fusion so
 * superseded/archived/expired and cross-project entries never influence ranking or context.
 *
 * Issue #498 (refactor half): the decision itself is `rowGateVerdict` in
 * `src/retrieval/serving.ts` — ONE implementation shared with `queryContext`'s
 * `narrow()`, so the two paths cannot drift apart again. Placement is unchanged
 * and load-bearing: pre-fusion, so a gated row never reaches `maxBm25`.
 */
function passesRowFilter(entry: MemoryEntry, o: HybridSearchOptions, now: number): boolean {
  return rowGateVerdict(entry, {
    project: o.project,
    includeSuperseded: o.includeSuperseded,
    includeConflicted: o.includeConflicted,
    includeArchived: o.includeArchived,
    includeExpired: o.includeExpired,
    now,
  }).served;
}

/**
 * Issue #497: raw scored candidate, backend-agnostic. Both the vec0 KNN path and
 * the JSON/cosine fallback produce these, so fusion has exactly one implementation.
 */
interface ScoredCandidate {
  entry: MemoryEntry;
  cosine: number;
  bm25: number;
}

/** BM25 corpus statistics derived from entry text, keyed per store generation. */
interface CorpusStatistics {
  generation: number;
  signature: number;
  idf: Record<string, number>;
  avgLen: number;
  byId: Map<string, { tf: Record<string, number>; len: number }>;
}

const corpusCache = new WeakMap<Store, CorpusStatistics>();

function entriesSignature(entries: MemoryEntry[]): number {
  let h = 0x811c9dc5;
  for (const entry of entries) {
    const s = `${entry.id}:${entry.updated_at}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return h >>> 0;
}

/**
 * Issue #497: the lexical half of hybrid search needs term frequencies for every
 * entry. In vec0 mode there is no index.json to read them from, so they are
 * derived from the entries and cached per (store, content generation).
 */
function corpusStatistics(store: Store, entries: MemoryEntry[]): CorpusStatistics {
  const generation = store.db ? getContentGeneration(store.db) : -1;
  const signature = entriesSignature(entries);
  const cached = corpusCache.get(store);
  if (cached && cached.generation === generation && cached.signature === signature) return cached;

  const byId = new Map<string, { tf: Record<string, number>; len: number }>();
  const df: Record<string, number> = {};
  let lenSum = 0;
  for (const entry of entries) {
    const { tf, len } = termFrequencies(indexedText(entry));
    byId.set(entry.id, { tf, len });
    lenSum += len;
    for (const term of Object.keys(tf)) df[term] = (df[term] ?? 0) + 1;
  }
  const total = entries.length || 1;
  const idf: Record<string, number> = {};
  for (const [term, count] of Object.entries(df)) {
    idf[term] = Math.log(1 + (total - count + 0.5) / (count + 0.5));
  }
  const result: CorpusStatistics = { generation, signature, idf, avgLen: lenSum / total, byId };
  corpusCache.set(store, result);
  return result;
}

const BACKFILL_META_KEY = "backfill_v1";
/** Candidates pulled from vec0 before the lifecycle/project gates narrow the page. */
const KNN_MIN_WINDOW = 256;
const KNN_OVERFETCH = 4;

/**
 * Issue #497: one-time lazy backfill. A store that predates the vec0 table (or
 * was written while the extension was unavailable) has rows but no vectors; the
 * first search builds them from the stored content. Writes never wait for this.
 */
export function ensureVecBackfill(vec: VecIndex, entries: MemoryEntry[]): boolean {
  if (vecMetaGet(vec, BACKFILL_META_KEY) === "done") return false;
  if (entries.length === 0) return false;
  const rows = entries.map((entry) => ({ id: entry.id, vector: embed(indexedText(entry)) }));
  vecUpsertMany(vec, rows);
  if (vecCount(vec) >= rows.length) vecMetaSet(vec, BACKFILL_META_KEY, "done");
  return true;
}

/** vec0 candidate generation: KNN, then the same row gates the JSON path applies. */
function scoreVecCandidates(
  store: Store,
  vec: VecIndex,
  entries: MemoryEntry[],
  qVec: number[],
  qTf: Record<string, number>,
  options: HybridSearchOptions,
  now: number,
  total: number,
  limit: number,
): ScoredCandidate[] {
  const k = Math.min(total, Math.max(limit * KNN_OVERFETCH, KNN_MIN_WINDOW));
  const hits = vecKnn(vec, qVec, k);
  if (hits.length === 0) return [];

  const { idf, avgLen, byId } = corpusStatistics(store, entries);
  const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
  const scored: ScoredCandidate[] = [];
  for (const hit of hits) {
    const entry = entriesById.get(hit.id);
    // A vector can outlive its row (hard delete, tombstone, another writer):
    // the entry is the authority, exactly as the JSON path treated `byId`.
    if (!entry || !passesRowFilter(entry, options, now)) continue;
    const stats = byId.get(hit.id);
    if (!stats) continue;
    // vec0's cosine distance is `1 - cosine similarity`, the same number the
    // fallback computes with cosineSimilarity() (float32-rounded).
    const cosine = 1 - hit.distance;
    scored.push({ entry, cosine, bm25: bm25Score(qTf, stats, idf, avgLen) });
  }
  return scored;
}

/**
 * Issue #498: the opt-in `candidateSource: "union"` scorer.
 *
 * The rows come from `collectUnionCandidates` — FTS5/BM25 hits unioned with the
 * vec0 KNN hits, widened by the same `max(limit*20, 200)` over-fetch `queryContext`
 * uses for its prefilter. That pool deliberately still contains superseded,
 * conflicted, cross-project and expired rows; the row gate below is what makes
 * the pool servable, and it runs BEFORE scoring so a gated row never reaches
 * `maxBm25` — exactly the placement `scoreVecCandidates` uses.
 *
 * The two signals use the SAME inputs the shipped index path uses, so the two
 * candidate sources are comparable:
 * - cosine: `embed(indexedText(entry))` — the text `rebuildIndex` embeds for
 *   index.json and `ensureVecBackfill` embeds for `memory_vec` (`indexedText`
 *   is title + content + tags). A union row with no vector row is therefore
 *   embedded here rather than read.
 * - bm25: `corpusStatistics` for idf/avgLen/tf, the same corpus statistics
 *   `scoreVecCandidates` uses, so term weighting does not depend on which
 *   retriever surfaced the row.
 */
function scoreUnionCandidates(
  store: Store,
  query: string,
  entries: MemoryEntry[],
  qVec: number[],
  qTf: Record<string, number>,
  options: HybridSearchOptions,
  now: number,
  limit: number,
): { candidates: MemoryEntry[]; scored: ScoredCandidate[] } {
  const candidates = collectUnionCandidates(store, query, limit);
  const { idf, avgLen, byId } = corpusStatistics(store, entries);
  const scored: ScoredCandidate[] = [];
  for (const entry of candidates) {
    if (!passesRowFilter(entry, options, now)) continue;
    // The corpus cache is built from `list(store)`; a row the candidate gatherer
    // can see but `list()` cannot would otherwise vanish, so derive its own term
    // frequencies with the shared idf/avgLen instead of dropping it.
    const stats = byId.get(entry.id) ?? termFrequencies(indexedText(entry));
    scored.push({
      entry,
      cosine: cosineSimilarity(qVec, embed(indexedText(entry))),
      bm25: bm25Score(qTf, stats, idf, avgLen),
    });
  }
  return { candidates, scored };
}

/** Shared fusion: linear (default), soft-or (T-114) or RRF (T-120). Returns the full fused ranking — paging happens after the freshness gate. */
function fuseCandidates(scored: ScoredCandidate[], options: HybridSearchOptions): HybridResult[] {
  if (scored.length === 0) return [];
  const results: HybridResult[] = [];
  const maxBm25 = safeMax(scored.map((s) => s.bm25), Number.EPSILON);

  if (options.fusion === "rrf") {
    const { k, weights } = resolveRrfConfig(
      options.rrfConfig ?? (options.rrfVariant ? { variant: options.rrfVariant } : {}),
    );
    const cosineRanked = [...scored].sort((a, b) => b.cosine - a.cosine);
    const bm25Ranked = [...scored].sort((a, b) => b.bm25 - a.bm25);

    const cosineRanks = new Map<string, number>();
    cosineRanked.forEach((s, idx) => cosineRanks.set(s.entry.id, idx + 1));

    const bm25Ranks = new Map<string, number>();
    bm25Ranked.forEach((s, idx) => bm25Ranks.set(s.entry.id, idx + 1));

    const semWeight = weights.semantic ?? 1.0;
    const lexWeight = weights.lexical ?? 1.0;

    for (const s of scored) {
      const cRank = cosineRanks.get(s.entry.id) ?? 999;
      const bRank = bm25Ranks.get(s.entry.id) ?? 999;
      const score = calculateRrfItemScore(
        [
          { rank: cRank, weight: semWeight, signal: "semantic" },
          { rank: bRank, weight: lexWeight, signal: "lexical" },
        ],
        k,
      );
      const explain = options.explain
        ? buildFusionExplain({
            entry: s.entry,
            fusion: "rrf",
            score,
            cosine: s.cosine,
            bm25: s.bm25,
            maxBm25,
            rrf: { k, cosineRank: cRank, bm25Rank: bRank, semanticWeight: semWeight, lexicalWeight: lexWeight },
          })
        : undefined;
      results.push({ entry: s.entry, cosine: s.cosine, bm25: s.bm25, score, ...(explain ? { explain } : {}) });
    }
  } else {
    const useSoftOr = options.fusion === "soft_or";
    for (const s of scored) {
      const pv = Math.max(0, s.cosine);
      const pl = Math.max(0, maxBm25 > 0 ? s.bm25 / maxBm25 : 0);
      const score = useSoftOr ? softOrFusion(pv, pl) : 0.5 * s.cosine + 0.5 * (s.bm25 / maxBm25);
      const explain = options.explain
        ? buildFusionExplain({
            entry: s.entry,
            fusion: useSoftOr ? "soft_or" : "linear",
            score,
            cosine: s.cosine,
            bm25: s.bm25,
            maxBm25,
          })
        : undefined;
      results.push({ entry: s.entry, cosine: s.cosine, bm25: s.bm25, score, ...(explain ? { explain } : {}) });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}

/**
 * Issue #498 (servability half): the read-path gates `queryContext` runs inside
 * `narrow()` before scoring, applied here to fused candidates. Without them
 * `memory search --hybrid` could serve an untrusted, low-veracity or revalidation-
 * rejected memory that `get_context` withholds.
 *
 * Deliberately silent: `queryContext` already logs a revalidation warning once
 * per id, and a candidate filter that printed per hit would turn one CLI search
 * into a wall of warnings. Membership only — callers keep fused order and scores.
 */
function passesTrustGates(entry: MemoryEntry, options: HybridSearchOptions): boolean {
  // #498 (refactor half): the decision is `trustGateVerdict` in
  // `src/retrieval/serving.ts` — the same untrusted → revalidation → minVeracity
  // chain `queryContext` runs, so the two paths cannot disagree about provenance.
  return trustGateVerdict(entry, {
    includeUntrusted: options.includeUntrusted,
    minVeracity: options.minVeracity,
  }).served;
}

/**
 * GAP-3 safety half of issue #498: the SAME recall-time freshness gate
 * `get_context` applies, applied ONCE to the fused ranking of both backends.
 *
 * Placement is the point. The gate runs after fusion and before `slice(limit)`,
 * so a withheld memory cannot consume a result slot and silently shorten the
 * page. The gate only decides membership: fused score and order are preserved,
 * and the surviving entries keep their fused score/cosine/bm25 triple. With
 * `includeDrifted: true` the gate's own entries come back carrying its
 * `freshness_warning` — the warning is never re-derived here.
 *
 * Issue #498 (servability half): the trust / veracity / revalidation gates run
 * first, in the same order `queryContext` runs them, and equally before the
 * page is cut — so the two search paths cannot disagree about what is servable.
 */
function gateFusedResults(
  fused: HybridResult[],
  store: Store,
  memoryDir: string,
  options: HybridSearchOptions,
): HybridResult[] {
  const limit = options.limit ?? 10;
  if (fused.length === 0 || limit <= 0) return [];

  const candidates = fused.filter((hit) => passesTrustGates(hit.entry, options));
  if (candidates.length === 0) return [];

  const workspaceRoot = options.workspaceRoot ?? dirname(store.memoryDir ?? memoryDir);
  const gate = gateCandidates(
    store,
    workspaceRoot,
    candidates.map((hit) => hit.entry),
    { enforce: true, include_drifted: options.includeDrifted === true },
  );

  // gateCandidates groups fresh-then-warned, so membership is read from it and
  // ordering is read from the fused list — one gate pass, fused order kept.
  const served = new Map(gate.entries.map((entry) => [entry.id, entry]));
  const page: HybridResult[] = [];
  for (const hit of candidates) {
    const entry = served.get(hit.entry.id);
    if (!entry) continue;
    page.push(entry === hit.entry ? hit : { ...hit, entry });
    if (page.length >= limit) break;
  }
  return page;
}

/**
 * Hybrid search: 0.5 * cosine(hashed-trigram embedding) + 0.5 * bm25_norm.
 * Returns results sorted by fused score desc. Returns null when no index
 * exists yet so callers can fall back to live scoring with a reindex hint.
 *
 * Issue #497: candidates come from the vec0 KNN query when the extension is
 * loaded, and from the JSON/cosine scan when it is not. Both paths share the
 * row gates and the fusion stage, so scores and ordering are interchangeable.
 *
 * Issue #498 (safety half): both paths also share ONE recall-time freshness
 * gate over the fused ranking, applied before the page is cut — the same gate
 * `get_context` applies through `gateCandidates`, so `memory search --hybrid`
 * can no longer serve a memory whose code citations drifted.
 *
 * Issue #498 (scoring-strategy half): `scoring: "additive"` opts into the same
 * scorer `queryContext` uses (`sortCandidates`) instead of this module's fusion,
 * behind the same row and servability gates. Default `"fusion"` is unchanged.
 *
 * #505: what the hybrid call actually did, reported on its span.
 */
interface HybridSpanStats {
  mode: "vec0" | "index_json" | "none" | "union" | "additive";
  candidates: number;
  withheld: number;
  /**
   * Issue #498: only set by the additive scorer — which pool its rows came from.
   * `"union"` is the FTS5 ∪ vec0 over-fetch window (`candidateSource: "union"`),
   * `"full"` the `list(store)` scan `queryContext` also pays. Emitted on the span
   * only when set, so the default `"fusion"` span shape is unchanged.
   */
  pool?: "union" | "full";
}

/**
 * #505: traced entry point. `runHybridSearch` is the unchanged implementation;
 * this wrapper only reports the counts it produced. `prefilter` is always false
 * here — hybrid search has no candidate-prefilter option — and is emitted
 * explicitly so a dashboard never has to guess whether it was off or unknown.
 */
export function hybridSearch(
  store: Store,
  memoryDir: string,
  query: string,
  options: HybridSearchOptions = {},
): HybridResult[] | null {
  const span = startSpan("retrieval.hybrid", {
    "query.length": query.length,
    limit: options.limit ?? 10,
    prefilter: false,
  });
  const stats: HybridSpanStats = { mode: "none", candidates: 0, withheld: 0 };
  try {
    const results = runHybridSearch(store, memoryDir, query, options, stats);
    span.end({
      candidates: stats.candidates,
      returned: results?.length ?? 0,
      withheld: stats.withheld,
      mode: stats.mode,
      // Issue #498: additive-only, so the shipped fusion span is byte-identical.
      ...(stats.pool ? { candidate_pool: stats.pool } : {}),
    });
    return results;
  } catch (err: unknown) {
    span.fail(err);
    throw err;
  }
}

/**
 * Issue #498 (scoring-strategy half): the opt-in additive scorer.
 *
 * `hybridSearch` ranks with its own fusion model (cosine + BM25 → linear,
 * soft-OR or RRF). `queryContext` ranks with `sortCandidates` — a different
 * scorer entirely, additive over ~20 factors `computeFactors` assembles. This
 * function lets the hybrid path opt into the SECOND one without duplicating a
 * single line of factor math: rows in, `sortCandidates` out, `HybridResult`
 * mapped back.
 *
 * Shape, in order:
 * 1. ROWS. `collectUnionCandidates` (the FTS5 ∪ vec0 over-fetch window, the same
 *    gatherer `queryContext`'s `prefilter` uses) when `candidateSource: "union"`,
 *    otherwise `list(store)`. The full-store case is deliberate and documented on
 *    the option: additive scoring is a full-store path unless union is requested
 *    — the same cost profile as `queryContext`, which also scores every servable
 *    row. An empty pool returns `[]` (not `null`): additive mode never needs a
 *    vector index, so "no rows" is an answer, not an "index missing" signal.
 * 2. ROW GATE. `passesRowFilter` before scoring, exactly as the fusion paths and
 *    `queryContext`'s `narrow()` do, so a superseded/conflicted/cross-project/
 *    expired row can never influence a factor (nor reach the page).
 * 3. SCORE. `sortCandidates(rows, tokenize(query), now, undefined, workspaceRoot)`
 *    — no semantic scores, because this scorer's own factors are the ranking; the
 *    workspace root is the same one the freshness gate resolves cited paths
 *    against, so `computeFactors`' file-verification factor sees the same tree.
 * 4. GATES. The scored list is mapped to `HybridResult` (`cosine`/`bm25` are 0 —
 *    they are fusion inputs and mean nothing here) and handed to the existing
 *    `gateFusedResults`, so additive mode obeys exactly the same trust /
 *    veracity / revalidation / freshness gates, still before the page is cut,
 *    and a withheld memory still cannot shorten the page.
 */
function scoreAdditively(
  store: Store,
  memoryDir: string,
  query: string,
  options: HybridSearchOptions,
  now: number,
  limit: number,
  stats: HybridSpanStats,
): HybridResult[] {
  const unionPool = options.candidateSource === "union";
  const pool = unionPool ? collectUnionCandidates(store, query, limit) : list(store);
  stats.mode = "additive";
  stats.pool = unionPool ? "union" : "full";
  stats.candidates = pool.length;
  if (pool.length === 0) return [];

  const rows: MemoryEntry[] = [];
  for (const entry of pool) {
    if (!passesRowFilter(entry, options, now)) continue;
    rows.push(entry);
  }
  if (rows.length === 0) return [];

  const workspaceRoot = options.workspaceRoot ?? dirname(store.memoryDir ?? memoryDir);
  const queryTokens = tokenize(query);
  const filteredRows =
    options.requireContentMatch === true && queryTokens.length > 0
      ? rows.filter((entry) => hasContentSimilaritySignal(entry, queryTokens))
      : rows;
  if (filteredRows.length === 0) return [];
  const scored = sortCandidates(
    filteredRows,
    queryTokens,
    now,
    undefined,
    workspaceRoot,
    undefined,
    options.explain === true,
  );
  const mapped: HybridResult[] = scored.map((s) => ({
    entry: s.entry,
    score: s.score,
    // Fusion inputs, not additive ones: zeroed rather than invented so a caller
    // can never mistake them for a cosine/BM25 signal this mode never computed.
    cosine: 0,
    bm25: 0,
    ...(s.explain ? { explain: s.explain } : {}),
  }));

  const gated = gateFusedResults(mapped, store, memoryDir, options);
  stats.withheld = Math.max(0, mapped.length - gated.length);
  return gated;
}

function runHybridSearch(
  store: Store,
  memoryDir: string,
  query: string,
  options: HybridSearchOptions,
  stats: HybridSpanStats,
): HybridResult[] | null {
  const now = options.now ?? Date.now();
  const limit = options.limit ?? 10;
  const hasRawQuery = query.trim().length > 0;
  const effectiveQuery = hasRawQuery ? sanitizeSearchQuery(query) : "";
  if (hasRawQuery && effectiveQuery.length === 0) {
    if (options.scoring === "additive") return [];
    const vecProbe = getVecIndex(store.db ?? null, DIMS);
    if (vecProbe && vecCount(vecProbe) > 0) return [];
    if (loadIndex(memoryDir)) return [];
    return null;
  }

  // 0. Issue #498: the opt-in additive scorer. Checked first because it is a
  // SCORING strategy, not a candidate source: with `candidateSource: "union"` it
  // must narrow the pool via the union rather than run the fusion branch below,
  // and with the default `"vec"` it deliberately scans the store instead of the
  // index (see `HybridSearchOptions.scoring`). `"fusion"` — absent or explicit —
  // falls straight through to the unchanged paths.
  if (options.scoring === "additive") {
    return scoreAdditively(store, memoryDir, effectiveQuery, options, now, limit, stats);
  }

  const qVec = embed(effectiveQuery);
  const { tf: qTf } = termFrequencies(effectiveQuery);

  const filterByContent = (fused: HybridResult[]): HybridResult[] => {
    if (options.requireContentMatch !== true) return fused;
    const queryTokens = tokenize(effectiveQuery);
    if (queryTokens.length === 0) return fused;
    return fused.filter((hit) => hasContentSimilaritySignal(hit.entry, queryTokens));
  };

  // 1. Issue #498: the opt-in lexical ∪ semantic candidate union, fused. Checked
  // here because it can answer without any vector index at all (FTS5 alone is
  // enough), which is the point: a memory the vector index never received is still
  // a candidate when a lexical match reaches it. An empty union — no FTS5 table, no
  // vec0 rows, or a query with nothing to match — falls through to the unchanged
  // paths below rather than returning an empty page.
  if (options.candidateSource === "union") {
    const entries = list(store);
    const { candidates, scored } = scoreUnionCandidates(store, effectiveQuery, entries, qVec, qTf, options, now, limit);
    if (candidates.length > 0) {
      stats.mode = "union";
      stats.candidates = candidates.length;
      const fused = fuseCandidates(scored, options);
      const gated = gateFusedResults(filterByContent(fused), store, memoryDir, options);
      stats.withheld = Math.max(0, fused.length - gated.length);
      return gated;
    }
  }

  // 2. vec0: one indexed KNN query instead of reading and parsing index.json.
  const vec = getVecIndex(store.db ?? null, DIMS);
  if (vec) {
    const entries = list(store);
    ensureVecBackfill(vec, entries);
    const total = vecCount(vec);
    if (total > 0) {
      stats.mode = "vec0";
      stats.candidates = total;
      const fused = fuseCandidates(scoreVecCandidates(store, vec, entries, qVec, qTf, options, now, total, limit), options);
      const gated = gateFusedResults(filterByContent(fused), store, memoryDir, options);
      stats.withheld = Math.max(0, fused.length - gated.length);
      return gated;
    }
  }

  // 3. Fallback: the shipped JSON/cosine scan, unchanged.
  const index = loadIndex(memoryDir);
  if (!index) return null;

  const { idf, avgLen } = inverseDocumentFrequencies(index);
  const byId = new Map(list(store).map((e) => [e.id, e]));
  const scored: ScoredCandidate[] = [];
  const useNativeAcceleration = Boolean(getSettings(memoryDir).retrieval?.nativeAcceleration);

  if (useNativeAcceleration) {
    const filtered: Array<{ entry: MemoryEntry; indexed: IndexedEntry }> = [];
    for (const [id, indexed] of Object.entries(index.entries)) {
      const entry = byId.get(id);
      if (!entry) continue;
      if (!passesRowFilter(entry, options, now)) continue;
      if (indexed.vector.length !== DIMS) continue;
      filtered.push({ entry, indexed });
    }
    if (filtered.length > 0) {
      const matrix = new Float32Array(filtered.length * DIMS);
      for (let i = 0; i < filtered.length; i++) {
        matrix.set(filtered[i]!.indexed.vector, i * DIMS);
      }
      const qF32 = Float32Array.from(qVec);
      const { hits } = cosineTopK(qF32, matrix, filtered.length, DIMS, filtered.length, {
        useNative: true,
      });
      for (const hit of hits) {
        const item = filtered[hit.index]!;
        scored.push({
          entry: item.entry,
          cosine: hit.score,
          bm25: bm25Score(qTf, item.indexed, idf, avgLen),
        });
      }
    }
  } else {
    for (const [id, indexed] of Object.entries(index.entries)) {
      const entry = byId.get(id);
      if (!entry) continue;
      if (!passesRowFilter(entry, options, now)) continue;
      scored.push({
        entry,
        cosine: cosineSimilarity(qVec, indexed.vector),
        bm25: bm25Score(qTf, indexed, idf, avgLen),
      });
    }
  }
  stats.mode = "index_json";
  stats.candidates = scored.length;
  const fused = fuseCandidates(scored, options);
  const gated = gateFusedResults(filterByContent(fused), store, memoryDir, options);
  stats.withheld = Math.max(0, fused.length - gated.length);
  return gated;
}
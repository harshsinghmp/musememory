/**
 * Issue #506 (refactor half): the public retrieval API interfaces — the shapes
 * `queryContext` returns, `formatPromptContext` renders and every caller
 * imports. They moved out of `src/retrieval.ts` so the split modules
 * (`scoring.ts`, `wikilinks.ts`, `format.ts`, `kernel.ts`) can name them without
 * importing the facade back. `src/retrieval.ts` re-exports every one, so the
 * public surface — and every type identity — is unchanged.
 */
import type { MemoryEntry, SearchOptions } from "../types.ts";
import type { CandidateEvaluation, CandidateDropReason, CandidateKeepReason } from "./candidate_reasons.ts";
import type { RetrievalLadderRung } from "./ladder.ts";
import type { AssociativeNode } from "../associative.ts";
import type { HitExplain } from "./explain.ts";

export interface ScoredEntry {
  entry: MemoryEntry;
  score: number;
  /** T-126: Deterministic reason tokens explaining why this memory was retrieved. */
  why_retrieved?: string[];
  /** T-121: Typed keep reasons explaining why this memory was preserved. */
  keep_reasons?: CandidateKeepReason[];
  /** T-121: Typed drop reasons if candidate was evaluated and rejected. */
  drop_reasons?: CandidateDropReason[];
  /** T-135: Retrieval ladder rung (1: strict, 2: standard, 3: loosened). */
  ladder_rung?: RetrievalLadderRung;
  /** T-135: Explicit flag indicating whether this match was admitted via a loosened ladder rung. */
  is_loosened?: boolean;
  /** T-135: Exact explanation of what constraints were relaxed to admit this memory. */
  loosened_reason?: string;
  /** T-504: Set to true only when an expired memory is explicitly recalled via `--expired` / `includeExpired`. */
  expired?: boolean;
  /** T-504: Canonical label (`[EXPIRED]`) when `expired` is true. */
  expired_label?: string;
  /** T-615: Per-signal score breakdown attached when `explain: true`. */
  explain?: HitExplain;
}

export type DisclosureDepth = "L1" | "L2" | "L3";

/**
 * T-098: Progressively expanded wikilink target resolved from primary fused candidates.
 */
export interface ExpandedWikilink {
  target: string;
  sourceId: string;
  hop: number;
  entry?: MemoryEntry;
  wikiPage?: {
    slug: string;
    title: string;
    type: string;
    summary?: string;
  };
  score: number;
}

export interface ContextQueryOptions extends SearchOptions {
  query?: string;
  includeExpired?: boolean;
  now?: number;
  /** Progressive disclosure tier for formatted context (default L2). */
  depth?: DisclosureDepth;
  /** R21: precomputed semantic cosine scores by entry id (ranking dim #12). */
  semanticScores?: Map<string, number>;
  /** T-073: Optional minimum score threshold to consider a match confident (default: DEFAULT_MIN_RELEVANCE_SCORE = 0.45). */
  minScoreThreshold?: number;
  /** T-083: Bi-temporal point-in-time query timestamp (ISO string or epoch ms). */
  as_of?: string | number;
  /** T-097: Observation-biased recall-time deduplication favoring concrete observations over abstract inferences (scoped to top-2x limit). */
  prefer_observations?: boolean;
  preferObservations?: boolean;
  /** T-432: Recursive-CTE associative expansion from the top results (opt-in). */
  associative?: boolean;
  max_associative_depth?: number;
  /** Read-only retrieval: skip access-count writes (pre-flight/prefetch). */
  recordAccess?: boolean;
  /** Skip syncing CURRENT.md from constraints (speculative reads). */
  syncConstraints?: boolean;
  /** T-098: Progressive wikilink expansion after fusion (resolves [[target]] and linked_memory_ids). */
  expand_wikilinks?: boolean;
  expandWikilinks?: boolean;
  /** Maximum hops for progressive wikilink expansion (default: 1, max: 3). */
  max_wikilink_hops?: number;
  /** T-133: Explicit degradation flag to simulate or propagate degraded mode. */
  degraded?: boolean;
  /** T-133: Diagnostic fault notes to record in degraded signal. */
  degraded_notes?: string[];
  /** T-133: Diagnostic fault notes alias. */
  fault_notes?: string[];
  /** T-135: Whether to execute progressive ladder matching. */
  enable_ladder?: boolean;
  /** T-135: Minimum number of confident matches before stopping ladder. */
  min_confident_count?: number;
  /** T-135: Score threshold for strict matching in Rung 1. */
  strict_threshold?: number;
  /** T-135: Score threshold for standard matching in Rung 2. */
  standard_threshold?: number;
  /** T-135: Score threshold for loosened matching in Rung 3. */
  loosened_threshold?: number;
  /** T-135: Whether to relax project scope to include global memories in Rung 3. */
  allow_scope_relaxation?: boolean;
  /**
   * Issue #502: opt-in candidate prefilter. Default **false**.
   *
   * When true (and the query tokenizes to at least one term) candidates come
   * from FTS5 + the sqlite-vec KNN index instead of the whole store, and only
   * those rows are scored. This is a latency/recall **trade-off, not an exact
   * optimisation**: a memory that neither index surfaces is never scored, so it
   * contributes `baseApplicability = 0` and takes the `-0.35` zero-match
   * penalty even though it may still carry path, graph, verification or access
   * bonuses. The page is only prefiltered when the candidates fill `limit`;
   * otherwise the call falls back to the full-store path.
   */
  prefilter?: boolean;
  /** T-615: Attach deterministic per-signal score breakdowns without changing ranking. */
  explain?: boolean;
  /** T-617: Opt-in override for applicable-signal normalized scoring in [0, 1]. */
  normalizedScoring?: boolean;
}

export interface SearchResult {
  results: ScoredEntry[];
  source: "live" | "cache" | "degraded";
  stale: boolean;
  fromCache?: boolean;
  totalTokensUsed?: number;
  /**
   * T-432: Associated memory ids discovered by the recursive CTE.
   *
   * W26-4 consumer contract: these are **graph neighbours, not ranked
   * results**. They are computed after fusion and packing, so they are not
   * scored by the multi-factor model, do not appear in `results`, and are
   * **not counted in `totalTokensUsed`** — a caller that injects them into a
   * prompt must budget for them separately. They are ids plus depth only:
   * fetch the entry via `get(store, id)` when content is needed.
   */
  associated?: AssociativeNode[];
  /** T-133: Explicit flag indicating whether retrieval operated in degraded mode. */
  degraded?: boolean;
  /** T-133: Diagnostic fault notes explaining why retrieval degraded. */
  degraded_notes?: string[];
  /** T-133: Structured fault notes alias. */
  fault_notes?: string[];
  /** T-135: Ladder rungs traversed during retrieval. */
  ladder_rungs_used?: RetrievalLadderRung[];
  /** T-135: Count of loosened matches admitted. */
  loosened_matches_count?: number;
  /** T-135: Matches admitted via loosened criteria. */
  loosened_matches?: ScoredEntry[];
  /** T-075 & T-058: Memories filtered out by trust tiers or read-path re-validation. */
  withheld?: Array<{ id: string; reason: string }>;
  /** T-117: High-water mark timestamp of the most recent memory in the store. */
  watermark?: string;
  /** T-073: Result mode indicating whether matches met confident threshold or fell into no_confident_match. */
  mode?: "confident_match" | "no_confident_match";
  /** T-073: Explicit flag indicating whether confident memories were returned. */
  no_confident_match?: boolean;
  /** T-616: Present when a non-empty query returned no rows after removing zero-content matches (not a calibrated confidence threshold). */
  abstention_reason?: "insufficient_evidence";
  /** T-616: Human-readable explanation when a non-empty query returned no rows. */
  message?: string;
  /** T-128: Confident non-draft answers meeting confidence threshold. */
  confident_answers?: ScoredEntry[];
  /** T-128: Draft answers segregated from confident answers. */
  draft_answers?: ScoredEntry[];
  /** T-083: Target timestamp when as_of evaluation was requested. */
  as_of?: string;
  /** T-083: Memories whose validity at as_of is undetermined without date invention. */
  undetermined?: ScoredEntry[];
  /** T-096: Count of superseded or inactive memories filtered out during retrieval. */
  hidden_count?: number;
  /** T-097: Count of near-duplicate memories suppressed by prefer_observations. */
  deduped_count?: number;
  /** T-098: Progressively expanded wikilinks resolved from primary fused candidates. */
  expanded_wikilinks?: ExpandedWikilink[];
  /** T-098: Count of wikilinks expanded after fusion. */
  expanded_count?: number;
  /** T-121: Typed evaluation outcomes (keep/drop with structured reasons) for all evaluated candidates. */
  candidate_evaluations?: CandidateEvaluation[];
  /**
   * Issue #502: whether this call actually ran on prefiltered candidates.
   * False whenever the prefilter was off (the default), yielded no candidates,
   * or fell back because the candidates could not fill `limit`.
   */
  prefilter_used?: boolean;
  /** Issue #502: size of the candidate set the prefilter produced, after the lifecycle/project gates. */
  prefilter_candidate_count?: number;
}

export interface FormattedContext {
  markdown: string;
  entries: ScoredEntry[];
  totalTokensUsed: number;
  constraints: string[];
  userProfile?: string | null;
  fromCache?: boolean;
  stale?: boolean;
  /** T-133: Explicit flag indicating whether retrieval operated in degraded mode. */
  degraded?: boolean;
  /** T-133: Diagnostic fault notes explaining why retrieval degraded. */
  degraded_notes?: string[];
  /** T-133: Structured fault notes alias. */
  fault_notes?: string[];
  /** T-135: Ladder rungs traversed during retrieval. */
  ladder_rungs_used?: RetrievalLadderRung[];
  /** T-135: Count of loosened matches admitted. */
  loosened_matches_count?: number;
  /** T-135: Matches admitted via loosened criteria. */
  loosened_matches?: ScoredEntry[];
  /** T-073: Result mode indicating whether matches met confident threshold or fell into no_confident_match. */
  mode?: "confident_match" | "no_confident_match";
  /** T-073: Explicit flag indicating whether confident memories were returned. */
  no_confident_match?: boolean;
  /** T-616: Present when a non-empty query returned no rows after removing zero-content matches (not a calibrated confidence threshold). */
  abstention_reason?: "insufficient_evidence";
  /** T-616: Human-readable explanation when a non-empty query returned no rows. */
  message?: string;
  /** T-128: Confident non-draft answers meeting confidence threshold. */
  confident_answers?: ScoredEntry[];
  /** T-128: Draft answers segregated from confident answers. */
  draft_answers?: ScoredEntry[];
  /** T-083: Target timestamp when as_of evaluation was requested. */
  as_of?: string;
  /** T-083: Memories whose validity at as_of is undetermined. */
  undetermined?: ScoredEntry[];
  /** T-096: Count of superseded or inactive memories filtered out during retrieval. */
  hidden_count?: number;
  /** T-097: Count of near-duplicate memories suppressed by prefer_observations. */
  deduped_count?: number;
  /** T-098: Progressively expanded wikilinks resolved from primary fused candidates. */
  expanded_wikilinks?: ExpandedWikilink[];
  /** T-098: Count of wikilinks expanded after fusion. */
  expanded_count?: number;
}

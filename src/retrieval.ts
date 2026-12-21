import type { Store } from "./store.ts";
import { getSettings } from "./settings/index.ts";
import { list, get, noteAccess } from "./store.ts";
import type { MemoryEntry, VeracityClass } from "./types.ts";
import { nowIso } from "./store.ts";
import {
  isExpired,
  resolveVeracityClass,
  VERACITY_RANK_WEIGHTS,
  getVeracityWeight,
} from "./retrieval/validity.ts";
import { gateServing } from "./retrieval/serving.ts";
import {
  INSUFFICIENT_EVIDENCE_REASON,
  INSUFFICIENT_EVIDENCE_TEXT,
  hasContentSimilaritySignal,
} from "./retrieval/search_abstention.ts";
import { startSpan } from "./observability/trace.ts";
import { buildSafeFtsQuery } from "./sqlite.ts";
import { expandAssociativeDetailed } from "./associative.ts";
import { computeJaccardSimilarity } from "./quality/dedup.ts";
import { isDraftMemory } from "./drafts.ts";
import {
  type TaskIntent,
  INTENT_BIAS_TABLE,
  detectQueryIntent,
  computeIntentMultiplier,
} from "./retrieval/intent_bias.ts";
import {
  computeReinforcementMultiplier,
  computeEffectiveScore,
} from "./retrieval/effective_score.ts";
import {
  type RrfConfig,
  type RrfVariant,
  type RrfWeights,
  RRF_PRESETS,
  calculateRrfItemScore,
  resolveRrfConfig,
  reciprocalRankFusion,
} from "./retrieval/rrf.ts";
import {
  type CandidateKeepReason,
  type CandidateDropReason,
  type CandidateEvaluation,
  deriveCandidateKeepReasons,
  deriveCandidateDropReason,
  evaluateCandidateDecisions,
} from "./retrieval/candidate_reasons.ts";
import {
  type RecallUsageStatus,
  type RecallUsageJoinRecord,
  type RecallUsageTelemetryReport,
  calculateUsageRate,
  calculateRoiScore,
  computeRecallUsageRecord,
  joinRecallUsageTelemetry,
  computeRoiScoreMultiplier,
} from "./quality/telemetry.ts";
import {
  type DegradedFaultSignal,
  createDegradedFaultSignal,
  mergeDegradedFaults,
  formatDegradedFaultNotice,
} from "./retrieval/faults.ts";
import {
  type RetrievalLadderRung,
  type LadderRungName,
  type LoosenedMatchLabel,
  formatLoosenedBadge,
  executeRetrievalLadder,
  LADDER_DEFAULTS,
} from "./retrieval/ladder.ts";

import {
  STOPWORDS,
  tokenize,
  applicability,
  sortCandidates,
  sanitizeSearchQuery,
  type SanitizeQueryOptions,
} from "./retrieval/scoring.ts";
import {
  estimateEntryTokens,
  expandFusedWikilinks,
} from "./retrieval/wikilinks.ts";
import {
  collectUnionCandidates,
} from "./retrieval/candidates.ts";
import type {
  ScoredEntry,
  ExpandedWikilink,
  ContextQueryOptions,
  SearchResult,
} from "./retrieval/contracts.ts";
import { bindRetrievalKernel } from "./retrieval/kernel.ts";

export type {
  VeracityClass,
  TaskIntent,
  RrfConfig,
  RrfVariant,
  RrfWeights,
  CandidateKeepReason,
  CandidateDropReason,
  CandidateEvaluation,
  RecallUsageStatus,
  RecallUsageJoinRecord,
  RecallUsageTelemetryReport,
};
export {
  INTENT_BIAS_TABLE,
  detectQueryIntent,
  computeIntentMultiplier,
  computeReinforcementMultiplier,
  computeEffectiveScore,
  RRF_PRESETS,
  calculateRrfItemScore,
  resolveRrfConfig,
  reciprocalRankFusion,
  deriveCandidateKeepReasons,
  deriveCandidateDropReason,
  evaluateCandidateDecisions,
  calculateUsageRate,
  calculateRoiScore,
  computeRecallUsageRecord,
  joinRecallUsageTelemetry,
  computeRoiScoreMultiplier,
};

/**
 * Issue #498 (refactor half): the provenance veracity helpers — and the
 * read-path validity helpers — now live in `src/retrieval/validity.ts`, beside
 * the serving gates that consume them, and are re-exported here so every
 * existing import (`store.ts`, `retrieval/ranking.ts`, `retrieval/engine.ts`,
 * `retrieval/code_context.ts`, `cli/retrieval.ts`, the tests) and the public
 * surface keep working unchanged.
 */
export {
  /**
   * T-089: Canonical provenance veracity weights:
   * user 1.0, agent 0.7, external 0.5, system 0.3.
   */
  VERACITY_RANK_WEIGHTS,
  /** Resolves the veracity class from memory provenance attributes. */
  resolveVeracityClass,
  /** Returns the numerical veracity rank weight for an entry. */
  getVeracityWeight,
  /** T-058 & T-059: read-path re-validation (injection markup, secrets, bidi controls). */
  validateRecalledEntry,
  /** True when `expires_at` is in the past, or the status is `expired`. */
  isExpired,
} from "./retrieval/validity.ts";

/**
 * Issue #506 (refactor half): the split modules behind the facade. Every name
 * they took — the scorer and its lexical substrate, wikilink expansion, the
 * candidate stage, prompt-context rendering and the API interfaces — is
 * re-exported here, unchanged, so every existing import path
 * (`store.ts`, `retrieval/ranking.ts`, `retrieval/engine.ts`, `retrieval/ladder.ts`,
 * `vector.ts`, `hooks/preflight.ts`, `cli/retrieval.ts`, the MCP handlers and
 * the tests) resolves to the same function, the same type and the same defaults.
 */
export {
  splitCompoundToken,
  tokenize,
  matchesWordBoundary,
  daysSince,
  getEntryTokenSet,
  invalidateEntryTokenSet,
  applicability,
  dueDateBonus,
  graphSymbolOverlapBonus,
  GENERIC_COMMON_SYMBOLS,
  calculateSymbolSpecificity,
  computeFactors,
  scoreEntry,
  deriveWhyRetrieved,
  isLowDiscrimination,
  conditionalRerank,
  sortCandidates,
  KNOWN_HASH_LANGUAGE_TOKENS,
  isKnownHashLanguageToken,
  sanitizeSearchQuery,
  type SanitizeQueryOptions,
} from "./retrieval/scoring.ts";
export {
  estimateEntryTokens,
  extractWikilinks,
  expandFusedWikilinks,
} from "./retrieval/wikilinks.ts";
export { collectUnionCandidates } from "./retrieval/candidates.ts";
export { formatPromptContext } from "./retrieval/format.ts";
export type {
  ScoredEntry,
  DisclosureDepth,
  ExpandedWikilink,
  ContextQueryOptions,
  SearchResult,
  FormattedContext,
} from "./retrieval/contracts.ts";
export type {
  RetrievalSourceChannel,
  ScoreContext,
  ScoreFactors,
} from "./retrieval/scoring.ts";

const TRIVIAL_GREETINGS = new Set([
  "hi", "hello", "hey", "hey there", "good morning", "good evening", "good afternoon",
  "thank you", "thanks", "ok", "okay", "bye", "goodbye", "yo", "sup",
]);

/**
 * T-070: IDF-weighted relevance gate before FTS5 search (0.3 threshold, identifier-decisive, greeting short-circuit).
 * Returns whether query possesses sufficient informational signal to justify recall passes.
 */
export function evaluateQueryRelevance(query: string): {
  relevant: boolean;
  score: number;
  reason?: string;
} {
  if (!query || typeof query !== "string") {
    return { relevant: false, score: 0, reason: "empty_query" };
  }

  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return { relevant: false, score: 0, reason: "empty_query" };
  }

  // 1. Greeting short-circuit
  const normalized = trimmed.toLowerCase().replace(/[!?.,;:]+$/g, "").trim();
  if (TRIVIAL_GREETINGS.has(normalized)) {
    return { relevant: false, score: 0.05, reason: "trivial_greeting" };
  }

  // 2. Identifier-decisive check: code syntax, paths, camelCase, backticks
  const hasBackticks = /`[^`]+`/.test(trimmed);
  const hasPath = /[\/\\]|\.[a-z0-9]{1,5}\b/i.test(trimmed);
  const hasCamelOrSnake = /[a-z][A-Z]|[A-Z]{2,}[a-z]|_/.test(trimmed);

  if (hasBackticks || hasPath || hasCamelOrSnake) {
    return { relevant: true, score: 0.85 };
  }

  // 3. Informational density scoring over non-stopword tokens
  const tokens = tokenize(trimmed);
  const informativeTokens = tokens.filter((t) => !STOPWORDS.has(t));

  if (informativeTokens.length === 0) {
    return { relevant: false, score: 0.1, reason: "stopwords_only" };
  }

  const informativeRatio = informativeTokens.length / Math.max(1, tokens.length);
  const avgLen = informativeTokens.reduce((sum, t) => sum + t.length, 0) / informativeTokens.length;

  let score = 0.25 * informativeRatio + Math.min(0.5, (avgLen / 10) * 0.5);
  if (informativeTokens.length >= 2) score += 0.15;
  if (informativeTokens.length >= 4) score += 0.15;

  const threshold = 0.30;
  const relevant = score >= threshold;

  return {
    relevant,
    score: Math.min(1.0, score),
    reason: relevant ? undefined : "low_relevance_score",
  };
}

export interface AbstentionDecision {
  abstain: boolean;
  score: number;
  reason?: string;
  searchableTerms?: string;
}

/**
 * T-072: FTS5-tokenizer-matched abstention gate.
 * Evaluates whether a query possesses valid searchable terms under SQLite FTS5 tokenization rules.
 * Automatically abstains on syntax-only operators, pure punctuation, trivial greetings,
 * or queries containing only stopwords, short-circuiting expensive candidate scans.
 */
export function evaluateAbstentionGate(query: string, sanitizeOptions?: SanitizeQueryOptions): AbstentionDecision {
  if (!query || typeof query !== "string") {
    return { abstain: true, score: 0, reason: "empty_query" };
  }

  const rawTrimmed = query.trim();
  if (rawTrimmed.length === 0) {
    return { abstain: true, score: 0, reason: "empty_query" };
  }

  const trimmed = sanitizeSearchQuery(rawTrimmed, sanitizeOptions);
  if (trimmed.length === 0) {
    return { abstain: true, score: 0, reason: "fts_no_searchable_terms" };
  }

  // 1. Trivial greeting short-circuit
  const normalized = trimmed.toLowerCase().replace(/[!?.,;:]+$/g, "").trim();
  if (TRIVIAL_GREETINGS.has(normalized)) {
    return { abstain: true, score: 0.05, reason: "trivial_greeting" };
  }

  // 2. FTS5 tokenizer extraction check
  const safeFts = buildSafeFtsQuery(trimmed);
  if (!safeFts || safeFts.trim().length === 0) {
    return { abstain: true, score: 0, reason: "fts_no_searchable_terms" };
  }

  // 3. Informational density check over non-stopword tokens
  const tokens = tokenize(trimmed);
  const informativeTokens = tokens.filter((t) => !STOPWORDS.has(t));
  if (informativeTokens.length === 0) {
    return { abstain: true, score: 0.1, reason: "stopwords_only" };
  }

  const relevance = evaluateQueryRelevance(trimmed);
  if (!relevance.relevant) {
    return { abstain: true, score: relevance.score, reason: relevance.reason };
  }

  return {
    abstain: false,
    score: relevance.score,
    searchableTerms: safeFts,
  };
}

/**
 * T-035: Iterative safe maximum calculation that prevents RangeError call stack overflow on large arrays.
 */
export function safeMax(arr: number[], defaultValue: number = 0): number {
  if (!arr || arr.length === 0) return defaultValue;
  let max = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const val = arr[i];
    if (val !== undefined && !Number.isNaN(val) && val > max) {
      max = val;
    }
  }
  return max === -Infinity ? defaultValue : max;
}

/**
 * T-035: Iterative safe minimum calculation that prevents RangeError call stack overflow on large arrays.
 */
export function safeMin(arr: number[], defaultValue: number = 0): number {
  if (!arr || arr.length === 0) return defaultValue;
  let min = Infinity;
  for (let i = 0; i < arr.length; i++) {
    const val = arr[i];
    if (val !== undefined && !Number.isNaN(val) && val < min) {
      min = val;
    }
  }
  return min === Infinity ? defaultValue : min;
}











/**
 * T-062: Safely parse and clamp model-supplied limit values within [minVal, maxVal].
 */
export function clampLimit(
  val: unknown,
  defaultVal: number = 10,
  maxVal: number = 100,
  minVal: number = 1,
): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.max(minVal, Math.min(Math.floor(val), maxVal));
  }
  if (typeof val === "string" && val.trim()) {
    const parsed = parseInt(val.trim(), 10);
    if (Number.isFinite(parsed)) {
      return Math.max(minVal, Math.min(parsed, maxVal));
    }
  }
  return defaultVal;
}

/** Staleness policy in days per memory type. null = never stale. */
export { stalePolicyDays } from "./retention.ts";

/** Default deterministic relevance cutoff threshold (SOW-202). Entries below this score are dropped from prompt injection. */
const DEFAULT_MIN_RELEVANCE_SCORE = 0.45;

/**
 * Filters scored entries by minimum relevance threshold (SOW-202).
 */
export function filterByRelevanceThreshold(
  entries: ScoredEntry[],
  minScore = DEFAULT_MIN_RELEVANCE_SCORE,
): ScoredEntry[] {
  return entries.filter((e) => e.score >= minScore);
}

/**
 * T-117: Retrieves the data high-water mark timestamp from last_memory_seen_at / max(updated_at, created_at).
 * Enables data-driven staleness tracking rather than relying on wall-clock drift.
 */
export function getStoreWatermark(store: Store): string {
  if (store.db) {
    try {
      const row = store.db
        .query<{ watermark: string }>(
          `SELECT MAX(COALESCE(updated_at, created_at)) as watermark FROM memories WHERE (deleted_at IS NULL OR deleted_at = '')`,
        )
        .get();
      if (row?.watermark) return row.watermark;
    } catch {}
  }
  const entries = list(store);
  if (entries.length === 0) return new Date(0).toISOString();
  let maxTs = "";
  for (const e of entries) {
    const ts = e.updated_at || e.created_at || "";
    if (ts > maxTs) maxTs = ts;
  }
  return maxTs || new Date(0).toISOString();
}

/**
 * Deep Context Query Engine:
 * Filters, ranks, and knapsack-packs relevant memories within token budgets.
 */
export const searchMemories = queryContext;

export interface AsOfEvaluation {
  status: "valid" | "undetermined" | "invalid";
  reason?: string;
}

/**
 * T-083: Evaluates bi-temporal validity of a memory entry as of targetTime without inventing dates.
 * - valid: entry was definitely valid at targetTime (either active with no cessation or exact cessation >= targetTime)
 * - undetermined: entry was created before targetTime, but closed out at/after targetTime with valid_to_exact: false
 * - invalid: entry was not yet created at targetTime, or ceased prior to targetTime
 */
export function evaluateAsOf(entry: MemoryEntry, asOfTime: string | number): AsOfEvaluation {
  const targetMs = typeof asOfTime === "number" ? asOfTime : Date.parse(asOfTime);
  if (isNaN(targetMs)) {
    throw new Error(`Invalid as_of timestamp: ${asOfTime}`);
  }

  const startIso = entry.valid_from ?? entry.created_at;
  const startMs = Date.parse(startIso);
  if (!isNaN(startMs) && targetMs < startMs) {
    return { status: "invalid", reason: "not_yet_valid" };
  }

  // T-429: when belief time is recorded, a memory cannot be recalled for a
  // time before the system knew it. Unstamped legacy entries stay visible.
  if (entry.asserted_at) {
    const assertedMs = Date.parse(entry.asserted_at);
    if (!isNaN(assertedMs) && targetMs < assertedMs) {
      return { status: "undetermined", reason: "asserted_after_target" };
    }
  }

  if (entry.expires_at) {
    const expMs = Date.parse(entry.expires_at);
    if (!isNaN(expMs) && targetMs >= expMs) {
      return { status: "invalid", reason: "ceased_before_target" };
    }
  }

  if (!entry.valid_to) {
    return { status: "valid", reason: "active_no_cessation" };
  }

  const endMs = Date.parse(entry.valid_to);
  if (isNaN(endMs)) {
    return { status: "valid", reason: "unparseable_valid_to" };
  }

  if (targetMs > endMs) {
    return { status: "invalid", reason: "ceased_before_target" };
  }

  // targetMs <= endMs
  if (entry.valid_to_exact === true) {
    return { status: "valid", reason: "exact_boundary_valid" };
  }

  // T-504: When a belief was later retired via expiry (expired_at / expires_at > targetMs),
  // reconstruct it as valid prior to the expiry timestamp unless an independent earlier closeout exists.
  if (entry.status === "expired") {
    const expiryIso = entry.expired_at ?? entry.expires_at;
    if (expiryIso) {
      const expiryMs = Date.parse(expiryIso);
      if (!isNaN(expiryMs) && targetMs < expiryMs && entry.valid_to === expiryIso) {
        return { status: "valid", reason: "valid_before_expiry" };
      }
    }
  }

  return { status: "undetermined", reason: "inexact_boundary_observation_lag" };
}

function queryContextImpl(
  store: Store,
  query: string = "",
  options: ContextQueryOptions = {},
): SearchResult {
  // T-072 / #199: wire the abstention gate into the read path. A punctuation-only,
  // greeting or stopword-only query has no searchable terms, so it must not pay
  // for a full candidate scan, filtering, scoring or access recording.
  // An EMPTY / whitespace-only query is deliberately NOT gated: it means "no query
  // filter", and callers such as formatPromptContext(store, dir, "") rely on it to
  // return the general context pack.
  const hasRawQuery = query.trim().length > 0;
  const sanitizedQuery = hasRawQuery
    ? sanitizeSearchQuery(query, { intentionalTags: options.tags })
    : "";

  if (hasRawQuery) {
    const decision = evaluateAbstentionGate(sanitizedQuery, { intentionalTags: options.tags });
    if (decision.abstain) {
      return {
        results: [],
        source: "live",
        stale: false,
        fromCache: false,
        totalTokensUsed: 0,
        mode: "no_confident_match",
        no_confident_match: true,
        abstention_reason: INSUFFICIENT_EVIDENCE_REASON,
        message: INSUFFICIENT_EVIDENCE_TEXT,
        hidden_count: 0,
      };
    }
  }

  if (options.enable_ladder) {
    return executeRetrievalLadder(store, sanitizedQuery, { ...options, enable_ladder: false });
  }

  const queryTokens = tokenize(sanitizedQuery);
  const now = options.now ?? Date.now();
  const parsedAsOf = options.as_of !== undefined ? Date.parse(String(options.as_of)) : undefined;
  const validAsOfMs = parsedAsOf !== undefined && Number.isFinite(parsedAsOf) ? parsedAsOf : undefined;
  // R23 / Issue #502: the page size is needed before scoring, because the
  // prefilter only replaces the candidate scan when its candidates can fill
  // this page.
  const limit = options.limit !== undefined ? clampLimit(options.limit, 10, 500, 1) : 10;

  // Issue #502 (pushdown): `list()` maps project/type/status onto indexed
  // equality predicates and caches its result per filter key, so the scan
  // itself now returns exactly the rows the JavaScript filters below used to
  // discard one by one. The same three predicates are still applied in
  // `narrow()` because the prefilter fetches its candidate rows by id, and a
  // candidate set is not pre-filtered by anything.
  //
  // `raw` skips the clone: the scorer only reads content and mutates access
  // telemetry, and stable object identities are what let the per-entry token,
  // symbol and path WeakMaps survive across queries. Results are copied before
  // they leave this function, so callers still cannot poison the cache (#409).
  const readStoreEntries = () =>
    list(
      store,
      {
        project: options.project,
        type: options.type as string | undefined,
        status: options.status as string | undefined,
      },
      { raw: true },
    );
  const withheld: Array<{ id: string; reason: string }> = [];

  /**
   * Issue #502: every gate between "an entry exists" and "an entry is scored",
   * in one place — so the full store and the opt-in prefiltered candidate set
   * run through exactly the same filters, in the same order. Returns the
   * survivors, the hidden count, the as_of `undetermined` partition and the
   * ids it withheld, because a candidate probe that is thrown away must not
   * leak its withheld ids into the answer.
   */
  const narrow = (input: MemoryEntry[]) => {
    let entries = input;
    const withheld: Array<{ id: string; reason: string }> = [];

    // Issue #498 (refactor half): the trust and lifecycle gates are ONE shared
    // implementation now (`gateServing` in `src/retrieval/serving.ts`), the
    // same one `hybridSearch` runs — the two retrieval paths can no longer
    // disagree about what is servable.
    //
    // The order is the canonical one this function has always applied, and it is
    // documented in serving.ts: trust first (untrusted → validateRecalledEntry →
    // minVeracity), then project/status/expiry (project → superseded|rejected →
    // conflicted → archived → expiry). `withheld` reasons and `hidden_count`
    // are produced in exactly that order.
    //
    // Expiry is a WALL-CLOCK fact for current reads, but a historical read must
    // judge it at the queried instant: a memory that expired last month was
    // perfectly valid three months ago. The `as_of` instant is therefore passed
    // as the gate's clock; the as_of partition itself stays below.
    const expiryReference = options.as_of !== undefined ? Date.parse(String(options.as_of)) : now;
    const gate = gateServing(entries, {
      project: options.project,
      status: options.status as string | undefined,
      includeSuperseded: options.includeSuperseded,
      includeConflicted: options.includeConflicted,
      includeArchived: options.includeArchived,
      includeExpired: options.includeExpired,
      includeUntrusted: options.includeUntrusted,
      minVeracity: options.minVeracity,
      now: Number.isFinite(expiryReference) ? expiryReference : now,
    });
    entries = gate.entries;
    // Audit F2: these gates apply ALWAYS, not only to current-state reads. They
    // used to be nested under `as_of === undefined`, so setting as_of silently
    // re-admitted conflicted, archived and TTL-expired memories into
    // prompt-serving reads — known-contradictory pairs injected as if both were
    // true. A retracted belief is not valid at any timestamp, and expiry is a
    // wall-clock fact, not a hypothesis about the past.
    const hidden_count = gate.hidden;
    withheld.push(...gate.withheld);

    if (options.type) {
      entries = entries.filter((e) => e.type === options.type);
    }
    if (options.types?.length) {
      entries = entries.filter((e) => e.type !== undefined && options.types!.includes(e.type));
    }
    if (options.tags?.length) {
      entries = entries.filter((e) => (e.tags ?? []).some((t) => options.tags!.includes(t)));
    }
    if (options.status) {
      entries = entries.filter((e) => e.status === options.status);
    }
    if (options.verified) {
      entries = entries.filter(
        (e) =>
          e.verification?.level &&
          e.verification.level !== "unverified" &&
          e.status !== "candidate",
      );
    }

    // T-083: Bi-temporal point-in-time partitioning
    const undeterminedEntries: MemoryEntry[] = [];
    if (options.as_of !== undefined) {
      const validEntries: MemoryEntry[] = [];
      for (const e of entries) {
        const evaluation = evaluateAsOf(e, options.as_of);
        if (evaluation.status === "valid") {
          validEntries.push(e);
        } else if (evaluation.status === "undetermined") {
          undeterminedEntries.push(e);
        }
        // "invalid" entries are dropped
      }
      entries = validEntries;
    }

    // T-616: for non-empty text queries, remove rows with zero content-similarity
    // signal BEFORE scoring and applying `limit`. Recency, salience, reinforcement,
    // project tags, and caller task context cannot admit a row on their own.
    // Empty-text browse/list mode (`queryTokens.length === 0`) is unchanged.
    if (queryTokens.length > 0) {
      entries = entries.filter((e) =>
        hasContentSimilaritySignal(e, queryTokens, {
          semanticScore: options.semanticScores?.get(e.id),
        }),
      );
      if (undeterminedEntries.length > 0) {
        const filteredUndetermined = undeterminedEntries.filter((e) =>
          hasContentSimilaritySignal(e, queryTokens, {
            semanticScore: options.semanticScores?.get(e.id),
          }),
        );
        undeterminedEntries.length = 0;
        undeterminedEntries.push(...filteredUndetermined);
      }
    }

    return { entries, hidden_count, undetermined: undeterminedEntries, withheld };
  };

  // Issue #502: the opt-in candidate prefilter. Candidates come from the two
  // index-backed retrievers (FTS5 bm25 and the sqlite-vec KNN) with a wide
  // over-fetch, so the work is bounded by the indexes rather than the store.
  // Off by default: only an explicit `prefilter: true` pays the recall risk.
  const prefilterCandidates =
    options.prefilter === true && queryTokens.length > 0
      ? collectUnionCandidates(store, sanitizedQuery, limit)
      : undefined;

  let narrowed = prefilterCandidates ? narrow(prefilterCandidates) : undefined;
  const prefilterCandidateCount = narrowed?.entries.length ?? 0;
  // A candidate set that cannot fill the page is a guess, not a page: fall back
  // to the full-store scan so the caller still receives `limit` results.
  const prefilterUsed = prefilterCandidateCount >= limit;
  if (!narrowed || !prefilterUsed) {
    narrowed = narrow(readStoreEntries());
  }

  const entries = narrowed.entries;
  const hidden_count = narrowed.hidden_count;
  const undeterminedEntries = narrowed.undetermined;
  withheld.push(...narrowed.withheld);

  const wantExplain = options.explain === true;
  let useNormalized = options.normalizedScoring;
  if (useNormalized === undefined) {
    try {
      useNormalized = getSettings(store.memoryDir ?? store.dir).retrieval?.normalizedScoring === true;
    } catch {
      useNormalized = false;
    }
  }
  const scored = sortCandidates(
    entries,
    queryTokens,
    now,
    options.semanticScores,
    options.workspaceRoot,
    validAsOfMs,
    wantExplain,
    useNormalized,
  );
  const scoredUndetermined =
    options.as_of !== undefined && undeterminedEntries.length > 0
      ? sortCandidates(
          undeterminedEntries,
          queryTokens,
          now,
          options.semanticScores,
          options.workspaceRoot,
          validAsOfMs,
          wantExplain,
          useNormalized,
        )
      : [];

  // R23: Record access for top results (updates last_accessed_at and access_count).
  // `limit` is resolved above the candidate scan (issue #502).
  const results: ScoredEntry[] = [];
  let totalTokensUsed = 0;

  // T-097: Observation-biased recall-time dedup scoped to top-2x limit/budget window
  const preferObs = Boolean(options.prefer_observations ?? options.preferObservations);
  let dedupedCandidates = scored;
  let deduped_count = 0;

  if (preferObs && scored.length > 1) {
    const windowSize = Math.min(scored.length, limit * 2);
    const topSlice = scored.slice(0, windowSize);
    const remainingSlice = scored.slice(windowSize);

    const isObservation = (e: MemoryEntry): boolean => {
      if (e.evidence && e.evidence.length > 0) return true;
      if (e.type === "fix" || e.type === "failure" || (e.type as string) === "observation") return true;
      if (e.source === "test" || e.source === "tool" || e.source === "build" || e.source === "terminal" || e.source === "file_edit") return true;
      return false;
    };

    // Apply observation bonus (+0.10) to observation-backed entries within the top window
    const boostedTop = topSlice.map((s) => {
      if (!isObservation(s.entry)) return s;
      const nextScore = s.score + 0.1;
      if (!s.explain) return { ...s, score: nextScore };
      const adjustments = [
        ...s.explain.adjustments,
        {
          name: "observation_preference",
          contribution: 0.1,
          evidence: "prefer_observations boosted observation-backed entry",
        },
      ];
      return {
        ...s,
        score: nextScore,
        explain: {
          ...s.explain,
          score: nextScore,
          adjustments,
          adjustments_total: s.explain.adjustments_total + 0.1,
        },
      };
    });
    boostedTop.sort((a, b) => b.score - a.score);

    const kept: typeof scored = [];
    const suppressedIds = new Set<string>();

    for (let i = 0; i < boostedTop.length; i++) {
      const itemA = boostedTop[i];
      if (suppressedIds.has(itemA.entry.id)) continue;

      for (let j = i + 1; j < boostedTop.length; j++) {
        const itemB = boostedTop[j];
        if (suppressedIds.has(itemB.entry.id)) continue;

        const sim = computeJaccardSimilarity(itemA.entry.content, itemB.entry.content);
        if (sim >= 0.65) {
          const aObs = isObservation(itemA.entry);
          const bObs = isObservation(itemB.entry);

          if (aObs && !bObs) {
            suppressedIds.add(itemB.entry.id);
            withheld.push({ id: itemB.entry.id, reason: "observation_preferred" });
            deduped_count++;
          } else if (bObs && !aObs) {
            suppressedIds.add(itemA.entry.id);
            withheld.push({ id: itemA.entry.id, reason: "observation_preferred" });
            deduped_count++;
            break;
          } else {
            suppressedIds.add(itemB.entry.id);
            withheld.push({ id: itemB.entry.id, reason: "observation_preferred_dedup" });
            deduped_count++;
          }
        }
      }

      if (!suppressedIds.has(itemA.entry.id)) {
        kept.push(itemA);
      }
    }

    dedupedCandidates = [...kept, ...remainingSlice];
  }

  const recordAccessFor = (store: Store | undefined, entry: MemoryEntry) => {
    if (!store || !entry || typeof entry.id !== "string" || entry.id.length === 0) return;
    const now = nowIso();
    const currentCount = entry.access_count ?? 0;
    entry.last_accessed_at = now;
    entry.access_count = currentCount + 1;
    if (store.db) {
      try {
        store.db.run(
          `UPDATE memories SET last_accessed_at = ?, access_count = ? WHERE id = ?`,
          [now, entry.access_count, entry.id],
        );
      } catch {}
    }
    // T-020 (revised): access writes no longer invalidate the list cache, so the
    // increment is carried in an overlay that cached listings apply on read.
    noteAccess(store, entry.id, now, entry.access_count);
  };

  if (options.tokenBudget !== undefined) {
    if (options.tokenBudget > 0) {
      const packedIds = new Set<string>();
      const isPriorityGuardrail = (e: MemoryEntry) =>
        e.type === "constraint" ||
        e.temporal_mode === "timeless" ||
        e.type === "negative" ||
        e.tags?.includes("anti-pattern") ||
        e.negative;

      // First pass: pack priority guardrails (constraints, timeless rules, negative anti-patterns)
      for (const item of dedupedCandidates) {
        if (results.length >= limit) break;
        if (!isPriorityGuardrail(item.entry)) continue;
        const tokens = estimateEntryTokens(item.entry);
        if (totalTokensUsed + tokens <= options.tokenBudget) {
          results.push(item);
          packedIds.add(item.entry.id);
          totalTokensUsed += tokens;
          if (options.recordAccess !== false) recordAccessFor(store, item.entry);
        }
      }

      // Second pass: pack remaining highest-scoring entries
      for (const item of dedupedCandidates) {
        if (results.length >= limit) break;
        if (packedIds.has(item.entry.id)) continue;
        const tokens = estimateEntryTokens(item.entry);
        if (totalTokensUsed + tokens <= options.tokenBudget) {
          results.push(item);
          totalTokensUsed += tokens;
          if (options.recordAccess !== false) recordAccessFor(store, item.entry);
        }
      }
    }
  } else {
    for (const item of dedupedCandidates.slice(0, limit)) {
      results.push(item);
      totalTokensUsed += estimateEntryTokens(item.entry);
      if (options.recordAccess !== false) recordAccessFor(store, item.entry);
    }
  }

  // The scorer read the cache's own entry objects. Copy the selected results
  // before anything else touches them, so a caller mutating a returned entry
  // cannot change what the next query sees (#409's contract, now applied to the
  // scored path as well).
  const expiryClock = validAsOfMs ?? now;
  for (let i = 0; i < results.length; i++) {
    const entryCopy = { ...results[i].entry };
    const expired = isExpired(entryCopy, expiryClock);
    results[i] = {
      ...results[i],
      entry: entryCopy,
      ...(expired ? { expired: true, expired_label: "[EXPIRED]" } : {}),
    };
  }

  if (options.autoRehydrate) {
    const { rehydrateMemory } = require("./promotion/archival.ts");
    for (const item of results) {
      if ((item.entry.status === "archived" || item.entry.status === "dormant" || item.entry.status === "cold") && item.score >= 0.65) {
        try {
          rehydrateMemory(store, item.entry.id, item.score, `Auto-rehydrated during search query '${query}'`);
          item.entry.status = item.entry.verification?.level && item.entry.verification.level !== "unverified" ? "confirmed" : "active";
        } catch {}
      }
    }
  }

  // T-098: Progressive wikilink expansion after fusion
  let expanded_wikilinks: ExpandedWikilink[] | undefined;
  let expanded_count = 0;

  if (options.expand_wikilinks || options.expandWikilinks) {
    const budgetRemaining = options.tokenBudget ? Math.max(0, options.tokenBudget - totalTokensUsed) : undefined;
    const expansion = expandFusedWikilinks(store, results, {
      tokenBudgetRemaining: budgetRemaining,
      maxHops: options.max_wikilink_hops,
      depth: options.depth,
      includeSuperseded: options.includeSuperseded,
      includeConflicted: options.includeConflicted,
      includeArchived: options.includeArchived,
      includeExpired: options.includeExpired,
      status: options.status,
      memoryDir: store.memoryDir || store.dir,
    });
    if (expansion.expanded.length > 0) {
      expanded_wikilinks = expansion.expanded;
      expanded_count = expansion.expanded.length;
      totalTokensUsed += expansion.tokensUsed;
    }
  }

  const associativeExpansion = options.associative
    ? expandAssociativeDetailed(
        store,
        results.slice(0, 5).map((item) => item.entry.id),
        { maxDepth: options.max_associative_depth, project: options.project, includeSuperseded: options.includeSuperseded },
      )
    : undefined;
  const associated = associativeExpansion?.nodes;

  const circuitDegraded = store.circuit?.isDegraded() ?? false;
  const collectedFaultNotes: string[] = [];
  if (associativeExpansion?.degraded) {
    collectedFaultNotes.push(`associative_expansion_degraded: ${associativeExpansion.error ?? "CTE failed"}`);
  }
  if (options.degraded_notes) {
    collectedFaultNotes.push(...options.degraded_notes);
  }
  if (options.fault_notes) {
    collectedFaultNotes.push(...options.fault_notes);
  }
  if (circuitDegraded) {
    collectedFaultNotes.push("circuit_breaker_open: circuit breaker open after failure threshold, operating in fallback cache mode");
  }

  const faultSignal = mergeDegradedFaults({
    degraded: circuitDegraded || options.degraded === true,
    degraded_notes: collectedFaultNotes,
  });
  const isDegraded = faultSignal.degraded;
  const minThreshold = options.minScoreThreshold ?? DEFAULT_MIN_RELEVANCE_SCORE;
  const confident_answers: ScoredEntry[] = [];
  const draft_answers: ScoredEntry[] = [];

  for (const r of results) {
    if (isDraftMemory(r.entry)) {
      draft_answers.push(r);
    } else {
      if (r.score >= minThreshold) {
        if (queryTokens.length > 0) {
          const app = applicability(r.entry, queryTokens);
          const hasQuerySignal =
            app > 0 ||
            (r.why_retrieved &&
              r.why_retrieved.some(
                (w) =>
                  w === "lexical_overlap" ||
                  w === "exact_symbol_match" ||
                  w === "path_match" ||
                  w === "bm25_match" ||
                  w === "semantic_match" ||
                  w === "graph_overlap",
              ));
          if (hasQuerySignal) {
            confident_answers.push(r);
          }
        } else {
          confident_answers.push(r);
        }
      }
    }
  }

  const hasConfidentMatch = confident_answers.length > 0;
  const insufficientEvidence = queryTokens.length > 0 && results.length === 0;

  const asOfIso =
    options.as_of !== undefined
      ? typeof options.as_of === "number"
        ? new Date(options.as_of).toISOString()
        : String(options.as_of)
      : undefined;

  return {
    results,
    source: isDegraded ? "degraded" : "live",
    stale: isDegraded,
    degraded: isDegraded ? true : undefined,
    degraded_notes: faultSignal.degraded_notes,
    fault_notes: faultSignal.fault_notes,
    fromCache: false,
    totalTokensUsed,
    associated,
    withheld: withheld.length > 0 ? withheld : undefined,
    watermark: getStoreWatermark(store),
    mode: hasConfidentMatch ? "confident_match" : "no_confident_match",
    no_confident_match: !hasConfidentMatch,
    ...(insufficientEvidence
      ? {
          abstention_reason: INSUFFICIENT_EVIDENCE_REASON,
          message: INSUFFICIENT_EVIDENCE_TEXT,
        }
      : {}),
    confident_answers,
    draft_answers: draft_answers.length > 0 ? draft_answers : undefined,
    ladder_rungs_used: [2],
    loosened_matches_count: 0,
    loosened_matches: [],
    as_of: asOfIso,
    undetermined: options.as_of !== undefined ? scoredUndetermined.slice(0, limit) : undefined,
    hidden_count,
    deduped_count: preferObs ? deduped_count : undefined,
    expanded_wikilinks,
    expanded_count: expanded_count > 0 ? expanded_count : undefined,
    prefilter_used: prefilterUsed,
    prefilter_candidate_count: prefilterCandidateCount,
  };
}

/**
 * #505: the traced entry point. The implementation above is untouched so the
 * span cannot change retrieval behaviour — it only reports what the call
 * already computed.
 *
 * `candidates` is the size of the set that was actually evaluated: the prefilter
 * pushdown when it ran, otherwise the typed candidate evaluations, otherwise
 * results + withheld + lifecycle-hidden rows. `withheld` counts the trust-tier /
 * read-path re-validation drops the caller sees in `result.withheld`; the
 * lifecycle-hidden rows are reported under `hidden` so the two are not conflated.
 */
export function queryContext(
  store: Store,
  query: string = "",
  options: ContextQueryOptions = {},
): SearchResult {
  const span = startSpan("retrieval.query", {
    "query.length": query.length,
    limit: options.limit ?? 10,
    prefilter: options.prefilter === true,
  });
  try {
    const result = queryContextImpl(store, query, options);
    const withheld = result.withheld?.length ?? 0;
    const hidden = result.hidden_count ?? 0;
    const candidates =
      result.prefilter_candidate_count ??
      result.candidate_evaluations?.length ??
      result.results.length + withheld + hidden;
    span.end({
      candidates,
      returned: result.results.length,
      withheld,
      hidden,
      mode: result.mode ?? (result.no_confident_match ? "no_confident_match" : "confident_match"),
    });
    return result;
  } catch (err: unknown) {
    span.fail(err);
    throw err;
  }
}

export interface AsOfQueryResult {
  as_of: string;
  results: ScoredEntry[];
  undetermined: ScoredEntry[];
  totalTokensUsed: number;
  mode?: "confident_match" | "no_confident_match";
  no_confident_match?: boolean;
}

/**
 * T-083: Point-in-time bi-temporal query returning confirmed valid results and undetermined facts.
 * Avoids date invention by cleanly segregating facts whose historical status is ambiguous.
 */
export function queryAsOf(
  store: Store,
  query: string,
  asOfTime: string | number,
  options: ContextQueryOptions = {},
): AsOfQueryResult {
  const result = queryContext(store, query, {
    ...options,
    as_of: asOfTime,
  });
  const asOfIso = typeof asOfTime === "number" ? new Date(asOfTime).toISOString() : String(asOfTime);
  return {
    as_of: asOfIso,
    results: result.results,
    undetermined: result.undetermined ?? [],
    totalTokensUsed: result.totalTokensUsed ?? 0,
    mode: result.mode,
    no_confident_match: result.no_confident_match,
  };
}

export interface TemporalSearchOptions extends ContextQueryOptions {
  /** Whether to include superseded memories (default: false — default-excluding superseded) */
  includeSuperseded?: boolean;
}

/**
 * T-085: Temporal search evaluated as of atTime.
 * Default-excludes superseded entries (both memories superseded before/at atTime and entries
 * currently superseded) unless explicitly enabled via options.includeSuperseded: true.
 */
export function searchTemporal(
  store: Store,
  query: string,
  atTime: string | number,
  options: TemporalSearchOptions = {},
): SearchResult {
  const targetMs = typeof atTime === "number" ? atTime : Date.parse(atTime);
  if (isNaN(targetMs)) {
    throw new Error(`Invalid temporal search timestamp: ${atTime}`);
  }
  const targetIso = new Date(targetMs).toISOString();
  const includeSuperseded = options.includeSuperseded === true;

  const result = queryContext(store, query, {
    ...options,
    as_of: targetIso,
    includeSuperseded,
  });

  if (!includeSuperseded) {
    const isSupersededAtTime = (e: MemoryEntry): boolean => {
      if (e.status === "superseded") return true;
      if (e.valid_to) {
        const endMs = Date.parse(e.valid_to);
        if (!isNaN(endMs) && targetMs >= endMs) return true;
      }
      return false;
    };

    const filtered = result.results.filter((r) => !isSupersededAtTime(r.entry));
    const filteredUndetermined = result.undetermined?.filter((r) => !isSupersededAtTime(r.entry));

    return {
      ...result,
      results: filtered,
      undetermined: filteredUndetermined,
      as_of: targetIso,
    };
  }

  return {
    ...result,
    as_of: targetIso,
  };
}

export {
  type RetrievalTier,
  type BudgetProvenance,
  type TierBudgetDefinition,
  TIER_BUDGET_PROVENANCE,
  TIER_0_DEFAULT_BUDGET,
  TIER_0_MAX_BUDGET,
  TIER_1_DEFAULT_BUDGET,
  TIER_1_MAX_BUDGET,
  TIER_2_DEFAULT_BUDGET,
  TIER_2_MAX_BUDGET,
  USER_PROFILE_DEFAULT_BUDGET,
  USER_PROFILE_MAX_BUDGET,
  USER_PROFILE_BUDGET_RATIO,
  resolveTierBudget,
  getTierBudgetProvenance,
} from "./retrieval/tier_budgets.ts";

export { queryTieredContext, type TieredContextOptions } from "./retrieval/tiered.ts";
export {
  createDegradedFaultSignal,
  formatDegradedFaultNotice,
  mergeDegradedFaults,
  type DegradedFaultSignal,
} from "./retrieval/faults.ts";
export {
  executeRetrievalLadder,
  formatLoosenedBadge,
  labelEntryLadderRung,
  type RetrievalLadderRung,
  type LadderRungName,
  type LoosenedMatchLabel,
  type RetrievalLadderOptions,
  LADDER_DEFAULTS,
} from "./retrieval/ladder.ts";

/**
 * Issue #506: the facade binds its query entry point once, so `format.ts` can
 * render a context pack without importing the facade back (`./retrieval/kernel.ts`).
 */
bindRetrievalKernel({ queryContext });

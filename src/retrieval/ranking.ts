import type { Store } from "../store.ts";
import { list } from "../store.ts";
import type { MemoryEntry } from "../types.ts";
import {
  tokenize,
  sanitizeSearchQuery,
  computeFactors,
  evaluateQueryRelevance,
  deriveWhyRetrieved,
  isLowDiscrimination,
  conditionalRerank,
  clampLimit,
  matchesWordBoundary,
  evaluateAbstentionGate,
  type AbstentionDecision,
  type ScoreFactors,
  type VeracityClass,
  VERACITY_RANK_WEIGHTS,
  resolveVeracityClass,
  getVeracityWeight,
  type TaskIntent,
  INTENT_BIAS_TABLE,
  detectQueryIntent,
  computeIntentMultiplier,
  computeReinforcementMultiplier,
  computeEffectiveScore,
  type RrfConfig,
  type RrfVariant,
  type RrfWeights,
  RRF_PRESETS,
  calculateRrfItemScore,
  resolveRrfConfig,
  reciprocalRankFusion,
  type CandidateKeepReason,
  type CandidateDropReason,
  type CandidateEvaluation,
  type RetrievalSourceChannel,
  deriveCandidateKeepReasons,
  deriveCandidateDropReason,
  evaluateCandidateDecisions,
} from "../retrieval.ts";
import { searchMemoriesFts } from "../sqlite.ts";
import { defaultRegistry } from "../intelligence/registry.ts";
import { hasContentSimilaritySignal } from "./search_abstention.ts";
import { getHotCandidateIds } from "../compounding/temporal.ts";
import {
  defaultReinjectionTracker,
  filterSelfEchoes,
  defaultSeenChunkTracker,
} from "./suppression.ts";

export type {
  ScoreFactors,
  AbstentionDecision,
  VeracityClass,
  TaskIntent,
  RrfConfig,
  RrfVariant,
  RrfWeights,
  CandidateKeepReason,
  CandidateDropReason,
  CandidateEvaluation,
  RetrievalSourceChannel,
};
export {
  isLowDiscrimination,
  conditionalRerank,
  deriveWhyRetrieved,
  matchesWordBoundary,
  evaluateAbstentionGate,
  VERACITY_RANK_WEIGHTS,
  resolveVeracityClass,
  getVeracityWeight,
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
};

/**
 * T-114: Soft-OR evidence fusion formula: P = 1 - (1 - pv) * (1 - pl).
 * Combines independent vector semantic probability (pv) and lexical/BM25 probability (pl)
 * without artificial linear dilution.
 */
export function softOrFusion(pv: number, pl: number): number {
  const clampedV = Math.max(0, Math.min(1, pv));
  const clampedL = Math.max(0, Math.min(1, pl));
  return 1 - (1 - clampedV) * (1 - clampedL);
}

export interface MultiFactorScoreResult {
  entry: MemoryEntry;
  score: number;
  /** T-119: Multiplicative composite score: base × reinforcement × decay. */
  effectiveScore?: number;
  /** T-120: Reciprocal Rank Fusion score across multi-signal rankings. */
  rrfScore?: number;
  factors: ScoreFactors;
  why_retrieved?: string[];
  /** T-121: Typed keep reasons explaining why this memory was preserved. */
  keep_reasons?: CandidateKeepReason[];
  /** T-121: Typed drop reasons if candidate was rejected. */
  drop_reasons?: CandidateDropReason[];
}

export interface MultiFactorRankingOptions {
  now?: number;
  workspaceRoot?: string;
  activeFilePath?: string;
  targetSymbol?: string;
  ftsMatchIds?: Set<string>;
  blastRadiusFiles?: Set<string>;
  /** R21: precomputed semantic cosine scores by entry id. */
  semanticScores?: Map<string, number>;
  /** T-118: Caller or detected task intent for query-intent bias. */
  taskIntent?: TaskIntent;
  inferIntent?: boolean;
  /** T-119: Use multiplicative effective_score (base × reinforcement × decay) for score. */
  useEffectiveScore?: boolean;
  /** T-314: Source channels from which candidate memories were surfaced. */
  sourceChannels?: Map<string, Set<RetrievalSourceChannel>>;
}

/**
 * muse_context's entry point into the one shared scorer (T-308): the same factor set
 * scoreEntry uses, plus the code-context signals only muse_context can supply
 * (active file, target symbol, FTS hits, blast radius).
 */
export function calculateMultiFactorScore(
  entry: MemoryEntry,
  queryTokens: string[],
  options: MultiFactorRankingOptions = {},
): MultiFactorScoreResult {
  const factors = computeFactors(entry, queryTokens, {
    now: options.now ?? Date.now(),
    workspaceRoot: options.workspaceRoot,
    semanticScore: options.semanticScores?.get(entry.id) ?? 0,
    activeFilePath: options.activeFilePath,
    targetSymbol: options.targetSymbol,
    ftsMatchIds: options.ftsMatchIds,
    blastRadiusFiles: options.blastRadiusFiles,
    taskIntent: options.taskIntent,
    inferIntent: options.inferIntent,
    sourceChannels: options.sourceChannels,
  });

  const score = options.useEffectiveScore ? (factors.effectiveScore ?? factors.totalScore) : factors.totalScore;

  return {
    entry,
    score,
    effectiveScore: factors.effectiveScore,
    factors,
    why_retrieved: deriveWhyRetrieved(factors, entry),
    keep_reasons: deriveCandidateKeepReasons(entry, factors),
  };
}

/**
 * Multi-Factor Ranked Context Retriever (R5).
 * Ranks candidates with the shared scorer (T-308) and packs results within token budgets.
 */
export async function rankAndRetrieveMemories(
  store: Store,
  query: string,
  options: {
    limit?: number;
    project?: string;
    tokenBudget?: number;
    activeFilePath?: string;
    targetSymbol?: string;
    includeSuperseded?: boolean;
    /** T-405: include conflicted memories in ranked candidates (excluded by default). */
    includeConflicted?: boolean;
    now?: number;
    /** R21: precomputed semantic cosine scores by entry id. */
    semanticScores?: Map<string, number>;
    /** T-108: Session ID for turn-level re-injection suppression. */
    sessionId?: string;
    /** T-108: Session turn number. */
    sessionTurn?: number;
    /** T-108: Suppress memories injected in previous turns (default true if sessionId present). */
    suppressReinjection?: boolean;
    /** T-108: Turn window for suppression (default 6). */
    reinjectionWindow?: number;
    /** T-109: Suppress memories created by caller session/agent within echo horizon (default true). */
    suppressSelfEcho?: boolean;
    /** T-109: Self-echo horizon in milliseconds (default 10 minutes). */
    echoHorizonMs?: number;
    /** T-109: Caller agent name/identifier for provenance checking. */
    agent?: string;
    /** T-111: Suppress chunks/memories already seen within TTL window. */
    suppressSeenChunks?: boolean;
    /** T-111: Seen-chunk TTL in milliseconds (default: 5 minutes / 300,000ms). */
    seenChunkTtlMs?: number;
    /** T-111: Whether to record returned entries into seen-chunk tracker. */
    recordSeenChunks?: boolean;
    /** T-118: Caller or detected task intent for query-intent bias. */
    taskIntent?: TaskIntent;
    inferIntent?: boolean;
    /** T-119: Rank candidates by multiplicative effective_score (base × reinforcement × decay) instead of additive totalScore. */
    useEffectiveScore?: boolean;
    /** T-120: Rank candidates using Reciprocal Rank Fusion (RRF). */
    useRrf?: boolean;
    /** T-120: RRF configuration when useRrf is enabled. */
    rrfConfig?: RrfConfig;
    /** T-120: A/B testing variant for RRF presets ('A'/'control' vs 'B'/'treatment'). */
    rrfVariant?: RrfVariant;
  } = {},
): Promise<MultiFactorScoreResult[]> {
  const hasRawQuery = query.trim().length > 0;
  const effectiveQuery = hasRawQuery ? sanitizeSearchQuery(query) : "";
  if (hasRawQuery && effectiveQuery.length === 0) {
    return [];
  }
  const queryTokens = tokenize(effectiveQuery);
  const now = options.now ?? Date.now();
  const workspaceRoot = store.dir;
  const effectiveTaskIntent =
    options.taskIntent ??
    (options.inferIntent !== false && effectiveQuery.trim().length > 0 ? detectQueryIntent(effectiveQuery) : undefined);

  // 1. T-070 & T-072: FTS5-tokenizer-matched abstention gate before FTS5 search
  const ftsMatchIds = new Set<string>();
  const abstention = evaluateAbstentionGate(effectiveQuery);
  if (store.db && effectiveQuery.trim() && !abstention.abstain) {
    try {
      const ftsResults = searchMemoriesFts(store.db, effectiveQuery);
      if (ftsResults.degraded) {
        console.warn(`[FTS5_DEGRADED] Lexical FTS signal unavailable for ranking query "${query}": ${ftsResults.error}`);
      } else {
        for (const res of ftsResults.slice(0, 15)) {
          ftsMatchIds.add(res.entry.id);
        }
      }
    } catch (err) {
      console.warn(`[FTS5_DEGRADED] FTS exception during ranking: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 1.5. T-307: Hebbian associative candidate expansion from top matches
  const hebbianExpandedIds = new Set<string>();
  if (store.memoryDir && ftsMatchIds.size > 0) {
    try {
      const { getAssociatedMemories } = await import("../plasticity.ts");
      for (const id of Array.from(ftsMatchIds).slice(0, 3)) {
        const associated = getAssociatedMemories(id, store.memoryDir);
        for (const assoc of associated.slice(0, 5)) {
          if (assoc.weight >= 0.2) {
            ftsMatchIds.add(assoc.targetId);
            hebbianExpandedIds.add(assoc.targetId);
          }
        }
      }
    } catch {}
  }

  // 2. Optional Blast Radius pre-flight via Code Intelligence Provider
  const blastRadiusFiles = new Set<string>();
  if (options.targetSymbol || options.activeFilePath) {
    try {
      const target = options.targetSymbol || options.activeFilePath!;
      const blast = await defaultRegistry.getBlastRadiusWithFallback(target, workspaceRoot);
      for (const f of blast.affectedFiles) {
        blastRadiusFiles.add(f.toLowerCase());
      }
    } catch {}
  }

  // 3. Filter candidates
  let entries = list(store);
  if (options.project) {
    entries = entries.filter((e) => e.project === options.project);
  }
  if (!options.includeSuperseded) {
    entries = entries.filter((e) => e.status !== "superseded" && e.status !== "rejected");
  }
  // T-405: conflicted candidates vetoed before scoring — a rank discount
  // (STATUS_PENALTY -0.8) is not a filter; #313 showed conflicted entries
  // surfacing as kept:high_relevance.
  if (!options.includeConflicted) {
    entries = entries.filter((e) => e.status !== "conflicted");
  }
  // T-108: Re-injection suppression per session
  if (options.sessionId && options.suppressReinjection !== false) {
    const filtered = defaultReinjectionTracker.filterSuppressed(options.sessionId, entries, {
      turn: options.sessionTurn,
      window: options.reinjectionWindow,
    });
    entries = filtered.allowed;
  }
  // T-109: Self-echo suppression via capture-side provenance
  if (options.suppressSelfEcho !== false && (options.sessionId || options.agent)) {
    const echoFiltered = filterSelfEchoes(entries, {
      sessionId: options.sessionId,
      agent: options.agent,
      now,
      echoHorizonMs: options.echoHorizonMs,
    });
    entries = echoFiltered.allowed;
  }
  // T-111: Seen-chunk TTL suppression
  if (options.sessionId && (options.suppressSeenChunks || options.seenChunkTtlMs !== undefined)) {
    const seenFiltered = defaultSeenChunkTracker.filterSeen(options.sessionId, entries, {
      now,
      ttlMs: options.seenChunkTtlMs,
    });
    entries = seenFiltered.allowed;
  }

  // T-137: Vector-upgrade degradation path — resolve semantic scores if embedder configured
  let semanticScores = options.semanticScores;
  if (!semanticScores && store.db && effectiveQuery.trim()) {
    try {
      const { semanticScoresFor } = await import("./embed-store.ts");
      semanticScores = (await semanticScoresFor(store, effectiveQuery)) ?? undefined;
    } catch {
      // Cleanly degrade to FTS5 floor without throwing
      semanticScores = undefined;
    }
  }

  // 4. T-314: Ingest hot candidate IDs and build candidate origin sources
  const candidateSources = new Map<string, Set<RetrievalSourceChannel>>();
  const hotIds = getHotCandidateIds(store, store.memoryDir || store.dir);
  for (const id of hotIds) {
    if (!candidateSources.has(id)) candidateSources.set(id, new Set());
    candidateSources.get(id)!.add("hot");
  }
  for (const id of ftsMatchIds) {
    if (!candidateSources.has(id)) candidateSources.set(id, new Set());
    candidateSources.get(id)!.add("fts");
  }
  if (semanticScores) {
    for (const [id, score] of semanticScores) {
      if (score >= 0.30) {
        if (!candidateSources.has(id)) candidateSources.set(id, new Set());
        candidateSources.get(id)!.add("vector");
      }
    }
  }

  // T-616: for non-empty text queries, drop rows with zero content-similarity
  // signal BEFORE scoring and applying `limit` / `tokenBudget`.
  // Hebbian-expanded graph associates (weight >= 0.2 from an FTS match) stay
  // eligible because they are linked from a content-matching anchor.
  if (queryTokens.length > 0) {
    entries = entries.filter(
      (entry) =>
        hebbianExpandedIds.has(entry.id) ||
        hasContentSimilaritySignal(entry, queryTokens, {
          semanticScore: semanticScores?.get(entry.id),
        }),
    );
  }

  // Score candidates
  const scored = entries.map((entry) =>
    calculateMultiFactorScore(entry, queryTokens, {
      now,
      workspaceRoot,
      activeFilePath: options.activeFilePath,
      targetSymbol: options.targetSymbol,
      ftsMatchIds,
      blastRadiusFiles,
      semanticScores,
      taskIntent: effectiveTaskIntent,
      useEffectiveScore: options.useEffectiveScore,
      sourceChannels: candidateSources,
    }),
  );

  // 4.5. T-120: Optional Reciprocal Rank Fusion (RRF) across multi-signals
  if (options.useRrf || options.rrfVariant !== undefined || options.rrfConfig !== undefined) {
    const { k, weights, variant } = resolveRrfConfig(
      options.rrfConfig ?? (options.rrfVariant ? { variant: options.rrfVariant } : {}),
    );

    // Compute ranks across 4 key signals: lexical, semantic, graph, recency
    const lexicalRanked = [...scored].sort((a, b) => (b.factors.baseApplicability + b.factors.bm25Match) - (a.factors.baseApplicability + a.factors.bm25Match));
    const semanticRanked = [...scored].sort((a, b) => (b.factors.semanticMatch ?? 0) - (a.factors.semanticMatch ?? 0));
    const graphRanked = [...scored].sort((a, b) => (b.factors.exactSymbolMatch + b.factors.graphOverlap + b.factors.blastRadius) - (a.factors.exactSymbolMatch + a.factors.graphOverlap + a.factors.blastRadius));
    const recencyRanked = [...scored].sort((a, b) => {
      const bU = Date.parse(b.entry.updated_at);
      const aU = Date.parse(a.entry.updated_at);
      return (Number.isNaN(bU) ? 0 : bU) - (Number.isNaN(aU) ? 0 : aU);
    });

    const lexRanks = new Map<string, number>();
    lexicalRanked.forEach((s, idx) => lexRanks.set(s.entry.id, idx + 1));
    const semRanks = new Map<string, number>();
    semanticRanked.forEach((s, idx) => semRanks.set(s.entry.id, idx + 1));
    const graphRanks = new Map<string, number>();
    graphRanked.forEach((s, idx) => graphRanks.set(s.entry.id, idx + 1));
    const recencyRanks = new Map<string, number>();
    recencyRanked.forEach((s, idx) => recencyRanks.set(s.entry.id, idx + 1));

    for (const item of scored) {
      const rrf = calculateRrfItemScore([
        { rank: lexRanks.get(item.entry.id) ?? 999, weight: weights.lexical ?? 1.0, signal: "lexical" },
        { rank: semRanks.get(item.entry.id) ?? 999, weight: weights.semantic ?? 1.0, signal: "semantic" },
        { rank: graphRanks.get(item.entry.id) ?? 999, weight: weights.graph ?? 0.8, signal: "graph" },
        { rank: recencyRanks.get(item.entry.id) ?? 999, weight: weights.recency ?? 0.5, signal: "recency" },
      ], k);
      item.rrfScore = rrf;
      item.score = rrf;
      item.why_retrieved = item.why_retrieved ?? [];
      item.why_retrieved.push("rrf_fused");
      if (variant) {
        item.why_retrieved.push(`rrf_variant:${variant}`);
      }
    }
  }

  // 5. Sort descending by score (or effectiveScore if useEffectiveScore is true) and apply conditional rerank (T-115)
  scored.sort((a, b) => {
    const valA = options.useEffectiveScore ? (a.effectiveScore ?? a.score) : a.score;
    const valB = options.useEffectiveScore ? (b.effectiveScore ?? b.score) : b.score;
    if (valB !== valA) return valB - valA;
    const bU = Date.parse(b.entry.updated_at);
    const aU = Date.parse(a.entry.updated_at);
    return (Number.isNaN(bU) ? 0 : bU) - (Number.isNaN(aU) ? 0 : aU);
  });
  // Holes in a candidate array would reach the packing loops as undefined.
  const ranked = conditionalRerank(scored).filter(
    (item): item is (typeof scored)[number] => Boolean(item?.entry),
  );

  const limit = options.limit !== undefined ? clampLimit(options.limit, 10, 200, 1) : 10;

  // 6. Token Budget Knapsack Packing: Critical constraints fit first
  if (options.tokenBudget && options.tokenBudget > 0) {
    const packed: MultiFactorScoreResult[] = [];
    let tokensUsed = 0;

    // First pass: pack high-scoring critical constraints / timeless rules / negative lessons
    const isPriorityGuardrail = (e: MemoryEntry) =>
      e.type === "constraint" ||
      e.temporal_mode === "timeless" ||
      e.type === "negative" ||
      e.tags?.includes("anti-pattern") ||
      e.negative;

    const priorityGuardrails = ranked.filter(
      (s) => isPriorityGuardrail(s.entry) && s.score > 0.4,
    );

    for (const item of priorityGuardrails) {
      if (packed.length >= limit) break;
      const tokens = Math.ceil(((item.entry.title?.length ?? 0) + (item.entry.content?.length ?? 0)) / 4);
      if (tokensUsed + tokens <= options.tokenBudget) {
        packed.push(item);
        tokensUsed += tokens;
      }
    }

    // Second pass: pack remaining highest-scoring entries
    const packedIds = new Set(packed.map((p) => p.entry.id));
    for (const item of ranked) {
      if (!item?.entry) continue;
      if (packed.length >= limit) break;
      if (packedIds.has(item.entry.id)) continue;
      const tokens = Math.ceil(((item.entry.title?.length ?? 0) + (item.entry.content?.length ?? 0)) / 4);
      if (tokensUsed + tokens <= options.tokenBudget) {
        packed.push(item);
        tokensUsed += tokens;
      }
    }

    const results = packed;
    if (options.sessionId && (options.recordSeenChunks || options.suppressSeenChunks || options.seenChunkTtlMs !== undefined)) {
      defaultSeenChunkTracker.recordSeen(
        options.sessionId,
        results.map((r) => r.entry),
        { now, ttlMs: options.seenChunkTtlMs }
      );
    }
    return results;
  }

  const results = ranked.slice(0, limit);
  if (options.sessionId && (options.recordSeenChunks || options.suppressSeenChunks || options.seenChunkTtlMs !== undefined)) {
    defaultSeenChunkTracker.recordSeen(
      options.sessionId,
      results.map((r) => r.entry),
      { now, ttlMs: options.seenChunkTtlMs }
    );
  }
  return results;
}

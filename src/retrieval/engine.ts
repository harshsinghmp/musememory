import type { Store } from "../store.ts";
import { list, countMemories, isTombstoned } from "../store.ts";
import { getMemoryById } from "../sqlite.ts";
import {
  queryContext,
  searchTemporal,
  formatPromptContext,
  clampLimit,
  expandFusedWikilinks,
  isExpired,
  type ContextQueryOptions,
  type FormattedContext,
  type ScoredEntry,
  type ExpandedWikilink,
} from "../retrieval.ts";
import { searchTree, buildTreeIndex, loadTreeIndex, type TreeSearchResult, type TreeIndex } from "./tree-index.ts";
import { hybridSearch, rebuildIndex, saveIndex, indexFilePath, loadIndex, hasVectorIndex, vectorIndexSize } from "../vector.ts";
import { searchPageIndex, listPageIndexes } from "../pageindex/engine.ts";
import { isDraftMemory } from "../drafts.ts";
import { buildIndexExplain } from "./explain.ts";
import { tokenize } from "./scoring.ts";
import {
  INSUFFICIENT_EVIDENCE_MESSAGE,
  INSUFFICIENT_EVIDENCE_REASON,
  INSUFFICIENT_EVIDENCE_TEXT,
  hasContentSimilaritySignal,
} from "./search_abstention.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface UnifiedSearchOptions extends ContextQueryOptions {
  /** Search execution strategy: 'auto' (default), 'exact', 'hybrid', 'tree', or 'pageindex' */
  mode?: "auto" | "exact" | "hybrid" | "tree" | "pageindex";
  /** Optional document index path for pageindex searches */
  docPath?: string;
}

export interface UnifiedSearchResult {
  mode: "exact" | "hybrid" | "tree" | "pageindex";
  results: ScoredEntry[];
  totalTokensUsed: number;
  explanation?: string;
  stale?: boolean;
  fromCache?: boolean;
  confidence_mode?: "confident_match" | "no_confident_match";
  no_confident_match?: boolean;
  /** T-616: Set when a non-empty query returned zero rows after removing zero-content matches (not a calibrated confidence threshold). */
  abstention_reason?: "insufficient_evidence";
  /** T-616: Human-readable explanation when a non-empty query returned zero rows. */
  message?: string;
  /** T-128: Confident non-draft answers meeting confidence threshold. */
  confident_answers?: ScoredEntry[];
  /** T-128: Draft answers segregated from confident answers. */
  draft_answers?: ScoredEntry[];
  /** T-083: Point-in-time timestamp if as_of evaluation was requested */
  as_of?: string;
  /** T-083: Memories whose validity is undetermined at as_of */
  undetermined?: ScoredEntry[];
  /** T-089: Memories withheld by provenance veracity or trust filters */
  withheld?: Array<{ id: string; reason: string }>;
  /** T-096: Count of superseded or inactive memories filtered out during retrieval */
  hidden_count?: number;
  /** T-097: Count of near-duplicate memories suppressed by prefer_observations */
  deduped_count?: number;
  /** T-098: Progressively expanded wikilinks resolved from primary fused candidates */
  expanded_wikilinks?: ExpandedWikilink[];
  /** T-098: Count of wikilinks expanded after fusion */
  expanded_count?: number;
}

export interface ReindexReport {
  vectorEntries: number;
  treeShards: number;
  timestamp: string;
}

/**
 * Adaptive Query Planner & Unified Retrieval Engine:
 * Intelligently routes queries across Exact Bi-Temporal Knapsack, Fused Trigram Hybrid,
 * Partitioned Hierarchical Tree Index, or PageIndex Document Tree based on store characteristics.
 */
export class RetrievalEngine {
  /**
   * Unified search across all indexed memories and documents.
   */
  static search(
    store: Store,
    memoryDir: string,
    query: string,
    options: UnifiedSearchOptions = {},
  ): UnifiedSearchResult {
    const mode = options.mode ?? "auto";
    const isDegraded = store.circuit?.isDegraded() ?? false;
    let fallbackStale = false;
    let fallbackExplanation: string | undefined;

    // 1. PageIndex Document Search
    if (mode === "pageindex" || (options.docPath && existsSync(options.docPath))) {
      try {
        const docs = listPageIndexes(memoryDir, options.project);
        if (docs.length > 0) {
          const pageResults = searchPageIndex(docs[0], { query, tokenBudget: options.tokenBudget });
          const mapped: ScoredEntry[] = pageResults.results.map((r) => {
            const entry = {
              id: r.nodeId,
              title: r.title,
              content: r.summary,
              project: options.project ?? "doc",
              status: "active" as const,
              type: "discovery" as const,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
            return {
              entry,
              score: r.score,
              ...(options.explain === true
                ? {
                    explain: buildIndexExplain({
                      scorer: "pageindex",
                      entry,
                      score: r.score,
                      evidence: pageResults.reasoning ?? "pageindex score",
                    }),
                  }
                : {}),
            };
          });
          const minScore = options.minScoreThreshold ?? 0.45;
          const confident_answers = mapped.filter((r) => (!query.trim() || r.score >= minScore) && !isDraftMemory(r.entry));
          const draft_answers = mapped.filter((r) => isDraftMemory(r.entry));
          const hasConfidentMatch = confident_answers.length > 0;
          return {
            mode: "pageindex",
            results: mapped,
            totalTokensUsed: pageResults.tokensUsed,
            explanation: pageResults.reasoning,
            stale: isDegraded,
            fromCache: false,
            confidence_mode: hasConfidentMatch ? "confident_match" : "no_confident_match",
            no_confident_match: !hasConfidentMatch,
            confident_answers,
            draft_answers: draft_answers.length > 0 ? draft_answers : undefined,
          };
        } else if (mode === "pageindex") {
          fallbackStale = true;
          fallbackExplanation = "Degraded read: requested pageindex search has no index; fell back to exact search";
        }
      } catch (err: unknown) {
        if (mode === "pageindex") {
          fallbackStale = true;
          fallbackExplanation = `Degraded read: pageindex search failed (${err instanceof Error ? err.message : String(err)}); fell back to exact search`;
        }
      }
    }

    // 2. Partitioned Tree Index Search
    const treeDir = join(memoryDir, "tree");
    const hasTree = existsSync(treeDir);
    const memCount = countMemories(store);

    if (mode === "tree" || (mode === "auto" && options.as_of === undefined && hasTree && memCount >= 500)) {
      try {
        const treeIndex = loadTreeIndex(memoryDir);
        if (treeIndex) {
          const treeRes: TreeSearchResult = searchTree(treeIndex, {
            query,
            project: options.project,
            type: options.type as any,
            tokenBudget: options.tokenBudget,
            disclosureDepth: options.depth ?? "L2",
          });

          if (treeRes.nodes.length > 0) {
            // #435: the persisted tree index is a stale projection — deleteEntry does not
            // rewrite it — so a node is only a candidate. Resolve each hit against the live
            // store and return the live entry: tree nodes carry a synthetic `node_…` id and a
            // copied status, which made `memory_read` miss and served erased/superseded rows.
            const now = options.now ?? Date.now();
            const queryTokens = tokenize(query);
            const mapped: ScoredEntry[] = [];
            for (const sn of treeRes.nodes) {
              const memoryId = sn.node.memoryIds[0];
              if (typeof memoryId !== "string" || memoryId.length === 0) continue;
              const live = store.db ? getMemoryById(store.db, memoryId) : null;
              if (!live) continue;
              if (isTombstoned(store, memoryId)) continue;
              if (!options.includeSuperseded && (live.status === "superseded" || live.status === "rejected")) continue;
              if (!options.includeConflicted && live.status === "conflicted") continue;
              if (!options.includeArchived && live.status === "archived") continue;
              const expired = isExpired(live, now);
              if (!options.includeExpired && expired) continue;
              if (queryTokens.length > 0 && !hasContentSimilaritySignal(live, queryTokens)) continue;
              mapped.push({
                entry: live,
                score: sn.score,
                ...(expired ? { expired: true, expired_label: "[EXPIRED]" } : {}),
                ...(options.explain === true
                  ? {
                      explain: buildIndexExplain({
                        scorer: "tree_index",
                        entry: live,
                        score: sn.score,
                        evidence: `tree shard score (depth=${options.depth ?? "L2"})`,
                      }),
                    }
                  : {}),
              });
            }

            const minScore = options.minScoreThreshold ?? 0.45;
            const confident_answers = mapped.filter((r) => (!query.trim() || r.score >= minScore) && !isDraftMemory(r.entry));
            const draft_answers = mapped.filter((r) => isDraftMemory(r.entry));
            const hasConfidentMatch = confident_answers.length > 0;
            const insufficientEvidence = query.trim().length > 0 && mapped.length === 0;
            return {
              mode: "tree",
              results: mapped,
              totalTokensUsed: treeRes.tokensUsed,
              explanation: insufficientEvidence
                ? INSUFFICIENT_EVIDENCE_MESSAGE
                : `Tree search evaluated ${treeRes.shardsSearched} shards with progressive disclosure ${options.depth ?? "L2"}`,
              stale: isDegraded,
              fromCache: false,
              confidence_mode: hasConfidentMatch ? "confident_match" : "no_confident_match",
              no_confident_match: !hasConfidentMatch,
              ...(insufficientEvidence
                ? {
                    abstention_reason: INSUFFICIENT_EVIDENCE_REASON,
                    message: INSUFFICIENT_EVIDENCE_TEXT,
                  }
                : {}),
              confident_answers,
              draft_answers: draft_answers.length > 0 ? draft_answers : undefined,
            };
          }
        }
        if (mode === "tree") {
          fallbackStale = true;
          fallbackExplanation = "Degraded read: requested tree search found no index or matches; fell back to exact search";
        }
      } catch (err: unknown) {
        if (mode === "tree") {
          fallbackStale = true;
          fallbackExplanation = `Degraded read: tree search failed (${err instanceof Error ? err.message : String(err)}); fell back to exact search`;
        }
      }
    }

    // 3. Fused Hybrid Vector Search
    // Issue #497: the index is a vec0 table now, so "is there an index" is a
    // backend question, not an index.json file existence check.
    const hasVec = hasVectorIndex(store, memoryDir);

    if (mode === "hybrid" || (mode === "auto" && options.as_of === undefined && hasVec && memCount > 100)) {
      try {
        const hybridResults = hybridSearch(store, memoryDir, query, {
          limit: options.limit !== undefined ? clampLimit(options.limit, 10, 200, 1) : 10,
          // T-303: hybrid is scale-gated, so it must apply the same lifecycle/project
          // row filter as the exact path or stale/cross-project rows leak into context.
          project: options.project,
          includeSuperseded: options.includeSuperseded,
          includeConflicted: options.includeConflicted,
          includeArchived: options.includeArchived,
          includeExpired: options.includeExpired,
          now: options.now,
          explain: options.explain === true,
          requireContentMatch: true,
        });

        if (hybridResults && (hybridResults.length > 0 || (query.trim().length > 0 && mode === "hybrid"))) {
          const expiryClock = options.now ?? Date.now();
          const mapped: ScoredEntry[] = hybridResults.map((r) => {
            const expired = isExpired(r.entry, expiryClock);
            return {
              entry: r.entry,
              score: r.score,
              ...(expired ? { expired: true, expired_label: "[EXPIRED]" } : {}),
              ...(r.explain ? { explain: r.explain } : {}),
            };
          });

          // T-064 / T-304: check if vector index is stale compared to store memory count
          // Issue #497: read the size from whichever backend is live (vec0 or the snapshot).
          let isVectorStale = false;
          try {
            const indexed = vectorIndexSize(store, memoryDir);
            if (indexed !== null && indexed !== memCount) {
              isVectorStale = true;
            }
          } catch {}

          const minScore = options.minScoreThreshold ?? 0.45;
          const confident_answers = mapped.filter((r) => (!query.trim() || r.score >= minScore) && !isDraftMemory(r.entry));
          const draft_answers = mapped.filter((r) => isDraftMemory(r.entry));
          const hasConfidentMatch = confident_answers.length > 0;
          const insufficientEvidence = query.trim().length > 0 && mapped.length === 0;

          return {
            mode: "hybrid",
            results: mapped,
            totalTokensUsed: Math.ceil(mapped.reduce((acc, r) => acc + r.entry.content.length, 0) / 4),
            explanation: insufficientEvidence
              ? INSUFFICIENT_EVIDENCE_MESSAGE
              : isVectorStale
                ? `Degraded read: Hybrid BM25 + Vector search retrieved ${mapped.length} entries (vector index is stale)`
                : `Hybrid BM25 + Vector search retrieved ${mapped.length} entries`,
            stale: isDegraded || isVectorStale,
            fromCache: false,
            confidence_mode: hasConfidentMatch ? "confident_match" : "no_confident_match",
            no_confident_match: !hasConfidentMatch,
            ...(insufficientEvidence
              ? {
                  abstention_reason: INSUFFICIENT_EVIDENCE_REASON,
                  message: INSUFFICIENT_EVIDENCE_TEXT,
                }
              : {}),
            confident_answers,
            draft_answers: draft_answers.length > 0 ? draft_answers : undefined,
          };
        }
        if (mode === "hybrid") {
          fallbackStale = true;
          fallbackExplanation = "Degraded read: requested hybrid vector index missing or returned no results; fell back to exact search";
        }
      } catch (err: unknown) {
        if (mode === "hybrid") {
          fallbackStale = true;
          fallbackExplanation = `Degraded read: hybrid vector search failed (${err instanceof Error ? err.message : String(err)}); fell back to exact search`;
        }
      }
    }

    // 4. Default / Exact Bi-Temporal Knapsack Search
    const exact = queryContext(store, query, options);
    return {
      mode: "exact",
      results: exact.results,
      totalTokensUsed: exact.totalTokensUsed ?? 0,
      stale: isDegraded || fallbackStale || exact.stale,
      fromCache: exact.fromCache ?? false,
      explanation:
        fallbackExplanation ??
        (isDegraded
          ? "Degraded read: circuit breaker is open"
          : exact.abstention_reason
            ? INSUFFICIENT_EVIDENCE_MESSAGE
            : undefined),
      confidence_mode: exact.mode,
      no_confident_match: exact.no_confident_match,
      ...(exact.abstention_reason ? { abstention_reason: exact.abstention_reason } : {}),
      ...(exact.message ? { message: exact.message } : {}),
      confident_answers: exact.confident_answers,
      draft_answers: exact.draft_answers,
      as_of: exact.as_of,
      undetermined: exact.undetermined,
      withheld: exact.withheld,
      hidden_count: exact.hidden_count,
      deduped_count: exact.deduped_count,
      expanded_wikilinks: exact.expanded_wikilinks,
      expanded_count: exact.expanded_count,
    };
  }

  /**
   * T-083: Bi-temporal point-in-time search returning results and undetermined candidates.
   */
  static searchAsOf(
    store: Store,
    memoryDir: string,
    query: string,
    asOfTime: string | number,
    options: UnifiedSearchOptions = {},
  ): UnifiedSearchResult {
    return RetrievalEngine.search(store, memoryDir, query, {
      ...options,
      as_of: asOfTime,
      mode: "exact",
    });
  }

  /**
   * T-085: Point-in-time temporal search default-excluding superseded entries.
   */
  static searchTemporal(
    store: Store,
    _memoryDir: string,
    query: string,
    atTime: string | number,
    options: UnifiedSearchOptions & { includeSuperseded?: boolean } = {},
  ): UnifiedSearchResult {
    const res = searchTemporal(store, query, atTime, {
      ...options,
      includeSuperseded: options.includeSuperseded === true,
    });
    return {
      mode: "exact",
      results: res.results,
      totalTokensUsed: res.totalTokensUsed ?? 0,
      stale: res.stale ?? false,
      fromCache: res.fromCache ?? false,
      confidence_mode: res.mode,
      no_confident_match: res.no_confident_match,
      ...(res.abstention_reason ? { abstention_reason: res.abstention_reason } : {}),
      ...(res.message ? { message: res.message } : {}),
      as_of: res.as_of,
      undetermined: res.undetermined,
    };
  }

  /**
   * High-leverage prompt context builder (USER.md + CURRENT.md + Ranked Memories + Wiki).
   */
  static formatPromptContext(
    store: Store,
    memoryDir?: string,
    query: string = "",
    options: ContextQueryOptions = {},
  ): FormattedContext {
    return formatPromptContext(store, memoryDir, query, options);
  }

  /**
   * Re-index all backends (vector, tree shards) in a single coordinated pass.
   */
  static reindexAll(store: Store, memoryDir: string): ReindexReport {
    // 1. Rebuild Vector BM25 + Trigram Index
    const vecIndex = rebuildIndex(store);
    saveIndex(vecIndex, memoryDir);

    // 2. Rebuild Hierarchical Sharded Tree Index
    const treeReport = buildTreeIndex(store, memoryDir);

    return {
      vectorEntries: Object.keys(vecIndex.entries).length,
      treeShards: treeReport.totalNodes,
      timestamp: new Date().toISOString(),
    };
  }
}

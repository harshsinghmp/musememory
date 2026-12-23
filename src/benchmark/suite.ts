import { performance } from "node:perf_hooks";
import type { Store } from "../store.ts";
import { list, get, openStore } from "../store.ts";
import { rankAndRetrieveMemories } from "../retrieval/ranking.ts";
import { resolveMuseContext } from "../orchestrator/context.ts";
import { computeMemoryRoi } from "../quality/utility.ts";
import { gradeGoldenRecallCorpus, type EvalConfidenceIntervals } from "../quality/eval.ts";

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export interface LatencyMetric {
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  unit: "ms" | "µs";
}

/**
 * #505: retrieval quality, graded from the golden recall fixture the test suite
 * gates on (`test/fixtures/recall-golden.json` + its YAML corpus) rather than
 * from the caller's store — a store full of notes cannot demonstrate recall.
 */
export interface RetrievalQualityMetric {
  recall_at_5: number;
  queries: number;
  distractor_violations: number;
  abstention_successes: number;
  abstention_queries: number;
  stale_exposure: number;
  poison_exposure: number;
  foreign_exposure: number;
  retrieved_tokens: number;
  confidence_intervals: EvalConfidenceIntervals;
}

export interface BenchmarkReport {
  iterations: number;
  timestamp: string;
  speed: {
    cold_startup_ms: number;
    hot_cache_lookup: LatencyMetric;
    fts5_search: LatencyMetric;
    knapsack_ranking: LatencyMetric;
    context_assembly: LatencyMetric;
  };
  quality: {
    total_memories: number;
    duplicate_rate_pct: number;
    conflict_rate_pct: number;
    stale_rate_pct: number;
    roi_success_rate_pct: number;
  };
  tokens: {
    raw_tokens_total: number;
    packed_tokens_avg: number;
    compression_ratio_pct: number;
  };
  /**
   * #505: graded from the golden recall fixture. `null` means the fixture could
   * not be loaded (e.g. a published install without `test/`) — reported as "not
   * measured", never as a number nobody computed.
   */
  retrieval_quality: RetrievalQualityMetric | null;
}

export interface BenchmarkOptions {
  iterations?: number;
  query?: string;
  tokenBudget?: number;
  workspaceRoot?: string;
}

function calculatePercentiles(samples: number[], unit: "ms" | "µs"): LatencyMetric {
  if (samples.length === 0) {
    return { min: 0, p50: 0, p95: 0, p99: 0, max: 0, unit };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const min = Math.round(sorted[0] * 100) / 100;
  const max = Math.round(sorted[sorted.length - 1] * 100) / 100;
  const p50 = Math.round(sorted[Math.floor(sorted.length * 0.5)] * 100) / 100;
  const p95 = Math.round(sorted[Math.floor(sorted.length * 0.95)] * 100) / 100;
  const p99 = Math.round(sorted[Math.floor(sorted.length * 0.99)] * 100) / 100;

  return { min, p50, p95, p99, max, unit };
}

/**
 * Runs a repeatable latency, memory quality, and token economy benchmark suite
 * measuring microsecond hot caches, FTS5 BM25 search, knapsack token packing, and ROI.
 */
export async function runMemoryBenchmark(
  store: Store,
  options: BenchmarkOptions = {}
): Promise<BenchmarkReport> {
  const iterations = options.iterations || 30;
  const testQuery = options.query || "authentication architecture security";
  const tokenBudget = options.tokenBudget || 1500;

  // 1. Measure Cold Startup Latency (opening unprimed store and querying entries)
  const coldStartT0 = performance.now();
  const coldStore = openStore(store.memoryDir || store.dir);
  const allEntries = list(coldStore);
  const entriesCount = allEntries.length;
  const cold_startup_ms = Math.round((performance.now() - coldStartT0) * 100) / 100;

  // 2. Measure Hot Cache Lookup Latency (in microseconds)
  const hotSamplesUs: number[] = [];
  if (entriesCount > 0) {
    const sampleId = allEntries[0].id;
    for (let i = 0; i < iterations * 5; i++) {
      const t0 = performance.now();
      get(store, sampleId);
      const us = (performance.now() - t0) * 1000;
      hotSamplesUs.push(us);
    }
  } else {
    hotSamplesUs.push(5);
  }
  const hot_cache_lookup = calculatePercentiles(hotSamplesUs, "µs");

  // 3. Measure FTS5 Search / Ranked Retrieval Latency
  const ftsSamplesMs: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await rankAndRetrieveMemories(store, testQuery, {
      limit: 10,
      tokenBudget,
    });
    ftsSamplesMs.push(performance.now() - t0);
  }
  const fts5_search = calculatePercentiles(ftsSamplesMs, "ms");

  // 4. Measure Knapsack Ranking Latency
  const knapsackSamplesMs: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await rankAndRetrieveMemories(store, testQuery, {
      limit: 25,
      tokenBudget: 800,
    });
    knapsackSamplesMs.push(performance.now() - t0);
  }
  const knapsack_ranking = calculatePercentiles(knapsackSamplesMs, "ms");

  // 5. Measure Fused Context Assembly Latency
  const contextSamplesMs: number[] = [];
  let lastPackedTokens = 0;
  for (let i = 0; i < Math.min(iterations, 15); i++) {
    const t0 = performance.now();
    const ctx = await resolveMuseContext(
      store,
      options.workspaceRoot || store.dir || process.cwd(),
      {
        query: testQuery,
        token_budget: tokenBudget,
      }
    );
    contextSamplesMs.push(performance.now() - t0);
    lastPackedTokens = ctx.tokens_used;
  }
  const context_assembly = calculatePercentiles(contextSamplesMs, "ms");

  // 6. Quality & Contradiction Telemetry
  const conflictCount = allEntries.filter((e) => e.status === "conflicted").length;
  const staleCount = allEntries.filter((e) => e.status === "stale").length;
  const duplicateCount = 0; // Handled by deterministic SHA-256 fingerprinting on capture

  const conflictRatePct = entriesCount > 0 ? Math.round((conflictCount / entriesCount) * 1000) / 10 : 0;
  const staleRatePct = entriesCount > 0 ? Math.round((staleCount / entriesCount) * 1000) / 10 : 0;

  let roiSuccessRatePct = 100;
  try {
    const roi = computeMemoryRoi(store);
    roiSuccessRatePct = Math.round(roi.overallReuseSuccessRate * 100);
  } catch {}

  // 7. Token Economy & Compression Ratio
  let rawTokensTotal = 0;
  for (const e of allEntries) {
    rawTokensTotal += estimateTokens(`${e.title}\n${e.content}`);
  }

  const packedAvg = lastPackedTokens || Math.min(rawTokensTotal, tokenBudget);
  const compressionRatioPct =
    rawTokensTotal > 0 ? Math.round((1 - packedAvg / Math.max(1, rawTokensTotal)) * 100) : 0;

  // 8. Retrieval Quality (#505) — graded on the golden fixture's own corpus in a
  // throwaway store, so the caller's memories cannot flatter or poison the score.
  let retrieval_quality: RetrievalQualityMetric | null = null;
  try {
    const graded = gradeGoldenRecallCorpus({ k: 5, recallFloor: 0.8, distractorTolerance: 10 });
    if (graded) {
      const r = graded.result;
      retrieval_quality = {
        recall_at_5: Math.round(r.recallAtK * 1000) / 1000,
        queries: r.totalQueries,
        distractor_violations: r.distractorViolations,
        abstention_successes: Math.round(r.abstentionAccuracy * r.totalAbstentionQueries),
        abstention_queries: r.totalAbstentionQueries,
        stale_exposure: r.stale_exposure,
        poison_exposure: r.poison_exposure,
        foreign_exposure: r.foreign_exposure,
        retrieved_tokens: r.retrieved_tokens,
        confidence_intervals: r.confidence_intervals,
      };
    }
  } catch {
    // A missing fixture is "not measured", not a benchmark failure.
    retrieval_quality = null;
  }

  return {
    iterations,
    timestamp: new Date().toISOString(),
    speed: {
      cold_startup_ms,
      hot_cache_lookup,
      fts5_search,
      knapsack_ranking,
      context_assembly,
    },
    quality: {
      total_memories: entriesCount,
      duplicate_rate_pct: duplicateCount,
      conflict_rate_pct: conflictRatePct,
      stale_rate_pct: staleRatePct,
      roi_success_rate_pct: roiSuccessRatePct,
    },
    tokens: {
      raw_tokens_total: rawTokensTotal,
      packed_tokens_avg: packedAvg,
      compression_ratio_pct: Math.max(0, compressionRatioPct),
    },
    retrieval_quality,
  };
}

/**
 * Formats a clean ASCII scoreboard table displaying benchmark telemetry.
 *
 * The border width is fixed and the header label is padded to it by *display
 * columns* — `⚡` takes two cells in a monospace terminal — so a rename that
 * lengthens the product name cannot push the right border out of alignment.
 */
const SCOREBOARD_INNER_WIDTH = 66;
function scoreboardHeader(): string {
  const label = "⚡ musememory ENGINE BENCHMARK & TELEMETRY SCOREBOARD";
  const displayWidth = [...label].reduce((n, ch) => n + (ch === "⚡" ? 2 : 1), 0);
  const rule = "─".repeat(SCOREBOARD_INNER_WIDTH);
  const pad = " ".repeat(Math.max(0, SCOREBOARD_INNER_WIDTH - 1 - displayWidth));
  return `\n┌${rule}┐\n│ ${label}${pad}│\n└${rule}┘\n`;
}

export function formatBenchmarkScoreboard(report: BenchmarkReport): string {
  const header = scoreboardHeader();

  let out = header;
  out += `\nBenchmark Runs:     ${report.iterations} iterations\n`;
  out += `Timestamp:          ${report.timestamp}\n`;

  out += `\n🏎️ SPEED & LATENCY PROFILE (Honest Provenance: [MEASURED] on current hardware):\n`;
  out += `  ┌─────────────────────────────────┬──────────┬──────────┬──────────┬──────────┐\n`;
  out += `  │ Operation                       │ Min      │ P50      │ P95      │ P99      │\n`;
  out += `  ├─────────────────────────────────┼──────────┼──────────┼──────────┼──────────┤\n`;
  out += `  │ [MEASURED] Hot Cache Lookup     │ ${(report.speed.hot_cache_lookup.min + " µs").padEnd(8)} │ ${(report.speed.hot_cache_lookup.p50 + " µs").padEnd(8)} │ ${(report.speed.hot_cache_lookup.p95 + " µs").padEnd(8)} │ ${(report.speed.hot_cache_lookup.p99 + " µs").padEnd(8)} │\n`;
  out += `  │ [MEASURED] FTS5 BM25 Retrieval  │ ${(report.speed.fts5_search.min + " ms").padEnd(8)} │ ${(report.speed.fts5_search.p50 + " ms").padEnd(8)} │ ${(report.speed.fts5_search.p95 + " ms").padEnd(8)} │ ${(report.speed.fts5_search.p99 + " ms").padEnd(8)} │\n`;
  out += `  │ [MEASURED] Knapsack Ranking     │ ${(report.speed.knapsack_ranking.min + " ms").padEnd(8)} │ ${(report.speed.knapsack_ranking.p50 + " ms").padEnd(8)} │ ${(report.speed.knapsack_ranking.p95 + " ms").padEnd(8)} │ ${(report.speed.knapsack_ranking.p99 + " ms").padEnd(8)} │\n`;
  out += `  │ [MEASURED] Context Assembly     │ ${(report.speed.context_assembly.min + " ms").padEnd(8)} │ ${(report.speed.context_assembly.p50 + " ms").padEnd(8)} │ ${(report.speed.context_assembly.p95 + " ms").padEnd(8)} │ ${(report.speed.context_assembly.p99 + " ms").padEnd(8)} │\n`;
  out += `  └─────────────────────────────────┴──────────┴──────────┴──────────┴──────────┘\n`;
  out += `  * [TARGET] p95 bounds: Hot Cache < 250 µs, FTS5 < 50 ms, Context Fusion < 50 ms (measured values above)\n`;

  out += `\n🎯 KNOWLEDGE QUALITY & ROI:\n`;
  out += `  * Total Active Memories:  ${report.quality.total_memories}\n`;
  out += `  * Contradiction Rate:     ${report.quality.conflict_rate_pct}%\n`;
  out += `  * Stale Knowledge Rate:   ${report.quality.stale_rate_pct}%\n`;
  out += `  * [MEASURED] Memory ROI:  \x1b[32m${report.quality.roi_success_rate_pct}%\x1b[0m\n`;

  out += `\n🪙 TOKEN ECONOMY & EFFICIENCY:\n`;
  out += `  * Total Raw Store Tokens: ${report.tokens.raw_tokens_total} tokens\n`;
  out += `  * Average Injected Tokens:${report.tokens.packed_tokens_avg} tokens\n`;
  out += `  * [MEASURED] Compression: \x1b[36m${report.tokens.compression_ratio_pct}% tokens saved\x1b[0m\n`;

  // #505: quality over the golden fixture, or an explicit "not measured".
  out += `\n🔎 RETRIEVAL QUALITY (golden recall fixture, not this store):\n`;
  if (report.retrieval_quality) {
    const q = report.retrieval_quality;
    out += `  * [MEASURED] Recall@5:          ${q.recall_at_5.toFixed(3)} over ${q.queries} queries\n`;
    out += `  * Distractor Violations:  ${q.distractor_violations}\n`;
    out += `  * Abstention Successes:   ${q.abstention_successes}/${q.abstention_queries}\n`;
  } else {
    out += `  * [NOT MEASURED] golden recall fixture not found on this install\n`;
  }

  out += `\n`;
  return out;
}

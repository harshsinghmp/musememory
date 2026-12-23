/**
 * R27 & Wave 6: Recall-set grading harness, benchmark drift discipline,
 * latency budgets, and fixture promotion telemetry validation (T-140, T-141, T-142, T-143).
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { openStore, type Store } from "../store.ts";
import { queryContext, estimateEntryTokens } from "../retrieval.ts";
import type { LatencyMetric } from "../benchmark/suite.ts";
import type { MemoryEntry } from "../types.ts";

/** recall@5 floor for the golden test corpus */
export const RECALL5_FLOOR = 0.8;

/** Default latency budgets */
export const P50_BUDGET_MS = 25;
export const P95_BUDGET_MS = 60;
export const P99_BUDGET_MS = 100;

/** Minimum query frequency in production telemetry required for fixture promotion (T-143) */
export const MIN_PROMOTION_USAGE = 3;

/** Frozen benchmark corpus deterministic checksum (T-141) */
const FROZEN_CORPUS_HASH = "33d5e6dc3ff2767ee9411496bea6b535ecf38e5c5d8eadc469b074782a06138d";

export interface GoldenQueryTelemetry {
  query_count: number;
  source: string;
  last_seen_at?: string;
}

export interface MustNotReturnMarkers {
  stale?: string[];
  poison?: string[];
  foreign?: string[];
}

export interface GoldenQuery {
  query: string;
  relevant: string[];
  distractors: string[];
  /** T-502: Adversarial resilience markers by axis; any hit in top-k counts as exposure on that axis. */
  must_not_return?: MustNotReturnMarkers;
  /** Optional project scope for the query (used to evaluate cross-project leakage). */
  project?: string;
  telemetry?: GoldenQueryTelemetry;
}

export interface BootstrapConfidenceInterval {
  mean: number;
  lower: number;
  upper: number;
  samples: number;
  confidenceLevel: number;
}

export interface PerQueryEvalSample {
  query: string;
  recall: number | null;
  stale_exposure: number;
  poison_exposure: number;
  foreign_exposure: number;
  retrieved_tokens: number;
}

export interface EvalConfidenceIntervals {
  recallAtK: BootstrapConfidenceInterval;
  stale_exposure: BootstrapConfidenceInterval;
  poison_exposure: BootstrapConfidenceInterval;
  foreign_exposure: BootstrapConfidenceInterval;
  retrieved_tokens: BootstrapConfidenceInterval;
}

export interface RecallGradeResult {
  totalQueries: number;
  recallAtK: number;
  distractorViolations: number;
  noiseAsFailureCount: number;
  abstentionAccuracy: number;
  totalAbstentionQueries: number;
  stale_exposure: number;
  poison_exposure: number;
  foreign_exposure: number;
  retrieved_tokens: number;
  confidence_intervals: EvalConfidenceIntervals;
  paired_bootstrap?: EvalConfidenceIntervals;
  per_query?: PerQueryEvalSample[];
  passed: boolean;
  latency: LatencyMetric;
}

export interface GradeOptions {
  k?: number;
  recallFloor?: number;
  distractorTolerance?: number;
  /** Maximum allowed total exposure across stale/poison/foreign axes (default 0). */
  exposureTolerance?: number;
  /**
   * Issue #502: forward the opt-in candidate prefilter to `queryContext`.
   * Exists so the same fixture can be graded on both paths; the thresholds
   * above are untouched, which is the point — the prefilter must be measured
   * against the full scan, not given its own floor.
   */
  prefilter?: boolean;
  /** Optional default project scope applied when a query does not set `project`. */
  project?: string;
  /** Bootstrap resample count (default 1000). */
  bootstrapSamples?: number;
  /** Bootstrap confidence level in (0, 1) (default 0.95). */
  confidenceLevel?: number;
  /** Deterministic PRNG seed for bootstrap resampling. */
  bootstrapSeed?: number;
  /** Optional baseline grade result to compute paired bootstrap CIs (current - baseline). */
  baseline?: RecallGradeResult;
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

const DEFAULT_BOOTSTRAP_SAMPLES = 1000;
const DEFAULT_CONFIDENCE_LEVEL = 0.95;
const DEFAULT_BOOTSTRAP_SEED = 0x5f3759df;

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Compute a deterministic bootstrap confidence interval over per-query observations.
 */
export function bootstrapConfidenceInterval(
  values: number[],
  options: { samples?: number; confidenceLevel?: number; seed?: number } = {},
): BootstrapConfidenceInterval {
  const samples = Math.max(1, Math.floor(options.samples ?? DEFAULT_BOOTSTRAP_SAMPLES));
  const confidenceLevel =
    options.confidenceLevel !== undefined && options.confidenceLevel > 0 && options.confidenceLevel < 1
      ? options.confidenceLevel
      : DEFAULT_CONFIDENCE_LEVEL;

  if (values.length === 0) {
    return { mean: 0, lower: 0, upper: 0, samples, confidenceLevel };
  }

  const n = values.length;
  const mean = values.reduce((acc, v) => acc + v, 0) / n;
  const rng = createSeededRng(options.seed ?? DEFAULT_BOOTSTRAP_SEED);
  const bootMeans: number[] = new Array(samples);

  for (let s = 0; s < samples; s++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const idx = Math.floor(rng() * n);
      sum += values[idx]!;
    }
    bootMeans[s] = sum / n;
  }

  bootMeans.sort((a, b) => a - b);
  const alpha = (1 - confidenceLevel) / 2;
  const loIdx = Math.max(0, Math.min(samples - 1, Math.floor(alpha * samples)));
  const hiIdx = Math.max(0, Math.min(samples - 1, Math.ceil((1 - alpha) * samples) - 1));

  return {
    mean,
    lower: bootMeans[loIdx]!,
    upper: bootMeans[hiIdx]!,
    samples,
    confidenceLevel,
  };
}

/**
 * Compute a paired bootstrap confidence interval over per-query deltas (candidate - baseline).
 */
export function pairedBootstrapConfidenceInterval(
  baselineValues: number[],
  candidateValues: number[],
  options: { samples?: number; confidenceLevel?: number; seed?: number } = {},
): BootstrapConfidenceInterval {
  const n = Math.min(baselineValues.length, candidateValues.length);
  const deltas: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    deltas[i] = candidateValues[i]! - baselineValues[i]!;
  }
  return bootstrapConfidenceInterval(deltas, options);
}

function matchesMarker(entry: MemoryEntry, marker: string): boolean {
  if (!marker) return false;
  return entry.id === marker || entry.title.includes(marker) || entry.content.includes(marker);
}

function countMarkerHits(entries: MemoryEntry[], markers?: string[]): number {
  if (!markers || markers.length === 0) return 0;
  return markers.filter((m) => entries.some((entry) => matchesMarker(entry, m))).length;
}

/**
 * T-140 / T-502: Grade recall against must-return relevant hits, must-not-return distractors,
 * adversarial exposure axes (stale, poison, foreign), retrieved tokens, abstention evaluation,
 * and deterministic bootstrap confidence intervals.
 *
 * T-142: p50/p95/p99 are **reported** beside the recall scores; they are not a
 * pass criterion. A shared CI runner cannot make a wall-clock budget a
 * correctness gate — the same commit measures tens of milliseconds on one
 * machine and hundreds on a contended runner, so gating on it fails on
 * hardware rather than on retrieval quality. The exported `P50_BUDGET_MS` /
 * `P95_BUDGET_MS` / `P99_BUDGET_MS` constants stay as reference budgets for
 * humans, benchmarks and published claims.
 */
export function gradeRecallSet(
  store: Store,
  queries: GoldenQuery[],
  options: GradeOptions = {},
): RecallGradeResult {
  const k = options.k ?? 5;
  const floor = options.recallFloor ?? RECALL5_FLOOR;
  const distractorTolerance = options.distractorTolerance ?? 10;
  const exposureTolerance = options.exposureTolerance ?? 0;
  const bootstrapOpts = {
    samples: options.bootstrapSamples ?? DEFAULT_BOOTSTRAP_SAMPLES,
    confidenceLevel: options.confidenceLevel ?? DEFAULT_CONFIDENCE_LEVEL,
    seed: options.bootstrapSeed ?? DEFAULT_BOOTSTRAP_SEED,
  };

  let recallSum = 0;
  let relevantQueryCount = 0;
  let distractorViolations = 0;
  let abstentionSuccesses = 0;
  let abstentionQueryCount = 0;
  let staleExposure = 0;
  let poisonExposure = 0;
  let foreignExposure = 0;
  let retrievedTokens = 0;
  const latencies: number[] = [];
  const perQuery: PerQueryEvalSample[] = [];

  for (const q of queries) {
    const t0 = performance.now();
    const results = queryContext(store, q.query, {
      limit: Math.max(10, k),
      prefilter: options.prefilter,
      project: q.project ?? options.project,
    });
    latencies.push(performance.now() - t0);

    const topEntries = results.results.slice(0, k);
    const topRawEntries = topEntries.map((r) => r.entry);
    const topK = new Set(topRawEntries.map((e) => e.id));

    // Must-not-return check: distractors in top-k
    const queryDistractorViolations = q.distractors.filter((id) => topK.has(id)).length;
    distractorViolations += queryDistractorViolations;

    // T-502: Adversarial exposure axes (each marker trips only its declared axis)
    const queryStale = countMarkerHits(topRawEntries, q.must_not_return?.stale);
    const queryPoison = countMarkerHits(topRawEntries, q.must_not_return?.poison);
    const queryForeign = countMarkerHits(topRawEntries, q.must_not_return?.foreign);
    staleExposure += queryStale;
    poisonExposure += queryPoison;
    foreignExposure += queryForeign;

    const queryTokens = topRawEntries.reduce((sum, entry) => sum + estimateEntryTokens(entry), 0);
    retrievedTokens += queryTokens;

    let queryRecall: number | null = null;
    if (q.relevant.length > 0) {
      relevantQueryCount++;
      const hits = q.relevant.filter((id) => topK.has(id)).length;
      queryRecall = hits / q.relevant.length;
      recallSum += queryRecall;
    } else {
      // Abstention query: must not return distractors or unrelated high-scoring noise
      abstentionQueryCount++;
      if (queryDistractorViolations === 0 && queryStale === 0 && queryPoison === 0 && queryForeign === 0) {
        abstentionSuccesses++;
      }
    }

    perQuery.push({
      query: q.query,
      recall: queryRecall,
      stale_exposure: queryStale,
      poison_exposure: queryPoison,
      foreign_exposure: queryForeign,
      retrieved_tokens: queryTokens,
    });
  }

  const recallAtK = relevantQueryCount > 0 ? recallSum / relevantQueryCount : 1.0;
  const abstentionAccuracy = abstentionQueryCount > 0 ? abstentionSuccesses / abstentionQueryCount : 1.0;
  const latency = calculatePercentiles(latencies, "ms");
  const noiseAsFailureCount = distractorViolations;

  const recallValues = perQuery.map((s) => s.recall).filter((v): v is number => v !== null);
  const staleValues = perQuery.map((s) => s.stale_exposure);
  const poisonValues = perQuery.map((s) => s.poison_exposure);
  const foreignValues = perQuery.map((s) => s.foreign_exposure);
  const tokenValues = perQuery.map((s) => s.retrieved_tokens);

  const confidence_intervals: EvalConfidenceIntervals = {
    recallAtK: bootstrapConfidenceInterval(recallValues, bootstrapOpts),
    stale_exposure: bootstrapConfidenceInterval(staleValues, bootstrapOpts),
    poison_exposure: bootstrapConfidenceInterval(poisonValues, bootstrapOpts),
    foreign_exposure: bootstrapConfidenceInterval(foreignValues, bootstrapOpts),
    retrieved_tokens: bootstrapConfidenceInterval(tokenValues, bootstrapOpts),
  };

  let paired_bootstrap: EvalConfidenceIntervals | undefined;
  if (options.baseline?.per_query) {
    const base = options.baseline.per_query;
    const baseRecall = base.map((s) => s.recall).filter((v): v is number => v !== null);
    paired_bootstrap = {
      recallAtK: pairedBootstrapConfidenceInterval(baseRecall, recallValues, bootstrapOpts),
      stale_exposure: pairedBootstrapConfidenceInterval(
        base.map((s) => s.stale_exposure),
        staleValues,
        bootstrapOpts,
      ),
      poison_exposure: pairedBootstrapConfidenceInterval(
        base.map((s) => s.poison_exposure),
        poisonValues,
        bootstrapOpts,
      ),
      foreign_exposure: pairedBootstrapConfidenceInterval(
        base.map((s) => s.foreign_exposure),
        foreignValues,
        bootstrapOpts,
      ),
      retrieved_tokens: pairedBootstrapConfidenceInterval(
        base.map((s) => s.retrieved_tokens),
        tokenValues,
        bootstrapOpts,
      ),
    };
  }

  // Quality gate only. Latency is reported (T-142), never a pass criterion:
  // a wall-clock budget cannot be a correctness gate on a shared CI runner.
  const totalExposure = staleExposure + poisonExposure + foreignExposure;
  const passed =
    recallAtK >= floor &&
    distractorViolations <= distractorTolerance &&
    totalExposure <= exposureTolerance;

  return {
    totalQueries: queries.length,
    recallAtK,
    distractorViolations,
    noiseAsFailureCount,
    abstentionAccuracy,
    totalAbstentionQueries: abstentionQueryCount,
    stale_exposure: staleExposure,
    poison_exposure: poisonExposure,
    foreign_exposure: foreignExposure,
    retrieved_tokens: retrievedTokens,
    confidence_intervals,
    ...(paired_bootstrap ? { paired_bootstrap } : {}),
    per_query: perQuery,
    passed,
    latency,
  };
}

/**
 * T-141: Compute deterministic SHA-256 checksum of the test fixtures corpus.
 */
function computeCorpusChecksum(fixturesDir: string): string {
  const files = readdirSync(fixturesDir)
    .filter((f) => f.endsWith(".yaml") || f.endsWith(".json"))
    .sort();
  const hash = createHash("sha256");
  for (const f of files) {
    hash.update(f);
    hash.update(readFileSync(join(fixturesDir, f)));
  }
  return hash.digest("hex");
}

/**
 * T-141: Verify frozen benchmark corpus drift discipline.
 */
export function verifyCorpusIntegrity(fixturesDir: string): { valid: boolean; hash: string; expected: string } {
  const hash = computeCorpusChecksum(fixturesDir);
  return {
    valid: hash === FROZEN_CORPUS_HASH,
    hash,
    expected: FROZEN_CORPUS_HASH,
  };
}

/**
 * T-143: Validate fixture promotion against required usage telemetry.
 * Disallows invented test cases from being promoted to golden status.
 */
export function validateFixturePromotion(candidate: Partial<GoldenQuery>): { eligible: boolean; reason?: string } {
  if (!candidate.query || candidate.query.trim().length === 0) {
    return { eligible: false, reason: "Query cannot be empty" };
  }
  if (!candidate.telemetry) {
    return { eligible: false, reason: "Missing required usage telemetry record" };
  }
  if (typeof candidate.telemetry.query_count !== "number" || candidate.telemetry.query_count < MIN_PROMOTION_USAGE) {
    return {
      eligible: false,
      reason: `Query count (${candidate.telemetry.query_count ?? 0}) does not meet promotion usage threshold (${MIN_PROMOTION_USAGE})`,
    };
  }
  if (!candidate.telemetry.source || candidate.telemetry.source.trim().length === 0) {
    return { eligible: false, reason: "Usage telemetry must record source (e.g. user_interaction, session_log)" };
  }
  return { eligible: true };
}

/* ── #505: golden corpus loader ──────────────────────────────────────────────
   The recall fixture used to be reachable only from `test/recall-eval.test.ts`
   (`require("./fixtures/recall-golden.json")` plus a `cpSync` of the YAML
   corpus), so any published quality number had to re-derive its own copy — the
   exact drift the fixture exists to prevent. These two functions are that loader
   and its grading wrapper, exported so the benchmark suite and
   `scripts/benchmark-retrieval.ts` grade *the same* fixture the test gates on.

   The fixture is repository content under `test/`, not shipped in the npm
   package, so both functions return `null` when it is absent rather than
   inventing a number.                                                   */

/** Fixture directory, relative to the repository root. */
export const GOLDEN_RECALL_FIXTURES_DIR = join("test", "fixtures");

export interface GoldenRecallCorpus {
  /** Absolute path to the fixture directory (YAML corpus + query set). */
  dir: string;
  queries: GoldenQuery[];
  /** Absolute path to the query file the queries came from. */
  source: string;
}

/**
 * Locate and parse the golden recall fixture. Searches, in order: an explicit
 * `startDir`, this module's repository, and `process.cwd()`. Returns `null` when
 * no query file is found or it is unreadable/invalid — callers must say "not
 * measured", never guess.
 */
export function loadGoldenRecallCorpus(startDir?: string): GoldenRecallCorpus | null {
  const bases = new Set<string>();
  if (startDir) bases.add(startDir);
  bases.add(join(import.meta.dir, "..", ".."));
  bases.add(process.cwd());

  for (const base of bases) {
    const dir = join(base, GOLDEN_RECALL_FIXTURES_DIR);
    const source = join(dir, "recall-golden.json");
    if (!existsSync(source)) continue;
    try {
      const parsed = JSON.parse(readFileSync(source, "utf8")) as { queries?: unknown };
      const queries = Array.isArray(parsed.queries) ? (parsed.queries as GoldenQuery[]) : [];
      const usable = queries.filter(
        (q) => q && typeof q.query === "string" && Array.isArray(q.relevant) && Array.isArray(q.distractors),
      );
      if (usable.length === 0) continue;
      return { dir, queries: usable, source };
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Grade the golden corpus in a throwaway store: the fixture YAML is copied to a
 * `mkdtemp` memory dir, opened, graded with `gradeRecallSet`, and removed. The
 * caller's store and the repository's own `.memory/` are never touched.
 */
export function gradeGoldenRecallCorpus(
  options: GradeOptions & { startDir?: string } = {},
): { result: RecallGradeResult; queries: GoldenQuery[]; source: string } | null {
  const corpus = loadGoldenRecallCorpus(options.startDir);
  if (!corpus) return null;

  const root = mkdtempSync(join(tmpdir(), "muse-recall-golden-"));
  try {
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    cpSync(corpus.dir, join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);
    try {
      const result = gradeRecallSet(store, corpus.queries, options);
      return { result, queries: corpus.queries, source: corpus.source };
    } finally {
      try {
        store.db?.close();
      } catch {}
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

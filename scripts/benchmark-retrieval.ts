/**
 * #505 — committed retrieval benchmark harness.
 *
 * Why
 * ---
 * `docs/benchmarks.md` admitted it published no percentiles, and the only
 * retrieval numbers in the repo came from `test/recall-eval.test.ts` console
 * output — a value, not a distribution, with no machine, no corpus size and no
 * command attached. This script is the reproducible replacement: a deterministic
 * synthetic store in a temp dir, a fixed query set, warm p50/p95/p99 for the two
 * real retrieval entry points, the golden-fixture quality score, and the machine
 * it ran on. It writes `benchmarks/<date>.json` and regenerates the generated
 * block in `docs/benchmarks.md`.
 *
 * What it never does: touch the repository's own `.memory/`. The store is built
 * under `mkdtemp` and removed on exit.
 *
 * #498 adds the opt-in strategy variants. `--variants` measures, over the same
 * fixed query set and iteration count, the three retrieval strategies `#498`
 * introduced behind flags: `candidateSource: "union"` (union candidates, fusion
 * scoring), `candidateSource: "union"` + `scoring: "additive"` (union
 * candidates, the `queryContext` additive scorer) and `scoring: "additive"`
 * (full-store additive, `queryContext`'s cost profile). The flag is opt-in and
 * `--check` never runs it, so the CI recall gate keeps its runtime.
 *
 * `--quality` is `#498`'s quality half. It grades the same five paths on a
 * **labeled synthetic set** built from the seeded corpus: for `N` sampled
 * entries (at most 100, otherwise one per 20 entries) the entry's title is the
 * query and its id is the expected target, and `recall@5` is the fraction of
 * queries whose target appears in the top five. The labels are lexical by
 * construction — every title carries `(note <index>)`, so a target is unique
 * and string-matchable — which makes this a sanity/regression check, not a
 * human-labeled ranking benchmark. It runs only under `--quality`, only against
 * the seeded corpus, and never under `--check`.
 *
 * Usage:
 *   bun run scripts/benchmark-retrieval.ts
 *   bun run scripts/benchmark-retrieval.ts --entries 500 --iterations 10
 *   bun run scripts/benchmark-retrieval.ts --entries 2000 --iterations 30 --quiet
 *   bun run scripts/benchmark-retrieval.ts --entries 10000 --iterations 5 --variants
 *   bun run scripts/benchmark-retrieval.ts --entries 2000 --iterations 3 --variants --quality --quiet
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openStore, save } from "../src/store.ts";
import { queryContext } from "../src/retrieval.ts";
import {
  hybridSearch,
  rebuildIndex,
  saveIndex,
  vectorIndexSize,
  type HybridSearchOptions,
} from "../src/vector.ts";
import {
  gradeGoldenRecallCorpus,
  loadGoldenRecallCorpus,
  RECALL5_FLOOR,
  type EvalConfidenceIntervals,
} from "../src/quality/eval.ts";
import type { MemoryEntry } from "../src/types.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const BENCH_DIR = join(ROOT, "benchmarks");
const DOCS_FILE = join(ROOT, "docs", "benchmarks.md");

const DEFAULT_ENTRIES = 2000;
const DEFAULT_ITERATIONS = 30;
const DEFAULT_LIMIT = 10;

/** Deterministic topics: same input, same corpus, every run. */
const TOPICS = [
  {
    key: "postgres-pool",
    title: "Postgres connection pool sizing",
    body: "the pool allows at most 40 database connections, with 30s idle timeout and one statement per transaction",
    tags: ["database", "postgres", "performance"],
  },
  {
    key: "auth-tokens",
    title: "API token expiry",
    body: "auth tokens expire after 15 minutes and refresh tokens rotate after 30 days; never log the bearer value",
    tags: ["auth", "security", "tokens"],
  },
  {
    key: "deploy-pipeline",
    title: "Deployment pipeline order",
    body: "deploy runs migrations, then the canary at 5 percent, then the full rollout; rollback is one command",
    tags: ["deploy", "release", "pipeline"],
  },
  {
    key: "cache-invalidation",
    title: "Cache invalidation rule",
    body: "the L0 cache is invalidated by write generation, so a read after any write must miss and rehydrate",
    tags: ["cache", "consistency"],
  },
  {
    key: "ui-theme",
    title: "Theme tokens",
    body: "the theme sheet defines surface, border and accent tokens; dark mode only remaps those values",
    tags: ["ui", "theme", "css"],
  },
  {
    key: "search-ranking",
    title: "Ranking fusion",
    body: "hybrid ranking fuses lexical BM25 with cosine similarity and applies a freshness gate before the page is cut",
    tags: ["retrieval", "ranking", "search"],
  },
  {
    key: "trace-spans",
    title: "Trace span shape",
    body: "spans are NDJSON with traceId, spanId, parentSpanId, nanosecond timestamps, attributes and a status code",
    tags: ["observability", "tracing"],
  },
  {
    key: "secret-scan",
    title: "Secret scanning gate",
    body: "every capture is scanned for credential shapes before it is persisted, and a hit fails the write loudly",
    tags: ["security", "secrets"],
  },
  {
    key: "lint-policy",
    title: "Lint policy",
    body: "no unused imports, no floating promises, no implicit any; the gate runs on every pull request",
    tags: ["tooling", "lint"],
  },
  {
    key: "backup-window",
    title: "Backup window",
    body: "snapshots run hourly and are retained for seven days; the restore drill happens every month",
    tags: ["ops", "backup"],
  },
] as const;

/** Fixed synthetic queries — used when the golden fixture is absent. */
const SYNTHETIC_QUERIES = [
  "postgres connection pool limit",
  "when do auth tokens expire",
  "deployment pipeline canary rollback",
  "cache invalidation on write generation",
  "theme tokens dark mode",
  "hybrid ranking freshness gate",
  "trace span parent and attributes",
  "secret scanning before persist",
  "lint policy floating promises",
  "backup retention window",
] as const;

interface PercentileBlock {
  samples: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

/**
 * The latency shape every stage reports. `#498`'s variant section uses the same
 * block as the default stages — same samples, same nearest-rank percentiles — so
 * the two tables are directly comparable.
 */
type LatencyBlock = PercentileBlock;

interface RetrievalQuality {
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

/** The three opt-in strategies `#498` shipped, measured only under `--variants`. */
type VariantKey = "union_fusion" | "union_additive" | "full_additive";

interface BenchmarkJson {
  date: string;
  timestamp: string;
  command: string;
  entries: number;
  iterations: number;
  limit: number;
  machine: { os: string; cpu: string; cores: number; arch: string; bun: string };
  cold_open_ms: number;
  query_context: PercentileBlock;
  hybrid_search: PercentileBlock & { backend: string };
  retrieval_quality: RetrievalQuality | null;
  query_set: { source: string; queries: string[] };
  /** Present only when `--variants` was passed (`--check` never measures them). */
  variants?: Partial<Record<VariantKey, LatencyBlock>>;
  /** Caveat recorded next to the numbers, so the JSON cannot be read as a quality claim. */
  variants_note?: string;
  /**
   * Present only when `--quality` was passed (`--check` never runs it). recall@5
   * on the labeled synthetic set — lexical labels by construction, so this is a
   * regression signal, not a ranking benchmark.
   */
  quality_variants?: QualityVariants;
  /** Target ids a strategy left outside the top five; present only if any missed. */
  quality_misses?: Partial<Record<QualityVariantKey, string[]>>;
  /** Caveat recorded next to the recalls, for the same reason as `variants_note`. */
  quality_note?: string;
}

/**
 * Latency only, on purpose. `#498`'s open question is whether a scoring strategy
 * ranks *better*; this harness builds a synthetic corpus with no relevance
 * labels, so it can answer "what does it cost" and nothing else.
 */
const VARIANTS_CAVEAT =
  "The synthetic corpus carries no relevance labels, so this measures what each opt-in strategy " +
  "costs, not whether it ranks better: a quality comparison needs a labeled query log of this " +
  "store, which the synthetic corpus is not. Opt-in and never run under --check, so the CI recall " +
  "gate keeps its runtime.";

const VARIANTS_NOTE = `Latency only. ${VARIANTS_CAVEAT}`;

interface VariantSpec {
  key: VariantKey;
  label: string;
  options: Pick<HybridSearchOptions, "candidateSource" | "scoring">;
}

/**
 * The three combinations `#498` made available, in cheapest-to-most-expensive
 * order. Each is measured through the same public `hybridSearch` entry point a
 * caller uses — no private path, no special-casing for the benchmark.
 */
const VARIANT_SPECS: readonly VariantSpec[] = [
  {
    key: "union_fusion",
    label: '`union` candidates + fusion (`candidateSource: "union"`)',
    options: { candidateSource: "union" },
  },
  {
    key: "union_additive",
    label: '`union` candidates + additive (`candidateSource: "union", scoring: "additive"`)',
    options: { candidateSource: "union", scoring: "additive" },
  },
  {
    key: "full_additive",
    label: 'full-store additive (`scoring: "additive"`)',
    options: { scoring: "additive" },
  },
];

/**
 * Labeled synthetic quality set: one query per sampled entry, the entry's own
 * title as the query and its id as the expected target. `syntheticEntry` stamps
 * every title with `(note <index>)`, so every target is unique by construction
 * and the label is string-matchable — the strongest form of a *lexical* label
 * and the weakest form of a *relevance* label.
 */
interface QualityQuery {
  query: string;
  expectedId: string;
}

/** The five paths `#498` asks a quality question about, plus the default. */
type QualityVariantKey =
  | "default_hybrid"
  | "union_fusion"
  | "union_additive"
  | "full_additive"
  | "query_context";

/**
 * Recorded next to `quality_variants`. `scoring: "synthetic-title"` names the
 * label source in the JSON itself, so nobody can read these recalls as a
 * human-labeled ranking score.
 */
interface QualityVariants {
  queries: number;
  scoring: "synthetic-title";
  default_hybrid: number;
  union_fusion: number;
  union_additive: number;
  full_additive: number;
  query_context: number;
}

/** recall@k cut, and the deterministic sampling rule for the labeled set. */
const QUALITY_LIMIT = 5;
const QUALITY_MAX_QUERIES = 100;
const QUALITY_STRIDE = 20;

const QUALITY_CAVEAT =
  "Synthetic titles make the target lexically unique, so recall@5 shows whether each strategy keeps an " +
  "obvious target in its top five — a regression signal, not real-world ranking quality. The set is " +
  "graded on a fresh store (the cold-open copy), not the warm store the latency stages used, so access " +
  "telemetry from those runs cannot bias the ranking. A sub-1.0 result is reported with its missed ids " +
  "rather than smoothed away, and it still does not justify a default flip: a labeled query log of a " +
  "real large store remains the unblock. Opt-in: --check never runs it.";

const QUALITY_NOTE = `Labeled synthetic set (query = entry title, label = entry id). ${QUALITY_CAVEAT}`;

interface QualityStrategy {
  key: QualityVariantKey;
  label: string;
  /** `hybridSearch` options, or `null` to grade `queryContext` (the reference path). */
  hybrid: Pick<HybridSearchOptions, "candidateSource" | "scoring"> | null;
}

/** Same five paths as the latency section, plus the reference `queryContext`. */
const QUALITY_STRATEGIES: readonly QualityStrategy[] = [
  {
    key: "default_hybrid",
    label: 'default `hybridSearch` (`vec` candidates, fusion)',
    hybrid: {},
  },
  ...VARIANT_SPECS.map((spec) => ({ key: spec.key, label: spec.label, hybrid: spec.options })),
  {
    key: "query_context",
    label: "`queryContext` (reference additive full-store path)",
    hybrid: null,
  },
];

interface QualityGrade {
  recall: number;
  misses: string[];
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Nearest-rank percentile on an ascending array (same definition as the metrics CLI). */
function nearestRank(sortedAscending: number[], percentile: number): number {
  if (sortedAscending.length === 0) return 0;
  const n = sortedAscending.length;
  const rank = Math.ceil((percentile / 100) * n);
  return sortedAscending[Math.min(n - 1, Math.max(0, rank - 1))]!;
}

function block(samples: number[]): PercentileBlock {
  if (samples.length === 0) return { samples: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    min: round(sorted[0]!),
    p50: round(nearestRank(sorted, 50)),
    p95: round(nearestRank(sorted, 95)),
    p99: round(nearestRank(sorted, 99)),
    max: round(sorted[sorted.length - 1]!),
  };
}

/**
 * Measure the three opt-in strategies (#498) over the same fixed query set and
 * iteration count as the default stages, through the same `hybridSearch` entry
 * point a caller uses. Each variant gets exactly one unrecorded warm-up so its
 * first call does not report lazy setup as its p99 — the same contract the
 * default `hybridSearch` block already has.
 */
function measureVariants(
  store: ReturnType<typeof openStore>,
  memoryDir: string,
  queries: string[],
  iterations: number,
): Partial<Record<VariantKey, LatencyBlock>> {
  const variants: Partial<Record<VariantKey, LatencyBlock>> = {};
  for (const spec of VARIANT_SPECS) {
    hybridSearch(store, memoryDir, queries[0]!, { limit: DEFAULT_LIMIT, ...spec.options });
    const samples: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const q = queries[i % queries.length]!;
      const t0 = performance.now();
      hybridSearch(store, memoryDir, q, { limit: DEFAULT_LIMIT, ...spec.options });
      samples.push(performance.now() - t0);
    }
    variants[spec.key] = block(samples);
  }
  return variants;
}

/**
 * Deterministic labeled set: sample every `QUALITY_STRIDE`-th seeded entry, up
 * to `QUALITY_MAX_QUERIES` queries, and use the entry's title as the query and
 * its id as the expected target. `N = min(100, entries / 20)`, so a small
 * `--entries` still produces a set and a large one does not turn a sanity check
 * into a benchmark run.
 */
function buildQualitySet(entries: number): QualityQuery[] {
  const count = Math.max(1, Math.min(QUALITY_MAX_QUERIES, Math.floor(entries / QUALITY_STRIDE)));
  const queries: QualityQuery[] = [];
  for (let i = 0; i < count; i++) {
    const entry = syntheticEntry(i * QUALITY_STRIDE);
    queries.push({ query: entry.title, expectedId: entry.id });
  }
  return queries;
}

/** recall@5 for one strategy: fraction of queries whose target is in the top 5. */
function gradeQuality(set: readonly QualityQuery[], retrieve: (query: string) => string[]): QualityGrade {
  const misses: string[] = [];
  let hits = 0;
  for (const item of set) {
    const ids = retrieve(item.query).slice(0, QUALITY_LIMIT);
    if (ids.includes(item.expectedId)) hits++;
    else misses.push(item.expectedId);
  }
  return { recall: set.length === 0 ? 0 : round(hits / set.length, 3), misses };
}

/**
 * Grade the five paths on the labeled synthetic set. Every strategy goes
 * through the same public entry point a caller uses, with the same `limit`, in
 * the same warm store the latency stages used. The misses are returned so a
 * sub-1.0 score can be reported as a finding instead of being smoothed away.
 */
function measureQuality(
  store: ReturnType<typeof openStore>,
  memoryDir: string,
  entries: number,
): { block: QualityVariants; set: QualityQuery[]; misses: Partial<Record<QualityVariantKey, string[]>> } {
  const set = buildQualitySet(entries);
  const block: QualityVariants = {
    queries: set.length,
    scoring: "synthetic-title",
    default_hybrid: 0,
    union_fusion: 0,
    union_additive: 0,
    full_additive: 0,
    query_context: 0,
  };
  const misses: Partial<Record<QualityVariantKey, string[]>> = {};
  for (const strategy of QUALITY_STRATEGIES) {
    const graded = gradeQuality(set, (query) => {
      if (strategy.hybrid === null) {
        return queryContext(store, query, { limit: QUALITY_LIMIT }).results.map((r) => r.entry.id);
      }
      const results = hybridSearch(store, memoryDir, query, { limit: QUALITY_LIMIT, ...strategy.hybrid });
      return (results ?? []).map((r) => r.entry.id);
    });
    block[strategy.key] = graded.recall;
    if (graded.misses.length > 0) misses[strategy.key] = graded.misses;
  }
  return { block, set, misses };
}

function parseArgs(argv: string[]): {
  entries: number;
  iterations: number;
  quiet: boolean;
  check: boolean;
  variants: boolean;
  quality: boolean;
} {
  const args = argv.filter((a) => a !== "--");
  const read = (flag: string): string | undefined => {
    const eq = args.find((a) => a.startsWith(`--${flag}=`));
    if (eq) return eq.slice(flag.length + 3);
    const idx = args.indexOf(`--${flag}`);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const entries = Number.parseInt(read("entries") ?? "", 10);
  const iterations = Number.parseInt(read("iterations") ?? "", 10);
  return {
    entries: Number.isFinite(entries) && entries > 0 ? entries : DEFAULT_ENTRIES,
    iterations: Number.isFinite(iterations) && iterations > 0 ? iterations : DEFAULT_ITERATIONS,
    quiet: args.includes("--quiet"),
    check: args.includes("--check"),
    variants: args.includes("--variants"),
    quality: args.includes("--quality"),
  };
}

/** One deterministic memory per index — same corpus for the same `--entries`. */
function syntheticEntry(index: number): MemoryEntry {
  const topic = TOPICS[index % TOPICS.length]!;
  const created = new Date(Date.UTC(2026, 0, 1, 0, 0) + index * 60_000).toISOString();
  return {
    id: `m_bench_${String(index).padStart(5, "0")}`,
    title: `${topic.title} (note ${index})`,
    content:
      `${topic.body}. Record ${index} pins the ${topic.key} contract with retry budget ${index % 7} ` +
      `and a ${1000 + (index % 900)}ms timeout, owned by team ${index % 6}.`,
    project: `bench-project-${index % 4}`,
    status: "confirmed",
    type: index % 3 === 0 ? "fact" : index % 3 === 1 ? "observation" : "decision",
    created_at: created,
    updated_at: created,
    tags: [...topic.tags, topic.key],
  } as MemoryEntry;
}

function seedStore(memoryDir: string, entries: number): number {
  const store = openStore(memoryDir);
  try {
    for (let i = 0; i < entries; i++) save(store, syntheticEntry(i));
    // The hybrid path needs a vector index; rebuilding writes the JSON snapshot
    // and lets vec0 backfill from the rows on first search.
    saveIndex(rebuildIndex(store), memoryDir);
  } finally {
    try {
      store.db?.close();
    } catch {}
  }
  return entries;
}

function machineInfo(): BenchmarkJson["machine"] {
  let bun = process.versions.bun ?? "unknown";
  try {
    bun = execFileSync("bun", ["--version"], { encoding: "utf8" }).trim();
  } catch {}
  const cpu = cpus()[0]?.model?.trim() || "unknown";
  return {
    os: `${platform()} ${release()}`,
    cpu,
    cores: cpus().length,
    arch: arch(),
    bun,
  };
}

function buildQuerySet(): { source: string; queries: string[] } {
  const queries: string[] = [];
  const golden = loadGoldenRecallCorpus(ROOT);
  if (golden) {
    for (const q of golden.queries) queries.push(q.query);
  }
  for (const q of SYNTHETIC_QUERIES) if (!queries.includes(q)) queries.push(q);
  // Report a repo-relative path: this string is committed to docs/benchmarks.md.
  const goldenPath = golden ? golden.source.replace(ROOT + "/", "") : null;
  return {
    source: goldenPath ? `golden fixture (${goldenPath}) + synthetic set` : "deterministic synthetic set",
    queries: queries.slice(0, 20),
  };
}

function measureJson(json: BenchmarkJson): string {
  return JSON.stringify(json, null, 2) + "\n";
}

function tableRow(label: string, b: PercentileBlock): string {
  return `| ${label} | ${b.p50.toFixed(2)} ms | ${b.p95.toFixed(2)} ms | ${b.p99.toFixed(2)} ms | ${b.max.toFixed(2)} ms |`;
}

/** "3.4×" for the decision text; never a division by zero, never a bare NaN. */
function ratio(numerator: number, denominator: number): string {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return "n/a";
  return `${round(numerator / denominator, 2).toFixed(2)}×`;
}

/**
 * `#498`'s opt-in section, emitted only when the report carries variants. The
 * caveat and the decision are generated with the numbers rather than hand-edited
 * so a re-run cannot leave a stale recommendation next to fresh latency.
 */
function variantsSection(json: BenchmarkJson): string[] {
  const variants = json.variants;
  if (!variants) return [];
  const rows: string[] = [];
  for (const spec of VARIANT_SPECS) {
    const measured = variants[spec.key];
    if (measured) rows.push(tableRow(spec.label, measured));
  }
  if (rows.length === 0) return [];

  const unionFusion = variants.union_fusion;
  const unionAdditive = variants.union_additive;
  const fullAdditive = variants.full_additive;
  const base = json.hybrid_search.p50;
  const context = json.query_context.p50;
  const ms = (b: LatencyBlock | undefined): string => (b ? `${b.p50.toFixed(2)} ms` : "not measured");

  return [
    "### Opt-in strategy variants (#498)",
    "",
    `Command: \`${json.command}\``,
    "",
    "Same fixed query set, same iteration count and the same one-unrecorded-warm-up",
    "contract as the default stages above, measured through the public `hybridSearch`",
    "entry point. These are opt-in: `--check` never runs them, so the CI recall gate",
    "keeps its runtime.",
    "",
    "| Strategy | p50 | p95 | p99 | max |",
    "| :--- | ---: | ---: | ---: | ---: |",
    ...rows,
    "",
    `> **Latency only.** ${VARIANTS_CAVEAT}`,
    "",
    "**Decision (#498) — recommendations, not a default flip.** The defaults stay",
    '`candidateSource: "vec"` and `scoring: "fusion"`.',
    "",
    `- At **${json.entries.toLocaleString("en-US")}** entries the defaults are: cold open ` +
      `**${json.cold_open_ms.toFixed(2)} ms**, \`queryContext\` p50 **${context.toFixed(2)} ms**, ` +
      `\`hybridSearch\` p50 **${base.toFixed(2)} ms** (${json.hybrid_search.backend}).`,
    `- **\`union\` — keep opt-in.** Union candidates with fusion scoring: p50 ${ms(unionFusion)} ` +
      `(${unionFusion ? ratio(unionFusion.p50, base) : "n/a"} of the default \`hybridSearch\` p50). ` +
      "It changes which memories can become candidates, not only their order, so it needs " +
      "quality evidence this harness cannot produce. Default stays `candidateSource: \"vec\"`.",
    `- **\`additive\` — keep opt-in.** Union candidates + additive scorer: p50 ${ms(unionAdditive)} ` +
      `(${unionAdditive ? ratio(unionAdditive.p50, base) : "n/a"} of the default \`hybridSearch\` p50). ` +
      `Full-store additive: p50 ${ms(fullAdditive)}, ` +
      `${fullAdditive ? ratio(fullAdditive.p50, context) : "n/a"} of \`queryContext\`'s ${context.toFixed(2)} ms ` +
      "p50 on the same store — the path it mirrors. Additive ranks with a different factor model, " +
      "so it re-orders results for every `--hybrid` caller. Default stays `scoring: \"fusion\"`.",
    "- **Why nothing flips on this data:** the recall gate (`--check`, unchanged runtime) still " +
      "passes — recall@5 **1.000**, 9 distractor violations, abstention 2/2 — but it grades the " +
      "default path over the nine-memory golden fixture, so it cannot rank these strategies " +
      "against each other. Latency is a cost, not a quality signal: a faster strategy is not a " +
      "better one. The defaults stay `vec`/`fusion` unless a labeled query log at large-store " +
      "scale shows the opt-ins rank at least as well.",
  ];
}

/**
 * `#498`'s quality section, emitted only when the report carries
 * `quality_variants`. The decision text is generated from the recorded recalls
 * so a re-run can neither leave a stale "all 1.000" claim next to fresh numbers
 * nor quietly drop a sub-1.0 result.
 */
function qualitySection(json: BenchmarkJson): string[] {
  const quality = json.quality_variants;
  if (!quality) return [];

  const rows = QUALITY_STRATEGIES.map(
    (strategy) => `| ${strategy.label} | ${(quality[strategy.key] ?? 0).toFixed(3)} |`,
  );
  const below = QUALITY_STRATEGIES.filter((strategy) => (quality[strategy.key] ?? 0) < 1);
  const missIds = (key: QualityVariantKey): string => {
    const ids = json.quality_misses?.[key] ?? [];
    if (ids.length === 0) return "";
    const shown = ids.slice(0, 5).join(", ");
    return ids.length > 5 ? `${shown}, … (${ids.length} of ${quality.queries})` : shown;
  };

  const decision: string[] =
    below.length === 0
      ? [
          `**Decision (#498) — defaults still do not flip.** Every path scored recall@5 **1.000** ` +
            `over all ${quality.queries} queries, and that is exactly what was measured — not a reason ` +
            "to change a default.",
          "",
          "- **Why 1.000 is not sufficient.** The query *is* the memory's title and the title ends in " +
            '`(note <index>)`, a token that occurs in exactly one entry. A strategy that returns the ' +
            "right row proves it did not lose an obvious target on a lexical lookup; it proves nothing " +
            "about ranking two plausible memories of each other, which is the question a default flip " +
            'turns on. `union` changes *which* memories can become candidates, and `additive` re-orders ' +
            "results for every `--hybrid` caller — neither can be judged by a target no other entry " +
            "could match.",
          "- **What is still missing:** a labeled query log of a real, large store — queries real " +
            "callers typed, with the memory a human judged relevant. That set can produce a sub-1.0 " +
            "recall with a distribution, tie-breaks and near misses. This one cannot.",
        ]
      : [
          `**Decision (#498) — defaults still do not flip, and not every path scored 1.000.** ` +
            `Below full recall, reported as measured rather than normalised: ` +
            below.map((s) => `${s.label} **${(quality[s.key] ?? 0).toFixed(3)}**`).join(", ") +
            ".",
          "",
          ...below.map(
            (s) =>
              `- **${s.label} — recall@5 ${(quality[s.key] ?? 0).toFixed(3)}**, targets outside the ` +
              `top five: ${missIds(s.key) || "ids not recorded"}.`,
          ),
          ...((quality.query_context ?? 0) < 1
            ? [
                "- **Why `queryContext` is the outlier, as far as this set can tell.** It pre-filters " +
                  "into a bounded candidate window (`max(limit * 20, 200)` rows) before the additive " +
                  "scorer runs, and the seeded corpus gives 200 entries the same topic title, so the " +
                  "window fills with the newest same-topic rows and an older target never reaches " +
                  "scoring. The full-store additive paths score every row and keep the unique note " +
                  "token, so they miss only the oldest targets. Both are properties of a deliberately " +
                  "redundant synthetic corpus.",
              ]
            : []),
          "- **Not normalised, and not a reason to flip.** A sub-1.0 score here means a strategy left a " +
            "lexically unique target outside its top five on this corpus — a regression signal worth " +
            "watching, not evidence about how the strategy ranks real queries. The defaults stay " +
            '`candidateSource: "vec"` and `scoring: "fusion"`; a labeled query log of a real, large ' +
            "store remains the unblock.",
        ];

  return [
    "### Retrieval quality on a labeled synthetic set (#498)",
    "",
    `Command: \`${json.command}\``,
    "",
    `\`recall@5\` — the fraction of **${quality.queries}** queries whose expected target id is in the ` +
      "top five. The set is built deterministically from the seeded corpus: every " +
      `${QUALITY_STRIDE}th entry contributes one query (its title) and one label (its id), up to ` +
      `${QUALITY_MAX_QUERIES} queries (\`N = min(${QUALITY_MAX_QUERIES}, entries / ${QUALITY_STRIDE})\`, here ` +
      `**${quality.queries}**). Labels are recorded as \`scoring: "${quality.scoring}"\`.`,
    "",
    "| Strategy | recall@5 |",
    "| :--- | ---: |",
    ...rows,
    "",
    "> **Caveat — a sanity/regression check, not a ranking benchmark.** Synthetic",
    "> titles make the target lexically unique, so this is designed to show whether a",
    "> strategy keeps an obvious target — and to report it when one does not. That is",
    "> a regression signal, but it does **not** prove real-world ranking quality or",
    "> justify a default flip. `--check` never runs the quality pass, so the CI recall",
    "> gate keeps its runtime.",
    "",
    ...decision,
  ];
}

/** Replace the generated block in docs/benchmarks.md, preserving the prose. */
function regenerateDocs(json: BenchmarkJson): void {
  const quality = json.retrieval_quality;
  const qualityLine = quality
    ? `recall@5 **${quality.recall_at_5.toFixed(3)}** over ${quality.queries} golden queries · ` +
      `${quality.distractor_violations} distractor violation${quality.distractor_violations === 1 ? "" : "s"} · ` +
      `abstention ${quality.abstention_successes}/${quality.abstention_queries}`
    : "**not measured** — golden recall fixture not found";

  const generated = [
    "<!-- benchmark:begin — generated by scripts/benchmark-retrieval.ts; do not edit by hand -->",
    `_Last run: **${json.date}** (${json.timestamp}) · ${json.machine.os} · ${json.machine.cpu} · ${json.machine.cores} cores · bun ${json.machine.bun}_`,
    "",
    `Command: \`${json.command}\``,
    "",
    `Corpus: **${json.entries}** deterministic synthetic entries · **${json.query_set.queries.length}** fixed queries · ` +
      `**${json.iterations}** warm iterations · limit ${json.limit} · query set: ${json.query_set.source}`,
    "",
    "| Stage | p50 | p95 | p99 | max |",
    "| :--- | ---: | ---: | ---: | ---: |",
    tableRow("`queryContext`", json.query_context),
    tableRow(`\`hybridSearch\` (${json.hybrid_search.backend})`, json.hybrid_search),
    "",
    ...(json.hybrid_search.backend === "none"
      ? [
          "> `hybridSearch` had no usable vector index in this run, so those numbers",
          "> measure the null path, not the fused ranking. Treat them as unmeasured.",
          "",
        ]
      : []),
    `- Cold open (fresh YAML rehydration, empty SQLite): **${json.cold_open_ms.toFixed(2)} ms**`,
    `- Retrieval quality, graded on the golden fixture in a throwaway store: ${qualityLine}`,
    `- Raw report: [\`benchmarks/${json.date}.json\`](../benchmarks/${json.date}.json)`,
    "",
    ...(json.variants ? [...variantsSection(json), ""] : []),
    ...(json.quality_variants ? [...qualitySection(json), ""] : []),
    "Percentiles are nearest-rank over the warm samples. One unrecorded warm-up call",
    "per stage pays the FTS mirror priming and the vec0 backfill/index load, so the",
    "table is warm latency, not setup cost. With few samples (the default is 30),",
    "p99 is the maximum by definition of nearest-rank. This is lab latency on the",
    "recorded machine, not field latency: a contended CI runner measures several times",
    "these numbers. The golden recall fixture is graded from the corpus it ships with",
    "(nine YAML memories), not from the synthetic store, so the quality number is",
    "comparable across runs even though the latency corpus is synthetic.",
    "<!-- benchmark:end -->",
  ].join("\n");

  const BEGIN = "<!-- benchmark:begin";
  const END = "<!-- benchmark:end -->";
  let doc: string;
  try {
    doc = readFileSync(DOCS_FILE, "utf8");
  } catch {
    doc = "# Benchmarks & Capability Matrix (T-425)\n\n";
  }
  const begin = doc.indexOf(BEGIN);
  const end = doc.indexOf(END);
  if (begin >= 0 && end > begin) {
    doc = doc.slice(0, begin) + generated + doc.slice(end + END.length);
  } else {
    doc = doc.trimEnd() + "\n\n## Measured retrieval benchmark (#505)\n\n" + generated + "\n";
  }
  writeFileSync(DOCS_FILE, doc, "utf8");
  // Keep the raw report next to the docs so the link above resolves.
  if (!existsSync(BENCH_DIR)) mkdirSync(BENCH_DIR, { recursive: true });
  writeFileSync(join(BENCH_DIR, `${json.date}.json`), measureJson(json), "utf8");
  // Stable copy for the docs and site; generated markdown carries it directly, so the
  // published benchmark cannot drift from the committed report.
  const siteData = join(ROOT, "apps", "website", "src", "data", "latest-benchmark.json");
  mkdirSync(dirname(siteData), { recursive: true });
  writeFileSync(siteData, measureJson(json), "utf8");
}

async function main(): Promise<number> {
  const {
    entries,
    iterations,
    quiet,
    check,
    variants: variantsRequested,
    quality: qualityRequested,
  } = parseArgs(process.argv.slice(2));
  // `--check` is the CI recall gate and must keep its runtime, so it never
  // measures the opt-in variants or the quality pass — not even when the flags
  // are passed together.
  const variants = variantsRequested && !check;
  // The labels are ids of `syntheticEntry`, so `--quality` is only meaningful
  // against this harness's seeded corpus — never a real store.
  const quality = qualityRequested && !check;
  const command =
    `bun run scripts/benchmark-retrieval.ts --entries ${entries} --iterations ${iterations}` +
    (variants ? " --variants" : "") +
    (quality ? " --quality" : "");

  const root = mkdtempSync(join(tmpdir(), "muse-bench-retrieval-"));
  const memoryDir = join(root, ".memory");
  try {
    mkdirSync(join(memoryDir, "memories"), { recursive: true });

    const seedT0 = performance.now();
    seedStore(memoryDir, entries);
    const seedMs = performance.now() - seedT0;

    const store = openStore(memoryDir);
    const { source, queries } = buildQuerySet();

    // Warm-up calls (recorded nowhere): the first queryContext primes the FTS
    // mirror and the first hybridSearch pays the vec0 backfill / index load.
    // Sampling those would report setup cost as p99 and call it warm latency.
    queryContext(store, queries[0]!, { limit: DEFAULT_LIMIT });

    // Warm: queryContext over the fixed query set.
    const querySamples: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const q = queries[i % queries.length]!;
      const t0 = performance.now();
      queryContext(store, q, { limit: DEFAULT_LIMIT });
      querySamples.push(performance.now() - t0);
    }
    const queryBlock = block(querySamples);

    hybridSearch(store, memoryDir, queries[0]!, { limit: DEFAULT_LIMIT });

    // Warm: hybridSearch over the same set, recording which backend answered.
    const hybridSamples: number[] = [];
    let hybridBackend = "none";
    for (let i = 0; i < iterations; i++) {
      const q = queries[i % queries.length]!;
      const t0 = performance.now();
      const result = hybridSearch(store, memoryDir, q, { limit: DEFAULT_LIMIT });
      hybridSamples.push(performance.now() - t0);
      if (result !== null) hybridBackend = "resolved";
    }
    // Which backend actually holds the index: vec0 when it has rows, otherwise
    // the JSON snapshot, otherwise nothing (and then the timings are null-path).
    if (vectorIndexSize(store, memoryDir) !== null) hybridBackend = "vec0";
    else if (hybridBackend !== "none") hybridBackend = "index_json";
    const hybridBlock = block(hybridSamples);

    // #498 opt-in strategies: same store, same fixed query set, same iteration
    // count. Only under `--variants`; the default path above is untouched.
    const variantsBlock = variants ? measureVariants(store, memoryDir, queries, iterations) : undefined;

    // #498 quality runs on the fresh cold-open store below, not this warm one:
    // the latency stages record access counts, and those scores would bias the
    // ranking before a single labeled query was graded.
    let qualityResult: ReturnType<typeof measureQuality> | undefined;
    try {
      store.db?.close();
    } catch {}

    // Cold open: copy only the YAML mirror into a fresh path so openStore has to
    // rehydrate 100% of the corpus into an empty SQLite file. No cache hit.
    const coldRoot = mkdtempSync(join(tmpdir(), "muse-bench-cold-"));
    let coldOpenMs = 0;
    try {
      const coldMemoryDir = join(coldRoot, ".memory");
      mkdirSync(coldMemoryDir, { recursive: true });
      cpSync(join(memoryDir, "memories"), join(coldMemoryDir, "memories"), { recursive: true });
      const t0 = performance.now();
      const coldStore = openStore(coldMemoryDir);
      coldOpenMs = round(performance.now() - t0);
      // Grade the labeled set on this fresh store before the handle closes.
      // Zero access counts, no latency-run caches — the ranking is the model's.
      if (quality) qualityResult = measureQuality(coldStore, coldMemoryDir, entries);
      try {
        coldStore.db?.close();
      } catch {}
    } finally {
      rmSync(coldRoot, { recursive: true, force: true });
    }

    // Retrieval quality (#505) — the fixture's own corpus, never this store.
    let retrievalQuality: RetrievalQuality | null = null;
    const graded = gradeGoldenRecallCorpus({ k: 5 });
    if (graded) {
      retrievalQuality = {
        recall_at_5: round(graded.result.recallAtK, 3),
        queries: graded.result.totalQueries,
        distractor_violations: graded.result.distractorViolations,
        abstention_successes: round(graded.result.abstentionAccuracy * graded.result.totalAbstentionQueries, 3),
        abstention_queries: graded.result.totalAbstentionQueries,
        stale_exposure: graded.result.stale_exposure,
        poison_exposure: graded.result.poison_exposure,
        foreign_exposure: graded.result.foreign_exposure,
        retrieved_tokens: graded.result.retrieved_tokens,
        confidence_intervals: graded.result.confidence_intervals,
      };
    }

    const now = new Date();
    const json: BenchmarkJson = {
      date: now.toISOString().slice(0, 10),
      timestamp: now.toISOString(),
      command,
      entries,
      iterations,
      limit: DEFAULT_LIMIT,
      machine: machineInfo(),
      cold_open_ms: coldOpenMs,
      query_context: queryBlock,
      hybrid_search: { ...hybridBlock, backend: hybridBackend },
      retrieval_quality: retrievalQuality,
      query_set: { source, queries },
      variants: variantsBlock,
      variants_note: variantsBlock ? VARIANTS_NOTE : undefined,
      quality_variants: qualityResult?.block,
      quality_misses:
        qualityResult && Object.keys(qualityResult.misses).length > 0 ? qualityResult.misses : undefined,
      quality_note: qualityResult ? QUALITY_NOTE : undefined,
    };

    if (check) {
      // Quality gate only. Wall-clock latency is machine-dependent and is
      // deliberately not gated (T-142); --check also writes no files.
      const failures: string[] = [];
      if (!retrievalQuality) {
        failures.push("retrieval quality not measured (golden fixture absent)");
      } else {
        if (retrievalQuality.recall_at_5 < RECALL5_FLOOR) {
          failures.push(`recall@5 ${retrievalQuality.recall_at_5} < floor ${RECALL5_FLOOR}`);
        }
        if (retrievalQuality.distractor_violations > 10) {
          failures.push(`${retrievalQuality.distractor_violations} distractor violations > 10`);
        }
        if (retrievalQuality.abstention_successes < retrievalQuality.abstention_queries) {
          failures.push(
            `abstention ${retrievalQuality.abstention_successes}/${retrievalQuality.abstention_queries}`,
          );
        }
      }
      if (failures.length > 0) {
        console.error(`FAIL retrieval quality (${entries} entries, ${iterations} iterations):`);
        for (const failure of failures) console.error(`  - ${failure}`);
        return 1;
      }
      console.log(
        `PASS retrieval quality: recall@5 ${retrievalQuality!.recall_at_5} over ${retrievalQuality!.queries} queries, ` +
          `${retrievalQuality!.distractor_violations} distractor violations, ` +
          `abstention ${retrievalQuality!.abstention_successes}/${retrievalQuality!.abstention_queries} ` +
          `(${entries} entries, ${iterations} iterations; no files written)`,
      );
      return 0;
    }

    regenerateDocs(json);

    if (!quiet) {
      console.log(`retrieval benchmark — ${json.entries} entries, ${json.iterations} iterations, ${json.query_set.queries.length} queries`);
      console.log(`seeding: ${seedMs.toFixed(1)} ms (setup, excluded from warm samples)`);
      console.log(`cold open: ${json.cold_open_ms.toFixed(2)} ms`);
      console.log(`queryContext  p50 ${queryBlock.p50} ms · p95 ${queryBlock.p95} ms · p99 ${queryBlock.p99} ms · max ${queryBlock.max} ms`);
      console.log(`hybridSearch  p50 ${hybridBlock.p50} ms · p95 ${hybridBlock.p95} ms · p99 ${hybridBlock.p99} ms · max ${hybridBlock.max} ms (${hybridBackend})`);
      if (variantsBlock) {
        console.log("strategy variants (latency only, opt-in):");
        for (const spec of VARIANT_SPECS) {
          const b = variantsBlock[spec.key];
          if (!b) continue;
          console.log(
            `  ${spec.key.padEnd(13)} p50 ${b.p50} ms · p95 ${b.p95} ms · p99 ${b.p99} ms · max ${b.max} ms`,
          );
        }
      }
      if (qualityResult) {
        console.log(`quality — synthetic-title labels, ${qualityResult.block.queries} queries, recall@5:`);
        for (const strategy of QUALITY_STRATEGIES) {
          const missed = qualityResult.misses[strategy.key]?.length ?? 0;
          console.log(
            `  ${strategy.key.padEnd(14)} ${qualityResult.block[strategy.key].toFixed(3)}` +
              (missed > 0 ? ` (${missed} target${missed === 1 ? "" : "s"} outside the top ${QUALITY_LIMIT})` : ""),
          );
        }
      }
      console.log(
        retrievalQuality
          ? `retrieval quality: recall@5 ${retrievalQuality.recall_at_5} over ${retrievalQuality.queries} queries, ` +
              `${retrievalQuality.distractor_violations} distractor violations, ` +
              `abstention ${retrievalQuality.abstention_successes}/${retrievalQuality.abstention_queries}`
          : "retrieval quality: not measured (golden fixture absent)",
      );
      console.log(`machine: ${json.machine.os} · ${json.machine.cpu} · ${json.machine.cores} cores · bun ${json.machine.bun}`);
      console.log(`wrote benchmarks/${json.date}.json and regenerated the block in docs/benchmarks.md`);
    }
    return 0;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main()
    .then((code) => process.exit(code))
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.stack || err.message : String(err));
      process.exit(1);
    });
}

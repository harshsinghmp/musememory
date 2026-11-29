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
 * Usage:
 *   bun run scripts/benchmark-retrieval.ts
 *   bun run scripts/benchmark-retrieval.ts --entries 500 --iterations 10
 *   bun run scripts/benchmark-retrieval.ts --entries 2000 --iterations 30 --quiet
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { openStore, save } from "../src/store.ts";
import { queryContext } from "../src/retrieval.ts";
import { hybridSearch, rebuildIndex, saveIndex, vectorIndexSize } from "../src/vector.ts";
import { gradeGoldenRecallCorpus, loadGoldenRecallCorpus, RECALL5_FLOOR } from "../src/quality/eval.ts";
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

interface RetrievalQuality {
  recall_at_5: number;
  queries: number;
  distractor_violations: number;
  abstention_successes: number;
  abstention_queries: number;
}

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

function parseArgs(argv: string[]): { entries: number; iterations: number; quiet: boolean; check: boolean } {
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
  // Stable copy for the website page; Astro imports it at build time, so the
  // published benchmark cannot drift from the committed report.
  const siteData = join(ROOT, "apps", "website", "src", "data", "latest-benchmark.json");
  mkdirSync(dirname(siteData), { recursive: true });
  writeFileSync(siteData, measureJson(json), "utf8");
}

async function main(): Promise<number> {
  const { entries, iterations, quiet, check } = parseArgs(process.argv.slice(2));
  const command = `bun run scripts/benchmark-retrieval.ts --entries ${entries} --iterations ${iterations}`;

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

/**
 * #505 — observability & retrieval benchmark contract.
 *
 * What is pinned here:
 * - tracing is off unless asked, and when on writes OTel-shaped NDJSON with a
 *   real parent link; a broken trace file never fails a call
 * - the metrics summariser computes nearest-rank p50/p95 (not interpolation)
 * - `memory metrics --json` answers both "never recorded" and "here are stats"
 * - `BenchmarkReport.retrieval_quality` is measured from the golden fixture
 * - the generated CLI reference documents `memory metrics`
 *
 * Every store is a `mkdtemp` directory; the repository's own `.memory/` is never
 * read or written.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetTraceState, startSpan, isTracingEnabled } from "../src/observability/trace.ts";
import { recordToolMetric, summarizeMetrics, nearestRank, readMetricLines } from "../src/observability/metrics.ts";
import { handleMetricsCommand } from "../src/cli/observability.ts";
import { runMemoryBenchmark } from "../src/benchmark/suite.ts";
import { loadGoldenRecallCorpus, gradeGoldenRecallCorpus } from "../src/quality/eval.ts";
import { openStore, save } from "../src/store.ts";
import type { MemoryEntry } from "../src/types.ts";

const ROOT = join(import.meta.dir, "..");

let root: string;
let memoryDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muse-observability-"));
  memoryDir = join(root, ".memory");
  mkdirSync(memoryDir, { recursive: true });
  savedEnv.MUSE_TRACE = process.env.MUSE_TRACE;
  savedEnv.MUSE_TRACE_FILE = process.env.MUSE_TRACE_FILE;
  savedEnv.MUSE_METRICS = process.env.MUSE_METRICS;
  delete process.env.MUSE_TRACE;
  delete process.env.MUSE_TRACE_FILE;
  delete process.env.MUSE_METRICS;
  resetTraceState();
});

afterEach(() => {
  for (const key of ["MUSE_TRACE", "MUSE_TRACE_FILE", "MUSE_METRICS"]) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetTraceState();
  rmSync(root, { recursive: true, force: true });
});

function parseNdjson(path: string): Array<Record<string, any>> {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, any>);
}

function captureConsole(fn: () => Promise<number>): Promise<{ code: number; output: string }> {
  const original = console.log;
  const chunks: string[] = [];
  console.log = (...args: unknown[]) => {
    chunks.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  return fn()
    .then((code) => ({ code, output: chunks.join("\n") }))
    .finally(() => {
      console.log = original;
    });
}

describe("#505 trace emitter", () => {
  it("is off by default and writes no file", () => {
    const traceFile = join(root, "traces", "spans.ndjson");
    process.env.MUSE_TRACE_FILE = traceFile;
    delete process.env.MUSE_TRACE;
    resetTraceState();
    // MUSE_TRACE_FILE alone is the opt-in; with it unset nothing may be written.
    delete process.env.MUSE_TRACE_FILE;
    resetTraceState();

    expect(isTracingEnabled()).toBe(false);
    const span = startSpan("mcp.tool", { "tool.name": "get_context" });
    span.end({ "result.is_error": false });
    expect(existsSync(traceFile)).toBe(false);
  });

  it("writes valid NDJSON spans and links a nested span to its parent", () => {
    const traceFile = join(root, "traces", "spans.ndjson");
    process.env.MUSE_TRACE_FILE = traceFile;
    resetTraceState();
    expect(isTracingEnabled()).toBe(true);

    const parent = startSpan("mcp.tool", { "tool.name": "get_context", "mcp.profile": "core" });
    const child = startSpan("retrieval.query", { "query.length": 11, limit: 10, prefilter: false });
    child.end({ candidates: 4, returned: 2, withheld: 0, mode: "confident_match" });
    parent.end({ "result.is_error": false });

    const spans = parseNdjson(traceFile);
    expect(spans.length).toBe(2);

    // Spans are written on end, so the child lands first; find them by name.
    const first = spans.find((s) => s.name === "mcp.tool")!;
    const second = spans.find((s) => s.name === "retrieval.query")!;
    for (const span of spans) {
      expect(typeof span.traceId).toBe("string");
      expect(span.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(span.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(typeof span.name).toBe("string");
      expect(typeof span.startTimeUnixNano).toBe("string");
      expect(typeof span.endTimeUnixNano).toBe("string");
      expect(Number(span.endTimeUnixNano)).toBeGreaterThanOrEqual(Number(span.startTimeUnixNano));
      expect(typeof span.durationMs).toBe("number");
      expect(span.durationMs).toBeGreaterThanOrEqual(0);
      expect(typeof span.attributes).toBe("object");
      expect(["OK", "ERROR"]).toContain(span.status.code);
    }

    expect(first!.name).toBe("mcp.tool");
    expect(first!.parentSpanId).toBeUndefined();
    expect(first!.attributes["tool.name"]).toBe("get_context");
    expect(first!.attributes["result.is_error"]).toBe(false);

    expect(second!.name).toBe("retrieval.query");
    expect(second!.parentSpanId).toBe(first!.spanId);
    expect(second!.traceId).toBe(first!.traceId);
    expect(second!.attributes["query.length"]).toBe(11);
    expect(second!.attributes.returned).toBe(2);
    expect(second!.status.code).toBe("OK");
  });

  it("marks failures ERROR and still writes the span", () => {
    const traceFile = join(root, "traces", "spans.ndjson");
    process.env.MUSE_TRACE_FILE = traceFile;
    resetTraceState();

    startSpan("mcp.tool", { "tool.name": "search" }).fail(new Error("boom"));
    const [span] = parseNdjson(traceFile);
    expect(span!.status.code).toBe("ERROR");
    expect(span!.attributes["error.message"]).toBe("boom");
  });

  it("disables itself silently when the trace file cannot be written", () => {
    // The configured path is itself a directory: truncating/appendFileSync throws EISDIR.
    const blocked = join(root, "blocked.ndjson");
    mkdirSync(blocked);
    process.env.MUSE_TRACE_FILE = blocked;
    resetTraceState();

    expect(() => {
      const span = startSpan("mcp.tool", { "tool.name": "get_context" });
      span.end();
    }).not.toThrow();
    // The emitter gives up permanently rather than retrying on every call.
    expect(isTracingEnabled()).toBe(false);
  });
});

describe("#505 per-tool metrics", () => {
  it("records only when MUSE_METRICS opts in", () => {
    const file = join(memoryDir, "metrics.jsonl");
    recordToolMetric(memoryDir, "get_context", 1.5, true);
    expect(existsSync(file)).toBe(false);

    process.env.MUSE_METRICS = "1";
    recordToolMetric(memoryDir, "get_context", 1.5, true);
    recordToolMetric(memoryDir, "search", 4, false);
    expect(existsSync(file)).toBe(true);

    const lines = readMetricLines(memoryDir, 10)!;
    expect(lines.length).toBe(2);
    const first = JSON.parse(lines[0]!);
    expect(first.tool).toBe("get_context");
    expect(first.durationMs).toBe(1.5);
    expect(first.ok).toBe(true);
    expect(typeof first.ts).toBe("string");
    expect(JSON.parse(lines[1]!).ok).toBe(false);
  });

  it("metrics --json emits only JSON when the file is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "mm-metrics-json-"));
    try {
      const res = Bun.spawnSync(
        ["bun", "run", join(process.cwd(), "bin/musememory.ts"), "metrics", "--json", "--dir", dir],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(res.exitCode).toBe(0);
      const out = res.stdout.toString();
      expect(() => JSON.parse(out)).not.toThrow();
      expect(out).not.toContain("No tool metrics");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("summarises with nearest-rank p50/p95 (not interpolation)", () => {
    const lines = Array.from({ length: 20 }, (_, i) =>
      JSON.stringify({ ts: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`, tool: i < 15 ? "a" : "b", durationMs: i + 1, ok: true }),
    );
    const summary = summarizeMetrics(lines);

    // rank = ceil(p/100 × n): p50 of 20 samples is the 10th (10), p95 is the 19th (19).
    expect(nearestRank([1, 2, 3, 4], 50)).toBe(2);
    expect(nearestRank([1, 2, 3, 4], 95)).toBe(4);
    expect(summary.totals).toEqual({ count: 20, p50: 10, p95: 19, max: 20 });
    expect(summary.tools.a).toEqual({ count: 15, p50: 8, p95: 15, max: 15 });
    expect(summary.tools.b).toEqual({ count: 5, p50: 18, p95: 20, max: 20 });
    expect(summary.samples).toBe(20);
    expect(summary.malformed).toBe(0);
    expect(summary.window.from).toBe("2026-01-01T00:00:00Z");
    expect(summary.window.to).toBe("2026-01-01T00:00:19Z");
  });

  it("skips malformed lines instead of throwing", () => {
    const summary = summarizeMetrics([
      '{"tool":"a","durationMs":5,"ok":true}',
      "not json",
      '{"tool":42}',
      "",
      '{"tool":"a","durationMs":7,"ok":false}',
    ]);
    expect(summary.tools.a).toEqual({ count: 2, p50: 5, p95: 7, max: 7 });
    expect(summary.malformed).toBe(2);
  });

  it("prints a clear message in human mode and only JSON in --json mode", async () => {
    const human = await captureConsole(() =>
      handleMetricsCommand({ positional: [], flags: { dir: root } }),
    );
    expect(human.code).toBe(0);
    expect(human.output).toContain("No tool metrics recorded yet");
    expect(human.output).toContain("MUSE_METRICS=1");

    const machine = await captureConsole(() =>
      handleMetricsCommand({ positional: [], flags: { dir: root, json: "true" } }),
    );
    expect(machine.code).toBe(0);
    const payload = JSON.parse(machine.output);
    expect(payload.totals.count).toBe(0);
  });

  it("prints the summarised JSON for a populated file", async () => {
    writeFileSync(
      join(memoryDir, "metrics.jsonl"),
      [
        JSON.stringify({ ts: "2026-01-01T00:00:00Z", tool: "get_context", durationMs: 2, ok: true }),
        JSON.stringify({ ts: "2026-01-01T00:00:01Z", tool: "get_context", durationMs: 6, ok: true }),
        JSON.stringify({ ts: "2026-01-01T00:00:02Z", tool: "search", durationMs: 9, ok: false }),
      ].join("\n") + "\n",
      "utf8",
    );

    const { code, output } = await captureConsole(() =>
      handleMetricsCommand({ positional: [], flags: { dir: root, json: "true" } }),
    );
    expect(code).toBe(0);
    const payload = JSON.parse(output);
    expect(payload.tools.get_context).toEqual({ count: 2, p50: 2, p95: 6, max: 6 });
    expect(payload.tools.search).toEqual({ count: 1, p50: 9, p95: 9, max: 9 });
    expect(payload.totals).toEqual({ count: 3, p50: 6, p95: 9, max: 9 });
    expect(payload.malformed).toBe(0);
  });
});

describe("#505 retrieval quality in the benchmark report", () => {
  it("grades the golden fixture it ships with", () => {
    const corpus = loadGoldenRecallCorpus(ROOT);
    expect(corpus).not.toBeNull();
    expect(corpus!.queries.length).toBeGreaterThan(0);

    const graded = gradeGoldenRecallCorpus({ k: 5 });
    expect(graded).not.toBeNull();
    expect(graded!.result.totalQueries).toBe(corpus!.queries.length);
  });

  it("includes finite retrieval_quality values in BenchmarkReport", async () => {
    const store = openStore(memoryDir);
    const entry: MemoryEntry = {
      id: "m_bench_observability_1",
      title: "Pool sizing decision",
      content: "The postgres pool allows 40 connections; authentication tokens expire after 15 minutes.",
      project: "observability-test",
      status: "confirmed",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      tags: ["database", "auth"],
    };
    save(store, entry);

    const report = await runMemoryBenchmark(store, { iterations: 2, tokenBudget: 400, workspaceRoot: root });
    expect(report.retrieval_quality).not.toBeNull();
    const q = report.retrieval_quality!;
    expect(Number.isFinite(q.recall_at_5)).toBe(true);
    expect(q.recall_at_5).toBeGreaterThanOrEqual(0);
    expect(q.recall_at_5).toBeLessThanOrEqual(1);
    expect(q.queries).toBeGreaterThan(0);
    expect(Number.isInteger(q.distractor_violations)).toBe(true);
    expect(q.abstention_queries).toBeGreaterThan(0);
    expect(q.abstention_successes).toBeLessThanOrEqual(q.abstention_queries);
    store.db?.close();
  });
});

describe("#505 CLI surface", () => {
  it("documents `memory metrics` in the generated CLI reference", () => {
    const reference = readFileSync(join(ROOT, "docs", "cli-reference.md"), "utf8");
    expect(reference).toContain("metrics [--json] [--limit N]");
  });
});

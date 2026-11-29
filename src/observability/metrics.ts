/**
 * #505 — per-tool latency metrics, opt-in, one NDJSON line per MCP tool call.
 *
 * Why
 * ---
 * Traces answer "what happened in this one call"; metrics answer "is
 * `get_context` slower this week than last week" without a collector. The file
 * is `<memoryDir>/metrics.jsonl` and the line is deliberately tiny:
 *
 * ```json
 * {"ts":"2026-…","tool":"get_context","durationMs":3.42,"ok":true}
 * ```
 *
 * Recording is **off by default** (`MUSE_METRICS=1` enables it) because it writes
 * to the user's store on every call. Reading is always allowed: `memory metrics`
 * has to work on a file that some earlier opt-in produced.
 *
 * `summarizeMetrics` is pure on purpose — the percentile maths is the part that
 * can be wrong, so it is testable without a filesystem, a store or a clock.
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

/** Filename inside the memory dir. Exported so the CLI and tests name it once. */
export const METRICS_FILE = "metrics.jsonl";

/** Default number of trailing lines `memory metrics` reads. */
export const DEFAULT_METRICS_LIMIT = 10_000;

/** Cap how much of a large file the tail read touches (bytes). */
const MAX_TAIL_BYTES = 4 * 1024 * 1024;

export interface ToolMetricSample {
  ts: string;
  tool: string;
  durationMs: number;
  ok: boolean;
}

export interface ToolMetricStats {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export interface MetricsSummary {
  /** Per-tool stats, tool name → { count, p50, p95, max }. */
  tools: Record<string, ToolMetricStats>;
  /** Every parsed sample, regardless of tool. */
  totals: ToolMetricStats;
  /** Parsed sample count (== totals.count, spelled out for callers). */
  samples: number;
  /** Lines that were not a well-formed sample. Never throws on bad input. */
  malformed: number;
  /** Time window of the parsed samples, when at least one carried a timestamp. */
  window: { from?: string; to?: string };
}

/** Metrics are opt-in. Read the env every call so a wrapper can flip it at runtime. */
export function metricsEnabled(): boolean {
  const value = (process.env.MUSE_METRICS || "").trim().toLowerCase();
  return value === "1" || value === "true";
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Append one sample. Never throws: a full disk or a read-only profile must not
 * fail the tool call that was being measured.
 */
export function recordToolMetric(memoryDir: string, tool: string, durationMs: number, ok: boolean): void {
  if (!memoryDir || !metricsEnabled()) return;
  try {
    mkdirSync(memoryDir, { recursive: true });
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      tool,
      durationMs: round(Number.isFinite(durationMs) ? durationMs : 0),
      ok,
    });
    appendFileSync(join(memoryDir, METRICS_FILE), line + "\n", "utf8");
  } catch {
    // Metrics are observability, not behaviour.
  }
}

function readTail(file: string, bytes: number): { text: string; truncated: boolean } {
  const size = statSync(file).size;
  if (size <= bytes) return { text: readFileSync(file, "utf8"), truncated: false };
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(bytes);
    readSync(fd, buffer, 0, bytes, size - bytes);
    return { text: buffer.toString("utf8"), truncated: true };
  } finally {
    closeSync(fd);
  }
}

/**
 * Last `limit` non-empty lines of `<memoryDir>/metrics.jsonl`.
 *
 * Returns `null` when the file does not exist so the CLI can tell "never opted
 * in" apart from "opted in, nothing recorded yet". Reads at most the final 4 MB
 * and drops the first (possibly half) line of a truncated read.
 */
export function readMetricLines(memoryDir: string, limit: number = DEFAULT_METRICS_LIMIT): string[] | null {
  const file = join(memoryDir, METRICS_FILE);
  if (!existsSync(file)) return null;
  let tail: { text: string; truncated: boolean };
  try {
    tail = readTail(file, MAX_TAIL_BYTES);
  } catch {
    return null;
  }
  let lines = tail.text.split("\n").filter((line) => line.trim().length > 0);
  if (tail.truncated && lines.length > 0) lines = lines.slice(1);
  const capped = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_METRICS_LIMIT;
  return lines.slice(-capped);
}

/**
 * Nearest-rank percentile on an ascending sorted array.
 *
 * rank = ceil(p/100 × n), clamped to [1, n] — the definition used by the
 * benchmark tables, not linear interpolation, so a p95 over four samples is the
 * 4th sample rather than an invented average of two.
 */
export function nearestRank(sortedAscending: number[], percentile: number): number {
  if (sortedAscending.length === 0) return 0;
  const n = sortedAscending.length;
  const rank = Math.ceil((percentile / 100) * n);
  const index = Math.min(n - 1, Math.max(0, rank - 1));
  return sortedAscending[index]!;
}

function statsFor(samples: number[]): ToolMetricStats {
  if (samples.length === 0) return { count: 0, p50: 0, p95: 0, max: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: round(nearestRank(sorted, 50)),
    p95: round(nearestRank(sorted, 95)),
    max: round(sorted[sorted.length - 1]!),
  };
}

/**
 * Pure summariser over raw NDJSON lines — no filesystem, no clock, no store.
 *
 * Malformed lines are counted and skipped, never thrown: a half-written last
 * line is expected after a crash and must not make `memory metrics` unusable.
 */
export function summarizeMetrics(lines: string[]): MetricsSummary {
  const byTool = new Map<string, number[]>();
  const all: number[] = [];
  let malformed = 0;
  let from: string | undefined;
  let to: string | undefined;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      malformed++;
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) {
      malformed++;
      continue;
    }
    const sample = parsed as Partial<ToolMetricSample>;
    if (typeof sample.tool !== "string" || sample.tool.length === 0 || typeof sample.durationMs !== "number" || !Number.isFinite(sample.durationMs)) {
      malformed++;
      continue;
    }
    const duration = Math.max(0, sample.durationMs);
    const bucket = byTool.get(sample.tool);
    if (bucket) bucket.push(duration);
    else byTool.set(sample.tool, [duration]);
    all.push(duration);
    if (typeof sample.ts === "string" && sample.ts.length > 0) {
      if (!from || sample.ts < from) from = sample.ts;
      if (!to || sample.ts > to) to = sample.ts;
    }
  }

  const tools: Record<string, ToolMetricStats> = {};
  for (const [tool, samples] of [...byTool.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    tools[tool] = statsFor(samples);
  }

  return {
    tools,
    totals: statsFor(all),
    samples: all.length,
    malformed,
    window: { ...(from ? { from } : {}), ...(to ? { to } : {}) },
  };
}

/** Milliseconds with two decimals, fixed width-ish for aligned tables. */
export function formatMs(value: number): string {
  return `${value.toFixed(2)}ms`;
}

/** The table `memory metrics` prints. Kept beside the summariser so they stay one shape. */
export function formatMetricsSummary(summary: MetricsSummary): string {
  const rows = Object.entries(summary.tools).map(([tool, s]) => ({
    tool,
    calls: String(s.count),
    p50: formatMs(s.p50),
    p95: formatMs(s.p95),
    max: formatMs(s.max),
  }));
  rows.push({
    tool: "TOTAL",
    calls: String(summary.totals.count),
    p50: formatMs(summary.totals.p50),
    p95: formatMs(summary.totals.p95),
    max: formatMs(summary.totals.max),
  });

  const header = { tool: "TOOL", calls: "CALLS", p50: "P50", p95: "P95", max: "MAX" };
  const width = (key: keyof typeof header) =>
    Math.max(header[key].length, ...rows.map((r) => r[key].length));
  const w = {
    tool: width("tool"),
    calls: width("calls"),
    p50: width("p50"),
    p95: width("p95"),
    max: width("max"),
  };
  const line = (r: typeof header) =>
    `${r.tool.padEnd(w.tool)}  ${r.calls.padStart(w.calls)}  ${r.p50.padStart(w.p50)}  ${r.p95.padStart(w.p95)}  ${r.max.padStart(w.max)}`;

  const out: string[] = [];
  out.push(line(header));
  out.push(`${"-".repeat(w.tool)}  ${"-".repeat(w.calls)}  ${"-".repeat(w.p50)}  ${"-".repeat(w.p95)}  ${"-".repeat(w.max)}`);
  for (const row of rows) out.push(line(row));
  const windowText =
    summary.window.from && summary.window.to ? `\nwindow: ${summary.window.from} → ${summary.window.to}` : "";
  out.push(`\nsamples: ${summary.samples}${summary.malformed > 0 ? ` (skipped ${summary.malformed} malformed)` : ""}${windowText}`);
  return out.join("\n");
}

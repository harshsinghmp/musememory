/**
 * #505 — `memory metrics`: read the opt-in per-tool latency log.
 *
 * The recorded side lives in `src/observability/metrics.ts`; this handler only
 * resolves the memory dir, reads the tail of `metrics.jsonl` and prints it.
 * An empty window is not an error: a user who never set `MUSE_METRICS=1` gets a
 * one-line explanation and exit 0, because "you have not opted in" is an answer.
 */
import { join } from "node:path";
import { requireRoot, usageError, type ParsedArgs } from "./shared.ts";
import {
  DEFAULT_METRICS_LIMIT,
  METRICS_FILE,
  formatMetricsSummary,
  readMetricLines,
  summarizeMetrics,
} from "../observability/metrics.ts";
import { ingestTraceSpans } from "../observability/bridge.ts";

function parseLimit(raw: string | undefined): number {
  if (!raw) return DEFAULT_METRICS_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_METRICS_LIMIT;
  return parsed;
}

export async function handleMetricsCommand(parsed: ParsedArgs): Promise<number> {
  const ctx = requireRoot(parsed.flags);
  if (!ctx) {
    console.error("Error: Could not resolve project root or initialize .memory directory.");
    return 1;
  }
  const { memoryDir } = ctx;
  const limit = parseLimit(parsed.flags["limit"]);
  const file = join(memoryDir, METRICS_FILE);

  const lines = readMetricLines(memoryDir, limit);
  if (!lines || lines.length === 0) {
    if (parsed.flags.json) {
      console.log(JSON.stringify({ tools: {}, totals: { count: 0, p50: 0, p95: 0, max: 0 }, samples: 0, malformed: 0, window: {} }, null, 2));
      return 0;
    }
    console.log(`No tool metrics recorded yet (${file} is ${lines === null ? "missing" : "empty"}).`);
    console.log("Per-tool metrics are opt-in: start the MCP server with MUSE_METRICS=1 to append one line per tool call.");
    return 0;
  }

  const summary = summarizeMetrics(lines);
  if (summary.samples === 0) {
    if (parsed.flags.json) {
      console.log(JSON.stringify(summary, null, 2));
      return 0;
    }
    console.log(`No usable tool metrics in ${file} (${summary.malformed} malformed line${summary.malformed === 1 ? "" : "s"}).`);
    return 0;
  }

  if (parsed.flags.json) {
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  }

  console.log(formatMetricsSummary(summary));
  return 0;
}

export async function handleTracesCommand(parsed: ParsedArgs): Promise<number> {
  const sub = parsed.positional[0] ?? "ingest";
  if (sub !== "ingest") {
    return usageError(`unknown traces subcommand '${sub}' (expected ingest)`);
  }
  const ctx = requireRoot(parsed.flags);
  if (!ctx) return 1;

  const slowRaw = parsed.flags["slow-ms"];
  const tokensRaw = parsed.flags["costly-tokens"];
  const slowThresholdMs = slowRaw !== undefined ? Number(slowRaw) : undefined;
  const costlyTokenThreshold = tokensRaw !== undefined ? Number(tokensRaw) : undefined;
  if (slowRaw !== undefined && (!Number.isFinite(slowThresholdMs) || (slowThresholdMs as number) <= 0)) {
    return usageError("--slow-ms requires a positive number");
  }
  if (tokensRaw !== undefined && (!Number.isFinite(costlyTokenThreshold) || (costlyTokenThreshold as number) <= 0)) {
    return usageError("--costly-tokens requires a positive number");
  }

  const report = ingestTraceSpans(ctx.store, ctx.memoryDir, {
    traceFile: parsed.flags["file"] ?? parsed.positional[1],
    project: parsed.flags["project"],
    slowThresholdMs,
    costlyTokenThreshold,
    confirmed: parsed.flags["confirmed"] === "true",
  });

  if (parsed.flags["json"] === "true") {
    console.log(JSON.stringify(report, null, 2));
    return report.secretsBlocked > 0 ? 1 : 0;
  }

  console.log(
    `traces ingest: processed=${report.processed} created=${report.created} reinforced=${report.reinforced} skipped=${report.skipped} secrets_blocked=${report.secretsBlocked} malformed=${report.malformed}`,
  );
  for (const err of report.errors) {
    console.error(`  blocked: ${err}`);
  }
  return report.secretsBlocked > 0 ? 1 : 0;
}

import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import type { Store } from "../store.ts";
import { isTombstoned, list, propose, save } from "../store.ts";
import { getMemoryByIdempotencyKey } from "../sqlite.ts";
import { computeBayesianConfidence } from "../quality/corroboration.ts";
import { determineQuality } from "../quality/dedup.ts";
import { redactSecrets, scanSecrets } from "../secrets.ts";
import type { EvidenceItem, MemoryEntry } from "../types.ts";

export type TraceSpanCategory = "error" | "slow" | "costly";

export interface RawOtelSpan {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  durationMs?: number;
  attributes?: Record<string, unknown>;
  status?: { code?: string | number; message?: string };
}

export interface IngestTraceOptions {
  traceFile?: string;
  project?: string;
  slowThresholdMs?: number;
  costlyTokenThreshold?: number;
  costlyUsdThreshold?: number;
  costlyBytesThreshold?: number;
  confirmed?: boolean;
}

export interface TraceIngestReport {
  traceFile: string;
  processed: number;
  created: number;
  reinforced: number;
  skipped: number;
  secretsBlocked: number;
  malformed: number;
  memoryIds: string[];
  errors: string[];
}

export const DEFAULT_SLOW_SPAN_MS = 1000;
export const DEFAULT_COSTLY_TOKENS = 8000;
export const DEFAULT_COSTLY_USD = 0.05;
export const DEFAULT_COSTLY_BYTES = 256 * 1024;

function resolveDurationMs(span: RawOtelSpan): number {
  if (typeof span.durationMs === "number" && Number.isFinite(span.durationMs)) {
    return span.durationMs;
  }
  if (span.startTimeUnixNano !== undefined && span.endTimeUnixNano !== undefined) {
    try {
      const start = BigInt(span.startTimeUnixNano);
      const end = BigInt(span.endTimeUnixNano);
      if (end >= start) {
        return Number(end - start) / 1_000_000;
      }
    } catch {}
  }
  return 0;
}

function numericAttr(attrs: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const val = attrs[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
    if (typeof val === "string" && val.trim() !== "") {
      const num = Number(val);
      if (Number.isFinite(num)) return num;
    }
  }
  return 0;
}

function classifySpan(
  span: RawOtelSpan,
  durationMs: number,
  thresholds: { slowMs: number; tokens: number; usd: number; bytes: number },
): TraceSpanCategory | null {
  const attrs = span.attributes && typeof span.attributes === "object" ? span.attributes : {};
  const statusCode = span.status?.code;
  const isError =
    statusCode === "ERROR" ||
    statusCode === 2 ||
    Boolean(attrs["error.message"] || attrs["exception.message"]);
  if (isError) return "error";

  if (Number.isFinite(durationMs) && durationMs >= thresholds.slowMs) {
    return "slow";
  }

  const tokens = numericAttr(attrs, ["llm.tokens", "llm.total_tokens", "total_tokens", "tokens"]);
  const usd = numericAttr(attrs, ["llm.cost_usd", "cost_usd", "cost"]);
  const bytes = numericAttr(attrs, ["response_bytes", "payload_bytes", "http.response_content_length"]);
  if (tokens >= thresholds.tokens || usd >= thresholds.usd || bytes >= thresholds.bytes) {
    return "costly";
  }

  return null;
}

/**
 * Computes the deterministic signature and `sha256` digest (`sig`) for an
 * anomalous OTel span so repeated occurrences collapse into one memory.
 */
export function computeSpanSignature(
  category: TraceSpanCategory,
  span: RawOtelSpan,
): { signature: string; sig: string } {
  const attrs = span.attributes && typeof span.attributes === "object" ? span.attributes : {};
  const spanName = String(span.name ?? "unknown").trim();
  const toolOrOp = String(attrs["tool.name"] ?? attrs["op"] ?? attrs["db.operation"] ?? "").trim();
  const errorType = String(attrs["error.type"] ?? attrs["exception.type"] ?? "").trim();
  const rawErrMsg = String(attrs["error.message"] ?? attrs["exception.message"] ?? span.status?.message ?? "");
  const errorMsgNorm = redactSecrets(rawErrMsg).replace(/\s+/g, " ").trim();

  const signature = [category, spanName, toolOrOp, errorType, errorMsgNorm].join("|");
  const sig = createHash("sha256").update(signature, "utf8").digest("hex");
  return { signature, sig };
}

function findExistingBySig(store: Store, sig: string, project: string): MemoryEntry | null {
  const idempotencyKey = `otel_sig_${sig}`;
  if (store.db) {
    const byKey = getMemoryByIdempotencyKey(store.db, idempotencyKey);
    if (byKey) return byKey;
  }
  const entries = list(store, { project }, { raw: true });
  return (
    entries.find(
      (e) =>
        e.idempotency_key === idempotencyKey ||
        e.tags?.includes(`sig=${sig}`) ||
        e.tags?.includes(`sig:${sig}`),
    ) ?? null
  );
}

function buildSpanSummary(
  category: TraceSpanCategory,
  span: RawOtelSpan,
  durationMs: number,
  sig: string,
): { title: string; content: string } {
  const attrs = span.attributes && typeof span.attributes === "object" ? span.attributes : {};
  const spanName = String(span.name ?? "unknown").trim();
  const toolOrOp = String(attrs["tool.name"] ?? attrs["op"] ?? attrs["db.operation"] ?? "").trim();
  const errorType = String(attrs["error.type"] ?? attrs["exception.type"] ?? "").trim();
  const errorMsg = redactSecrets(String(attrs["error.message"] ?? attrs["exception.message"] ?? span.status?.message ?? "")).trim();
  const tokens = numericAttr(attrs, ["llm.tokens", "llm.total_tokens", "total_tokens", "tokens"]);
  const usd = numericAttr(attrs, ["llm.cost_usd", "cost_usd", "cost"]);

  const titleBase = `[OTel ${category}] ${spanName}${toolOrOp ? ` (${toolOrOp})` : ""}`;
  const title = redactSecrets(titleBase).slice(0, 140);

  const details: string[] = [
    `category=${category}`,
    `span=${spanName}`,
    `durationMs=${Math.round(durationMs * 1000) / 1000}`,
  ];
  if (toolOrOp) details.push(`tool=${toolOrOp}`);
  if (errorType) details.push(`errorType=${errorType}`);
  if (errorMsg) details.push(`error=${errorMsg}`);
  if (tokens > 0) details.push(`tokens=${tokens}`);
  if (usd > 0) details.push(`costUsd=${usd}`);
  details.push(`sig=${sig}`);

  return {
    title,
    content: redactSecrets(details.join(" | ")),
  };
}

/**
 * T-510: Zero-daemon, zero-LLM OTel `traces.ndjson` bridge.
 * Ingests error/slow/costly spans into deduplicated `failure` memories keyed by
 * `sig=sha256(signature)`, reinforces Bayesian confidence on repeat, and runs
 * Vibeguard `scanSecrets` before persistence.
 */
export function ingestTraceSpans(
  store: Store,
  memoryDir: string,
  options: IngestTraceOptions = {},
): TraceIngestReport {
  const traceFile = options.traceFile ?? join(memoryDir, "traces.ndjson");
  const project = options.project ?? (basename(store.layout?.root ?? dirname(memoryDir)) || "default");
  const thresholds = {
    slowMs: options.slowThresholdMs ?? DEFAULT_SLOW_SPAN_MS,
    tokens: options.costlyTokenThreshold ?? DEFAULT_COSTLY_TOKENS,
    usd: options.costlyUsdThreshold ?? DEFAULT_COSTLY_USD,
    bytes: options.costlyBytesThreshold ?? DEFAULT_COSTLY_BYTES,
  };

  const report: TraceIngestReport = {
    traceFile,
    processed: 0,
    created: 0,
    reinforced: 0,
    skipped: 0,
    secretsBlocked: 0,
    malformed: 0,
    memoryIds: [],
    errors: [],
  };

  if (!existsSync(traceFile)) {
    return report;
  }

  const lines = readFileSync(traceFile, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const seenIds = new Set<string>();
  const trackId = (id: string) => {
    if (!seenIds.has(id)) {
      seenIds.add(id);
      report.memoryIds.push(id);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let span: RawOtelSpan;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        report.malformed++;
        continue;
      }
      span = parsed as RawOtelSpan;
    } catch {
      report.malformed++;
      continue;
    }

    report.processed++;
    const durationMs = resolveDurationMs(span);
    const category = classifySpan(span, durationMs, thresholds);
    if (!category) {
      report.skipped++;
      continue;
    }

    // Vibeguard defense: block raw secrets in span payloads before persistence.
    const secretHits = scanSecrets(line);
    if (secretHits.length > 0) {
      report.secretsBlocked++;
      report.errors.push(`line ${i + 1}: secret detected in span payload (${secretHits.join(", ")})`);
      continue;
    }

    const { sig } = computeSpanSignature(category, span);
    const { title, content } = buildSpanSummary(category, span, durationMs, sig);
    const contentSecrets = scanSecrets(`${title}\n${content}`);
    if (contentSecrets.length > 0) {
      report.secretsBlocked++;
      report.errors.push(`line ${i + 1}: secret detected after summary formatting (${contentSecrets.join(", ")})`);
      continue;
    }

    const spanTimestamp =
      typeof span.endTimeUnixNano === "string" && /^\d+$/.test(span.endTimeUnixNano)
        ? new Date(Number(BigInt(span.endTimeUnixNano) / 1_000_000n)).toISOString()
        : new Date().toISOString();

    const evidenceItem: EvidenceItem = {
      id: typeof span.spanId === "string" && span.spanId ? `span_${span.spanId}_${i + 1}` : `span_${i + 1}`,
      type: "observed",
      source: "traces.ndjson",
      timestamp: spanTimestamp,
      excerpt: content.slice(0, 240),
    };

    const existing = findExistingBySig(store, sig, project);
    if (existing) {
      if (isTombstoned(store, existing.id)) {
        report.skipped++;
        continue;
      }
      const nextReinforcement = (existing.reinforcement ?? 1) + 1;
      const nextConfidence = Math.max(
        existing.confidence ?? 0,
        computeBayesianConfidence(nextReinforcement),
      );
      const updatedEvidence = existing.evidence ? [...existing.evidence] : [];
      if (!updatedEvidence.some((ev) => ev.id === evidenceItem.id)) {
        updatedEvidence.push({ ...evidenceItem, confidence: nextConfidence });
      }
      const updated: MemoryEntry = {
        ...existing,
        reinforcement: nextReinforcement,
        confidence: nextConfidence,
        evidence: updatedEvidence,
        updated_at: new Date().toISOString(),
      };
      updated.quality = determineQuality(updated);
      save(store, updated);
      report.reinforced++;
      trackId(updated.id);
      continue;
    }

    const initialConfidence = computeBayesianConfidence(1);
    const created = propose(store, {
      title,
      content,
      project,
      type: "failure",
      source: "otel",
      tags: ["otel", category, `sig=${sig}`],
      idempotency_key: `otel_sig_${sig}`,
      reinforcement: 1,
      confidence: initialConfidence,
      confirmed: options.confirmed === true,
      skipRetentionGate: true,
      evidence: [{ ...evidenceItem, confidence: initialConfidence }],
    });
    report.created++;
    trackId(created.id);
  }

  return report;
}

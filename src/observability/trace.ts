/**
 * #505 — zero-dependency, OTel-shaped trace emitter.
 *
 * Why
 * ---
 * There was no way to answer "which MCP tool is slow" or "how long did
 * retrieval take inside this call" from a running install. `src/benchmark`
 * measures internal stages in a lab; a real session had no spans at all, and the
 * shipped `src/trace.ts` is the *lineage* tracer (memory → code paths), not a
 * latency tracer. Pulling in `@opentelemetry/*` for this would add a dependency
 * to a local-first binary that currently ships four, so this module writes plain
 * NDJSON in the OTel span shape and lets any collector ingest it later.
 *
 * Contract
 * --------
 * - **Off by default.** Enabled by `MUSE_TRACE_FILE=<path>` (explicit file) or
 *   `MUSE_TRACE=1` (defaults to `<memoryDir>/traces.ndjson`).
 * - A disabled span is a shared no-op handle: no ids, no timestamps, no object
 *   allocation beyond the call itself.
 * - `appendFileSync` only, parent directory created on first write, and the file
 *   is truncated once per process so one run yields one trace file.
 * - **Observability must never break a tool call.** Any write failure disables
 *   tracing silently and permanently for the process; callers never see it.
 * - `startSpan` nests: a span started while another is open inherits its
 *   `parentSpanId` (and its `traceId`). The parent pointer is best-effort under
 *   interleaved async work — spans may nest more shallowly than the real call
 *   graph, but they never nest wrongly or corrupt a line.
 *
 * Span shape (one JSON object per line):
 *
 * ```json
 * {"traceId":"…32 hex…","spanId":"…16 hex…","parentSpanId":"…16 hex…",
 *  "name":"mcp.tool","startTimeUnixNano":"…","endTimeUnixNano":"…",
 *  "durationMs":3.42,"attributes":{"tool.name":"get_context"},
 *  "status":{"code":"OK"}}
 * ```
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { redactSecrets } from "../secrets.ts";

/** OTel attribute values we accept. `undefined`/`null` are dropped, not stringified. */
export type SpanAttributeValue = string | number | boolean | null | undefined;
export type SpanAttributes = Record<string, SpanAttributeValue>;

export interface TraceSpan {
  /** Span id, or the shared no-op id when tracing is disabled. */
  readonly spanId: string;
  end(extra?: SpanAttributes): void;
  fail(err: unknown): void;
}

/** Returned when tracing is disabled — module-level, so no per-call allocation. */
const NOOP_SPAN: TraceSpan = Object.freeze({
  spanId: "0000000000000000",
  end() {},
  fail() {},
});

const NOOP_SPAN_ID = NOOP_SPAN.spanId;

/** Absolute NDJSON path, or `null` when disabled. `undefined` means "not resolved yet". */
let traceFile: string | null | undefined;
/** Set once a write fails: observability never retries against a broken filesystem. */
let broken = false;
let fileInitialized = false;
let currentSpanId: string | undefined;
let currentTraceId: string | undefined;

/**
 * Resolve the trace file lazily so an env var set after import (tests, wrappers)
 * still takes effect, and so nothing touches the filesystem at module load.
 */
function resolveTraceFile(): string | null {
  if (broken) return null;
  if (traceFile !== undefined) return traceFile;

  const explicit = (process.env.MUSE_TRACE_FILE || "").trim();
  if (explicit) {
    traceFile = explicit;
    return traceFile;
  }

  const enabled = (process.env.MUSE_TRACE || "").trim();
  if (enabled === "1" || enabled.toLowerCase() === "true") {
    traceFile = join(defaultMemoryDir(), "traces.ndjson");
    return traceFile;
  }

  traceFile = null;
  return traceFile;
}

/**
 * Same walk `src/root.ts` does, inlined on purpose: importing the root resolver
 * here would drag `store.ts` (which imports `vector.ts`) into this module and
 * close an import cycle. Env override first, then the nearest `.memory*` dir
 * above cwd, then `<cwd>/.memory` — never created by resolution alone.
 */
function defaultMemoryDir(): string {
  const envDir = (process.env.MEMORY_DIR || process.env.MUSEMEMORY_DIR || "").trim();
  if (envDir) return envDir;
  const names = [".memory", ".musememory", ".muse-memory"];
  let dir = process.cwd();
  for (;;) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return join(process.cwd(), ".memory");
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Drop nullish attributes; keep OTel primitives and redact secrets in strings. */
function cleanAttributes(attributes: SpanAttributes | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!attributes) return out;
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined) continue;
    out[key] = typeof value === "string" ? redactSecrets(value) : value;
  }
  return out;
}

function errorAttributes(err: unknown): Record<string, string> {
  if (err instanceof Error) {
    return { "error.message": redactSecrets(err.message), "error.type": err.name || "Error" };
  }
  return { "error.message": redactSecrets(String(err)), "error.type": typeof err };
}

function writeLine(line: string): void {
  const file = resolveTraceFile();
  if (!file) return;
  try {
    if (!fileInitialized) {
      mkdirSync(dirname(file), { recursive: true });
      // One process, one trace file: a re-run must not append to the previous run.
      writeFileSync(file, "", "utf8");
      fileInitialized = true;
    }
    appendFileSync(file, line, "utf8");
  } catch {
    // A trace must never take down a tool call.
    broken = true;
    traceFile = null;
    currentSpanId = undefined;
    currentTraceId = undefined;
  }
}

function epochNanosNow(): string {
  return (BigInt(Date.now()) * 1_000_000n).toString();
}

/** True when spans will actually be written. Cheap enough to call per request. */
export function isTracingEnabled(): boolean {
  return resolveTraceFile() !== null;
}

/** Absolute NDJSON path when tracing is on, `null` otherwise. Diagnostics only. */
export function traceFilePath(): string | null {
  return resolveTraceFile();
}

/**
 * Start a span. When tracing is disabled this returns the shared no-op handle
 * and allocates nothing.
 */
export function startSpan(name: string, attributes: SpanAttributes = {}): TraceSpan {
  if (!resolveTraceFile()) return NOOP_SPAN;

  const traceId = currentTraceId ?? randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  const parentSpanId = currentSpanId === NOOP_SPAN_ID ? undefined : currentSpanId;
  const startMs = performance.now();
  const startTimeUnixNano = epochNanosNow();
  currentSpanId = spanId;
  currentTraceId = traceId;

  let ended = false;

  const finish = (status: "OK" | "ERROR", extra?: SpanAttributes, errorAttrs?: Record<string, string>): void => {
    if (ended) return;
    ended = true;
    const endTimeUnixNano = epochNanosNow();
    writeLine(
      JSON.stringify({
        traceId,
        spanId,
        ...(parentSpanId ? { parentSpanId } : {}),
        name,
        startTimeUnixNano,
        endTimeUnixNano,
        durationMs: round(performance.now() - startMs),
        attributes: { ...cleanAttributes(attributes), ...errorAttrs, ...cleanAttributes(extra) },
        status: { code: status },
      }) + "\n",
    );
    // Only unwind if this span is still the innermost one.
    if (currentSpanId === spanId) {
      currentSpanId = parentSpanId;
      if (!parentSpanId) currentTraceId = undefined;
    }
  };

  return {
    spanId,
    end(extra?: SpanAttributes) {
      finish("OK", extra);
    },
    fail(err: unknown) {
      finish("ERROR", undefined, errorAttributes(err));
    },
  };
}

/**
 * Test-only: forget the resolved file, the broken flag and the span stack so a
 * spec can flip env vars between cases. Not exported from any barrel.
 */
export function resetTraceState(): void {
  traceFile = undefined;
  broken = false;
  fileInitialized = false;
  currentSpanId = undefined;
  currentTraceId = undefined;
}

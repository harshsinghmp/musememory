/**
 * T-605: compression contract audit.
 *
 * A promise about compression is worthless unless it can be checked. For each
 * stored original with a view, decode the view under its declared level and
 * verify it against the original byte for byte:
 *
 *   level 1 — the declared formatting pipeline applied to the original must
 *             reproduce the view exactly. No value may have changed.
 *   level 2 — the same, plus every folded `line  [×N]` must expand back to the
 *             exact source lines and count it claims.
 *   level 3 — the note must describe the omission and its recovery reference
 *             must resolve to this original's handle.
 *
 * Anything unsupported fails closed with a reason. The audit never re-runs a
 * selector and never checks a payload that was never stored (a secret-bearing
 * output has no row, by design — T-607).
 */

import {
  applyLightFormatting,
  foldRepeatedLines,
  PROMPT_FORMAT_AGGRESSIVE,
  PROMPT_FORMAT_LIGHT,
} from "../compress.ts";
import { parseContractNote, type CompressionContract } from "./contract.ts";
import { listOriginals, readOriginalText, type OriginalRow } from "./originals.ts";
import type { Store } from "../store.ts";

export interface CompressionAuditItem {
  handle: string;
  level: number;
  verdict: "PASS" | "FAIL";
  reason?: string;
}

export interface CompressionAuditReport {
  items: CompressionAuditItem[];
  pass: number;
  fail: number;
}

interface Pipeline {
  formats: string[];
  apply: (text: string) => string;
}

const PIPELINES: Pipeline[] = [
  { formats: [], apply: (text) => text },
  { formats: [...PROMPT_FORMAT_LIGHT], apply: applyLightFormatting },
  {
    formats: [...PROMPT_FORMAT_AGGRESSIVE],
    apply: (text) => foldRepeatedLines(applyLightFormatting(text)).text,
  },
];

const NO_VIEW = "no stored view to verify";
const DECODE_MISMATCH = "view did not decode to original bytes";
const COUNT_MISMATCH = "kind or count mismatch";
const BAD_RECOVERY = "missing or incorrect recovery reference";
const UNSUPPORTED = "unsupported representation";

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function pipelineFor(contract: CompressionContract | null): Pipeline | null {
  if (!contract) return null;
  return PIPELINES.find((p) => arraysEqual(p.formats, contract.declaredFormatting ?? [])) ?? null;
}

function parseContract(raw: string | null): CompressionContract | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CompressionContract;
  } catch {
    return null;
  }
}

/**
 * Expand every folded line (`line  [×N]`) back to N copies and compare with
 * the decoded source. Returns null when counts match exactly.
 */
function verifyFoldedRuns(decodedOriginal: string, view: string): string | null {
  const expanded: string[] = [];
  for (const line of view.split("\n")) {
    const m = line.match(/^(.*) {2}\[×(\d+)\]$/);
    if (m) {
      const n = Number(m[2]);
      if (!Number.isInteger(n) || n < 3) return COUNT_MISMATCH;
      for (let i = 0; i < n; i++) expanded.push(m[1]!);
    } else {
      expanded.push(line);
    }
  }
  return expanded.join("\n") === decodedOriginal ? null : COUNT_MISMATCH;
}

function fail(handle: string, level: number, reason: string): CompressionAuditItem {
  return { handle, level, verdict: "FAIL", reason };
}

/** Verify one stored row. Exported for direct unit testing. */
export function verifyStoredOriginal(row: OriginalRow, text: string): CompressionAuditItem {
  const handle = row.handle;
  const level = Number(row.contract_level) || 1;
  const contract = parseContract(row.contract);
  const view = row.shown;
  const note = row.note ?? "";

  if (level === 3) {
    const parsed = parseContractNote(note);
    if (!parsed || parsed.level !== 3) return fail(handle, level, BAD_RECOVERY);
    if (parsed.noCopy) return fail(handle, level, BAD_RECOVERY);
    if (parsed.handle !== handle) return fail(handle, level, BAD_RECOVERY);
    if (!contract?.recovery || contract.recovery.handle !== handle) {
      return fail(handle, level, BAD_RECOVERY);
    }
    return { handle, level, verdict: "PASS" };
  }

  if (level !== 1 && level !== 2) {
    return fail(handle, level, `unsupported contract level ${level}`);
  }
  if (typeof view !== "string") return fail(handle, level, NO_VIEW);

  const pipeline = pipelineFor(contract);
  if (!pipeline) return fail(handle, level, UNSUPPORTED);

  if (level === 1) {
    const decoded = pipeline.apply(text);
    if (decoded !== view) return fail(handle, level, DECODE_MISMATCH);
    return { handle, level, verdict: "PASS" };
  }

  // Level 2: every folded run must expand back to exact source lines and counts.
  const light = applyLightFormatting(text);
  const folded = verifyFoldedRuns(light, view);
  if (folded !== null) return fail(handle, level, folded);
  // And the view must still equal the declared pipeline output (no stray edits).
  const decoded = pipeline.apply(text);
  if (decoded !== view) return fail(handle, level, DECODE_MISMATCH);
  return { handle, level, verdict: "PASS" };
}

export function auditCompressionContracts(
  store: Store,
  options: { project?: string } = {},
): CompressionAuditReport {
  const items: CompressionAuditItem[] = [];
  for (const row of listOriginals(store)) {
    // Project-scoped health checks see only that project's originals.
    if (options.project && row.project !== options.project) continue;
    // Expired rows are absent for every other reader; skip them here too.
    if (Date.parse(row.expires_at) <= Date.now()) continue;
    const text = readOriginalText(store, row.handle);
    if (text === null) {
      items.push(fail(row.handle, Number(row.contract_level) || 1, "original bytes are missing"));
      continue;
    }
    items.push(verifyStoredOriginal(row, text));
  }
  const pass = items.filter((i) => i.verdict === "PASS").length;
  return { items, pass, fail: items.length - pass };
}

/** Stable one-line-per-item rendering for `memory audit --compression`. */
export function formatCompressionAuditReport(report: CompressionAuditReport): string {
  const lines = report.items.map((i) =>
    i.verdict === "PASS"
      ? `${i.handle}  level ${i.level}  PASS`
      : `${i.handle}  level ${i.level}  FAIL  ${i.reason}`,
  );
  lines.push(`summary: ${report.pass} pass, ${report.fail} fail, 0 unverifiable`);
  return lines.join("\n");
}

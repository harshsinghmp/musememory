/**
 * T-609: append-only context savings meter.
 *
 * Tracks token savings per shortened output without storing any prompt or
 * tool-result text:
 *   { t, source, tool, tokens_in, tokens_out, method, handle, recovered }
 *
 * A recovery (`memory_more` / `memory_query`) appends a lightweight recovery
 * event keyed by `handle`; `summarizeContextMeter` recomputes all totals from
 * the log and counts each handle's recovery exactly once.
 *
 * The log is bounded (`MAX_METER_BYTES`, keeping the newest records on trim)
 * and shared by both `memory gain` and Studio `GET /api/context-savings`.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store.ts";
import { withStoreLock } from "../lock.ts";
import { listOriginals } from "./originals.ts";

export const DEFAULT_REFERENCE_PRICE_PER_MILLION = 3.0;
export const MAX_METER_BYTES = 1024 * 1024; // 1 MiB cap

export interface ContextMeterRecord {
  t: string;
  source: string;
  tool: string;
  tokens_in: number;
  tokens_out: number;
  method: string;
  handle: string;
  recovered: boolean;
}

interface RecoveryEventRecord {
  t: string;
  event: "recovered";
  handle: string;
}

type MeterLine = ContextMeterRecord | RecoveryEventRecord;

export interface PeriodSavings {
  tokensIn: number;
  tokensOut: number;
  tokensSaved: number;
  shortened: number;
  recovered: number;
  estimatedUsd: number;
}

export interface ContextSavingsSummary {
  referencePricePerMillion: number;
  today: PeriodSavings;
  thisWeek: PeriodSavings;
  allTime: PeriodSavings;
  bySource: Record<string, { tokensIn: number; tokensOut: number; tokensSaved: number; shortened: number; recovered: number }>;
  recent: Array<ContextMeterRecord & { shownPreview?: string }>;
}

export function meterFilePath(memoryDir: string): string {
  return join(memoryDir, "context-meter.jsonl");
}

function memoryDirOf(store: Store): string {
  return store.memoryDir ?? store.dir;
}

function isRecoveryEvent(line: MeterLine): line is RecoveryEventRecord {
  return "event" in line && line.event === "recovered";
}

function readRawLines(memoryDir: string): MeterLine[] {
  const path = meterFilePath(memoryDir);
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8");
  const out: MeterLine[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as MeterLine);
    } catch {}
  }
  return out;
}

function trimIfNeeded(memoryDir: string, maxBytes: number): void {
  const path = meterFilePath(memoryDir);
  if (!existsSync(path)) return;
  if (statSync(path).size <= maxBytes) return;
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim().length > 0);
  const kept: string[] = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    const b = Buffer.byteLength(l, "utf8") + 1;
    if (bytes + b > maxBytes && kept.length > 0) break;
    kept.unshift(l);
    bytes += b;
  }
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, kept.join("\n") + "\n", { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, path);
}

/**
 * Append one savings record for a shortened output. Deliberately contains no
 * prompt or tool-result content.
 */
export function recordContextSaving(
  store: Store,
  input: {
    source: string;
    tool: string;
    tokens_in: number;
    tokens_out: number;
    method: string;
    handle: string;
    now?: Date;
  },
  maxBytes: number = MAX_METER_BYTES,
): ContextMeterRecord {
  const memoryDir = memoryDirOf(store);
  if (!existsSync(memoryDir)) mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
  const record: ContextMeterRecord = {
    t: (input.now ?? new Date()).toISOString(),
    source: String(input.source || "unknown"),
    tool: String(input.tool || "unknown"),
    tokens_in: Math.max(0, Math.round(input.tokens_in)),
    tokens_out: Math.max(0, Math.round(input.tokens_out)),
    method: String(input.method || "unknown"),
    handle: String(input.handle || ""),
    recovered: false,
  };
  withStoreLock(memoryDir, () => {
    appendFileSync(meterFilePath(memoryDir), JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
    trimIfNeeded(memoryDir, maxBytes);
  });
  return record;
}

/**
 * Mark a handle as recovered in the append-only log. Writes at most one
 * recovery event per handle so repeated reads never inflate recovery counts.
 */
export function markHandleRecovered(store: Store, handle: string, now: Date = new Date()): boolean {
  if (!/^[0-9a-f]{16}$/.test(handle)) return false;
  const memoryDir = memoryDirOf(store);
  if (!existsSync(meterFilePath(memoryDir))) return false;
  return withStoreLock(memoryDir, () => {
    const lines = readRawLines(memoryDir);
    const hasEntry = lines.some((l) => !isRecoveryEvent(l) && l.handle === handle);
    if (!hasEntry) return false;
    const alreadyRecovered = lines.some((l) => isRecoveryEvent(l) && l.handle === handle);
    if (alreadyRecovered) return false;
    const evt: RecoveryEventRecord = { t: now.toISOString(), event: "recovered", handle };
    appendFileSync(meterFilePath(memoryDir), JSON.stringify(evt) + "\n", { encoding: "utf8", mode: 0o600 });
    return true;
  });
}

function emptyPeriod(): PeriodSavings {
  return { tokensIn: 0, tokensOut: 0, tokensSaved: 0, shortened: 0, recovered: 0, estimatedUsd: 0 };
}

function addToPeriod(period: PeriodSavings, rec: ContextMeterRecord, pricePerMillion: number): void {
  const saved = Math.max(0, rec.tokens_in - rec.tokens_out);
  period.tokensIn += rec.tokens_in;
  period.tokensOut += rec.tokens_out;
  period.tokensSaved += saved;
  period.shortened += 1;
  if (rec.recovered) period.recovered += 1;
  period.estimatedUsd = Number(((period.tokensSaved / 1_000_000) * pricePerMillion).toFixed(4));
}

function startOfUtcDayMs(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function startOfUtcWeekMs(now: Date): number {
  const dayStart = startOfUtcDayMs(now);
  const dow = now.getUTCDay(); // 0=Sun..6=Sat
  const daysSinceMon = (dow + 6) % 7;
  return dayStart - daysSinceMon * 86_400_000;
}

/**
 * Recompute all period/source totals directly from the append-only meter log.
 */
export function summarizeContextMeter(
  store: Store,
  options: { now?: Date; referencePricePerMillion?: number; recentLimit?: number } = {},
): ContextSavingsSummary {
  const memoryDir = memoryDirOf(store);
  const now = options.now ?? new Date();
  const price = options.referencePricePerMillion ?? DEFAULT_REFERENCE_PRICE_PER_MILLION;
  const recentLimit = options.recentLimit ?? 20;

  const lines = readRawLines(memoryDir);
  const recoveredHandles = new Set<string>();
  const records: ContextMeterRecord[] = [];
  for (const line of lines) {
    if (isRecoveryEvent(line)) {
      recoveredHandles.add(line.handle);
    } else {
      records.push({ ...line, recovered: false });
    }
  }

  // Flip recovered exactly once per handle (first matching record).
  const markedOnce = new Set<string>();
  for (const rec of records) {
    if (rec.handle && recoveredHandles.has(rec.handle) && !markedOnce.has(rec.handle)) {
      rec.recovered = true;
      markedOnce.add(rec.handle);
    }
  }

  const todayMs = startOfUtcDayMs(now);
  const weekMs = startOfUtcWeekMs(now);
  const today = emptyPeriod();
  const thisWeek = emptyPeriod();
  const allTime = emptyPeriod();
  const bySource: ContextSavingsSummary["bySource"] = {};

  for (const rec of records) {
    const ts = Date.parse(rec.t);
    addToPeriod(allTime, rec, price);
    if (!Number.isNaN(ts) && ts >= weekMs) addToPeriod(thisWeek, rec, price);
    if (!Number.isNaN(ts) && ts >= todayMs) addToPeriod(today, rec, price);
    const bucket = (bySource[rec.source] ??= {
      tokensIn: 0,
      tokensOut: 0,
      tokensSaved: 0,
      shortened: 0,
      recovered: 0,
    });
    bucket.tokensIn += rec.tokens_in;
    bucket.tokensOut += rec.tokens_out;
    bucket.tokensSaved += Math.max(0, rec.tokens_in - rec.tokens_out);
    bucket.shortened += 1;
    if (rec.recovered) bucket.recovered += 1;
  }

  const shownByHandle = new Map<string, string>();
  for (const orig of listOriginals(store)) {
    if (orig.shown) shownByHandle.set(orig.handle, orig.shown.slice(0, 240));
  }
  const recent = records
    .slice(-recentLimit)
    .reverse()
    .map((rec) => ({
      ...rec,
      ...(rec.handle && shownByHandle.has(rec.handle)
        ? { shownPreview: shownByHandle.get(rec.handle) }
        : {}),
    }));

  return {
    referencePricePerMillion: price,
    today,
    thisWeek,
    allTime,
    bySource,
    recent,
  };
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function formatContextGain(summary: ContextSavingsSummary): string {
  const row = (label: string, p: PeriodSavings) =>
    `${label.padEnd(10)} ${fmtTokens(p.tokensSaved)} tokens saved (${p.shortened} shortened, ${p.recovered} recovered, ~$${p.estimatedUsd.toFixed(2)})`;
  return [
    `memory gain (UTC, ref $${summary.referencePricePerMillion.toFixed(2)}/1M tokens)`,
    row("today", summary.today),
    row("this week", summary.thisWeek),
    row("all time", summary.allTime),
  ].join("\n");
}

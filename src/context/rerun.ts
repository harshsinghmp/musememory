/**
 * T-614: identical-rerun pointer.
 *
 * Within one session, if the same normalized command/query produces
 * byte-identical output inside a bounded window (default 2 h), no compaction
 * happened since, and the stored original still exists, returns a single
 * pointer line referencing the earlier run and its `memory_more` handle
 * instead of re-sending the full payload.
 *
 * Anything unsure returns the original output unchanged. Outputs that look
 * like secrets are never recorded (T-607).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store.ts";
import { withStoreLock } from "../lock.ts";
import { hasSecret } from "../secrets.ts";
import { estimateTokens } from "../compress.ts";
import { getOriginal, handleFor, putOriginal } from "./originals.ts";

export const DEFAULT_RERUN_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 h

interface RerunRecord {
  handle: string;
  timestamp: string;
  lines: number;
  tokens: number;
}

interface RerunIndex {
  runs: Record<string, Record<string, RerunRecord>>;
  compactedAt: Record<string, string>;
}

export function rerunIndexPath(memoryDir: string): string {
  return join(memoryDir, "rerun-index.json");
}

function normalizeKey(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

function loadIndex(memoryDir: string): RerunIndex {
  const path = rerunIndexPath(memoryDir);
  if (!existsSync(path)) return { runs: {}, compactedAt: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<RerunIndex>;
    return {
      runs: parsed && typeof parsed.runs === "object" && parsed.runs ? parsed.runs : {},
      compactedAt:
        parsed && typeof parsed.compactedAt === "object" && parsed.compactedAt ? parsed.compactedAt : {},
    };
  } catch {
    return { runs: {}, compactedAt: {} };
  }
}

function saveIndex(memoryDir: string, index: RerunIndex): void {
  if (!existsSync(memoryDir)) mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
  const path = rerunIndexPath(memoryDir);
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(index, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, path);
}

/**
 * Mark that a compaction happened for `session`, invalidating every earlier
 * rerun pointer in that session (earlier outputs may no longer be in context).
 */
export function recordRerunCompaction(
  store: Store,
  session: string,
  now: Date = new Date(),
): void {
  const sessionKey = session.trim();
  if (!sessionKey) return;
  const memoryDir = store.memoryDir ?? store.dir;
  withStoreLock(memoryDir, () => {
    const index = loadIndex(memoryDir);
    index.compactedAt[sessionKey] = now.toISOString();
    delete index.runs[sessionKey];
    saveIndex(memoryDir, index);
  });
}

function formatUtcHm(iso: string): string {
  const d = new Date(iso);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm} UTC`;
}

export interface RerunCheckInput {
  session: string;
  command: string;
  output: string;
  source?: string;
  windowMs?: number;
  now?: Date;
}

export interface RerunCheckResult {
  reused: boolean;
  text: string;
  handle: string | null;
  previousAt?: string;
}

/**
 * Return a one-line pointer when this `(session, normalized command)` already
 * produced byte-identical output within `windowMs`, with no compaction since,
 * and the stored original still exists. Otherwise store the original (unless
 * secret-bearing) and return `output` unchanged.
 */
export function checkOrRecordRerun(store: Store, input: RerunCheckInput): RerunCheckResult {
  const sessionKey = (input.session ?? "").trim();
  const cmdKey = normalizeKey(input.command ?? "");
  const output = typeof input.output === "string" ? input.output : "";
  if (!sessionKey || !cmdKey || !output) {
    return { reused: false, text: output, handle: null };
  }

  // T-607: never record secret-bearing outputs in the rerun index or originals.
  if (hasSecret(output)) {
    return { reused: false, text: output, handle: null };
  }

  const memoryDir = store.memoryDir ?? store.dir;
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const windowMs = input.windowMs ?? DEFAULT_RERUN_WINDOW_MS;
  const handle = handleFor(output);
  const lines = output.split("\n").length;
  const tokens = estimateTokens(output);

  return withStoreLock(memoryDir, () => {
    const index = loadIndex(memoryDir);
    const sessionRuns = index.runs[sessionKey] ?? {};
    const prev = sessionRuns[cmdKey];
    const compactedIso = index.compactedAt[sessionKey];
    const compactedMs = compactedIso ? Date.parse(compactedIso) : NaN;

    if (prev && prev.handle === handle) {
      const prevMs = Date.parse(prev.timestamp);
      const withinWindow = !Number.isNaN(prevMs) && nowMs >= prevMs && nowMs - prevMs <= windowMs;
      const compactedSince = !Number.isNaN(compactedMs) && !Number.isNaN(prevMs) && compactedMs >= prevMs;
      const stillStored = getOriginal(store, prev.handle, { renew: false, now }) !== null;

      if (withinWindow && !compactedSince && stillStored) {
        const line =
          `[muse: the same output as this command's run at ${formatUtcHm(prev.timestamp)}, byte for byte ` +
          `(${prev.lines} lines, ${prev.tokens.toLocaleString("en-US")} tokens): that output is in your context from that run; ` +
          `full text: memory_more(handle='${prev.handle}')]`;
        return { reused: true, text: line, handle: prev.handle, previousAt: prev.timestamp };
      }
    }

    const put = putOriginal(store, {
      text: output,
      source: input.source ?? "rerun",
      now,
    });
    if (!put.stored || !put.handle) {
      return { reused: false, text: output, handle: null };
    }

    sessionRuns[cmdKey] = {
      handle: put.handle,
      timestamp: now.toISOString(),
      lines,
      tokens,
    };
    index.runs[sessionKey] = sessionRuns;
    saveIndex(memoryDir, index);
    return { reused: false, text: output, handle: put.handle };
  });
}

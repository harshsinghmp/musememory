/**
 * T-620: evidence compaction with strict protections.
 *
 * Shrinks bulky session transcripts and successful command outputs without
 * deleting any row or losing identity, timestamps, status, links, provenance,
 * or original byte counts.
 *
 * Always protected (never compacted):
 *   - failures and error-fingerprinted runs
 *   - pinned / bookmarked memories
 *   - lessons (`type: "negative"` or `"lesson"` / `"negative-pattern"` tag)
 *   - entries referenced by a confirmed memory or an open case
 *   - session transcripts whose referenced backing file is missing
 *   - the content-addressed originals buffer (`context_originals`)
 *
 * Dry run is the default; mutations require explicit `apply: true`.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Store } from "../store.ts";
import { list, save } from "../store.ts";
import { recordAuditEvent } from "../audit.ts";
import { listObservations, observationsFilePath } from "../learning/observation.ts";
import { withStoreLock } from "../lock.ts";
import type { MemoryEntry, ObservationEntry } from "../types.ts";

export const DEFAULT_SESSION_TRANSCRIPT_MIN_BYTES = 256 * 1024;
export const DEFAULT_SESSION_TRANSCRIPT_MIN_DAYS = 180;
export const DEFAULT_LESSON_SESSION_MIN_DAYS = 45;
export const DEFAULT_COMMAND_OUTPUT_MIN_BYTES = 64 * 1024;
const HEAD_BYTES = 1024;
const TAIL_BYTES = 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface EvidenceCompactionOptions {
  apply?: boolean;
  now?: Date;
  sessionTranscriptMinBytes?: number;
  sessionTranscriptMinDays?: number;
  lessonSessionMinDays?: number;
  commandOutputMinBytes?: number;
}

export interface CompactItemSummary {
  kind: "session" | "command_output" | "memory";
  id: string;
  action: "compact" | "skip";
  reason: string;
  originalBytes: number;
  compactedBytes: number;
  omittedBytes: number;
  backingFile?: string;
}

export interface EvidenceCompactionReport {
  dryRun: boolean;
  wouldCompact: number;
  compacted: number;
  skipped: number;
  originalBytesTotal: number;
  compactedBytesTotal: number;
  omittedBytesTotal: number;
  retainedBytesTotal: number;
  items: CompactItemSummary[];
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function sliceHeadBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) end--;
  return buf.subarray(0, end).toString("utf8");
}

function sliceTailBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start]! & 0b1100_0000) === 0b1000_0000) start++;
  return buf.subarray(start).toString("utf8");
}

function formatCompactMarker(omittedBytes: number, note?: string): string {
  const kib = (omittedBytes / 1024).toFixed(omittedBytes >= 1024 ? 1 : 0);
  const label = omittedBytes >= 1024 ? `${omittedBytes} bytes (${kib} KiB)` : `${omittedBytes} bytes`;
  return note ? `[COMPACTED: ${label} omitted; ${note}]` : `[COMPACTED: ${label} omitted]`;
}

function isLessonEntry(entry: MemoryEntry): boolean {
  const tags = entry.tags ?? [];
  return entry.type === "negative" || tags.includes("lesson") || tags.includes("negative-pattern");
}

function isPinnedEntry(entry: MemoryEntry): boolean {
  const tags = entry.tags ?? [];
  return entry.pinned === true || tags.includes("pinned") || tags.includes("bookmarked");
}

function isFailureMemory(entry: MemoryEntry): boolean {
  const tags = entry.tags ?? [];
  return entry.type === "failure" || tags.includes("failure") || tags.includes("error-fingerprint");
}

function isOpenCaseMemory(entry: MemoryEntry): boolean {
  const tags = entry.tags ?? [];
  return tags.includes("open-case") || tags.includes("case:open");
}

function isFailureObservation(obs: ObservationEntry): boolean {
  const meta = obs.metadata ?? {};
  if (meta.error_fingerprint) return true;
  if (meta.failed === true || meta.status === "failed" || meta.status === "error") return true;
  if (meta.exit_code !== undefined && Number(meta.exit_code) !== 0) return true;
  return false;
}

function isOpenCaseObservation(obs: ObservationEntry, openCaseRefs: Set<string>): boolean {
  const meta = obs.metadata ?? {};
  if (meta.case_status === "open") return true;
  if (Array.isArray(meta.tags) && (meta.tags.includes("open-case") || meta.tags.includes("case:open"))) {
    return true;
  }
  return openCaseRefs.has(obs.id);
}

function collectOpenCaseRefs(store: Store, entries: MemoryEntry[]): Set<string> {
  const refs = new Set<string>();
  for (const entry of entries) {
    if (!isOpenCaseMemory(entry)) continue;
    refs.add(entry.id);
    for (const id of entry.related_memory_ids ?? []) refs.add(id);
    for (const id of entry.linked_memory_ids ?? []) refs.add(id);
    for (const id of entry.source_ids ?? []) refs.add(id);
    for (const ev of entry.evidence ?? []) {
      if (ev.source) refs.add(ev.source);
    }
  }
  if (store.db) {
    try {
      const tableExists = store.db
        .query<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cases'`)
        .get();
      if (tableExists) {
        const rows = store.db
          .query<{ memory_ids?: string }>(`SELECT memory_ids FROM cases WHERE status = 'open'`)
          .all();
        for (const r of rows) {
          if (!r.memory_ids) continue;
          try {
            const ids = JSON.parse(r.memory_ids);
            if (Array.isArray(ids)) {
              for (const id of ids) if (typeof id === "string") refs.add(id);
            }
          } catch {}
        }
      }
    } catch {}
  }
  return refs;
}

function collectReferences(entries: MemoryEntry[]): {
  confirmedNonLessonRefs: Set<string>;
  confirmedLessonRefs: Set<string>;
  confirmedIds: Set<string>;
} {
  const confirmedNonLessonRefs = new Set<string>();
  const confirmedLessonRefs = new Set<string>();
  const confirmedIds = new Set<string>();
  for (const entry of entries) {
    if (entry.status !== "confirmed") continue;
    confirmedIds.add(entry.id);
    const target = isLessonEntry(entry) ? confirmedLessonRefs : confirmedNonLessonRefs;
    for (const id of entry.related_memory_ids ?? []) target.add(id);
    for (const id of entry.linked_memory_ids ?? []) target.add(id);
    for (const id of entry.source_ids ?? []) target.add(id);
    if (entry.session_id) target.add(entry.session_id);
    if (entry.source) target.add(entry.source);
    for (const ev of entry.evidence ?? []) {
      if (ev.source) target.add(ev.source);
    }
  }
  return { confirmedNonLessonRefs, confirmedLessonRefs, confirmedIds };
}

function ageDays(iso: string | undefined, nowMs: number): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return 0;
  return Math.max(0, (nowMs - parsed) / DAY_MS);
}

function buildHeadTail(text: string): { text: string; omittedBytes: number } {
  const origBytes = byteLength(text);
  const head = sliceHeadBytes(text, HEAD_BYTES);
  const tail = sliceTailBytes(text, TAIL_BYTES);
  const keptBytes = byteLength(head) + byteLength(tail);
  const omittedBytes = Math.max(0, origBytes - keptBytes);
  const marker = formatCompactMarker(omittedBytes);
  return { text: `${head}\n${marker}\n${tail}`, omittedBytes };
}

function atomicWrite(path: string, content: string): void {
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, path);
}

/**
 * Total retained evidence bytes across memories and observations, counting
 * `original_bytes` for compacted rows so audit/list never underreport.
 */
export function getRetainedEvidenceBytes(store: Store): {
  memoriesBytes: number;
  observationsBytes: number;
  totalBytes: number;
  compactedCount: number;
} {
  const entries = list(store);
  const observations = listObservations(store);
  let memoriesBytes = 0;
  let compactedCount = 0;
  for (const e of entries) {
    if (e.original_bytes !== undefined) {
      memoriesBytes += e.original_bytes;
      compactedCount++;
    } else {
      memoriesBytes += byteLength(e.content);
    }
  }
  let observationsBytes = 0;
  for (const o of observations) {
    const orig = o.metadata?.original_bytes;
    if (typeof orig === "number" && Number.isFinite(orig)) {
      observationsBytes += orig;
      compactedCount++;
    } else {
      observationsBytes += byteLength(o.raw);
    }
  }
  return {
    memoriesBytes,
    observationsBytes,
    totalBytes: memoriesBytes + observationsBytes,
    compactedCount,
  };
}

/**
 * Preview or apply evidence compaction across session memories and observation
 * logs. Dry run by default; never touches `context_originals` or raw files.
 */
export function compactEvidence(
  store: Store,
  options: EvidenceCompactionOptions = {},
): EvidenceCompactionReport {
  const apply = options.apply === true;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const sessionMinBytes = options.sessionTranscriptMinBytes ?? DEFAULT_SESSION_TRANSCRIPT_MIN_BYTES;
  const sessionMinDays = options.sessionTranscriptMinDays ?? DEFAULT_SESSION_TRANSCRIPT_MIN_DAYS;
  const lessonSessionMinDays = options.lessonSessionMinDays ?? DEFAULT_LESSON_SESSION_MIN_DAYS;
  const cmdMinBytes = options.commandOutputMinBytes ?? DEFAULT_COMMAND_OUTPUT_MIN_BYTES;

  const entries = list(store);
  const observations = listObservations(store);
  const openCaseRefs = collectOpenCaseRefs(store, entries);
  const { confirmedNonLessonRefs, confirmedLessonRefs, confirmedIds } = collectReferences(entries);

  const items: CompactItemSummary[] = [];
  const memoryUpdates: Array<{ entry: MemoryEntry; content: string; originalBytes: number }> = [];
  const obsUpdates = new Map<string, { raw: string; originalBytes: number; backingFile?: string }>();

  // 1. Memories (sessions + non-protected bulky command-output memories).
  for (const entry of entries) {
    const origBytes = entry.original_bytes ?? byteLength(entry.content);
    if (entry.compacted_at || entry.original_bytes !== undefined) {
      items.push({
        kind: entry.type === "session" ? "session" : "memory",
        id: entry.id,
        action: "skip",
        reason: "already compacted",
        originalBytes: origBytes,
        compactedBytes: byteLength(entry.content),
        omittedBytes: 0,
      });
      continue;
    }
    if (isLessonEntry(entry)) {
      if (origBytes >= cmdMinBytes) {
        items.push({
          kind: "memory",
          id: entry.id,
          action: "skip",
          reason: "protected: lesson",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
      }
      continue;
    }
    if (isFailureMemory(entry)) {
      if (origBytes >= cmdMinBytes) {
        items.push({
          kind: "memory",
          id: entry.id,
          action: "skip",
          reason: "protected: failure",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
      }
      continue;
    }
    if (isPinnedEntry(entry)) {
      if (origBytes >= cmdMinBytes) {
        items.push({
          kind: "memory",
          id: entry.id,
          action: "skip",
          reason: "protected: pinned/bookmarked",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
      }
      continue;
    }
    if (openCaseRefs.has(entry.id)) {
      if (origBytes >= cmdMinBytes) {
        items.push({
          kind: "memory",
          id: entry.id,
          action: "skip",
          reason: "protected: open case reference",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
      }
      continue;
    }
    if (confirmedNonLessonRefs.has(entry.id)) {
      if (origBytes >= cmdMinBytes) {
        items.push({
          kind: "memory",
          id: entry.id,
          action: "skip",
          reason: "protected: referenced by confirmed memory",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
      }
      continue;
    }

    if (entry.type === "session") {
      if (origBytes < sessionMinBytes) continue;
      const backing = entry.source && entry.source.includes("/") ? entry.source : undefined;
      if (backing && !existsSync(backing)) {
        items.push({
          kind: "session",
          id: entry.id,
          action: "skip",
          reason: "missing backing file",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
          backingFile: backing,
        });
        continue;
      }
      const lessonReferenced =
        confirmedLessonRefs.has(entry.id) ||
        (entry.session_id ? confirmedLessonRefs.has(entry.session_id) : false) ||
        (backing ? confirmedLessonRefs.has(backing) : false);
      const minDays = lessonReferenced ? lessonSessionMinDays : sessionMinDays;
      const days = ageDays(entry.created_at, nowMs);
      if (days < minDays) {
        items.push({
          kind: "session",
          id: entry.id,
          action: "skip",
          reason: `below age threshold (${Math.floor(days)}d < ${minDays}d)`,
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
          backingFile: backing,
        });
        continue;
      }
      const note = backing
        ? `raw transcript kept at ${backing}`
        : `session transcript archived marker (${Math.floor(days)}d)`;
      const nextContent = formatCompactMarker(origBytes, note);
      const nextBytes = byteLength(nextContent);
      memoryUpdates.push({ entry, content: nextContent, originalBytes: origBytes });
      items.push({
        kind: "session",
        id: entry.id,
        action: "compact",
        reason: lessonReferenced
          ? `session transcript >= ${minDays}d (lesson-referenced)`
          : `session transcript >= ${minDays}d`,
        originalBytes: origBytes,
        compactedBytes: nextBytes,
        omittedBytes: Math.max(0, origBytes - nextBytes),
        backingFile: backing,
      });
    }
  }

  // 2. Observations (transcripts + successful command outputs).
  for (const obs of observations) {
    const meta = obs.metadata ?? {};
    const origBytes = typeof meta.original_bytes === "number" ? meta.original_bytes : byteLength(obs.raw);
    if (meta.compacted === true || meta.compacted_at) {
      items.push({
        kind: obs.source === "transcript" ? "session" : "command_output",
        id: obs.id,
        action: "skip",
        reason: "already compacted",
        originalBytes: origBytes,
        compactedBytes: byteLength(obs.raw),
        omittedBytes: 0,
      });
      continue;
    }

    if (obs.source === "transcript") {
      if (origBytes < sessionMinBytes) continue;
      if (isOpenCaseObservation(obs, openCaseRefs)) {
        items.push({
          kind: "session",
          id: obs.id,
          action: "skip",
          reason: "protected: open case reference",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
        continue;
      }
      const backing = typeof meta.transcript_path === "string" ? meta.transcript_path : undefined;
      if (!backing || !existsSync(backing)) {
        items.push({
          kind: "session",
          id: obs.id,
          action: "skip",
          reason: "missing backing file",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
          backingFile: backing,
        });
        continue;
      }
      const lessonReferenced =
        confirmedLessonRefs.has(obs.id) ||
        confirmedLessonRefs.has(backing) ||
        (typeof meta.session_id === "string" && confirmedLessonRefs.has(meta.session_id));
      const nonLessonReferenced =
        confirmedNonLessonRefs.has(obs.id) ||
        (obs.extracted_candidate_id ? confirmedIds.has(obs.extracted_candidate_id) && !lessonReferenced : false);
      if (nonLessonReferenced) {
        items.push({
          kind: "session",
          id: obs.id,
          action: "skip",
          reason: "protected: referenced by confirmed memory",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
          backingFile: backing,
        });
        continue;
      }
      const minDays = lessonReferenced ? lessonSessionMinDays : sessionMinDays;
      const days = ageDays(obs.timestamp, nowMs);
      if (days < minDays) {
        items.push({
          kind: "session",
          id: obs.id,
          action: "skip",
          reason: `below age threshold (${Math.floor(days)}d < ${minDays}d)`,
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
          backingFile: backing,
        });
        continue;
      }
      const marker = formatCompactMarker(origBytes, `raw transcript kept at ${backing}`);
      const nextBytes = byteLength(marker);
      obsUpdates.set(obs.id, { raw: marker, originalBytes: origBytes, backingFile: backing });
      items.push({
        kind: "session",
        id: obs.id,
        action: "compact",
        reason: lessonReferenced
          ? `session transcript >= ${minDays}d (lesson-referenced)`
          : `session transcript >= ${minDays}d`,
        originalBytes: origBytes,
        compactedBytes: nextBytes,
        omittedBytes: Math.max(0, origBytes - nextBytes),
        backingFile: backing,
      });
      continue;
    }

    if (obs.source === "tool" || obs.source === "build" || obs.source === "test") {
      if (origBytes <= cmdMinBytes) continue;
      if (isFailureObservation(obs)) {
        items.push({
          kind: "command_output",
          id: obs.id,
          action: "skip",
          reason: "protected: failure fingerprint",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
        continue;
      }
      if (isOpenCaseObservation(obs, openCaseRefs)) {
        items.push({
          kind: "command_output",
          id: obs.id,
          action: "skip",
          reason: "protected: open case reference",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
        continue;
      }
      if (
        confirmedNonLessonRefs.has(obs.id) ||
        (obs.extracted_candidate_id ? confirmedIds.has(obs.extracted_candidate_id) : false)
      ) {
        items.push({
          kind: "command_output",
          id: obs.id,
          action: "skip",
          reason: "protected: referenced by confirmed memory",
          originalBytes: origBytes,
          compactedBytes: origBytes,
          omittedBytes: 0,
        });
        continue;
      }
      const ht = buildHeadTail(obs.raw);
      const nextBytes = byteLength(ht.text);
      if (nextBytes >= origBytes) continue;
      obsUpdates.set(obs.id, { raw: ht.text, originalBytes: origBytes });
      items.push({
        kind: "command_output",
        id: obs.id,
        action: "compact",
        reason: `successful command output > ${cmdMinBytes} bytes`,
        originalBytes: origBytes,
        compactedBytes: nextBytes,
        omittedBytes: ht.omittedBytes,
      });
    }
  }

  let compacted = 0;
  if (apply) {
    for (const upd of memoryUpdates) {
      save(store, {
        ...upd.entry,
        content: upd.content,
        original_bytes: upd.originalBytes,
        compacted_at: nowIso,
      });
      compacted++;
      if (store.memoryDir) {
        recordAuditEvent(store.memoryDir, {
          operation: "evidence_compact",
          entry_id: upd.entry.id,
          project: upd.entry.project,
          actor: "compact",
          details: {
            kind: "session",
            original_bytes: upd.originalBytes,
            compacted_bytes: byteLength(upd.content),
          },
        });
      }
    }

    if (obsUpdates.size > 0) {
      const memoryDir = store.memoryDir ?? store.dir;
      const filePath = observationsFilePath(memoryDir);
      if (existsSync(filePath)) {
        withStoreLock(memoryDir, () => {
          const lines = readFileSync(filePath, "utf8").split("\n").filter((l) => l.trim().length > 0);
          const nextLines: string[] = [];
          for (const line of lines) {
            try {
              const parsed = JSON.parse(line) as ObservationEntry;
              const upd = obsUpdates.get(parsed.id);
              if (upd) {
                parsed.raw = upd.raw;
                parsed.metadata = {
                  ...(parsed.metadata ?? {}),
                  original_bytes: upd.originalBytes,
                  compacted: true,
                  compacted_at: nowIso,
                };
                compacted++;
                recordAuditEvent(memoryDir, {
                  operation: "evidence_compact",
                  entry_id: parsed.id,
                  project: parsed.project,
                  actor: "compact",
                  details: {
                    kind: parsed.source === "transcript" ? "session" : "command_output",
                    original_bytes: upd.originalBytes,
                    compacted_bytes: byteLength(upd.raw),
                    ...(upd.backingFile ? { backing_file: upd.backingFile } : {}),
                  },
                });
              }
              nextLines.push(JSON.stringify(parsed));
            } catch {
              nextLines.push(line);
            }
          }
          atomicWrite(filePath, `${nextLines.join("\n")}\n`);
        });
      }
    }
  }

  const compactItems = items.filter((i) => i.action === "compact");
  const originalBytesTotal = compactItems.reduce((s, i) => s + i.originalBytes, 0);
  const compactedBytesTotal = compactItems.reduce((s, i) => s + i.compactedBytes, 0);
  const omittedBytesTotal = compactItems.reduce((s, i) => s + i.omittedBytes, 0);
  const retained = getRetainedEvidenceBytes(store);

  return {
    dryRun: !apply,
    wouldCompact: compactItems.length,
    compacted,
    skipped: items.filter((i) => i.action === "skip").length,
    originalBytesTotal,
    compactedBytesTotal,
    omittedBytesTotal,
    retainedBytesTotal: retained.totalBytes,
    items,
  };
}

export function formatEvidenceCompactionReport(report: EvidenceCompactionReport): string {
  const lines: string[] = [];
  if (report.dryRun) {
    lines.push(`Would compact ${report.wouldCompact} item(s) (dry run):`);
  } else {
    lines.push(`Compacted ${report.compacted} item(s):`);
  }
  if (report.items.length === 0) {
    lines.push("  (no eligible or protected oversized evidence items found)");
  } else {
    for (const item of report.items) {
      if (item.action === "compact") {
        const origK = (item.originalBytes / 1024).toFixed(1);
        const omittedK = (item.omittedBytes / 1024).toFixed(1);
        lines.push(
          `  ${item.kind} ${item.id}  ${origK} KiB → ${item.compactedBytes} B (${omittedK} KiB omitted; ${item.reason})`,
        );
      } else {
        lines.push(`  ${item.kind} ${item.id}  skipped: ${item.reason}`);
      }
    }
  }
  lines.push(`Retained evidence bytes (original total): ${report.retainedBytesTotal}`);
  if (report.dryRun && report.wouldCompact > 0) {
    lines.push("Apply with: memory compact --apply");
  }
  return lines.join("\n");
}

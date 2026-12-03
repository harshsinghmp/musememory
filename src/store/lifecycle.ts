import { existsSync, unlinkSync } from "node:fs";
import type { MemoryEntry } from "../types.ts";
import type { Store } from "../store.ts";
import { recordAuditEvent, getAuditTrail } from "../audit.ts";
import { syncConstraints } from "../current.ts";
import { determineQuality } from "../quality/index.ts";
import { getMemoryById } from "../sqlite.ts";
import { storeKernel } from "./kernel.ts";
import { fileForId } from "./mirror.ts";

/**
 * #506: the entry lifecycle — reject, soft delete (T-030 tombstone), restore (T-031)
 * and audit replay (T-032). Moved verbatim out of `store.ts` behind the facade; the
 * only edit is the one `storeKernel()` line per function that pulls the read/write
 * primitives from the facade instead of importing them (which would be a cycle).
 * `fileForId` comes from the mirror module, one-way.
 */

/** Reject an entry. (T-082) */
export function reject(
  store: Store,
  id: string,
  options?: { valid_to_exact?: boolean; valid_to?: string }
): MemoryEntry | null {
  const { get, save, nowIso, closeOutValidity } = storeKernel();
  const entry = get(store, id);
  if (!entry) return null;
  entry.status = "rejected";
  entry.quality = determineQuality(entry);
  closeOutValidity(entry, options);
  entry.updated_at = nowIso();
  save(store, entry);
  if (entry.type === "constraint" && store.memoryDir) {
    try {
      syncConstraints(store.memoryDir, store);
    } catch {}
  }
  if (store.memoryDir) {
    recordAuditEvent(store.memoryDir, {
      operation: "reject",
      entry_id: entry.id,
      project: entry.project,
    });
  }
  return entry;
}

/**
 * T-030: soft delete. The row, its YAML mirror and its audit event all survive; only the
 * marker and the FTS text are removed, so no read path can surface it again.
 * `restoreEntry` reverses this. Without a SQLite primary there is nowhere to persist the
 * marker, so the degraded path still unlinks — shortcut: openStore always provides a db.
 */
export function deleteEntry(store: Store, id: string, reason?: string, actor?: string): boolean {
  const { get, save, nowIso, withTransaction, setTombstone } = storeKernel();
  const entry = get(store, id);
  if (!entry) return false;
  const who = actor ?? "agent";

  if (!store.db) {
    const file = fileForId(store, id);
    if (existsSync(file)) unlinkSync(file);
    if (store.cache) store.cache.deleteEntry(id);
    return true;
  }

  // T-025: row + marker + FTS eviction as one commit. save() first so a YAML-only entry
  // gets a row to tombstone; the marker must follow save() because INSERT OR REPLACE
  // rewrites the row and drops columns its writer does not know about.
  withTransaction(store.db, () => {
    save(store, entry);
    setTombstone(store, id, { at: nowIso(), by: who });
    store.db!.run(`DELETE FROM memories_fts WHERE id = ?`, [id]);
  });

  // 1. Evict from L0 Cache
  if (store.cache) {
    store.cache.deleteEntry(id);
  }

  // T-304 / Issue #497: drop the vector row on tombstone (vec0 or index.json).
  if (store.memoryDir) {
    try {
      const { removeIndexEntry } = require("../vector.ts");
      removeIndexEntry(id, store.memoryDir, store.db);
    } catch {}
  }

  if (store.memoryDir && entry) {
    recordAuditEvent(store.memoryDir, {
      operation: "delete",
      entry_id: id,
      project: entry.project,
      actor: who,
      reason,
      // T-032: snapshot of what was tombstoned, so replayFromAudit can rebuild the content
      // if the row and the YAML mirror are later lost. Reported as reconstruction gaps otherwise.
      details: {
        tombstone: true,
        title: entry.title,
        type: entry.type,
        status: entry.status,
        tags: entry.tags,
        content: entry.content,
      },
    });
    if (entry.type === "constraint") {
      try {
        syncConstraints(store.memoryDir, store, [entry.content]);
      } catch {}
    }
  }
  return true;
}

export type RestoreFailure = "not_found" | "not_deleted" | "no_store";
export type RestoreOutcome = { ok: true; entry: MemoryEntry } | { ok: false; reason: RestoreFailure };

/**
 * T-031: clear a tombstone so the entry returns to every read path. Fails cleanly on an
 * unknown id or an entry that was never deleted. The content is reused as-is; use
 * `replayFromAudit` when the stored copy is gone.
 */
export function restoreEntry(store: Store, id: string, actor = "agent"): RestoreOutcome {
  const { save, isTombstoned, withTransaction, setTombstone } = storeKernel();
  if (!store.db) return { ok: false, reason: "no_store" };
  // Read the row, not the YAML mirror: readEntry() re-syncs rows with INSERT OR REPLACE, which
  // drops the marker columns and would clear the tombstone we are about to test for.
  const entry = getMemoryById(store.db, id);
  if (!entry) return { ok: false, reason: "not_found" };
  if (!isTombstoned(store, id)) return { ok: false, reason: "not_deleted" };

  // #434: clear the marker FIRST, inside the same transaction. `save()` →
  // insertOrReplaceMemory returns early while the row is tombstoned (T-030 guard), so
  // clearing afterwards skipped both the INSERT and its FTS sync: the restore reported
  // success while the memory stayed absent from memories_fts forever. Clearing first lets
  // INSERT OR REPLACE recreate the row and re-index it; if save() throws, withTransaction
  // rolls the clear back with it.
  withTransaction(store.db, () => {
    setTombstone(store, id, null);
    save(store, entry);
  });
  if (store.cache) store.cache.deleteEntry(id);

  if (store.memoryDir) {
    recordAuditEvent(store.memoryDir, {
      operation: "restore",
      entry_id: id,
      project: entry.project,
      actor,
      details: { tombstone_restore: true, title: entry.title },
    });
    if (entry.type === "constraint") {
      try {
        syncConstraints(store.memoryDir, store);
      } catch {}
    }
  }
  return { ok: true, entry };
}

export interface ReplayReport {
  ok: boolean;
  entry: MemoryEntry | null;
  /** Fields rebuilt from the audit ledger. */
  reconstructed: string[];
  /** Fields the ledger does not carry, left at defaults rather than invented. */
  missing: string[];
  reason?: string;
}

/**
 * Fields the audit ledger never records, so a replay can always be expected to report them.
 * `rehydrate`/`delete`/`supersede` events carry identifiers and lifecycle state, not payloads.
 */
const REPLAY_UNRECONSTRUCTABLE = [
  "verification",
  "fingerprint",
  "quality",
  "utility",
  "evidence",
  "graph",
  "related_memory_ids",
  "supersedes",
] as const;

/**
 * T-032: best-effort rebuild of an entry from audit.jsonl. Needed when the tombstoned row and
 * its YAML mirror are gone (purged, or written by a build that hard-deleted). Dry run by
 * default: `apply: true` writes the rebuilt entry and clears the tombstone.
 */
export function replayFromAudit(store: Store, id: string, options: { apply?: boolean } = {}): ReplayReport {
  const { save, nowIso, withTransaction, setTombstone } = storeKernel();
  const fail = (reason: string): ReplayReport => ({ ok: false, entry: null, reconstructed: [], missing: [], reason });
  if (!store.memoryDir) return fail("store has no memory directory, so no audit ledger");

  const trail = getAuditTrail(store.memoryDir, { entryId: id });
  if (trail.length === 0) return fail(`no audit history for ${id}`);

  // getAuditTrail is newest-first: the most recent snapshot wins, older events only fill gaps.
  const snap = trail.find((e) => typeof e.details?.content === "string" && e.details.content)?.details;
  if (!snap?.content) return fail(`audit history for ${id} carries no content snapshot`);

  const oldest = trail[trail.length - 1];
  const entry: MemoryEntry = {
    id,
    title: String(snap.title ?? `Reconstructed ${id}`),
    content: String(snap.content),
    project: String(snap.project ?? oldest.project ?? "unknown"),
    status: (snap.status ?? "candidate") as MemoryEntry["status"],
    type: (snap.type ?? "discovery") as MemoryEntry["type"],
    created_at: oldest.timestamp,
    updated_at: nowIso(),
    source: "audit_replay",
    tags: Array.isArray(snap.tags) ? snap.tags.map(String) : [],
    verification: { level: "unverified", method: "audit_replay" },
  };

  const reconstructed = ["id", "content", "created_at", "updated_at", "status", "type", "source", "verification"];
  if (snap.title) reconstructed.push("title");
  if (snap.tags) reconstructed.push("tags");
  const missing: string[] = [...REPLAY_UNRECONSTRUCTABLE];
  if (!snap.title) missing.push("title");
  if (!snap.tags) missing.push("tags");

  if (options.apply) {
    withTransaction(store.db, () => {
      save(store, entry);
      setTombstone(store, id, null);
    });
    if (store.memoryDir) {
      recordAuditEvent(store.memoryDir, {
        operation: "restore",
        entry_id: id,
        project: entry.project,
        actor: "audit_replay",
        details: { replay_restore: true, missing },
      });
    }
  }
  return { ok: true, entry, reconstructed, missing };
}

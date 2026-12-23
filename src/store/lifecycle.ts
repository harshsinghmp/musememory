import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import * as yaml from "js-yaml";
import type { MemoryEntry } from "../types.ts";
import type { Store } from "../store.ts";
import { recordAuditEvent, getAuditTrail } from "../audit.ts";
import { findLinkedCaseIds } from "../cases/files.ts";
import { syncConstraints } from "../current.ts";
import { determineQuality } from "../quality/index.ts";
import { redactSecrets } from "../secrets.ts";
import { getMemoryById, insertOrReplaceMemory } from "../sqlite.ts";
import { indexFilePath, loadIndex, upsertIndexEntry } from "../vector.ts";
import { getVecIndex, vecHas } from "../vector/vec-index.ts";
import { storeKernel } from "./kernel.ts";
import { fileForId } from "./mirror.ts";
import { enforcePrivateModeSync } from "../permissions.ts";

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
  // T-625: entries explicitly linked to an evidence case file are retained.
  const linkedCases = findLinkedCaseIds(store, id);
  if (linkedCases.length > 0) {
    throw new Error(
      `Cannot delete memory "${id}": linked to evidence case file(s) ${linkedCases.map((c) => `#${c}`).join(", ")}`,
    );
  }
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

export interface MirrorRestoreError {
  file: string;
  reason: string;
}

export interface MirrorRestoreReport {
  skipped: number;
  restored: number;
  failed: number;
  total: number;
  errors: MirrorRestoreError[];
}

function enforceStorePermissions(store: Store): void {
  // #512 privacy mode, but chmod rewrites POSIX ACL masks and hides grants
  // configured for a shared multi-user store. The helper skips ACL paths.
  const dirs = [store.memoryDir, store.dir].filter((d): d is string => Boolean(d));
  for (const d of dirs) {
    try {
      enforcePrivateModeSync(d, 0o700);
    } catch {}
  }
  const files = [
    store.layout?.dbPath,
    store.memoryDir ? indexFilePath(store.memoryDir) : undefined,
  ].filter((f): f is string => Boolean(f));
  for (const f of files) {
    try {
      enforcePrivateModeSync(f, 0o600);
    } catch {}
  }
}

function parseMirrorYamlStrict(filePath: string): { ok: true; entry: MemoryEntry } | { ok: false; reason: string } {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  let parsed: unknown;
  try {
    parsed = yaml.load(raw, { schema: yaml.JSON_SCHEMA });
  } catch (err: unknown) {
    return { ok: false, reason: `invalid YAML: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "YAML root must be a mapping object" };
  }
  const entry = parsed as MemoryEntry;
  const required = ["id", "title", "content", "project", "status", "created_at", "updated_at"] as const;
  for (const field of required) {
    const val = (entry as unknown as Record<string, unknown>)[field];
    if (typeof val !== "string" || val.length === 0) {
      return { ok: false, reason: `missing or non-string required field '${field}'` };
    }
  }
  return { ok: true, entry };
}

/**
 * T-507: Idempotent incremental restore from `.memory/memories/*.yaml`.
 * Rebuilds only missing SQLite/FTS/vector index rows, never overwrites intact
 * or tombstoned rows, preserves 0600/0700 permissions, and reports corrupt
 * YAML files as `failed` without aborting the remaining entries.
 */
export function restoreFromMirror(store: Store): MirrorRestoreReport {
  const { withTransaction } = storeKernel();
  if (!store.db) {
    return {
      skipped: 0,
      restored: 0,
      failed: 1,
      total: 0,
      errors: [{ file: "<sqlite>", reason: "SQLite database handle unavailable" }],
    };
  }

  enforceStorePermissions(store);

  const memoriesDir = store.dir;
  if (!existsSync(memoriesDir)) {
    return { skipped: 0, restored: 0, failed: 0, total: 0, errors: [] };
  }

  const files = readdirSync(memoriesDir)
    .filter((f) => f.endsWith(".yaml"))
    .sort();

  const db = store.db;
  const memoryDir = store.memoryDir ?? memoriesDir;
  const vec = getVecIndex(db, 256);
  const hasJsonIndex = !vec && existsSync(indexFilePath(memoryDir));
  const jsonIndex = hasJsonIndex ? loadIndex(memoryDir) : null;

  let skipped = 0;
  let restored = 0;
  let failed = 0;
  const errors: MirrorRestoreError[] = [];

  for (const file of files) {
    const fullPath = join(memoriesDir, file);
    const parsed = parseMirrorYamlStrict(fullPath);
    if (!parsed.ok) {
      failed++;
      errors.push({ file, reason: parsed.reason });
      console.error(`[restore --from-mirror] failed on ${file}: ${parsed.reason}`);
      continue;
    }

    const entry = parsed.entry;
    try {
      const existingRow = db
        .query<{ id: string; deleted_at?: string | null }>("SELECT id, deleted_at FROM memories WHERE id = ?")
        .get([entry.id]);

      // Respect tombstones: a tombstoned row stays soft-deleted and is never overwritten.
      if (existingRow?.deleted_at) {
        skipped++;
        continue;
      }

      const ftsRow = db
        .query<{ id: string }>("SELECT id FROM memories_fts WHERE id = ?")
        .get([entry.id]);

      const vecPresent = vec
        ? vecHas(vec, entry.id)
        : jsonIndex
        ? Boolean(jsonIndex.entries?.[entry.id])
        : true;

      if (existingRow && ftsRow && vecPresent) {
        skipped++;
        continue;
      }

      if (!existingRow) {
        withTransaction(db, () => {
          insertOrReplaceMemory(db, entry);
        });
        if (vec || jsonIndex) {
          upsertIndexEntry(entry, memoryDir, db);
        }
        if (store.cache) store.cache.setEntry(entry);
        restored++;
      } else {
        // Intact `memories` row exists: rebuild ONLY the missing index row(s), never overwrite `memories`.
        if (!ftsRow) {
          withTransaction(db, () => {
            db.run(
              `INSERT INTO memories_fts (id, title, content, tags) VALUES (?, ?, ?, ?)`,
              [entry.id, redactSecrets(entry.title), redactSecrets(entry.content), (entry.tags ?? []).join(" ")],
            );
          });
        }
        if (!vecPresent && (vec || jsonIndex)) {
          upsertIndexEntry(entry, memoryDir, db);
        }
        restored++;
      }
    } catch (err: unknown) {
      failed++;
      const reason = err instanceof Error ? err.message : String(err);
      errors.push({ file, reason });
      console.error(`[restore --from-mirror] failed on ${file}: ${reason}`);
    }
  }

  enforceStorePermissions(store);

  if (restored > 0 && store.memoryDir) {
    try {
      recordAuditEvent(store.memoryDir, {
        operation: "restore",
        entry_id: "mirror",
        actor: "restore_from_mirror",
        details: { from_mirror: true, restored, skipped, failed, total: files.length },
      });
    } catch {}
  }

  return {
    skipped,
    restored,
    failed,
    total: files.length,
    errors,
  };
}

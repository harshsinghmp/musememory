/**
 * The memory-row write contract — one module, one shape.
 *
 * `putMemory` (the normal write path) and `putMemoriesBulk` (the empty-database
 * hydration path) now live in `src/storage/memory-writes.ts` and build their SQL
 * from one shared column/parameter builder. `src/sqlite.ts` re-exports them as
 * `insertOrReplaceMemory` / `insertMemoriesBulk`, so these tests import through
 * the public surface a caller or an existing test uses.
 *
 * These pin the parts of the contract that a move can break silently: the two
 * paths must persist byte-identical rows, the tombstone guard and the audit F1
 * unique-key release must survive, the bulk path must still route keyed entries
 * through the guarded path, and both paths must land in FTS.
 */
import { describe, test, expect, afterEach } from "bun:test";
import { join } from "node:path";
import { makeTempRoot, cleanup } from "./helpers.ts";
import {
  openDatabase,
  insertOrReplaceMemory,
  insertMemoriesBulk,
  searchMemoriesFts,
  getContentGeneration,
  type SqliteDatabase,
} from "../src/sqlite.ts";
import { MEMORY_COLUMNS } from "../src/storage/memory-writes.ts";
import { runMigrations } from "../src/migrate.ts";
import type { MemoryEntry } from "../src/types.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) cleanup(root);
});

/** A fresh migrated database — the writers need the columns migrations add. */
function freshDb(name: string): SqliteDatabase {
  const root = makeTempRoot();
  roots.push(root);
  const db = openDatabase(join(root, `${name}.db`));
  runMigrations(db);
  return db;
}

/**
 * An entry that populates every column the contract writes (no
 * `idempotency_key`: that routes through the normal path and is covered
 * separately — the parity below is between the plain bulk INSERT and
 * `INSERT OR REPLACE`).
 */
function fullEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: "m_1700000001000_contract_row",
    title: "Write contract row",
    content: "the one write contract covers sqlite bulk hydration and fts indexing contracttoken",
    project: "storage-contract",
    type: "discovery",
    status: "confirmed",
    tags: ["contract", "sqlite"],
    salience: 0.72,
    reinforcement: 3,
    session_id: "session-contract",
    due_at: "2026-02-01T00:00:00.000Z",
    expires_at: "2026-03-01T00:00:00.000Z",
    valid_from: "2026-01-01T00:00:00.000Z",
    valid_to: "2026-01-15T00:00:00.000Z",
    valid_to_exact: true,
    src_ts: "2025-12-31T23:59:59.000Z",
    linked_memory_ids: ["m_1700000000001_link"],
    supersedes_id: "m_1700000000002_old",
    conflicts_with_id: "m_1700000000003_conflict",
    mem_path: "storage.contract.one",
    last_accessed_at: "2026-01-05T00:00:00.000Z",
    access_count: 7,
    decay_score: 0.88,
    content_hash: "hash-contract-row",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    ...overrides,
  } as MemoryEntry;
}

function rowCount(db: SqliteDatabase): number {
  return (db.query<{ c: number }>(`SELECT count(*) AS c FROM memories`).get()?.c ?? 0) as number;
}

function ftsRows(db: SqliteDatabase, id: string): { title: string }[] {
  return db.query<{ title: string }>(`SELECT title FROM memories_fts WHERE id = ?`).all([id]);
}

describe("the memory-row write contract has one shape", () => {
  test("a normal putMemory and a bulk putMemoriesBulk persist identical raw rows", () => {
    const entry = fullEntry();
    const single = freshDb("single");
    const bulk = freshDb("bulk");

    insertOrReplaceMemory(single, entry);
    expect(insertMemoriesBulk(bulk, [entry])).toBe(1);

    const singleRow = single.query<Record<string, unknown>>(`SELECT * FROM memories WHERE id = ?`).get([entry.id]);
    const bulkRow = bulk.query<Record<string, unknown>>(`SELECT * FROM memories WHERE id = ?`).get([entry.id]);
    expect(singleRow).toBeTruthy();
    expect(bulkRow).toBeTruthy();

    // The raw persisted row, every column included — no field, no `data`
    // snapshot and no timestamp is excluded from the comparison.
    expect(bulkRow).toEqual(singleRow);
    expect(Object.keys(bulkRow!).sort()).toEqual(Object.keys(singleRow!).sort());

    // Both wrote exactly one FTS row, with the same (redacted) title.
    expect(ftsRows(single, entry.id)).toEqual(ftsRows(bulk, entry.id));
    expect(ftsRows(bulk, entry.id)).toHaveLength(1);

    single.close();
    bulk.close();
  });

  test("the shared column list covers every column the writers persist", () => {
    const db = freshDb("schema");
    const columns = db.query<{ name: string }>(`PRAGMA table_info(memories)`).all().map((c) => c.name);

    expect([...MEMORY_COLUMNS]).toHaveLength(27);
    for (const column of MEMORY_COLUMNS) expect(columns).toContain(column);
    // The two columns a memory row has that the write contract never writes: the
    // GDPR tombstone pair, which only the delete path and the guard touch.
    expect(columns.filter((c) => !(MEMORY_COLUMNS as readonly string[]).includes(c))).toEqual([
      "deleted_at",
      "deleted_by",
    ]);

    db.close();
  });

  test("putMemory still refuses to overwrite a tombstoned row unless restore_tombstone is set", () => {
    const db = freshDb("tombstone");
    const original = fullEntry({ id: "m_tombstone_1" });
    insertOrReplaceMemory(db, original);
    const tombstoneAt = "2026-01-10T00:00:00.000Z";
    db.run(`UPDATE memories SET deleted_at = ? WHERE id = ?`, [tombstoneAt, original.id]);
    const generationBefore = getContentGeneration(db);

    const rewritten = {
      ...original,
      title: "Rewritten over a tombstone",
      updated_at: "2026-01-11T00:00:00.000Z",
    } as MemoryEntry;
    insertOrReplaceMemory(db, rewritten);

    const refused = db
      .query<{ title: string; deleted_at: string | null }>(`SELECT title, deleted_at FROM memories WHERE id = ?`)
      .get([original.id]);
    expect(refused!.title).toBe(original.title);
    expect(refused!.deleted_at).toBe(tombstoneAt);
    // The guard returns before the FTS sync and the content-generation bump.
    expect(ftsRows(db, original.id).map((r) => r.title)).toEqual([original.title]);
    expect(getContentGeneration(db)).toBe(generationBefore);

    insertOrReplaceMemory(db, { ...rewritten, restore_tombstone: true } as MemoryEntry);

    const restored = db
      .query<{ title: string; deleted_at: string | null }>(`SELECT title, deleted_at FROM memories WHERE id = ?`)
      .get([original.id]);
    expect(restored!.title).toBe("Rewritten over a tombstone");
    expect(restored!.deleted_at).toBeNull();
    expect(getContentGeneration(db)).toBe(generationBefore + 1);

    db.close();
  });

  test("an idempotency_key collision nulls the other row's key instead of deleting it (audit F1)", () => {
    const db = freshDb("f1");
    const holder = fullEntry({ id: "m_f1_holder", idempotency_key: "shared-key", title: "Key holder" });
    insertOrReplaceMemory(db, holder);
    const challenger = fullEntry({ id: "m_f1_challenger", idempotency_key: "shared-key", title: "Key challenger" });
    insertOrReplaceMemory(db, challenger);

    // The row that held the key is still there — OR REPLACE would have deleted it.
    const stillThere = db.query<{ id: string }>(`SELECT id FROM memories WHERE id = ?`).get([holder.id]);
    expect(stillThere?.id).toBe(holder.id);
    expect(rowCount(db)).toBe(2);

    // Its key was released, and the challenger now holds it.
    const holderKey = db
      .query<{ idempotency_key: string | null }>(`SELECT idempotency_key FROM memories WHERE id = ?`)
      .get([holder.id]);
    expect(holderKey?.idempotency_key ?? null).toBeNull();
    const keyHolders = db
      .query<{ id: string }>(`SELECT id FROM memories WHERE idempotency_key = ?`)
      .all(["shared-key"]);
    expect(keyHolders.map((r) => r.id)).toEqual([challenger.id]);

    db.close();
  });

  test("bulk entries carrying an idempotency_key hydrate through the guarded path", () => {
    const db = freshDb("bulk-keyed");
    const plain = fullEntry({ id: "m_bulk_plain" });
    const keyed = fullEntry({ id: "m_bulk_keyed", idempotency_key: "bulk-key-1" });

    expect(insertMemoriesBulk(db, [plain, keyed])).toBe(2);

    const keyedRow = db
      .query<{ idempotency_key: string | null; content_hash: string | null }>(
        `SELECT idempotency_key, content_hash FROM memories WHERE id = ?`,
      )
      .get([keyed.id]);
    expect(keyedRow?.idempotency_key).toBe("bulk-key-1");
    expect(keyedRow?.content_hash).toBe(keyed.content_hash);
    expect(ftsRows(db, keyed.id)).toHaveLength(1);

    // The keyed entry took putMemory, so it inherits the audit F4 guard: a bulk
    // hydration cannot resurrect a tombstoned id.
    const tombstoned = fullEntry({ id: "m_bulk_tombstoned" });
    insertOrReplaceMemory(db, tombstoned);
    db.run(`UPDATE memories SET deleted_at = ? WHERE id = ?`, ["2026-01-10T00:00:00.000Z", tombstoned.id]);

    // putMemoriesBulk counts aggregated entries, not rows the guard refused.
    expect(
      insertMemoriesBulk(db, [
        { ...tombstoned, idempotency_key: "bulk-key-2", title: "Bulk resurrect attempt" } as MemoryEntry,
      ]),
    ).toBe(1);
    const guarded = db
      .query<{ title: string; deleted_at: string | null }>(`SELECT title, deleted_at FROM memories WHERE id = ?`)
      .get([tombstoned.id]);
    expect(guarded!.title).toBe(tombstoned.title);
    expect(guarded!.deleted_at).toBe("2026-01-10T00:00:00.000Z");

    db.close();
  });

  test("FTS search finds entries written by both paths", () => {
    const db = freshDb("fts");
    const viaSingle = fullEntry({
      id: "m_fts_single",
      title: "Single path alpha",
      content: "sharedtoken appears in the normal write path",
    });
    const viaBulk = fullEntry({
      id: "m_fts_bulk",
      title: "Bulk path beta",
      content: "sharedtoken appears in the bulk hydration path",
    });

    insertOrReplaceMemory(db, viaSingle);
    insertMemoriesBulk(db, [viaBulk]);

    const hits = searchMemoriesFts(db, "sharedtoken");
    expect(hits.degraded).toBe(false);
    expect(hits.map((h) => h.entry.id).sort()).toEqual([viaBulk.id, viaSingle.id].sort());

    // Re-writing through the normal path re-indexes rather than duplicates: one
    // FTS row per memory, the newest content.
    insertOrReplaceMemory(db, { ...viaSingle, content: "sharedtoken now says something else entirely" } as MemoryEntry);
    expect(ftsRows(db, viaSingle.id)).toHaveLength(1);
    expect(searchMemoriesFts(db, "sharedtoken").map((h) => h.entry.id).sort()).toEqual(
      [viaBulk.id, viaSingle.id].sort(),
    );

    db.close();
  });
});

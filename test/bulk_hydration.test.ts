/**
 * Issue #595 — bulk hydration on cold open.
 *
 * `openStore()` rehydrates an empty database from the YAML mirror with one
 * prepared `INSERT` per statement text instead of `insertOrReplaceMemory` per
 * row. These tests pin the contract that makes that safe: every mirror entry
 * lands with its fields intact, the FTS index is populated, nothing is
 * tombstoned, malformed files are skipped without taking the rest of the
 * hydration down, and an entry carrying an `idempotency_key` still goes through
 * the normal path so its unique-key release semantics are preserved.
 */
import { describe, test, expect, afterEach } from "bun:test";
import { writeFileSync } from "node:fs";
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as yaml from "js-yaml";
import { makeTempRoot, cleanup } from "./helpers.ts";
import {
  openStore,
  list,
  save,
  fileForId,
  getStorageLayout,
  searchMemories,
} from "../src/store.ts";
import {
  insertMemoriesBulk,
  insertOrReplaceMemory,
  getMemoryById,
  getMemoryByIdempotencyKey,
} from "../src/sqlite.ts";
import { resetGlobalCache } from "../src/cache.ts";
import type { MemoryEntry } from "../src/types.ts";

const OPEN_FAST = { skipSyncConstraints: true, skipAutoWiki: true } as const;
const N = 40;

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) cleanup(root);
  resetGlobalCache();
});

/** Deterministic fixture entry; `updated_at` strictly increases with `i`. */
function fixtureEntry(i: number, overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
  return {
    id: `m_${1700000000000 + i}_bulk_row_${i}`,
    title: `Bulk hydration row ${i}`,
    content: `hydrated row ${i} covers sqlite bulk inserts and fts indexing marker${i}`,
    project: "bulk-hydration",
    type: "discovery",
    status: "confirmed",
    tags: ["bulk", `row-${i}`],
    created_at: ts,
    updated_at: ts,
    ...overrides,
  } as MemoryEntry;
}

function newMemoryDir(): string {
  const root = makeTempRoot();
  roots.push(root);
  return join(root, ".memory");
}

/**
 * Write the given entries into the YAML mirror of a fresh store, close the
 * database and delete it, so the next `openStore` has to rehydrate from YAML
 * alone. The in-process caches are cleared first: they are keyed by dbPath and
 * would otherwise answer reads from the previous open.
 */
function seedMirror(entries: MemoryEntry[], extraFiles: Record<string, string> = {}): string {
  const memoryDir = newMemoryDir();
  const store = openStore(memoryDir, OPEN_FAST);
  for (const entry of entries) {
    writeFileSync(fileForId(store, entry.id), yaml.dump(entry), "utf8");
  }
  for (const [name, body] of Object.entries(extraFiles)) {
    writeFileSync(join(store.dir, name), body, "utf8");
  }
  store.db?.close();
  resetGlobalCache();
  const layout = getStorageLayout(memoryDir);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${layout.dbPath}${suffix}`, { force: true });
  return memoryDir;
}

function rowCount(db: NonNullable<ReturnType<typeof openStore>["db"]>): number {
  return (db.query<{ c: number }>(`SELECT count(*) AS c FROM memories`).get()?.c ?? 0) as number;
}

describe("issue #595: cold open rehydrates the YAML mirror in bulk", () => {
  test("every entry lands with its fields intact, FTS indexed and no tombstone", () => {
    const entries = Array.from({ length: N }, (_, i) => fixtureEntry(i));
    const memoryDir = seedMirror(entries);

    const store = openStore(memoryDir, OPEN_FAST);
    // Assert against the table directly — list() reconciles unindexed YAML files
    // on read and could mask a hydration that inserted nothing.
    expect(rowCount(store.db!)).toBe(N);

    const hydrated = list(store);
    expect(hydrated).toHaveLength(N);
    // listMemories orders by updated_at DESC; the fixture's timestamps increase with i.
    expect(hydrated.map((e) => e.id)).toEqual(entries.map((e) => e.id).reverse());

    const sample = entries[7];
    const row = getMemoryById(store.db!, sample.id);
    expect(row).not.toBeNull();
    expect(row!.title).toBe(sample.title);
    expect(row!.content).toBe(sample.content);
    expect(row!.project).toBe(sample.project);
    expect(row!.status).toBe(sample.status);
    expect(row!.type).toBe(sample.type);
    expect(row!.tags).toEqual(sample.tags);
    expect(row!.created_at).toBe(sample.created_at);
    expect(row!.updated_at).toBe(sample.updated_at);

    // A hydration is not a delete: the tombstone column must remain null.
    const tombstone = store.db!
      .query<{ deleted_at: string | null }>(`SELECT deleted_at FROM memories WHERE id = ?`)
      .get([sample.id]);
    expect(tombstone?.deleted_at ?? null).toBeNull();

    // FTS rows are inserted after the base rows and are queryable.
    const hits = searchMemories(store, "marker7");
    expect(hits.map((h) => h.entry.id)).toContain(sample.id);

    store.db?.close();
  });

  test("a malformed YAML file is skipped without failing the whole hydration", () => {
    const entries = Array.from({ length: 5 }, (_, i) => fixtureEntry(i));
    const memoryDir = seedMirror(entries, {
      "broken.yaml": "title: [unclosed\n  - still: not closed\n",
      "array.yaml": "- one\n- two\n",
      "scalar.yaml": "just a string\n",
      "missing-fields.yaml": "id: m_missing_fields\ntitle: no content here\n",
    });

    const store = openStore(memoryDir, OPEN_FAST);
    expect(rowCount(store.db!)).toBe(entries.length);

    const hydrated = list(store).map((e) => e.id).sort();
    expect(hydrated).toEqual(entries.map((e) => e.id).sort());
    // The half-formed document declared an id; it must not have been inserted.
    expect(getMemoryById(store.db!, "m_missing_fields")).toBeNull();
    expect(store.db!.query(`SELECT id FROM memories WHERE id = ?`).get(["m_missing_fields"])).toBeNull();

    store.db?.close();
  });

  test("an entry with an idempotency_key hydrates through the normal path", () => {
    const keyed = fixtureEntry(50, { idempotency_key: "hydrate-key-1" });
    const entries = [fixtureEntry(0), keyed, fixtureEntry(1)];
    const memoryDir = seedMirror(entries);

    const store = openStore(memoryDir, OPEN_FAST);
    expect(rowCount(store.db!)).toBe(entries.length);

    const row = getMemoryById(store.db!, keyed.id);
    expect(row).not.toBeNull();
    expect(row!.idempotency_key).toBe("hydrate-key-1");
    // The unique index is the thing the normal path has to release correctly.
    expect(getMemoryByIdempotencyKey(store.db!, "hydrate-key-1")?.id).toBe(keyed.id);

    store.db?.close();
  });

  test("the bulk path keeps the normal path's unique-key release: the holder is released, not deleted", () => {
    const memoryDir = newMemoryDir();
    const store = openStore(memoryDir, OPEN_FAST);
    const db = store.db!;

    const holder = fixtureEntry(60, { idempotency_key: "shared-key" });
    insertOrReplaceMemory(db, holder);
    const challenger = fixtureEntry(61, { idempotency_key: "shared-key" });

    // insertMemoriesBulk is used outside hydration only here, to isolate the
    // idempotency fallback: the key must move to the new row without deleting
    // the row that held it.
    insertMemoriesBulk(db, [challenger, fixtureEntry(62)]);

    expect(getMemoryById(db, holder.id)).not.toBeNull();
    // Read the COLUMN, not the entry: rowToMemoryEntry falls back to the `data`
    // JSON snapshot, where the original key is still recorded.
    const holderKey = db
      .query<{ idempotency_key: string | null }>(`SELECT idempotency_key FROM memories WHERE id = ?`)
      .get([holder.id]);
    expect(holderKey?.idempotency_key ?? null).toBeNull();
    expect(getMemoryByIdempotencyKey(db, "shared-key")?.id).toBe(challenger.id);
    expect(rowCount(db)).toBe(3);

    store.db?.close();
  });

  test("the caller owns the transaction: a bad entry rolls back with it", () => {
    const memoryDir = newMemoryDir();
    const store = openStore(memoryDir, OPEN_FAST);
    const db = store.db!;

    db.exec("BEGIN IMMEDIATE");
    expect(() =>
      insertMemoriesBulk(db, [
        fixtureEntry(70),
        // content is NOT NULL; this must fail inside the caller's transaction.
        { ...fixtureEntry(71), content: null } as unknown as MemoryEntry,
      ]),
    ).toThrow();
    db.exec("ROLLBACK");

    // Nothing was committed and nothing was left behind: the caller decides.
    expect(rowCount(db)).toBe(0);

    store.db?.close();
  });

  test("normal save() still replaces one row and re-indexes FTS after hydration", () => {
    const entries = [fixtureEntry(0), fixtureEntry(1)];
    const memoryDir = seedMirror(entries);
    const store = openStore(memoryDir, OPEN_FAST);

    const target = getMemoryById(store.db!, entries[0].id)!;
    target.title = "Edited after bulk hydration";
    target.content = "edited content with uniqueterm zzz";
    save(store, target);

    expect(rowCount(store.db!)).toBe(entries.length);
    expect(getMemoryById(store.db!, target.id)!.title).toBe("Edited after bulk hydration");
    // The normal path's FTS sync still runs: the new token is searchable.
    expect(searchMemories(store, "uniqueterm").map((h) => h.entry.id)).toContain(target.id);

    store.db?.close();
  });

  test("a non-empty database is never re-hydrated", () => {
    const entries = [fixtureEntry(0), fixtureEntry(1)];
    const memoryDir = seedMirror(entries);

    const first = openStore(memoryDir, OPEN_FAST);
    expect(rowCount(first.db!)).toBe(2);
    // Add a row that exists only in SQLite; a second open must not re-run the
    // hydration over the (now non-empty) database and must not lose it.
    insertOrReplaceMemory(first.db!, fixtureEntry(99, { id: "m_1700000000099_sqlite_only" }));
    first.db?.close();
    resetGlobalCache();

    const second = openStore(memoryDir, OPEN_FAST);
    expect(rowCount(second.db!)).toBe(3);
    expect(getMemoryById(second.db!, "m_1700000000099_sqlite_only")).not.toBeNull();
    second.db?.close();
  });
});

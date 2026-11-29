import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  openStore,
  getStorageLayout,
  propose,
  confirm,
  getFactProvenance,
  listFactProvenance,
  type Store,
} from "../src/store.ts";
import {
  openDatabase,
  insertFactProvenance,
  getFactProvenanceRow,
  listFactProvenanceRows,
  type SqliteDatabase,
} from "../src/sqlite.ts";
import { runMigrations, getSchemaVersion, MIGRATIONS, LATEST_SCHEMA_VERSION } from "../src/migrate.ts";

const T1 = "2026-01-01T00:00:00.000Z";
const T2 = "2026-02-01T00:00:00.000Z";
const T3 = "2026-03-01T00:00:00.000Z";

/** Pre-#504 `fact_provenance`: triple-unique, no validity window. */
const LEGACY_FACT_SCHEMA = `
  CREATE TABLE fact_provenance (
    id TEXT PRIMARY KEY,
    memory_id TEXT NOT NULL,
    entity TEXT NOT NULL,
    relation TEXT NOT NULL,
    target TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'global',
    source TEXT,
    session_id TEXT,
    confidence REAL DEFAULT 1.0,
    data TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX idx_fact_provenance_triple ON fact_provenance(entity, relation, target);
  CREATE INDEX idx_fact_provenance_mem_id ON fact_provenance(memory_id);
  CREATE INDEX idx_fact_provenance_entity ON fact_provenance(entity);
  CREATE INDEX idx_fact_provenance_created ON fact_provenance(created_at);
`;

interface Row {
  id: string;
  entity: string;
  relation: string;
  target: string;
  memory_id: string;
  source: string | null;
  data: string | null;
  created_at: string;
  valid_from: string | null;
  valid_to: string | null;
}

function rows(db: SqliteDatabase, entity: string, relation: string, target: string): Row[] {
  return db
    .query<Row>(
      `SELECT id, entity, relation, target, memory_id, source, data, created_at, valid_from, valid_to
       FROM fact_provenance WHERE entity = ? AND relation = ? AND target = ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all([entity, relation, target]);
}

function openCount(db: SqliteDatabase, entity: string, relation: string, target: string): number {
  return Number(
    db
      .query<{ count: number }>(
        `SELECT count(*) AS count FROM fact_provenance
         WHERE entity = ? AND relation = ? AND target = ? AND valid_to IS NULL`,
      )
      .get([entity, relation, target])?.count ?? 0,
  );
}

/** Mirrors what `recordFactProvenance` builds, with a caller-chosen assertion timestamp/value. */
function assertFact(
  db: SqliteDatabase,
  args: { id: string; memoryId: string; entity: string; relation: string; target: string; at: string; source?: string; value?: string },
): boolean {
  return insertFactProvenance(db, {
    id: args.id,
    memory_id: args.memoryId,
    entity: args.entity,
    relation: args.relation,
    target: args.target,
    scope: "production",
    source: args.source ?? "agent",
    data: args.value,
    created_at: args.at,
  });
}

function indexes(db: SqliteDatabase): { name: string; unique: number }[] {
  return db.query<{ name: string; unique: number }>(`PRAGMA index_list(fact_provenance)`).all();
}

describe("#504: a fact can be re-asserted and keeps its validity window", () => {
  let tmpDir: string;
  let store: Store;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "muse-fact-reassert-"));
    mkdirSync(join(tmpDir, ".memory"), { recursive: true });
    store = openStore(join(tmpDir, ".memory"));
  });

  afterEach(() => {
    try {
      store.db?.close();
    } catch {}
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("first assertion writes one row that is open", () => {
    assertFact(store.db!, { id: "fp_1", memoryId: "mem_1", entity: "db cluster", relation: "database", target: "postgres", at: T1 });

    const all = rows(store.db!, "db cluster", "database", "postgres");
    expect(all.length).toBe(1);
    expect(all[0].valid_from).toBe(T1);
    expect(all[0].valid_to).toBeNull();
    expect(getFactProvenanceRow(store.db!, "db cluster", "database", "postgres")?.id).toBe("fp_1");
  });

  it("re-asserting the same triple closes the old row at the new timestamp and the current read returns the new value", () => {
    assertFact(store.db!, {
      id: "fp_1", memoryId: "mem_1", entity: "db cluster", relation: "database", target: "postgres", at: T1,
      source: "agent_v1", value: "postgres 14",
    });
    // The pre-fix write path (`INSERT OR IGNORE` under the unique triple index) dropped this row.
    assertFact(store.db!, {
      id: "fp_2", memoryId: "mem_2", entity: "db cluster", relation: "database", target: "postgres", at: T2,
      source: "agent_v2", value: "postgres 16",
    });

    const all = rows(store.db!, "db cluster", "database", "postgres");
    expect(all.length).toBe(2);

    const [first, second] = all;
    expect(first.id).toBe("fp_1");
    expect(first.valid_from).toBe(T1);
    expect(first.valid_to).toBe(T2); // closed at the re-assertion, not at T1
    expect(second.id).toBe("fp_2");
    expect(second.valid_from).toBe(T2);
    expect(second.valid_to).toBeNull();
    expect(openCount(store.db!, "db cluster", "database", "postgres")).toBe(1);

    const current = getFactProvenance(store, "db cluster", "database", "postgres");
    expect(current?.id).toBe("fp_2");
    expect(current?.memory_id).toBe("mem_2");
    expect(current?.source).toBe("agent_v2");
    expect(current?.data).toBe("postgres 16");
    expect(current?.valid_from).toBe(T2);
    expect(current?.valid_to).toBeUndefined(); // open = still believed
  });

  it("re-asserting three times leaves exactly one open row and a history of three", () => {
    assertFact(store.db!, { id: "fp_1", memoryId: "mem_1", entity: "api gateway", relation: "port", target: "8080", at: T1, value: "8080" });
    assertFact(store.db!, { id: "fp_2", memoryId: "mem_2", entity: "api gateway", relation: "port", target: "8080", at: T2, value: "8081" });
    assertFact(store.db!, { id: "fp_3", memoryId: "mem_3", entity: "api gateway", relation: "port", target: "8080", at: T3, value: "8443" });

    const history = listFactProvenanceRows(store.db!, { entity: "api gateway", relation: "port" });
    expect(history.length).toBe(3);

    const openRows = history.filter((r) => r.valid_to === null);
    expect(openRows.length).toBe(1);
    expect(openRows[0].id).toBe("fp_3");
    expect(openRows[0].valid_from).toBe(T3);

    // The closed rows form a contiguous, non-overlapping chain.
    expect(history.map((r) => [r.valid_from, r.valid_to])).toEqual([
      [T1, T2],
      [T2, T3],
      [T3, null],
    ]);
    expect(history.map((r) => r.data)).toEqual(["8080", "8081", "8443"]);

    expect(getFactProvenance(store, "api gateway", "port", "8080")?.data).toBe("8443");
    expect(getFactProvenance(store, "api gateway", "port", "8080")?.id).toBe("fp_3");
  });

  it("re-asserting through the public write path (recordFactProvenance) keeps both assertions", () => {
    const mem1 = confirm(
      store,
      propose(store, {
        title: "Primary DB Setup V1",
        content: "Initial setup",
        project: "test-proj",
        type: "architecture",
        source: "agent_v1",
        triples: [{ entity: "db_cluster", relation: "database", target: "postgres", scope: "production" }],
      }).id,
    )!;
    const before = listFactProvenance(store, { memory_id: mem1.id });
    expect(before.length).toBe(1);
    expect(before[0].valid_to).toBeUndefined();

    const mem2 = confirm(
      store,
      propose(store, {
        title: "Primary DB Setup V2",
        content: "Re-asserting the same engine",
        project: "test-proj",
        type: "architecture",
        source: "agent_v2",
        triples: [{ entity: "db_cluster", relation: "database", target: "postgres", scope: "production" }],
      }).id,
    )!;

    const history = listFactProvenance(store, { entity: "db cluster", relation: "database" });
    expect(history.length).toBe(2);
    expect(history.filter((r) => r.valid_to === undefined).length).toBe(1);

    const current = getFactProvenance(store, "db cluster", "database", "postgres");
    expect(current?.memory_id).toBe(mem2.id);
    expect(current?.source).toBe("agent_v2");

    // Same row count through the raw reader, so nothing was dropped on the way out.
    expect(listFactProvenanceRows(store.db!, { entity: "db cluster" }).length).toBe(2);
  });
});

describe("#504: migration of an existing store", () => {
  let root: string;
  let memoryDir: string;
  let db: SqliteDatabase;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "muse-fact-reassert-mig-"));
    memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    db = openDatabase(join(memoryDir, "memory.db"));
    // Rebuild the pre-#504 store: unique triple index, no validity columns, stamped v10.
    db.exec(`DROP TABLE fact_provenance;`);
    db.exec(LEGACY_FACT_SCHEMA);
    db.exec(`PRAGMA user_version = 10`);
  });

  afterEach(() => {
    try {
      db.close();
    } catch {}
    rmSync(root, { recursive: true, force: true });
  });

  function seedOldStore(): void {
    db.run(
      `INSERT OR IGNORE INTO fact_provenance (id, memory_id, entity, relation, target, scope, source, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["fp_old", "mem_old", "db cluster", "database", "postgres", "production", "agent_v1", "postgres 14", T1],
    );
    // The bug, reproduced on the old schema: the old write path is INSERT OR IGNORE, so the
    // re-assertion of the same triple is accepted by the caller and discarded by the index.
    db.run(
      `INSERT OR IGNORE INTO fact_provenance (id, memory_id, entity, relation, target, scope, source, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["fp_dropped", "mem_new", "db cluster", "database", "postgres", "production", "agent_v2", "postgres 16", T2],
    );
    const legacy = db
      .query<{ id: string; valid_from?: string }>(`SELECT id FROM fact_provenance WHERE entity = ? AND relation = ? AND target = ?`)
      .all(["db cluster", "database", "postgres"]);
    expect(legacy.length).toBe(1);
    expect(legacy[0].id).toBe("fp_old");
  }

  it("migrates the old unique-triple store, backfills validity, loses no rows, and re-asserts afterwards", () => {
    seedOldStore();
    expect(getSchemaVersion(db)).toBe(10);

    expect(runMigrations(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(getSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);

    // Index swapped: the unique triple index is gone (it was a standalone CREATE UNIQUE INDEX,
    // so DROP INDEX suffices — the table was not rebuilt), the lookup index is non-unique.
    const idx = indexes(db);
    expect(idx.some((i) => i.name === "idx_fact_provenance_triple")).toBe(false);
    const lookup = idx.find((i) => i.name === "idx_fact_provenance_triple_created");
    expect(lookup).toBeDefined();
    expect(lookup!.unique).toBe(0);

    // No row lost, and the surviving row is open from the moment it was asserted.
    const migrated = rows(db, "db cluster", "database", "postgres");
    expect(migrated.length).toBe(1);
    expect(migrated[0].id).toBe("fp_old");
    expect(migrated[0].memory_id).toBe("mem_old");
    expect(migrated[0].data).toBe("postgres 14");
    expect(migrated[0].valid_from).toBe(T1);
    expect(migrated[0].valid_to).toBeNull();

    // The case that was impossible before: re-assert the same triple with a new value.
    assertFact(db, {
      id: "fp_new", memoryId: "mem_new", entity: "db cluster", relation: "database", target: "postgres", at: T2,
      source: "agent_v2", value: "postgres 16",
    });
    const after = rows(db, "db cluster", "database", "postgres");
    expect(after.length).toBe(2);
    expect(after[0].id).toBe("fp_old");
    expect(after[0].valid_to).toBe(T2);
    expect(after[1].id).toBe("fp_new");
    expect(after[1].valid_from).toBe(T2);
    expect(after[1].valid_to).toBeNull();
    expect(openCount(db, "db cluster", "database", "postgres")).toBe(1);
    expect(getFactProvenanceRow(db, "db cluster", "database", "postgres")?.id).toBe("fp_new");
  });

  it("is idempotent: running the migration twice changes nothing and keeps one open row", () => {
    seedOldStore();
    runMigrations(db);
    const migration = MIGRATIONS.find((m) => m.version === 11)!;
    expect(migration).toBeDefined();

    assertFact(db, {
      id: "fp_new", memoryId: "mem_new", entity: "db cluster", relation: "database", target: "postgres", at: T2,
      source: "agent_v2", value: "postgres 16",
    });
    const snapshot = rows(db, "db cluster", "database", "postgres");
    const versionAfterFirstRun = getSchemaVersion(db);

    // Re-running the runner is a no-op (version stamp); re-running the migration body against an
    // already-migrated store is also a no-op: no duplicate-column error, no unique index
    // re-created, no validity window rewritten.
    expect(runMigrations(db)).toBe(versionAfterFirstRun);
    migration.up(db);
    migration.up(db);

    expect(getSchemaVersion(db)).toBe(versionAfterFirstRun);
    expect(rows(db, "db cluster", "database", "postgres")).toEqual(snapshot);
    expect(openCount(db, "db cluster", "database", "postgres")).toBe(1);
    expect(indexes(db).some((i) => i.name === "idx_fact_provenance_triple")).toBe(false);
    expect(indexes(db).filter((i) => i.name === "idx_fact_provenance_triple_created").length).toBe(1);
  });

  it("migrates a store that already has the new shape without touching its rows", () => {
    // A store created by this build: migrate once, stamp v11, then run the migration again.
    runMigrations(db);
    db.exec(`PRAGMA user_version = 11`);
    assertFact(db, { id: "fp_1", memoryId: "mem_1", entity: "db cluster", relation: "database", target: "postgres", at: T1 });
    const snapshot = rows(db, "db cluster", "database", "postgres");

    const migration = MIGRATIONS.find((m) => m.version === 11)!;
    migration.up(db);

    expect(rows(db, "db cluster", "database", "postgres")).toEqual(snapshot);
    expect(getSchemaVersion(db)).toBe(11);
  });
});

describe("#504: store-level shape", () => {
  it("exposes the validity window on records and keeps the get/list shapes additive", () => {
    const root = mkdtempSync(join(tmpdir(), "muse-fact-shape-"));
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const db = openDatabase(join(memoryDir, "memory.db"));
    const store: Store = { dir: join(memoryDir, "memories"), memoryDir, layout: getStorageLayout(memoryDir), db };
    try {
      runMigrations(db);
      assertFact(db, { id: "fp_1", memoryId: "mem_1", entity: "auth service", relation: "cache", target: "redis", at: T1 });
      assertFact(db, { id: "fp_2", memoryId: "mem_2", entity: "auth service", relation: "cache", target: "redis", at: T2 });

      const current = getFactProvenance(store, "auth service", "cache", "redis");
      expect(current).not.toBeNull();
      // Every pre-#504 field is still present and typed the same way.
      expect(current).toMatchObject({
        id: "fp_2",
        memory_id: "mem_2",
        entity: "auth service",
        relation: "cache",
        target: "redis",
        scope: "production",
        source: "agent",
        confidence: 1,
        valid_from: T2,
      });
      expect(current!.valid_to).toBeUndefined();

      const history = listFactProvenance(store, { entity: "auth service" });
      expect(history.length).toBe(2);
      expect(history.map((r) => r.valid_to)).toEqual([T2, undefined]);
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

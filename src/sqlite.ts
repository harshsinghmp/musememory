import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { MemoryEntry, MemoryType, MemoryStatus } from "./types.ts";
import { redactSecrets } from "./secrets.ts";

export interface SqliteDatabase {
  exec(sql: string): void;
  run(sql: string, params?: unknown[] | Record<string, unknown>): void;
  query<T = unknown>(sql: string): {
    all(params?: unknown[] | Record<string, unknown>): T[];
    get(params?: unknown[] | Record<string, unknown>): T | null | undefined;
    /**
     * Issue #595: execute a write through the already-compiled handle, so a
     * bulk path can reuse one prepared statement per statement text instead of
     * re-preparing it per row. Optional — a driver that cannot reuse a
     * statement simply omits it and the caller falls back to `run(sql, …)`.
     */
    run?(params?: unknown[] | Record<string, unknown>): void;
  };
  close(): void;
  /**
   * Issue #497: load a SQLite extension (sqlite-vec) on this connection.
   * Optional — a driver that cannot load extensions simply leaves it undefined
   * and the vector path falls back to the index.json cosine scan.
   */
  loadExtension?(path: string): void;
}

let sqliteDriver: "bun" | "node" | "none" = "none";

function getDriver() {
  if (sqliteDriver !== "none") return sqliteDriver;
  try {
    if (typeof (globalThis as any).Bun !== "undefined") {
      sqliteDriver = "bun";
      return "bun";
    }
  } catch {}
  try {
    require("node:sqlite");
    sqliteDriver = "node";
    return "node";
  } catch {}
  sqliteDriver = "bun";
  return "bun";
}

export function openDatabase(dbPath: string): SqliteDatabase {
  const dir = dirname(dbPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const driver = getDriver();
  let rawDb: any;

  if (driver === "bun") {
    const { Database } = require("bun:sqlite");
    rawDb = new Database(dbPath, { create: true });
    rawDb.run("PRAGMA journal_mode = WAL;");
    rawDb.run("PRAGMA synchronous = NORMAL;");
    rawDb.run("PRAGMA busy_timeout = 5000;");
    rawDb.run("PRAGMA foreign_keys = ON;");
    rawDb.run("PRAGMA cache_size = -64000;");
    rawDb.run("PRAGMA mmap_size = 268435456;");
    rawDb.run("PRAGMA temp_store = MEMORY;");
    // R29: bound WAL growth — checkpoint about every 2 MiB and keep the file
    // from retaining a large high-water mark between checkpoints.
    rawDb.run("PRAGMA wal_autocheckpoint = 512;");
    rawDb.run("PRAGMA journal_size_limit = 67108864;");

    const db: SqliteDatabase = {
      exec(sql: string) {
        rawDb.exec(sql);
      },
      run(sql: string, params?: unknown[] | Record<string, unknown>) {
        if (params && Array.isArray(params)) {
          rawDb.run(sql, params);
        } else if (params && typeof params === "object") {
          rawDb.run(sql, params);
        } else {
          rawDb.run(sql);
        }
      },
      query<T = unknown>(sql: string) {
        const stmt = rawDb.query(sql);
        return {
          all(params?: unknown[] | Record<string, unknown>): T[] {
            return params ? (stmt.all(params as any) as T[]) : (stmt.all() as T[]);
          },
          get(params?: unknown[] | Record<string, unknown>): T | null | undefined {
            return params ? (stmt.get(params as any) as T) : (stmt.get() as T);
          },
          // Issue #595: reuse the compiled handle for a write (bulk hydration).
          run(params?: unknown[] | Record<string, unknown>): void {
            if (params && Array.isArray(params)) {
              stmt.run(...params);
            } else if (params && typeof params === "object") {
              stmt.run(params);
            } else {
              stmt.run();
            }
          },
        };
      },
      // Issue #497: sqlite-vec is loaded per connection. bun:sqlite exposes
      // loadExtension directly; the caller wraps this in try/catch and falls
      // back to the JSON index when the extension is missing or refused.
      loadExtension(path: string) {
        rawDb.loadExtension(path);
      },
      close() {
        rawDb.close();
      },
    };

    initSchema(db);
    return db;
  } else {
    const { DatabaseSync } = require("node:sqlite");
    rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA journal_mode = WAL;");
    rawDb.exec("PRAGMA synchronous = NORMAL;");
    rawDb.exec("PRAGMA busy_timeout = 5000;");
    rawDb.exec("PRAGMA foreign_keys = ON;");
    rawDb.exec("PRAGMA cache_size = -64000;");
    rawDb.exec("PRAGMA mmap_size = 268435456;");
    rawDb.exec("PRAGMA temp_store = MEMORY;");
    // R29: bound WAL growth (see the Bun driver above).
    rawDb.exec("PRAGMA wal_autocheckpoint = 512;");
    rawDb.exec("PRAGMA journal_size_limit = 67108864;");

    const db: SqliteDatabase = {
      exec(sql: string) {
        rawDb.exec(sql);
      },
      run(sql: string, params?: unknown[] | Record<string, unknown>) {
        const stmt = rawDb.prepare(sql);
        if (params && Array.isArray(params)) {
          stmt.run(...params);
        } else if (params && typeof params === "object") {
          stmt.run(params);
        } else {
          stmt.run();
        }
      },
      query<T = unknown>(sql: string) {
        const stmt = rawDb.prepare(sql);
        return {
          all(params?: unknown[] | Record<string, unknown>): T[] {
            if (params && Array.isArray(params)) return stmt.all(...params) as T[];
            if (params && typeof params === "object") return stmt.all(params) as T[];
            return stmt.all() as T[];
          },
          get(params?: unknown[] | Record<string, unknown>): T | null | undefined {
            if (params && Array.isArray(params)) return stmt.get(...params) as T;
            if (params && typeof params === "object") return stmt.get(params) as T;
            return stmt.get() as T;
          },
          // Issue #595: reuse the compiled handle for a write (bulk hydration).
          run(params?: unknown[] | Record<string, unknown>): void {
            if (params && Array.isArray(params)) {
              stmt.run(...params);
            } else if (params && typeof params === "object") {
              stmt.run(params);
            } else {
              stmt.run();
            }
          },
        };
      },
      // Issue #497: node:sqlite only grants extension loading when the handle
      // opted in. Best-effort: any refusal throws and the caller falls back.
      loadExtension(path: string) {
        try {
          rawDb.enableLoadExtension?.(true);
        } catch {}
        if (typeof rawDb.loadExtension !== "function") {
          throw new Error("node:sqlite does not support loadExtension");
        }
        rawDb.loadExtension(path);
      },
      close() {
        rawDb.close();
      },
    };

    initSchema(db);
    return db;
  }
}

function initSchema(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      project TEXT NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      salience REAL,
      reinforcement INTEGER,
      session_id TEXT,
      due_at TEXT,
      expires_at TEXT,
      valid_from TEXT,
      valid_to TEXT,
      valid_to_exact INTEGER DEFAULT 0,
      src_ts TEXT,
      linked_memory_ids TEXT,
      supersedes_id TEXT,
      conflicts_with_id TEXT,
      mem_path TEXT,
      last_accessed_at TEXT,
      access_count INTEGER,
      decay_score REAL DEFAULT 1.0,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- R23: access-weighted retention indexes (A15/A18)
    CREATE INDEX IF NOT EXISTS idx_memories_project ON memories(project);
    CREATE INDEX IF NOT EXISTS idx_memories_type ON memories(type);
    CREATE INDEX IF NOT EXISTS idx_memories_status ON memories(status);
    CREATE INDEX IF NOT EXISTS idx_memories_session_id ON memories(session_id);
    CREATE INDEX IF NOT EXISTS idx_memories_due_at ON memories(due_at);
    CREATE INDEX IF NOT EXISTS idx_memories_updated_at ON memories(updated_at);
    CREATE INDEX IF NOT EXISTS idx_memories_proj_stat_updated ON memories(project, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_memories_salience ON memories(salience);
    CREATE INDEX IF NOT EXISTS idx_memories_reinforcement ON memories(reinforcement);
  `);

  // Guard post-v0 column indexes against missing columns on legacy databases prior to migration
  const memCols = db
    .query<{ name: string }>(`PRAGMA table_info(memories)`)
    .all()
    .map((c) => c.name);

  if (memCols.includes("decay_score")) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_decay_score ON memories(decay_score)`);
  }
  if (memCols.includes("valid_to_exact")) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_valid_to_exact ON memories(valid_to_exact)`);
  }
  if (memCols.includes("src_ts")) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_src_ts ON memories(src_ts)`);
  }
  if (memCols.includes("linked_memory_ids")) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_linked_ids ON memories(linked_memory_ids)`);
  }
  if (memCols.includes("supersedes_id")) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_supersedes_id ON memories(supersedes_id)`);
  }
  if (memCols.includes("conflicts_with_id")) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_memories_conflicts_with_id ON memories(conflicts_with_id)`);
  }

  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      id UNINDEXED,
      title,
      content,
      tags,
      tokenize = 'unicode61'
    );

    -- T-086: keep-both conflicts table (never delete)
    CREATE TABLE IF NOT EXISTS conflicts (
      id TEXT PRIMARY KEY,
      memory_a_id TEXT NOT NULL,
      memory_b_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      conflict_type TEXT NOT NULL,
      confidence REAL DEFAULT 1.0,
      reason TEXT,
      detected_at TEXT NOT NULL,
      resolved_at TEXT,
      resolution_strategy TEXT,
      resolved_by TEXT,
      data TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conflicts_status ON conflicts(status);
    CREATE INDEX IF NOT EXISTS idx_conflicts_mem_a ON conflicts(memory_a_id);
    CREATE INDEX IF NOT EXISTS idx_conflicts_mem_b ON conflicts(memory_b_id);
    CREATE INDEX IF NOT EXISTS idx_conflicts_pair ON conflicts(memory_a_id, memory_b_id);

    -- T-099 / #504: fact_provenance is an assertion log, not a unique-triple registry.
    -- A triple may be asserted more than once; each row carries its validity window and
    -- the previous open row is closed when a new assertion lands.
    CREATE TABLE IF NOT EXISTS fact_provenance (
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
      created_at TEXT NOT NULL,
      valid_from TEXT,
      valid_to TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_fact_provenance_mem_id ON fact_provenance(memory_id);
    CREATE INDEX IF NOT EXISTS idx_fact_provenance_entity ON fact_provenance(entity);
    CREATE INDEX IF NOT EXISTS idx_fact_provenance_created ON fact_provenance(created_at);
    CREATE INDEX IF NOT EXISTS idx_fact_provenance_triple_created ON fact_provenance(entity, relation, target, created_at);
  `);

  // T-402: Only create indexes on post-v0 columns if those columns actually exist (or have been migrated)
  try {
    const cols = db.query<{ name: string }>(`PRAGMA table_info(memories)`).all().map((c) => c.name);
    if (cols.includes("mem_path")) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_memories_mem_path ON memories(mem_path);
        CREATE INDEX IF NOT EXISTS idx_memories_last_accessed_at ON memories(last_accessed_at);
        CREATE INDEX IF NOT EXISTS idx_memories_access_count ON memories(access_count);
      `);
    }
  } catch {}

  // Backfill FTS index if memories table has records but FTS table is empty
  try {
    const ftsCount = db.query<{ count: number }>(`SELECT count(*) as count FROM memories_fts`).get();
    const memCount = db.query<{ count: number }>(`SELECT count(*) as count FROM memories`).get();
    if ((ftsCount?.count ?? 0) === 0 && (memCount?.count ?? 0) > 0) {
      db.exec(`
        INSERT OR IGNORE INTO memories_fts (id, title, content, tags)
        SELECT id, title, content, COALESCE(json_extract(data, '$.tags'), '') FROM memories;
      `);
    }
  } catch {}
}

export interface DbMemoryRow {
  id: string;
  title: string;
  content: string;
  project: string;
  type: string;
  status: string;
  salience: number | null;
  reinforcement: number | null;
  session_id: string | null;
  due_at: string | null;
  expires_at: string | null;
  valid_from: string | null;
  valid_to: string | null;
  valid_to_exact?: number | null;
  src_ts?: string | null;
  linked_memory_ids?: string | null;
  supersedes_id?: string | null;
  conflicts_with_id?: string | null;
  mem_path: string | null;
  last_accessed_at: string | null;
  access_count: number | null;
  decay_score?: number | null;
  idempotency_key?: string | null;
  content_hash?: string | null;
  data: string;
  created_at: string;
  updated_at: string;
}

export function rowToMemoryEntry(row: DbMemoryRow): MemoryEntry {
  let parsedData: Partial<MemoryEntry> = {};
  try {
    parsedData = JSON.parse(row.data);
  } catch {}

  let linked_memory_ids = parsedData.linked_memory_ids;
  if (row.linked_memory_ids !== undefined && row.linked_memory_ids !== null) {
    if (typeof row.linked_memory_ids === "string") {
      try {
        linked_memory_ids = JSON.parse(row.linked_memory_ids);
      } catch {}
    } else if (Array.isArray(row.linked_memory_ids)) {
      linked_memory_ids = row.linked_memory_ids;
    }
  }

  return {
    ...parsedData,
    id: row.id,
    title: row.title,
    content: row.content,
    project: row.project,
    type: row.type as MemoryType,
    status: row.status as MemoryStatus,
    salience: row.salience !== null ? row.salience : parsedData.salience,
    reinforcement: row.reinforcement !== null ? row.reinforcement : parsedData.reinforcement,
    session_id: row.session_id !== null ? row.session_id : parsedData.session_id,
    due_at: row.due_at !== null ? row.due_at : parsedData.due_at,
    expires_at: row.expires_at !== null ? row.expires_at : parsedData.expires_at,
    valid_from: row.valid_from !== null ? row.valid_from : parsedData.valid_from,
    valid_to: row.valid_to !== null ? row.valid_to : parsedData.valid_to,
    valid_to_exact:
      row.valid_to_exact !== undefined && row.valid_to_exact !== null
        ? Boolean(row.valid_to_exact)
        : parsedData.valid_to_exact !== undefined
        ? Boolean(parsedData.valid_to_exact)
        : undefined,
    src_ts: row.src_ts !== null && row.src_ts !== undefined ? row.src_ts : parsedData.src_ts,
    linked_memory_ids,
    supersedes_id: row.supersedes_id !== undefined && row.supersedes_id !== null ? row.supersedes_id : parsedData.supersedes_id,
    conflicts_with_id:
      row.conflicts_with_id !== undefined && row.conflicts_with_id !== null
        ? row.conflicts_with_id
        : parsedData.conflicts_with_id,
    mem_path: row.mem_path !== null ? row.mem_path : parsedData.mem_path,
    last_accessed_at: row.last_accessed_at !== null ? row.last_accessed_at : parsedData.last_accessed_at,
    access_count: row.access_count !== null ? row.access_count : parsedData.access_count,
    decay_score:
      typeof row.decay_score === "number"
        ? row.decay_score
        : typeof parsedData.decay_score === "number"
        ? parsedData.decay_score
        : 1.0,
    idempotency_key: row.idempotency_key !== undefined && row.idempotency_key !== null ? row.idempotency_key : parsedData.idempotency_key,
    content_hash: row.content_hash !== undefined && row.content_hash !== null ? row.content_hash : parsedData.content_hash,
    created_at: row.created_at || parsedData.created_at || new Date().toISOString(),
    updated_at: row.updated_at || parsedData.updated_at || new Date().toISOString(),
  };
}

/**
 * Issue #595: the `memories` insert shape — column list, placeholders and the
 * positional parameter mapping — lives in exactly one place. The normal write
 * path (`insertOrReplaceMemory`) and the empty-database hydration path
 * (`insertMemoriesBulk`) both build their SQL from these, so a column added to
 * one cannot silently go missing from the other.
 */
const MEMORY_INSERT_COLUMNS = [
  "id", "title", "content", "project", "type", "status", "salience", "reinforcement",
  "session_id", "due_at", "expires_at", "valid_from", "valid_to", "valid_to_exact", "src_ts", "linked_memory_ids",
  "supersedes_id", "conflicts_with_id",
  "mem_path", "last_accessed_at", "access_count", "decay_score", "idempotency_key", "content_hash", "data",
  "created_at", "updated_at",
] as const;

const MEMORY_INSERT_COLUMN_SQL = MEMORY_INSERT_COLUMNS.join(", ");
const MEMORY_INSERT_PLACEHOLDER_SQL = MEMORY_INSERT_COLUMNS.map(() => "?").join(", ");

/** One FTS row per memory. Statement text shared by both write paths. */
const MEMORY_FTS_INSERT_SQL = `INSERT INTO memories_fts (id, title, content, tags) VALUES (?, ?, ?, ?)`;

/** Positional bindings for {@link MEMORY_INSERT_COLUMNS}, in that exact order. */
function memoryInsertParams(entry: MemoryEntry): unknown[] {
  const supersedesId =
    entry.supersedes_id ??
    (typeof entry.supersedes === "string" ? entry.supersedes : Array.isArray(entry.supersedes) ? (entry.supersedes[0] ?? null) : null);
  const conflictsWithId =
    entry.conflicts_with_id ??
    (Array.isArray(entry.conflict_ids) ? (entry.conflict_ids[0] ?? null) : null);

  return [
    entry.id,
    entry.title,
    entry.content,
    entry.project,
    entry.type || "discovery",
    entry.status,
    typeof entry.salience === "number" ? entry.salience : null,
    typeof entry.reinforcement === "number" ? entry.reinforcement : null,
    entry.session_id ?? null,
    entry.due_at ?? null,
    entry.expires_at ?? null,
    entry.valid_from ?? null,
    entry.valid_to ?? null,
    entry.valid_to_exact ? 1 : 0,
    entry.src_ts ?? null,
    entry.linked_memory_ids ? JSON.stringify(entry.linked_memory_ids) : null,
    supersedesId,
    conflictsWithId,
    entry.mem_path ?? null,
    entry.last_accessed_at ?? null,
    typeof entry.access_count === "number" ? entry.access_count : null,
    typeof entry.decay_score === "number" ? entry.decay_score : 1.0,
    entry.idempotency_key ?? null,
    entry.content_hash ?? null,
    JSON.stringify(entry),
    entry.created_at,
    entry.updated_at,
  ];
}

/** Positional bindings for {@link MEMORY_FTS_INSERT_SQL} — index-time credential redaction (T-103). */
function memoryFtsInsertParams(entry: MemoryEntry): unknown[] {
  return [entry.id, redactSecrets(entry.title), redactSecrets(entry.content), (entry.tags ?? []).join(" ")];
}

/**
 * Compile a statement text once and hand back a repeating executor. The
 * `memories` insert and the FTS insert are executed thousands of times during a
 * cold open; re-running `db.run(sql, …)` per row re-parses and re-plans the
 * same SQL (and, on the `node:sqlite` driver, re-prepares it). Drivers that can
 * reuse a prepared handle expose `run()` on the `query()` result; the rest fall
 * back to `db.run`, which is still correct, just not free.
 */
function preparedWriter(db: SqliteDatabase, sql: string): (params: unknown[]) => void {
  const stmt = db.query(sql);
  if (stmt.run) return (params) => stmt.run!(params);
  return (params) => db.run(sql, params);
}

export function insertOrReplaceMemory(db: SqliteDatabase, entry: MemoryEntry): void {
  // Audit F1: SQLite's OR REPLACE resolves a UNIQUE conflict by DELETING the
  // conflicting row. With the unique index on idempotency_key, an unrelated
  // write that reuses a key erased the row holding it — including a GDPR
  // tombstone, which then vanished from the store entirely. Release the key
  // from any other row first: the colliding row must never be deleted.
  if (entry.idempotency_key) {
    db.run(`UPDATE memories SET idempotency_key = NULL WHERE idempotency_key = ? AND id <> ?`, [
      entry.idempotency_key,
      entry.id,
    ]);
  }

  // Audit F4: `deleted_at` is a COLUMN, not a field of MemoryEntry, so any
  // caller that reads a row and writes it back (readEntry's mirror merge is
  // the live one) silently clears the tombstone — a GDPR-erased memory
  // reappears. MemoryEntry cannot carry the marker, so the write path is the
  // only place that can enforce it: an existing tombstone is terminal unless
  // the caller explicitly restores.
  try {
    const tombstone = db
      .query("SELECT deleted_at FROM memories WHERE id = ?")
      .get([entry.id]) as { deleted_at?: string | null } | null;
    if (tombstone?.deleted_at) {
      const restore = (entry as { restore_tombstone?: boolean }).restore_tombstone === true;
      if (!restore) return;
    }
  } catch {
    // A read that cannot answer (closed or degraded handle) must not block a
    // legitimate write. The tombstone guard is fail-SAFE, not fail-closed:
    // the primary insert below still runs and reports its own error.
  }

  // Issue #410: a `no column named` catch here retried with a "legacy" INSERT that
  // still listed mem_path / last_accessed_at / access_count — the exact columns absent
  // on the databases the fallback existed for — so it could never succeed and only
  // masked the real SQLite error. openStore() migrates before any write, so no
  // supported shape needs it: let the original error propagate.
  //
  // Issue #595: statement text and bindings now come from the shared insert shape
  // above, so this path and the bulk hydration path cannot drift.
  db.run(
    `INSERT OR REPLACE INTO memories (${MEMORY_INSERT_COLUMN_SQL}) VALUES (${MEMORY_INSERT_PLACEHOLDER_SQL})`,
    memoryInsertParams(entry),
  );

  // Synchronize FTS5 virtual table with index-time credential redaction (T-103)
  try {
    db.run(`DELETE FROM memories_fts WHERE id = ?`, [entry.id]);
    db.run(MEMORY_FTS_INSERT_SQL, memoryFtsInsertParams(entry));
  } catch {}

  // T-020 (revised): move the read-cache generation on CONTENT writes only.
  bumpContentGeneration(db);
}

/**
 * Issue #595 — hydrate an **empty** database from its YAML mirror in bulk.
 *
 * Cold open for 2,000 entries spent 785 ms of its ~1.1 s in
 * `insertOrReplaceMemory` × 2,000. Every one of those calls paid for work an
 * empty database cannot need:
 *
 * - **no tombstone SELECT** — the caller has already established
 *   `SELECT count(*) FROM memories = 0`, so no row, and therefore no
 *   `deleted_at` marker, can exist for any id in the batch;
 * - **no per-row `DELETE FROM memories_fts`** — that delete exists only to
 *   replace an FTS row that is already there; here the FTS table is empty too;
 * - **plain `INSERT` instead of `INSERT OR REPLACE`** — the row cannot already
 *   exist, so there is nothing to replace and no REPLACE-to-DELETE churn across
 *   the table's indexes.
 *
 * What it deliberately keeps:
 * - the exact column list, placeholder list and positional bindings of
 *   `insertOrReplaceMemory` (shared constants/helpers above), so the two paths
 *   cannot drift;
 * - `redactSecrets` on FTS title/content (T-103) — the mirror is re-indexed with
 *   the same index-time redaction as a live write;
 * - ONE prepared statement per statement text: base rows are inserted first,
 *   then the FTS rows, both through `preparedWriter`;
 * - the FTS schema and tokenizer are untouched.
 *
 * **The caller owns the transaction.** This function never begins, commits or
 * rolls back — hydrate inside the caller's single `withTransaction`, so a
 * partially written mirror cannot leave half a database behind.
 *
 * **`idempotency_key` fallback.** An entry that carries a key goes through
 * `insertOrReplaceMemory` instead of the bulk statement. The unique index on
 * `idempotency_key` makes `INSERT OR REPLACE` resolve a key collision by
 * DELETING the row that holds the key (audit F1), and the normal path first
 * releases it (`UPDATE … SET idempotency_key = NULL WHERE idempotency_key = ?
 * AND id <> ?`) so the colliding row is never destroyed. Reimplementing that
 * release in bulk would duplicate the semantics that made it correct; keys are
 * rare in a mirror, so the handful of them can afford the normal path. The
 * caller is already in its transaction, so it is still one commit.
 *
 * @returns the number of entries written (base rows inserted).
 */
export function insertMemoriesBulk(db: SqliteDatabase, entries: MemoryEntry[]): number {
  if (entries.length === 0) return 0;

  // INSERT OR REPLACE was last-write-wins on a repeated id; a plain INSERT would
  // abort the hydration transaction instead. Collapse duplicates up front (last
  // occurrence wins) so a mirror whose files disagree about an id reaches the
  // same end state the per-row path did.
  const byId = new Map<string, MemoryEntry>();
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || entry.id.length === 0) continue;
    byId.set(entry.id, entry);
  }

  const plain: MemoryEntry[] = [];
  const keyed: MemoryEntry[] = [];
  for (const entry of byId.values()) {
    (entry.idempotency_key ? keyed : plain).push(entry);
  }

  if (plain.length > 0) {
    const insertBase = preparedWriter(
      db,
      `INSERT INTO memories (${MEMORY_INSERT_COLUMN_SQL}) VALUES (${MEMORY_INSERT_PLACEHOLDER_SQL})`,
    );
    for (const entry of plain) insertBase(memoryInsertParams(entry));

    // Base rows first, then their FTS rows (issue #595's ordering requirement).
    // Best-effort, exactly like the per-row path: a broken FTS table must not
    // lose the rows it already indexed.
    try {
      const insertFts = preparedWriter(db, MEMORY_FTS_INSERT_SQL);
      for (const entry of plain) insertFts(memoryFtsInsertParams(entry));
    } catch {}
  }

  for (const entry of keyed) insertOrReplaceMemory(db, entry);

  // One content-write bump for the whole batch: the generation exists to
  // invalidate list/read caches, and a hydration is a single content event.
  bumpContentGeneration(db);

  return byId.size;
}

/**
 * Content-write generation, keyed by database connection.
 *
 * T-020 used SQLite's `total_changes()`, which also counts the access-telemetry
 * UPDATE that every ranked query issues for its top results. The effect was
 * self-defeating: each query invalidated the list cache it had just filled, so
 * the next query re-read and re-parsed every row (measured at 2,000 entries:
 * 47ms per query with access recording, 26ms without). This counter moves only
 * when a memory row is written — the event the read cache actually cares about.
 *
 * `total_changes()` is per-connection, so another process's write never moved it
 * either; the memory-directory mtime guard still covers YAML drops.
 */
const dbContentGeneration = new WeakMap<SqliteDatabase, number>();

export function getContentGeneration(db: SqliteDatabase): number {
  return dbContentGeneration.get(db) ?? 0;
}

function bumpContentGeneration(db: SqliteDatabase): void {
  dbContentGeneration.set(db, getContentGeneration(db) + 1);
}

export function getMemoryById(db: SqliteDatabase, id: string): MemoryEntry | null {
  const row = db.query<DbMemoryRow>(`SELECT * FROM memories WHERE id = ? LIMIT 1`).get([id]);
  if (!row) return null;
  return rowToMemoryEntry(row);
}

/**
 * Issue #502: batch id lookup for the opt-in candidate prefilter.
 *
 * The prefilter derives a bounded id set from FTS5/vec0, so the rest of the
 * pipeline needs only *those* rows — one `IN (...)` query instead of a
 * full-table scan. Chunked because SQLite caps host parameters (999 by
 * default) and the over-fetch window can exceed that. Tombstoned rows are
 * excluded here, matching `list()`'s tombstone gate, so a candidate id that
 * outlives its row (vec0 is derived data) never re-enters the page.
 */
export function getMemoriesByIds(db: SqliteDatabase, ids: string[]): MemoryEntry[] {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
  if (unique.length === 0) return [];

  const CHUNK = 500;
  const rows: DbMemoryRow[] = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    try {
      rows.push(
        ...db
          .query<DbMemoryRow>(
            `SELECT * FROM memories WHERE id IN (${placeholders}) AND (deleted_at IS NULL OR deleted_at = '')`,
          )
          .all(chunk),
      );
    } catch {
      // A driver without the column (or a transient error) degrades to "no
      // candidates"; the caller then falls back to the full-store path.
      return rows.map(rowToMemoryEntry);
    }
  }
  return rows.map(rowToMemoryEntry);
}

export function getMemoryByIdempotencyKey(db: SqliteDatabase, key: string): MemoryEntry | null {
  try {
    const row = db.query<DbMemoryRow>(`SELECT * FROM memories WHERE idempotency_key = ? AND (deleted_at IS NULL OR deleted_at = '') LIMIT 1`).get([key]);
    if (!row) return null;
    return rowToMemoryEntry(row);
  } catch {
    return null;
  }
}

export function getMemoryByContentHash(db: SqliteDatabase, hash: string, project?: string): MemoryEntry | null {
  try {
    let sql = `SELECT * FROM memories WHERE content_hash = ? AND (deleted_at IS NULL OR deleted_at = '')`;
    const params: unknown[] = [hash];
    if (project) {
      sql += ` AND project = ?`;
      params.push(project);
    }
    sql += ` LIMIT 1`;
    const row = db.query<DbMemoryRow>(sql).get(params);
    if (!row) return null;
    return rowToMemoryEntry(row);
  } catch {
    return null;
  }
}

export function listMemories(
  db: SqliteDatabase,
  filters?: { project?: string; type?: string; status?: string },
): MemoryEntry[] {
  let sql = `SELECT * FROM memories`;
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters?.project) {
    conditions.push(`project = ?`);
    params.push(filters.project);
  }
  if (filters?.type) {
    conditions.push(`type = ?`);
    params.push(filters.type);
  }
  if (filters?.status) {
    conditions.push(`status = ?`);
    params.push(filters.status);
  }

  if (conditions.length > 0) {
    sql += ` WHERE ` + conditions.join(` AND `);
  }
  sql += ` ORDER BY updated_at DESC`;

  const rows = db.query<DbMemoryRow>(sql).all(params.length > 0 ? params : undefined);
  return rows.map(rowToMemoryEntry);
}











/**
 * T-060: Safely escapes and quotes an individual FTS5 token.
 * Internal double quotes are escaped as `""`, and the token is enclosed in double quotes with prefix match `*`.
 */
export function escapeFtsToken(token: string): string {
  if (!token || typeof token !== "string") return "";
  const clean = token.replace(/[\x00-\x1F\x7F]/g, "").trim();
  if (!clean) return "";
  const escaped = clean.replace(/"/g, '""');
  return `"${escaped}"*`;
}

/**
 * T-060: Builds a syntax-safe FTS5 query string from user/agent input.
 * Strips hostile operators and constructs quoted phrase/prefix terms combined with OR.
 */
export function buildSafeFtsQuery(rawQuery: string): string {
  if (!rawQuery || typeof rawQuery !== "string") return "";

  const rawTokens = rawQuery
    .replace(/[(){}[\]:^~*+]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => {
      if (!t) return false;
      const lower = t.toLowerCase();
      if (lower === "and" || lower === "or" || lower === "not" || lower.startsWith("near/")) {
        return false;
      }
      return true;
    });

  if (rawTokens.length === 0) return "";

  const terms = rawTokens
    .map(escapeFtsToken)
    .filter((t) => t.length > 0);

  return terms.join(" OR ");
}

export interface FtsSearchHit {
  entry: MemoryEntry;
  rank: number;
}

export type FtsSearchHits = FtsSearchHit[] & {
  degraded?: boolean;
  error?: string;
  hidden_count?: number;
};

/**
 * High-speed BM25 full-text search directly inside SQLite using FTS5.
 * Sanitizes and safely escapes all query tokens (T-060) and surfaces degraded status (T-312).
 * Implements hidden-count-aware over-fetch (T-096) so superseded/inactive memories do not starve limit.
 */
export function searchMemoriesFts(
  db: SqliteDatabase,
  query: string,
  filters?: {
    project?: string;
    type?: string;
    status?: string;
    limit?: number;
    includeSuperseded?: boolean;
    /** T-405: include conflicted rows in FTS results (excluded by default). */
    includeConflicted?: boolean;
    overfetch?: boolean;
  },
): FtsSearchHits {
  const terms = buildSafeFtsQuery(query);
  if (!terms) {
    const empty: FtsSearchHits = [];
    empty.degraded = false;
    empty.hidden_count = 0;
    return empty;
  }

  let sql = `
    SELECT m.*, bm25(memories_fts) as rank
    FROM memories_fts f
    JOIN memories m ON f.id = m.id
    WHERE memories_fts MATCH ?
  `;
  const conditions: string[] = [];
  const params: unknown[] = [terms];

  // Exclude tombstoned rows if column exists
  try {
    const cols = db.query<{ name: string }>(`PRAGMA table_info(memories)`).all().map((c) => c.name);
    if (cols.includes("deleted_at")) {
      conditions.push(`(m.deleted_at IS NULL OR m.deleted_at = '')`);
    }
  } catch {}

  if (filters?.project) {
    conditions.push(`m.project = ?`);
    params.push(filters.project);
  }
  if (filters?.type) {
    conditions.push(`m.type = ?`);
    params.push(filters.type);
  }
  if (filters?.status) {
    conditions.push(`m.status = ?`);
    params.push(filters.status);
  }

  if (conditions.length > 0) {
    sql += ` AND ` + conditions.join(` AND `);
  }
  sql += ` ORDER BY rank ASC`;

  // Hidden-count-aware over-fetch: if limit is requested and superseded rows should be filtered out,
  // query an over-fetch buffer so active results fill the requested limit.
  const targetLimit = filters?.limit;
  if (targetLimit) {
    // Overfetch whenever any post-fetch hide-gate can still remove rows: an
    // explicit status filter owns the window (its caller asked for the status),
    // otherwise both lifecycle gates must be fully open. The connective is OR
    // — includeSuperseded alone does not disarm the conflicted gate, and vice
    // versa (T-405: sibling-gate truncation, critic round 1).
    const shouldOverfetch =
      filters?.overfetch !== false &&
      !filters?.status &&
      (!filters?.includeSuperseded || !filters?.includeConflicted);
    const fetchLimit = shouldOverfetch ? Math.min(500, Math.max(targetLimit * 2, targetLimit + 10)) : targetLimit;
    sql += ` LIMIT ?`;
    params.push(fetchLimit);
  }

  try {
    const rows = db.query<DbMemoryRow & { rank: number }>(sql).all(params);
    let hidden_count = 0;
    const activeHits: FtsSearchHit[] = [];

    for (const r of rows) {
      const entry = rowToMemoryEntry(r);
      if (!filters?.includeSuperseded && !filters?.status && (entry.status === "superseded" || entry.status === "rejected")) {
        hidden_count++;
        continue;
      }
      // T-405: conflicted rows count as hidden prompt material, not results
      if (!filters?.includeConflicted && !filters?.status && entry.status === "conflicted") {
        hidden_count++;
        continue;
      }
      activeHits.push({ entry, rank: r.rank });
    }

    const finalHits = targetLimit ? activeHits.slice(0, targetLimit) : activeHits;
    const results: FtsSearchHits = finalHits as FtsSearchHits;
    results.degraded = false;
    results.hidden_count = hidden_count;
    return results;
  } catch (err) {
    // T-312: Surface FTS failure with loud log and degraded: true signal instead of silent swallow
    const errorMsg = err instanceof Error ? err.message : String(err);
    // Fix #457: the query is attacker-controlled text and may hold a credential,
    // so it never reaches the log verbatim — redact secrets, strip control
    // characters (log injection via CRLF/ANSI) and bound the echoed length.
    const loggedQuery = redactSecrets(query).replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 200);
    console.error(`[FTS5_DEGRADED] FTS query execution failed for "${loggedQuery}": ${redactSecrets(errorMsg)}`);
    const empty: FtsSearchHits = [];
    empty.degraded = true;
    empty.error = errorMsg;
    empty.hidden_count = 0;
    return empty;
  }
}

// ---------------------------------------------------------------------------
// T-086: keep-both conflicts table (never delete)
// ---------------------------------------------------------------------------

export interface DbConflictRow {
  id: string;
  memory_a_id: string;
  memory_b_id: string;
  status: string;
  conflict_type: string;
  confidence: number;
  reason: string | null;
  detected_at: string;
  resolved_at: string | null;
  resolution_strategy: string | null;
  resolved_by: string | null;
  data: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConflictRecord {
  id: string;
  memory_a_id: string;
  memory_b_id: string;
  status: "open" | "resolved" | "acknowledged";
  conflict_type: string;
  confidence: number;
  reason?: string;
  detected_at: string;
  resolved_at?: string;
  resolution_strategy?: string;
  resolved_by?: string;
  data?: Record<string, any>;
  created_at: string;
  updated_at: string;
}

function rowToConflictRecord(row: DbConflictRow): ConflictRecord {
  let parsedData: Record<string, any> | undefined;
  if (row.data) {
    try {
      parsedData = JSON.parse(row.data);
    } catch {}
  }
  return {
    id: row.id,
    memory_a_id: row.memory_a_id,
    memory_b_id: row.memory_b_id,
    status: row.status as "open" | "resolved" | "acknowledged",
    conflict_type: row.conflict_type,
    confidence: row.confidence,
    reason: row.reason ?? undefined,
    detected_at: row.detected_at,
    resolved_at: row.resolved_at ?? undefined,
    resolution_strategy: row.resolution_strategy ?? undefined,
    resolved_by: row.resolved_by ?? undefined,
    data: parsedData,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function insertOrUpdateConflict(db: SqliteDatabase, conflict: ConflictRecord): void {
  const existing = getConflictById(db, conflict.id);
  const now = new Date().toISOString();
  if (existing) {
    db.run(
      `UPDATE conflicts SET
        status = ?,
        conflict_type = ?,
        confidence = ?,
        reason = ?,
        resolved_at = ?,
        resolution_strategy = ?,
        resolved_by = ?,
        data = ?,
        updated_at = ?
       WHERE id = ?`,
      [
        conflict.status,
        conflict.conflict_type,
        conflict.confidence,
        conflict.reason ?? null,
        conflict.resolved_at ?? null,
        conflict.resolution_strategy ?? null,
        conflict.resolved_by ?? null,
        conflict.data ? JSON.stringify(conflict.data) : null,
        conflict.updated_at || now,
        conflict.id,
      ]
    );
  } else {
    db.run(
      `INSERT INTO conflicts (
        id, memory_a_id, memory_b_id, status, conflict_type, confidence,
        reason, detected_at, resolved_at, resolution_strategy, resolved_by,
        data, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        conflict.id,
        conflict.memory_a_id,
        conflict.memory_b_id,
        conflict.status,
        conflict.conflict_type,
        conflict.confidence,
        conflict.reason ?? null,
        conflict.detected_at,
        conflict.resolved_at ?? null,
        conflict.resolution_strategy ?? null,
        conflict.resolved_by ?? null,
        conflict.data ? JSON.stringify(conflict.data) : null,
        conflict.created_at || now,
        conflict.updated_at || now,
      ]
    );
  }
}

export function getConflictById(db: SqliteDatabase, id: string): ConflictRecord | null {
  const row = db.query<DbConflictRow>(`SELECT * FROM conflicts WHERE id = ?`).get([id]);
  if (!row) return null;
  return rowToConflictRecord(row);
}

export function findConflictBetween(
  db: SqliteDatabase,
  memoryA: string,
  memoryB: string,
): ConflictRecord | null {
  const row = db
    .query<DbConflictRow>(
      `SELECT * FROM conflicts
       WHERE (memory_a_id = ? AND memory_b_id = ?)
          OR (memory_a_id = ? AND memory_b_id = ?)
       ORDER BY detected_at DESC
       LIMIT 1`,
    )
    .get([memoryA, memoryB, memoryB, memoryA]);
  if (!row) return null;
  return rowToConflictRecord(row);
}

export function listConflictsFromDb(
  db: SqliteDatabase,
  options?: { status?: string; memoryId?: string; limit?: number },
): ConflictRecord[] {
  let sql = `SELECT * FROM conflicts`;
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (options?.status) {
    conditions.push(`status = ?`);
    params.push(options.status);
  }
  if (options?.memoryId) {
    conditions.push(`(memory_a_id = ? OR memory_b_id = ?)`);
    params.push(options.memoryId, options.memoryId);
  }
  if (conditions.length > 0) {
    sql += ` WHERE ` + conditions.join(" AND ");
  }
  sql += ` ORDER BY detected_at DESC`;
  if (options?.limit && options.limit > 0) {
    sql += ` LIMIT ?`;
    params.push(options.limit);
  }

  const rows = db.query<DbConflictRow>(sql).all(params);
  return rows.map(rowToConflictRecord);
}

/**
 * T-099 / #504: Raw database row representing a fact provenance assertion.
 * `valid_from` / `valid_to` are the assertion's validity window: an open assertion has
 * `valid_to === null` and is the current belief for its `(entity, relation, target)` triple.
 */
export interface FactProvenanceRow {
  id: string;
  memory_id: string;
  entity: string;
  relation: string;
  target: string;
  scope: string;
  source: string | null;
  session_id: string | null;
  confidence: number | null;
  data: string | null;
  created_at: string;
  valid_from?: string | null;
  valid_to?: string | null;
}

/**
 * T-099 / #504: Appends an assertion for a canonical triple.
 *
 * A fact may be re-asserted — Graphiti-style edges carry `valid_at`/`invalid_at`, so a
 * relationship can be superseded. Instead of the old `INSERT OR IGNORE` (which silently
 * dropped every re-assertion because of the unique triple index), this closes the previous
 * open assertion at the new assertion's timestamp and inserts the new row as the open one.
 *
 * The close+insert runs inside a SAVEPOINT: atomic (a crash cannot leave two open rows), and
 * composable — `recordFactProvenance` is itself called inside `withTransaction`, and a bare
 * `BEGIN` there would fail and silently drop the write.
 *
 * `created_at` is the table's assertion timestamp, so `valid_from = created_at` on insert.
 *
 * Re-saving an entry re-runs this with byte-identical provenance (`propose` → `confirm` saves
 * twice), so an open assertion that already carries exactly this record is left alone: only a
 * genuine re-assertion — a different value, memory or source — opens a new window.
 */
export function insertFactProvenance(
  db: SqliteDatabase,
  record: {
    id: string;
    memory_id: string;
    entity: string;
    relation: string;
    target: string;
    scope?: string;
    source?: string;
    session_id?: string;
    confidence?: number;
    data?: string;
    created_at?: string;
  },
): boolean {
  const savepoint = `fp_assert_${Math.random().toString(36).slice(2, 10)}`;
  try {
    const scope = record.scope ?? "global";
    const confidence = record.confidence ?? 1.0;
    const createdAt = record.created_at ?? new Date().toISOString();
    const source = record.source ?? null;
    const sessionId = record.session_id ?? null;
    const data = record.data ?? null;

    db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const openRows = db
        .query<{
          memory_id: string;
          scope: string;
          source: string | null;
          session_id: string | null;
          confidence: number | null;
          data: string | null;
        }>(
          `SELECT memory_id, scope, source, session_id, confidence, data
           FROM fact_provenance
           WHERE entity = ? AND relation = ? AND target = ? AND valid_to IS NULL`,
        )
        .all([record.entity, record.relation, record.target]);

      const unchanged =
        openRows.length === 1 &&
        openRows[0].memory_id === record.memory_id &&
        openRows[0].scope === scope &&
        (openRows[0].source ?? null) === source &&
        (openRows[0].session_id ?? null) === sessionId &&
        (openRows[0].confidence ?? 1.0) === confidence &&
        (openRows[0].data ?? null) === data;

      if (!unchanged) {
        // Supersede every assertion still open for this triple (normally exactly one).
        db.run(
          `UPDATE fact_provenance SET valid_to = ?
           WHERE entity = ? AND relation = ? AND target = ? AND valid_to IS NULL`,
          [createdAt, record.entity, record.relation, record.target],
        );
        db.run(
          `INSERT INTO fact_provenance (id, memory_id, entity, relation, target, scope, source, session_id, confidence, data, created_at, valid_from, valid_to)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            record.id,
            record.memory_id,
            record.entity,
            record.relation,
            record.target,
            scope,
            source,
            sessionId,
            confidence,
            data,
            createdAt,
            createdAt,
          ],
        );
      }
      db.exec(`RELEASE ${savepoint}`);
    } catch (err) {
      try {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      } catch {}
      throw err;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * T-099 / #504: Resolve the *current* assertion for a canonical triple.
 *
 * Current = the latest row with `valid_to IS NULL`; if no row is open (e.g. a store whose
 * assertions were all closed by an external writer), the latest assertion by timestamp.
 * `rowid` breaks ties so two assertions recorded in the same millisecond still resolve to
 * the most recently inserted one. History stays readable through `listFactProvenanceRows`.
 */
export function getFactProvenanceRow(
  db: SqliteDatabase,
  entity: string,
  relation: string,
  target: string,
): FactProvenanceRow | null {
  try {
    const row = db
      .query<FactProvenanceRow>(
        `SELECT * FROM fact_provenance
         WHERE entity = ? AND relation = ? AND target = ?
         ORDER BY (valid_to IS NULL) DESC, created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get([entity, relation, target]);
    return row ?? null;
  } catch {
    return null;
  }
}

/**
 * T-099 / #504: List fact provenance assertions matching optional filters, oldest first.
 *
 * This is the **history** reader — it deliberately returns every assertion, closed or open,
 * because provenance is an append-only audit trail. Callers that want the current belief for
 * a triple must use `getFactProvenanceRow`, which resolves to the open row.
 */
export function listFactProvenanceRows(
  db: SqliteDatabase,
  filters: { memory_id?: string; entity?: string; relation?: string; target?: string; scope?: string } = {},
): FactProvenanceRow[] {
  try {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.memory_id) {
      conditions.push("memory_id = ?");
      params.push(filters.memory_id);
    }
    if (filters.entity) {
      conditions.push("entity = ?");
      params.push(filters.entity);
    }
    if (filters.relation) {
      conditions.push("relation = ?");
      params.push(filters.relation);
    }
    if (filters.target) {
      conditions.push("target = ?");
      params.push(filters.target);
    }
    if (filters.scope) {
      conditions.push("scope = ?");
      params.push(filters.scope);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT * FROM fact_provenance ${where} ORDER BY created_at ASC`;
    return db.query<FactProvenanceRow>(sql).all(params);
  } catch {
    return [];
  }
}


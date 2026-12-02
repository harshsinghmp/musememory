/**
 * The memory-row write contract: every statement that writes a `memories` row
 * (and its `memories_fts` companion row) is built here, once.
 *
 * Why this module exists
 * ----------------------
 * The normal write path (`putMemory`) and the empty-database hydration path
 * (`putMemoriesBulk`) lived in `src/sqlite.ts` beside the read, migration-shaped
 * and diagnostics helpers. They already shared a column list, placeholder list
 * and positional binding mapping (issue #595) so a column added to one could not
 * silently go missing from the other; nothing, however, stopped a third writer —
 * or an edit to one of the two — from re-deriving that shape. The builder below
 * is now the only place a `memories` insert statement is produced, and
 * `src/sqlite.ts` re-exports the two writers under their original names
 * (`insertOrReplaceMemory`, `insertMemoriesBulk`), so no caller changes.
 *
 * **Behaviour is unchanged.** The statements, the positional bindings, the audit
 * F1 unique-key release, the audit F4 tombstone guard, the #410 fail-loud error
 * propagation, the T-103 index-time FTS redaction, the #595 bulk ordering and the
 * T-020 content-generation bump are the same lines they were, moved.
 *
 * The content-write generation counter lives here too: these two writers are its
 * only movers, and keeping it beside them is what lets `sqlite.ts` depend on this
 * module one-way (no import cycle). `getContentGeneration` is re-exported from
 * `src/sqlite.ts` unchanged.
 *
 * **Still outside the contract.** Modules that issue their own `memories` /
 * derived-table SQL directly: `optimize`, `outbox`, the sidecar tables, the
 * `vec-index`/`memory_vec` path, `retrieval`/`embedders` and `migrate`. They are
 * tracked in the extraction issue, not covered by this module yet.
 */
import type { MemoryEntry } from "../types.ts";
import { redactSecrets } from "../secrets.ts";
import type { SqliteDatabase } from "../sqlite.ts";

/**
 * Issue #595: the `memories` insert shape — column list, placeholders and the
 * positional parameter mapping — lives in exactly one place. The normal write
 * path (`putMemory`) and the empty-database hydration path (`putMemoriesBulk`)
 * both build their SQL from these, so a column added to one cannot silently go
 * missing from the other.
 */
export const MEMORY_COLUMNS = [
  "id", "title", "content", "project", "type", "status", "salience", "reinforcement",
  "session_id", "due_at", "expires_at", "valid_from", "valid_to", "valid_to_exact", "src_ts", "linked_memory_ids",
  "supersedes_id", "conflicts_with_id",
  "mem_path", "last_accessed_at", "access_count", "decay_score", "idempotency_key", "content_hash", "data",
  "created_at", "updated_at",
] as const;

const MEMORY_COLUMN_SQL = MEMORY_COLUMNS.join(", ");
const MEMORY_PLACEHOLDER_SQL = MEMORY_COLUMNS.map(() => "?").join(", ");

/**
 * The one statement builder. Both writers come through here, so the only thing
 * that can differ between them is the conflict policy (and, in bulk, that the
 * handle is prepared once — see {@link preparedWriter}).
 */
function memoryInsertSql(verb: "INSERT" | "INSERT OR REPLACE"): string {
  return `${verb} INTO memories (${MEMORY_COLUMN_SQL}) VALUES (${MEMORY_PLACEHOLDER_SQL})`;
}

const MEMORY_INSERT_SQL = memoryInsertSql("INSERT");
const MEMORY_INSERT_OR_REPLACE_SQL = memoryInsertSql("INSERT OR REPLACE");

/** One FTS row per memory. Statement text shared by both write paths. */
const MEMORY_FTS_INSERT_SQL = `INSERT INTO memories_fts (id, title, content, tags) VALUES (?, ?, ?, ?)`;

/** Positional bindings for {@link MEMORY_COLUMNS}, in that exact order. */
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

export function putMemory(db: SqliteDatabase, entry: MemoryEntry): void {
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
  db.run(MEMORY_INSERT_OR_REPLACE_SQL, memoryInsertParams(entry));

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
 *   `putMemory` (shared builder above), so the two paths cannot drift;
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
 * `putMemory` instead of the bulk statement. The unique index on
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
export function putMemoriesBulk(db: SqliteDatabase, entries: MemoryEntry[]): number {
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
    const insertBase = preparedWriter(db, MEMORY_INSERT_SQL);
    for (const entry of plain) insertBase(memoryInsertParams(entry));

    // Base rows first, then their FTS rows (issue #595's ordering requirement).
    // Best-effort, exactly like the per-row path: a broken FTS table must not
    // lose the rows it already indexed.
    try {
      const insertFts = preparedWriter(db, MEMORY_FTS_INSERT_SQL);
      for (const entry of plain) insertFts(memoryFtsInsertParams(entry));
    } catch {}
  }

  for (const entry of keyed) putMemory(db, entry);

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

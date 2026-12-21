/**
 * T-625: evidence case files.
 *
 * Keeps observations (evidence) and conclusion (interpretation) strictly
 * separate — never merged and never auto-summarized. Only explicitly supplied
 * memory IDs are linked; linked entries are protected from `deleteEntry` and
 * `optimize` pruning. Exports redact secrets and strip control sequences.
 */
import type { Store } from "../store.ts";
import { redactSecrets } from "../secrets.ts";

export type CaseStatus = "open" | "resolved" | "closed";

const VALID_STATUSES: ReadonlySet<string> = new Set(["open", "resolved", "closed"]);
const ALLOWED_TRANSITIONS: Record<CaseStatus, ReadonlySet<CaseStatus>> = {
  open: new Set(["open", "resolved", "closed"]),
  resolved: new Set(["resolved", "closed"]),
  closed: new Set(["closed"]),
};

export interface CaseFileRow {
  id: number;
  title: string;
  memory_ids: string[];
  observations: string;
  conclusion: string;
  unresolved: string;
  status: CaseStatus;
  created_at: string;
  updated_at: string;
}

interface RawCaseRow {
  id: number;
  title: string;
  memory_ids: string;
  observations: string;
  conclusion: string;
  unresolved: string;
  status: CaseStatus;
  created_at: string;
  updated_at: string;
}

function hydrate(row: RawCaseRow): CaseFileRow {
  let memoryIds: string[] = [];
  try {
    const parsed = JSON.parse(row.memory_ids);
    if (Array.isArray(parsed)) memoryIds = parsed.map(String);
  } catch {}
  return {
    id: row.id,
    title: row.title,
    memory_ids: memoryIds,
    observations: row.observations,
    conclusion: row.conclusion,
    unresolved: row.unresolved,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function stripControlSequences(text: string): string {
  // Remove ANSI CSI/OSC escape sequences and C0/C1 controls except newline & tab.
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}

function safeField(text: string): string {
  return redactSecrets(stripControlSequences(String(text ?? "")));
}

function fenceBlock(text: string): string {
  const safe = safeField(text);
  const longest = Math.max(2, ...(safe.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${safe}\n${fence}`;
}

export function createCaseFile(
  store: Store,
  input: {
    title: string;
    memoryIds: string[];
    observations: string;
    conclusion: string;
    unresolved?: string;
    status?: CaseStatus;
    now?: Date;
  },
): CaseFileRow {
  if (!store.db) throw new Error("SQLite store unavailable");
  const title = input.title.trim();
  if (!title) throw new Error("case title is required");
  const status = input.status ?? "open";
  if (!VALID_STATUSES.has(status)) {
    throw new Error(`invalid case status "${status}" (expected open | resolved | closed)`);
  }
  const memoryIds = [...new Set(input.memoryIds.map((id) => id.trim()).filter(Boolean))];
  const observations = String(input.observations ?? "");
  const conclusion = String(input.conclusion ?? "");
  const unresolved = String(input.unresolved ?? "");
  const nowIso = (input.now ?? new Date()).toISOString();

  store.db.run(
    `INSERT INTO cases (title, memory_ids, observations, conclusion, unresolved, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [title, JSON.stringify(memoryIds), observations, conclusion, unresolved, status, nowIso, nowIso],
  );
  const created = store.db
    .query<RawCaseRow>(`SELECT * FROM cases WHERE id = last_insert_rowid()`)
    .get()!;
  return hydrate(created);
}

export function listCaseFiles(store: Store, status?: CaseStatus): CaseFileRow[] {
  if (!store.db) return [];
  try {
    const rows = status
      ? store.db.query<RawCaseRow>(`SELECT * FROM cases WHERE status = ? ORDER BY id ASC`).all([status])
      : store.db.query<RawCaseRow>(`SELECT * FROM cases ORDER BY id ASC`).all();
    return rows.map(hydrate);
  } catch {
    return [];
  }
}

export function getCaseFile(store: Store, id: number): CaseFileRow | null {
  if (!store.db) return null;
  try {
    const row = store.db.query<RawCaseRow>(`SELECT * FROM cases WHERE id = ?`).get([id]);
    return row ? hydrate(row) : null;
  } catch {
    return null;
  }
}

export function transitionCaseStatus(
  store: Store,
  id: number,
  nextStatus: CaseStatus,
  now: Date = new Date(),
): CaseFileRow {
  if (!store.db) throw new Error("SQLite store unavailable");
  if (!VALID_STATUSES.has(nextStatus)) {
    throw new Error(`invalid case status "${nextStatus}" (expected open | resolved | closed)`);
  }
  const existing = getCaseFile(store, id);
  if (!existing) throw new Error(`case not found: ${id}`);
  if (!ALLOWED_TRANSITIONS[existing.status].has(nextStatus)) {
    throw new Error(`invalid status transition: ${existing.status} -> ${nextStatus}`);
  }
  const nowIso = now.toISOString();
  store.db.run(`UPDATE cases SET status = ?, updated_at = ? WHERE id = ?`, [nextStatus, nowIso, id]);
  return getCaseFile(store, id)!;
}

/** Return case IDs referencing `memoryId` across all case statuses. */
export function findLinkedCaseIds(store: Store, memoryId: string): number[] {
  if (!store.db || !memoryId) return [];
  try {
    const rows = store.db.query<{ id: number; memory_ids: string }>(`SELECT id, memory_ids FROM cases`).all();
    const ids: number[] = [];
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.memory_ids);
        if (Array.isArray(parsed) && parsed.includes(memoryId)) ids.push(r.id);
      } catch {}
    }
    return ids;
  } catch {
    return [];
  }
}

export function isMemoryLinkedToAnyCase(store: Store, memoryId: string): boolean {
  return findLinkedCaseIds(store, memoryId).length > 0;
}

export function exportCaseFile(
  store: Store,
  id: number,
  format: "json" | "markdown" = "json",
): string {
  const row = getCaseFile(store, id);
  if (!row) throw new Error(`case not found: ${id}`);

  if (format === "markdown") {
    const parts: string[] = [
      `# Case #${row.id}: ${safeField(row.title)}`,
      "",
      `- **Status**: ${row.status}`,
      `- **Linked memories**: ${row.memory_ids.length > 0 ? row.memory_ids.join(", ") : "(none)"}`,
      `- **Created**: ${row.created_at}`,
      `- **Updated**: ${row.updated_at}`,
      "",
      "## Observations (Evidence)",
      fenceBlock(row.observations),
      "",
      "## Conclusion (Interpretation)",
      fenceBlock(row.conclusion),
      "",
      "## Unresolved",
      fenceBlock(row.unresolved || "(none)"),
    ];
    return parts.join("\n");
  }

  return JSON.stringify(
    {
      id: row.id,
      title: safeField(row.title),
      status: row.status,
      memory_ids: row.memory_ids,
      observations: safeField(row.observations),
      conclusion: safeField(row.conclusion),
      unresolved: safeField(row.unresolved),
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
    null,
    2,
  );
}

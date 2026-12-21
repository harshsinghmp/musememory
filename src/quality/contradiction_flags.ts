/**
 * T-619: reviewable contradiction flags.
 *
 * A fuzzy lexical heuristic (`>= 2` shared distinct content terms plus differing
 * negation cues) proposes a reviewable flag in `contradiction_flags` without
 * ever mutating, overwriting, or deleting either memory row.
 *
 * Output always states the heuristic's limits: it is a review queue signal,
 * never a truth claim. Confirm/reject are idempotent and canonical pair order
 * makes the check strictly order-independent.
 */
import type { Store } from "../store.ts";
import { get } from "../store.ts";
import type { MemoryEntry } from "../types.ts";

export type ContradictionFlagStatus = "pending" | "confirmed" | "rejected";

export const HEURISTIC_LIMIT_NOTE =
  "heuristic only (>= 2 shared terms + differing negation cues); not a truth claim — review both records directly.";

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "have", "has", "had", "will", "would", "could", "should", "into", "when",
  "where", "what", "which", "their", "there", "then", "than", "about", "after",
  "before", "over", "under", "between", "through", "during", "also", "only",
  "each", "very", "just", "more", "most", "some", "such", "been", "being",
  "use", "used", "using", "set", "get", "put",
]);

const NEGATION_CUES = new Set([
  "not", "never", "no", "none", "without", "avoid", "cannot", "cant", "can't",
  "dont", "don't", "do_not", "disable", "disabled", "forbid", "forbidden",
  "disallowed", "false", "off", "stop", "remove", "removed",
]);

export interface ContradictionFlagRow {
  id: number;
  id_a: string;
  id_b: string;
  status: ContradictionFlagStatus;
  shared_terms: string[];
  negation_differs: boolean;
  reason: string;
  created_at: string;
  reviewed_at: string | null;
}

interface RawFlagRow {
  id: number;
  id_a: string;
  id_b: string;
  status: ContradictionFlagStatus;
  shared_terms: string;
  negation_differs: number;
  reason: string;
  created_at: string;
  reviewed_at: string | null;
}

function hydrate(row: RawFlagRow): ContradictionFlagRow {
  let shared: string[] = [];
  try {
    const parsed = JSON.parse(row.shared_terms);
    if (Array.isArray(parsed)) shared = parsed.map(String);
  } catch {}
  return {
    id: row.id,
    id_a: row.id_a,
    id_b: row.id_b,
    status: row.status,
    shared_terms: shared,
    negation_differs: row.negation_differs === 1,
    reason: row.reason,
    created_at: row.created_at,
    reviewed_at: row.reviewed_at,
  };
}

function extractTermsAndNegation(entry: MemoryEntry): { terms: Set<string>; negated: boolean } {
  const raw = `${entry.title} ${entry.content}`.toLowerCase();
  const words = raw.match(/[a-z0-9_']+/g) ?? [];
  const terms = new Set<string>();
  let negated = false;
  for (const w of words) {
    if (NEGATION_CUES.has(w)) {
      negated = true;
      continue;
    }
    const clean = w.replace(/^'+|'+$/g, "");
    if (clean.length >= 3 && !STOP_WORDS.has(clean)) {
      terms.add(clean);
    }
  }
  return { terms, negated };
}

/** Order-independent lexical contradiction heuristic. */
export function evaluateContradictionHeuristic(
  a: MemoryEntry,
  b: MemoryEntry,
): { sharedTerms: string[]; negationDiffers: boolean; suspicious: boolean; reason: string } {
  const left = extractTermsAndNegation(a);
  const right = extractTermsAndNegation(b);
  const sharedTerms = [...left.terms].filter((t) => right.terms.has(t)).sort();
  const negationDiffers = left.negated !== right.negated;
  const suspicious = sharedTerms.length >= 2 && negationDiffers;
  const reason = suspicious
    ? `heuristic: ${sharedTerms.length} shared terms (${sharedTerms.slice(0, 8).join(", ")}), negation differs`
    : `heuristic: ${sharedTerms.length} shared terms, negation ${negationDiffers ? "differs" : "matches"} (below flag threshold)`;
  return { sharedTerms, negationDiffers, suspicious, reason };
}

export function flagContradictionPair(
  store: Store,
  idFirst: string,
  idSecond: string,
  now: Date = new Date(),
): {
  flag: ContradictionFlagRow;
  entryA: MemoryEntry;
  entryB: MemoryEntry;
  created: boolean;
  note: string;
} {
  if (!store.db) throw new Error("SQLite store unavailable");
  const first = get(store, idFirst);
  const second = get(store, idSecond);
  if (!first) throw new Error(`memory not found: ${idFirst}`);
  if (!second) throw new Error(`memory not found: ${idSecond}`);
  if (first.id === second.id) throw new Error("cannot compare a memory against itself");

  const [idA, idB] = [first.id, second.id].sort();
  const entryA = idA === first.id ? first : second;
  const entryB = idB === second.id ? second : first;
  const existing = store.db
    .query<RawFlagRow>(`SELECT * FROM contradiction_flags WHERE id_a = ? AND id_b = ?`)
    .get([idA, idB]);

  if (existing) {
    return {
      flag: hydrate(existing),
      entryA,
      entryB,
      created: false,
      note: HEURISTIC_LIMIT_NOTE,
    };
  }

  const evalRes = evaluateContradictionHeuristic(entryA, entryB);
  const nowIso = now.toISOString();
  store.db.run(
    `INSERT INTO contradiction_flags
       (id_a, id_b, status, shared_terms, negation_differs, reason, created_at, reviewed_at)
     VALUES (?, ?, 'pending', ?, ?, ?, ?, NULL)`,
    [idA, idB, JSON.stringify(evalRes.sharedTerms), evalRes.negationDiffers ? 1 : 0, evalRes.reason, nowIso],
  );
  const inserted = store.db
    .query<RawFlagRow>(`SELECT * FROM contradiction_flags WHERE id_a = ? AND id_b = ?`)
    .get([idA, idB])!;
  return {
    flag: hydrate(inserted),
    entryA,
    entryB,
    created: true,
    note: HEURISTIC_LIMIT_NOTE,
  };
}

export function listContradictionFlags(
  store: Store,
  status?: ContradictionFlagStatus,
): ContradictionFlagRow[] {
  if (!store.db) return [];
  const rows = status
    ? store.db
        .query<RawFlagRow>(`SELECT * FROM contradiction_flags WHERE status = ? ORDER BY id ASC`)
        .all([status])
    : store.db
        .query<RawFlagRow>(`SELECT * FROM contradiction_flags ORDER BY id ASC`)
        .all();
  return rows.map(hydrate);
}

/**
 * Set a flag to `confirmed` or `rejected` idempotently. Never mutates or
 * deletes either memory row; confirming records an open entry in `conflicts`
 * when none exists yet so the existing conflict workflow stays available.
 */
export function reviewContradictionFlag(
  store: Store,
  flagId: number,
  decision: "confirmed" | "rejected",
  now: Date = new Date(),
): ContradictionFlagRow {
  if (!store.db) throw new Error("SQLite store unavailable");
  const existing = store.db
    .query<RawFlagRow>(`SELECT * FROM contradiction_flags WHERE id = ?`)
    .get([flagId]);
  if (!existing) throw new Error(`contradiction flag not found: ${flagId}`);

  // Idempotent when already set to the same decision.
  if (existing.status === decision) {
    return hydrate(existing);
  }

  const nowIso = now.toISOString();
  store.db.run(
    `UPDATE contradiction_flags SET status = ?, reviewed_at = ? WHERE id = ?`,
    [decision, nowIso, flagId],
  );

  if (decision === "confirmed") {
    try {
      const prior = store.db
        .query<{ id: string }>(
          `SELECT id FROM conflicts WHERE (memory_a_id = ? AND memory_b_id = ?) OR (memory_a_id = ? AND memory_b_id = ?)`,
        )
        .get([existing.id_a, existing.id_b, existing.id_b, existing.id_a]);
      if (!prior) {
        store.db.run(
          `INSERT INTO conflicts
             (id, memory_a_id, memory_b_id, status, conflict_type, confidence, reason, detected_at, created_at, updated_at)
           VALUES (?, ?, ?, 'open', 'heuristic_review', 0.7, ?, ?, ?, ?)`,
          [
            `conf_flag_${flagId}`,
            existing.id_a,
            existing.id_b,
            existing.reason,
            nowIso,
            nowIso,
            nowIso,
          ],
        );
      }
    } catch {}
  }

  const updated = store.db
    .query<RawFlagRow>(`SELECT * FROM contradiction_flags WHERE id = ?`)
    .get([flagId])!;
  return hydrate(updated);
}

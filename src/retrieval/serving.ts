/**
 * Issue #498 (refactor half): ONE implementation of the serving-gate decisions.
 *
 * Why this file exists
 * --------------------
 * `queryContext` (`src/retrieval.ts` `narrow()`) and `hybridSearch`
 * (`src/vector.ts`) both decided which stored memory is allowed to be *served*
 * — and they decided it with two copies of the same rules. The copies had
 * already drifted once (the hybrid path served untrusted/low-veracity/
 * revalidation-rejected rows that `queryContext` withheld; fixed in 3.5.6 by
 * hand-writing the rules a second time). This module is the one place those
 * rules live now.
 *
 * It decides *membership only*: nothing here scores, ranks, orders or fuses.
 * `queryContext`'s additive scorer and `hybridSearch`'s linear / soft-OR / RRF
 * fusion are untouched, which is what makes the extraction behaviour-preserving.
 *
 * The two verdicts, and why the two paths place them differently
 * -------------------------------------------------------------
 * `rowGateVerdict` covers the lifecycle/project facts about a row: project
 * scope, superseded/rejected, conflicted, archived, expiry.
 * `trustGateVerdict` covers provenance trust: untrusted, read-path
 * re-validation, minimum veracity.
 *
 * `hybridSearch` runs the ROW gate on candidate rows **before fusion**, because
 * a superseded or cross-project row must not influence ranking at all, and the
 * TRUST gate **after fusion and before `slice(limit)`**, because a trust-
 * filtered row must still participate in `maxBm25` normalisation — moving it
 * pre-fusion would silently renormalise every fused score (#498 constraint).
 *
 * `queryContext` runs both inside `narrow()`, before scoring. `gateServing` is
 * the composite it uses.
 *
 * The canonical order (identical to the order `queryContext.narrow()` has
 * always applied, and the order `withheld` reasons and `hidden` counts are
 * produced in):
 *
 *   1. trust  — untrusted provenance        → withheld `untrusted_source`
 *   2. trust  — validateRecalledEntry       → withheld `<validation reason>`
 *   3. trust  — minVeracity                 → withheld `low_veracity_source`
 *   4. row    — project scope               → dropped, not counted as hidden
 *   5. row    — superseded / rejected       → dropped, hidden++
 *   6. row    — conflicted                  → dropped, hidden++
 *   7. row    — archived                    → dropped, hidden++
 *   8. row    — expiry (`isExpired`)        → dropped, hidden++
 *
 * Trust first, then project/status/expiry. That order is load-bearing for the
 * observable `withheld` array: an untrusted row from another project is
 * reported as `untrusted_source`, not silently dropped by the project gate
 * first. It is equally load-bearing for `hidden_count`: a superseded row from
 * a mismatched project is filtered by step 4 and therefore never counted.
 *
 * The gates are applied as sequential passes over the surviving set, not as one
 * fused predicate, so entries are reported under the FIRST gate that rejects
 * them and in input order within each gate — exactly what the three sequential
 * `filter()` calls in `narrow()` produced.
 */
import type { MemoryEntry, VeracityClass } from "../types.ts";
import {
  VERACITY_RANK_WEIGHTS,
  getVeracityWeight,
  isExpired,
  validateRecalledEntry,
} from "./validity.ts";

export {
  VERACITY_RANK_WEIGHTS,
  getVeracityWeight,
  isExpired,
  resolveVeracityClass,
  validateRecalledEntry,
} from "./validity.ts";

/** Every knob the serving gates consult. A path passes only the ones it exposes. */
export interface ServingGateOptions {
  /** Row must belong to this project (undefined = cross-project). */
  project?: string;
  /**
   * The caller's explicit status filter. When it names `conflicted` or
   * `archived`, that gate lets those rows through — an audit that asked for
   * them must not be served an empty page (T-405, #436).
   */
  status?: string;
  includeSuperseded?: boolean;
  includeConflicted?: boolean;
  includeArchived?: boolean;
  includeExpired?: boolean;
  includeUntrusted?: boolean;
  /** Minimum provenance veracity, as a class name or its numeric weight. */
  minVeracity?: VeracityClass | number;
  /** Clock for the expiry gate; defaults to `Date.now()`. */
  now?: number;
}

export interface RowGateVerdict {
  /** False means the row must not be served. */
  served: boolean;
  /**
   * True when the row was withheld by a *lifecycle* gate (superseded, rejected,
   * conflicted, archived, expired) and therefore belongs in `hidden_count`.
   * A project-scope mismatch is not a hidden memory — it was never in scope.
   */
  hidden?: boolean;
}

export interface TrustGateVerdict {
  /** False means the row must not be served. */
  served: boolean;
  /** The `withheld` reason `queryContext` reports, when not served. */
  reason?: string;
}

export interface ServingGateResult {
  /** Entries that survive every gate, in input order. */
  entries: MemoryEntry[];
  /** `{ id, reason }` for each trust-withheld entry, in gate then input order. */
  withheld: Array<{ id: string; reason: string }>;
  /** How many rows a lifecycle gate removed (the `hidden_count` contract). */
  hidden: number;
}

/**
 * Row-level lifecycle/project verdict (T-303, T-405, #436).
 *
 * Pre-fusion for `hybridSearch`, and step 4-8 of `gateServing` for
 * `queryContext`. `hidden` is only set for lifecycle drops, never for a
 * project mismatch.
 */
export function rowGateVerdict(entry: MemoryEntry, opts: ServingGateOptions = {}): RowGateVerdict {
  if (opts.project && entry.project !== opts.project) {
    return { served: false };
  }
  if (!opts.includeSuperseded && (entry.status === "superseded" || entry.status === "rejected")) {
    return { served: false, hidden: true };
  }
  // T-405: a conflicted memory is a known potential falsehood — withheld from
  // prompts by default. A caller that explicitly asks for the conflicted status
  // (audits, conflict listings) still receives it.
  if (!opts.includeConflicted && opts.status !== "conflicted" && entry.status === "conflicted") {
    return { served: false, hidden: true };
  }
  if (!opts.includeArchived && opts.status !== "archived" && entry.status === "archived") {
    return { served: false, hidden: true };
  }
  // Expiry is a WALL-CLOCK fact. A historical (`as_of`) read judges it at the
  // queried instant, so the caller passes that instant as `now`.
  if (!opts.includeExpired && isExpired(entry, opts.now ?? Date.now())) {
    return { served: false, hidden: true };
  }
  return { served: true };
}

/** Resolves `minVeracity` (class name or numeric weight) to a weight threshold. */
export function resolveMinVeracityWeight(minVeracity: VeracityClass | number): number {
  return typeof minVeracity === "number"
    ? minVeracity
    : (VERACITY_RANK_WEIGHTS[minVeracity] ?? 0);
}

/**
 * Provenance trust verdict (T-075, T-058/T-059, T-089) — the reasons
 * `queryContext` reports in `withheld`, in that order.
 *
 * Pure and silent: the once-per-id revalidation console warning is emitted by
 * `gateServing`, because `hybridSearch` deliberately logs nothing (one CLI
 * search would otherwise print a wall of warnings).
 */
export function trustGateVerdict(
  entry: MemoryEntry,
  opts: ServingGateOptions = {},
): TrustGateVerdict {
  // T-075: untrusted provenance, unless the caller opted in.
  if (!opts.includeUntrusted && entry.trust === "untrusted") {
    return { served: false, reason: "untrusted_source" };
  }

  // T-058: defense-in-depth read-path revalidation — always on, no opt-out.
  const validation = validateRecalledEntry(entry);
  if (!validation.valid) {
    return { served: false, reason: validation.reason ?? "read_path_revalidation" };
  }

  // T-089: minimum provenance veracity, class name or numeric weight.
  if (opts.minVeracity !== undefined) {
    if (getVeracityWeight(entry) < resolveMinVeracityWeight(opts.minVeracity)) {
      return { served: false, reason: "low_veracity_source" };
    }
  }

  return { served: true };
}

/** T-058: the revalidation warning is emitted at most once per memory id. */
const loggedRevalidationWarnings = new Set<string>();

/**
 * Every serving gate, in the canonical order documented at the top of this
 * file: trust (untrusted → re-validation → minVeracity) first, then the row
 * gates (project → superseded/rejected → conflicted → archived → expiry).
 *
 * Returns the survivors, the `withheld` reasons and the `hidden` count, so a
 * caller can report exactly what it dropped and why. No scoring, no ordering.
 */
export function gateServing(
  entries: MemoryEntry[],
  opts: ServingGateOptions = {},
): ServingGateResult {
  const withheld: Array<{ id: string; reason: string }> = [];
  let surviving = entries;

  // 1. trust — untrusted provenance
  if (!opts.includeUntrusted) {
    surviving = surviving.filter((e) => {
      if (e.trust === "untrusted") {
        withheld.push({ id: e.id, reason: "untrusted_source" });
        return false;
      }
      return true;
    });
  }

  // 2. trust — read-path re-validation (always on), warned once per id
  surviving = surviving.filter((e) => {
    const validation = validateRecalledEntry(e);
    if (validation.valid) return true;
    if (!loggedRevalidationWarnings.has(e.id)) {
      loggedRevalidationWarnings.add(e.id);
      console.warn(`[ReadPathValidation] Withheld memory ${e.id}: detected ${validation.reason}`);
    }
    withheld.push({ id: e.id, reason: validation.reason ?? "read_path_revalidation" });
    return false;
  });

  // 3. trust — minimum provenance veracity
  if (opts.minVeracity !== undefined) {
    const threshold = resolveMinVeracityWeight(opts.minVeracity);
    surviving = surviving.filter((e) => {
      if (getVeracityWeight(e) < threshold) {
        withheld.push({ id: e.id, reason: "low_veracity_source" });
        return false;
      }
      return true;
    });
  }

  // 4-8. row gates, counted the way `hidden_count` has always counted them.
  let hidden = 0;
  surviving = surviving.filter((e) => {
    const verdict = rowGateVerdict(e, opts);
    if (verdict.served) return true;
    if (verdict.hidden) hidden++;
    return false;
  });

  return { entries: surviving, withheld, hidden };
}

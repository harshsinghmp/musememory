/**
 * T-611: shared-budget multi-memory selection.
 *
 * T-610 shortens one memory at a time. That still lets one huge memory spend
 * the whole context and crowd out five small, relevant ones. This module
 * scores every passage of every recalled memory on one scale and fills a
 * single shared token budget with the best passages.
 *
 * Contract (all local and deterministic):
 *   - candidates are paragraph/code units from `prepareFocusUnits`; headings
 *     are attached to the first kept passage under them and paid for;
 *   - one score scale: `scoreFocusUnits` standardizes BM25 and hashed-trigram
 *     cosine across every unit, with the neighbor boost limited to one memory;
 *   - each included memory pays its `[source: memory://entry/<id>]` label once
 *     plus an 8-token join marker, so the budget matches the real output;
 *   - exact repeated passages across memories are shown once and counted;
 *   - output groups kept passages under their source in input order, with one
 *     `[… N passages left out …]` marker when anything is omitted;
 *   - no gain (everything fits, empty focus, or the view is not smaller)
 *     returns the unchanged multi-memory view with a declared reason.
 */

import {
  DEFAULT_FOCUS_KEEP,
  DEFAULT_MAX_UNIT_TOKENS,
  estimateTokens,
  prepareFocusUnits,
  scoreFocusUnits,
  type FocusMethod,
  type PreparedFocusUnit,
} from "./focus.ts";
import { computeContentDigest } from "../util/digest.ts";

export interface SharedBudgetEntry {
  id: string;
  content: string;
}

export interface SharedBudgetOptions {
  /** Absolute shared token budget. When omitted, `keep × total tokens` is used. */
  tokenBudget?: number;
  /** Fraction of the total token count to keep when `tokenBudget` is absent (default 0.5). */
  keep?: number;
  /** Paragraphs over this many tokens split at sentence ends (default 160). */
  maxUnitTokens?: number;
  /** Cost charged once per included memory for the source label + join marker (default 8). */
  joinTokens?: number;
}

export interface SharedBudgetSelection {
  /** The grouped focused view, or the unchanged multi-memory view when there is no gain. */
  text: string;
  /** The complete multi-memory text the recovery handle addresses. */
  originalText: string;
  changed: boolean;
  /** Why the view is unchanged, or "shared-budget" when it changed. */
  reason: string;
  method: FocusMethod;
  keep: number;
  budgetTokens: number;
  tokensBefore: number;
  tokensAfter: number;
  totalPassages: number;
  keptPassages: number;
  omittedPassages: number;
  repeatedPassages: number;
  /** Memories with no kept passage, in input order. */
  emptyMemoryIds: string[];
  /** Memories with at least one kept passage, in input order. */
  keptMemoryIds: string[];
  /** Per-input-memory kept text (headings + passages in source order); empty when nothing was kept. */
  keptEntryTexts: string[];
}

const DEFAULT_JOIN_TOKENS = 8;

function sourceLabel(id: string): string {
  return `[source: memory://entry/${id}]`;
}

function omittedMarker(count: number): string {
  return `[… ${count} passage${count === 1 ? "" : "s"} left out …]`;
}

function unchanged(
  safeEntries: SharedBudgetEntry[],
  originalText: string,
  keep: number,
  method: FocusMethod,
  reason: string,
  budgetTokens: number,
  totalPassages: number,
): SharedBudgetSelection {
  const tokens = estimateTokens(originalText);
  return {
    text: originalText,
    originalText,
    changed: false,
    reason,
    method,
    keep,
    budgetTokens,
    tokensBefore: tokens,
    tokensAfter: tokens,
    totalPassages,
    keptPassages: totalPassages,
    omittedPassages: 0,
    repeatedPassages: 0,
    emptyMemoryIds: [],
    keptMemoryIds: [],
    keptEntryTexts: safeEntries.map((e) => e.content),
  };
}

/**
 * Select passages across `entries` under one shared budget.
 * Pure and deterministic: same entries + focus + options always yield the same
 * bytes. The caller owns the recovery note (see `produceSharedBudgetView`).
 */
export function selectSharedBudgetPassages(
  entries: SharedBudgetEntry[],
  focus: string = "",
  options: SharedBudgetOptions = {},
): SharedBudgetSelection {
  const safeEntries = (Array.isArray(entries) ? entries : [])
    .filter((e): e is SharedBudgetEntry => !!e && typeof e.id === "string")
    .map((e) => ({ id: e.id, content: typeof e.content === "string" ? e.content : "" }));

  const originalText = safeEntries
    .map((e) => `${sourceLabel(e.id)}\n${e.content}`)
    .join("\n\n");

  const rawKeep = options.keep ?? DEFAULT_FOCUS_KEEP;
  const keep = Number.isFinite(rawKeep)
    ? Math.min(1, Math.max(0.01, rawKeep))
    : DEFAULT_FOCUS_KEEP;
  const maxUnitTokens =
    options.maxUnitTokens && options.maxUnitTokens > 0
      ? options.maxUnitTokens
      : DEFAULT_MAX_UNIT_TOKENS;
  const joinTokens =
    options.joinTokens !== undefined && Number.isFinite(options.joinTokens)
      ? Math.max(0, Math.floor(options.joinTokens))
      : DEFAULT_JOIN_TOKENS;

  const tokensBefore = estimateTokens(originalText);
  const budgetTokens =
    options.tokenBudget !== undefined && Number.isFinite(options.tokenBudget)
      ? Math.max(0, Math.floor(options.tokenBudget))
      : Math.floor(tokensBefore * keep);

  if (safeEntries.length === 0) {
    return unchanged(safeEntries, originalText, keep, "none", "no entries", budgetTokens, 0);
  }

  const perEntry: Array<{
    entry: SharedBudgetEntry;
    units: PreparedFocusUnit[];
    start: number;
    end: number;
  }> = [];
  let offset = 0;
  for (const entry of safeEntries) {
    const units = prepareFocusUnits(entry.content, { maxUnitTokens, startIndex: offset });
    perEntry.push({ entry, units, start: offset, end: offset + units.length });
    offset += units.length;
  }
  const allUnits = perEntry.flatMap((p) => p.units);
  const totalPassages = allUnits.filter((u) => u.kind !== "heading").length;

  // `keep >= 1` with no absolute budget means selection is disabled.
  if (keep >= 1 && options.tokenBudget === undefined) {
    return unchanged(
      safeEntries,
      originalText,
      keep,
      "none",
      "keep is 1",
      budgetTokens,
      totalPassages,
    );
  }

  const focusEmpty = !focus || focus.trim().length === 0;
  if (focusEmpty || budgetTokens <= 0) {
    return unchanged(
      safeEntries,
      originalText,
      keep,
      "none",
      focusEmpty ? "empty focus" : "empty budget",
      budgetTokens,
      totalPassages,
    );
  }

  const { scores, method } = scoreFocusUnits(allUnits, focus, {
    neighborGroups: perEntry.map((p) => [p.start, p.end] as [number, number]),
  });

  const entryIndexByUnit = new Map<number, number>();
  const unitByIndex = new Map<number, PreparedFocusUnit>();
  for (let i = 0; i < perEntry.length; i++) {
    for (const unit of perEntry[i].units) {
      entryIndexByUnit.set(unit.index, i);
      unitByIndex.set(unit.index, unit);
    }
  }

  interface Candidate {
    unit: PreparedFocusUnit;
    score: number;
    entryIndex: number;
  }

  const candidates: Candidate[] = allUnits
    .filter((u) => u.kind !== "heading")
    .map((u) => ({
      unit: u,
      score: scores[u.index] ?? 0,
      entryIndex: entryIndexByUnit.get(u.index) ?? 0,
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.entryIndex - b.entryIndex ||
        a.unit.index - b.unit.index,
    );

  /** Source label charged once per memory, plus the 8-token join marker. */
  const labelCosts = new Map<number, number>();
  for (let i = 0; i < perEntry.length; i++) {
    labelCosts.set(i, estimateTokens(sourceLabel(perEntry[i].entry.id)) + joinTokens);
  }

  const render = (
    selected: Set<number>,
  ): {
    text: string;
    keptPassages: number;
    keptEntryTexts: string[];
    included: boolean[];
    omitted: number;
    emptyMemoryIds: string[];
  } => {
    const parts: string[] = [];
    const included: boolean[] = [];
    const keptEntryTexts: string[] = [];
    let keptPassages = 0;
    for (let i = 0; i < perEntry.length; i++) {
      const units = perEntry[i].units.filter((u) => selected.has(u.index));
      if (units.length === 0) {
        included.push(false);
        keptEntryTexts.push("");
        continue;
      }
      included.push(true);
      parts.push(sourceLabel(perEntry[i].entry.id));
      const entryTexts: string[] = [];
      for (const unit of units) {
        if (unit.kind !== "heading") keptPassages++;
        parts.push(unit.text);
        entryTexts.push(unit.text);
      }
      keptEntryTexts.push(entryTexts.join("\n\n"));
    }
    const omitted = totalPassages - keptPassages;
    if (omitted > 0) parts.push(omittedMarker(omitted));
    return {
      text: parts.join("\n\n"),
      keptPassages,
      keptEntryTexts,
      included,
      omitted,
      emptyMemoryIds: perEntry
        .map((p, i) => (included[i] ? null : p.entry.id))
        .filter((id): id is string => id !== null),
    };
  };

  /**
   * Declared cost accounting: label + join marker once per included memory,
   * kept unit tokens, and the omission marker. The real rendered token count is
   * also checked, so the output can never exceed the shared budget.
   */
  const accountedCost = (
    selected: Set<number>,
    rendered: { included: boolean[]; omitted: number },
  ): number => {
    let cost = 0;
    for (let i = 0; i < perEntry.length; i++) {
      if (!rendered.included[i]) continue;
      cost += labelCosts.get(i) ?? 0;
      for (const unit of perEntry[i].units) {
        if (selected.has(unit.index)) cost += unit.tokens;
      }
    }
    if (rendered.omitted > 0) cost += estimateTokens(omittedMarker(rendered.omitted));
    return cost;
  };

  const selected = new Set<number>();
  const selectedTextEntry = new Map<string, number>();
  let repeatedPassages = 0;

  for (const candidate of candidates) {
    const key = candidate.unit.text.trim();
    if (key.length === 0) continue;
    // Deduplicate only against passages actually shown: a duplicate of a
    // passage that did not fit must not be counted as repeated.
    if (selectedTextEntry.has(key)) {
      if (selectedTextEntry.get(key) !== candidate.entryIndex) repeatedPassages++;
      continue;
    }

    const trial = new Set(selected);
    trial.add(candidate.unit.index);
    const headingIndex = candidate.unit.headingIndex;
    if (headingIndex != null && headingIndex !== candidate.unit.index) {
      const heading = unitByIndex.get(headingIndex);
      if (heading && heading.kind === "heading") trial.add(heading.index);
    }

    const renderedTrial = render(trial);
    if (
      accountedCost(trial, renderedTrial) <= budgetTokens &&
      estimateTokens(renderedTrial.text) <= budgetTokens
    ) {
      selected.add(candidate.unit.index);
      if (headingIndex != null && headingIndex !== candidate.unit.index) {
        const heading = unitByIndex.get(headingIndex);
        if (heading && heading.kind === "heading") selected.add(heading.index);
      }
      selectedTextEntry.set(key, candidate.entryIndex);
    }
  }

  const rendered = render(selected);
  const tokensAfter = estimateTokens(rendered.text);

  if (rendered.keptPassages === 0) {
    return unchanged(
      safeEntries,
      originalText,
      keep,
      method,
      "no passage fits",
      budgetTokens,
      totalPassages,
    );
  }
  if (rendered.keptPassages >= totalPassages) {
    return unchanged(
      safeEntries,
      originalText,
      keep,
      method,
      "all passages fit",
      budgetTokens,
      totalPassages,
    );
  }
  if (tokensAfter >= tokensBefore) {
    return unchanged(
      safeEntries,
      originalText,
      keep,
      method,
      "no gain",
      budgetTokens,
      totalPassages,
    );
  }

  const keptMemoryIds = perEntry
    .map((p, i) => (rendered.included[i] ? p.entry.id : null))
    .filter((id): id is string => id !== null);

  return {
    text: rendered.text,
    originalText,
    changed: true,
    reason: "shared-budget",
    method,
    keep,
    budgetTokens,
    tokensBefore,
    tokensAfter,
    totalPassages,
    keptPassages: rendered.keptPassages,
    omittedPassages: totalPassages - rendered.keptPassages,
    repeatedPassages,
    emptyMemoryIds: rendered.emptyMemoryIds,
    keptMemoryIds,
    keptEntryTexts: rendered.keptEntryTexts,
  };
}

/**
 * Replace each kept result's content with its selected passages and drop
 * memories with nothing kept; receipts still hash the stored original.
 * Returns the input untouched when selection made no change.
 */
export function applySharedBudgetToEntries<
  T extends { entry: { content: string; content_hash?: string } },
>(results: T[], selection: SharedBudgetSelection): T[] {
  if (!selection.changed) return results;
  const out: T[] = [];
  for (let i = 0; i < results.length; i++) {
    const kept = selection.keptEntryTexts[i] ?? "";
    if (!kept) continue;
    const r = results[i];
    const originalContent = r.entry.content ?? "";
    const entry = {
      ...r.entry,
      content: kept,
      content_hash: r.entry.content_hash ?? computeContentDigest(originalContent),
    };
    out.push({ ...r, entry: entry as T["entry"] });
  }
  return out;
}

/**
 * The kept-clause for a shared-budget contract note, e.g.
 * "3 memories, kept 5 of 31 passages".
 */
export function sharedBudgetKeptPhrase(
  selection: SharedBudgetSelection,
  memoryCount: number,
): string {
  return `${memoryCount} memories, kept ${selection.keptPassages} of ${selection.totalPassages} passages`;
}

/**
 * Extra contract-note clauses for a shared-budget view: empty memories,
 * repeated passages and the original token count.
 */
export function sharedBudgetNotes(selection: SharedBudgetSelection): string[] {
  const notes: string[] = [];
  if (selection.emptyMemoryIds.length > 0) {
    const n = selection.emptyMemoryIds.length;
    notes.push(
      `${n} memor${n === 1 ? "y" : "ies"} with nothing kept: ${selection.emptyMemoryIds.join(", ")}`,
    );
  }
  if (selection.repeatedPassages > 0) {
    notes.push(
      `${selection.repeatedPassages} passage${selection.repeatedPassages === 1 ? "" : "s"} repeated in another memory shown once`,
    );
  }
  notes.push(`original ${selection.tokensBefore.toLocaleString("en-US")} tokens`);
  return notes;
}

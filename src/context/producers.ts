/**
 * T-601 + T-602 + T-607: the one producer path for a shortened view.
 *
 * Every place that shortens text (prompt compression, tiered context
 * truncation, the compaction handoff) goes through `produceShortenedView` so
 * the contract note, the stored original and the secret gate can never drift
 * apart. A producer states what its view did; this module turns that into:
 *
 *   - the stored original (or an explicit "no copy kept" for a secret);
 *   - the contract note to append to the view;
 *   - the handle, when stored, for the caller to show or recover from.
 */

import type { Store } from "../store.ts";
import { hasSecret } from "../secrets.ts";
import {
  formatContractNote,
  type CompressionContract,
  type ContractLevel,
} from "./contract.ts";
import { handleFor, putOriginal } from "./originals.ts";
import { recordContextSaving } from "./meter.ts";
import { estimateTokens } from "../compress.ts";
import {
  selectSharedBudgetPassages,
  sharedBudgetKeptPhrase,
  sharedBudgetNotes,
  type SharedBudgetEntry,
  type SharedBudgetOptions,
  type SharedBudgetSelection,
} from "./shared.ts";
import type { FocusMethod } from "./focus.ts";

export interface ShortenInput {
  /** The full original text. */
  text: string;
  /** The shortened view the reader receives. */
  shown: string;
  /** Producer name recorded in the store, e.g. "memory_compress". */
  source: string;
  project?: string;
  level: ContractLevel;
  kind?: string;
  kept?: string;
  omitted?: Record<string, number>;
  about?: string;
  declaredFormatting?: string[];
  notes?: string[];
}

export interface ShortenOutput {
  note: string;
  handle: string | null;
  stored: boolean;
  contract: CompressionContract;
}

export const SECRET_NO_COPY_NOTE =
  "no copy kept (this output looks like it holds a secret); fetch the source again";

function defaultKind(level: ContractLevel): string {
  if (level === 1) return "formatting only";
  if (level === 2) return "repeats only";
  return "focused";
}

export function produceShortenedView(store: Store, input: ShortenInput): ShortenOutput {
  const declaredFormatting = input.declaredFormatting ?? [];
  const omitted = input.omitted ?? {};
  const kind = input.kind ?? defaultKind(input.level);
  const notes = input.notes ?? [];

  // T-607: fail closed before anything is written. The note says why there is
  // no handle instead of leaving the reader to guess.
  if (hasSecret(input.text)) {
    const contract: CompressionContract = {
      level: input.level,
      declaredFormatting,
      omitted,
    };
    const note = formatContractNote({
      level: input.level,
      kind,
      kept: input.kept,
      omitted,
      notes: [...notes, SECRET_NO_COPY_NOTE],
    });
    return { note, handle: null, stored: false, contract };
  }

  const handle = handleFor(input.text);
  const contract: CompressionContract = {
    level: input.level,
    declaredFormatting,
    omitted,
    ...(input.level === 3
      ? { recovery: { handle, tool: "memory_more", ...(input.about ? { args: { about: input.about } } : {}) } }
      : {}),
  };

  const note = formatContractNote({
    level: input.level,
    kind,
    kept: input.kept,
    omitted,
    recovery:
      input.level === 3 ? { handle, tool: "memory_more", about: input.about } : undefined,
    notes,
  });

  const put = putOriginal(store, {
    text: input.text,
    source: input.source,
    project: input.project,
    shown: input.shown,
    contractLevel: input.level,
    contract,
    note,
  });
  if (put.stored && input.shown !== undefined) {
    try {
      recordContextSaving(store, {
        source: input.source,
        tool: input.source,
        tokens_in: estimateTokens(input.text),
        tokens_out: estimateTokens(input.shown),
        method: kind,
        handle,
      });
    } catch {}
  }

  return {
    note,
    handle: put.stored ? handle : null,
    stored: put.stored,
    contract,
  };
}

export interface SharedBudgetView {
  selection: SharedBudgetSelection;
  /** Contract footer, or null when the selection made no change. */
  note: string | null;
  handle: string | null;
  stored: boolean;
  /** Grouped view plus footer when changed; unchanged multi-memory text otherwise. */
  text: string;
}

export interface SharedBudgetProduceOptions extends SharedBudgetOptions {
  source: string;
  project?: string;
  about?: string;
}

/**
 * T-611: run shared-budget selection across `entries` and, when it changes
 * anything, store the original and produce the level-3 contract footer with
 * the recovery handle alongside the grouped view.
 */
export function produceSharedBudgetView(
  store: Store,
  entries: SharedBudgetEntry[],
  focus: string,
  options: SharedBudgetProduceOptions,
): SharedBudgetView {
  const selection = selectSharedBudgetPassages(entries, focus, {
    keep: options.keep,
    tokenBudget: options.tokenBudget,
    maxUnitTokens: options.maxUnitTokens,
    joinTokens: options.joinTokens,
  });
  if (!selection.changed) {
    return { selection, note: null, handle: null, stored: false, text: selection.text };
  }
  const produced = produceShortenedView(store, {
    text: selection.originalText,
    shown: selection.text,
    source: options.source,
    project: options.project,
    level: 3,
    kind: "focused",
    kept: sharedBudgetKeptPhrase(selection, entries.length),
    omitted: { passages: selection.omittedPassages },
    about: options.about,
    notes: sharedBudgetNotes(selection),
  });
  return {
    selection,
    note: produced.note,
    handle: produced.handle,
    stored: produced.stored,
    text: `${selection.text}\n\n${produced.note}`,
  };
}

export interface SharedBudgetPayload {
  text: string;
  note: string | null;
  handle: string | null;
  changed: boolean;
  reason: string;
  method: FocusMethod;
  keep: number;
  budget_tokens: number;
  tokens_before: number;
  tokens_after: number;
  total_passages: number;
  kept_passages: number;
  omitted_passages: number;
  repeated_passages: number;
  empty_memory_ids: string[];
  kept_memory_ids: string[];
}

/** Wire representation of a shared-budget view for MCP/CLI JSON output. */
export function sharedBudgetPayload(view: SharedBudgetView): SharedBudgetPayload {
  const s = view.selection;
  return {
    text: view.text,
    note: view.note,
    handle: view.handle,
    changed: s.changed,
    reason: s.reason,
    method: s.method,
    keep: s.keep,
    budget_tokens: s.budgetTokens,
    tokens_before: s.tokensBefore,
    tokens_after: s.tokensAfter,
    total_passages: s.totalPassages,
    kept_passages: s.keptPassages,
    omitted_passages: s.omittedPassages,
    repeated_passages: s.repeatedPassages,
    empty_memory_ids: s.emptyMemoryIds,
    kept_memory_ids: s.keptMemoryIds,
  };
}

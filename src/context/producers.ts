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

  return {
    note,
    handle: put.stored ? handle : null,
    stored: put.stored,
    contract,
  };
}

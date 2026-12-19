/**
 * T-601: the compression contract.
 *
 * A shortened view used to be plain text with no statement about what had
 * been removed, so a reader could not tell a faithful compaction from a lossy
 * one and had no way to ask for the rest. Every shortened output now carries
 * a contract — a one-line note that declares how much was kept and, when
 * anything was left out, the exact call that fetches it back.
 *
 * The three levels are promises, not severities:
 *
 *   level 1 — same data, compact form. Every value is still decodable from
 *             the view; only formatting changed (whitespace, separators,
 *             header spelling). Nothing omitted.
 *   level 2 — every distinct kind of thing is shown at least once; repeats
 *             were counted rather than repeated. Omitted counts are only
 *             "repeats", never distinct content.
 *   level 3 — parts were omitted. A recovery handle is mandatory: a level-3
 *             view without one is an error, never a silent downgrade.
 *
 * When in doubt, declare the lower level. An honest level-1 note is worth
 * more than a level-3 claim nobody can verify.
 */

export type ContractLevel = 1 | 2 | 3;

export interface CompressionContract {
  level: ContractLevel;
  /** Formatting transforms the view applied (e.g. "whitespace", "blank-lines"). */
  declaredFormatting: string[];
  /** Counts of things left out of the view, keyed by kind. Empty for level 1. */
  omitted: Record<string, number>;
  /** Present for level 3; the handle and tool that can return the original. */
  recovery?: { handle: string; tool: string; args?: Record<string, string> };
}

export interface ContractRecovery {
  handle: string;
  /** Defaults to "memory_more". */
  tool?: string;
  /** Optional `about` hint echoed into the recovery call. */
  about?: string;
}

export interface ContractNoteInput {
  level: ContractLevel;
  /** Short label for what kind of view this is: "formatting only", "repeats only", "focused". */
  kind: string;
  /** What was kept, e.g. "kept 3 of 240 passages". */
  kept?: string;
  /** Counts of omitted units, keyed by kind, e.g. { passages: 237 }. */
  omitted?: Record<string, number>;
  /** Recovery call. Mandatory for level 3. */
  recovery?: ContractRecovery;
  /** Extra clauses appended inside the note, e.g. the no-copy-kept warning. */
  notes?: string[];
}

/** Escape a value placed inside a single-quoted argument in the note. */
export function quoteArg(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

export function formatRecoveryCall(recovery: ContractRecovery): string {
  const tool = recovery.tool ?? "memory_more";
  const args = [`handle=${quoteArg(recovery.handle)}`];
  if (recovery.about) args.push(`about=${quoteArg(recovery.about)}`);
  return `${tool}(${args.join(", ")})`;
}

/**
 * Fan a contract into the shared note input. Never call this for level 3
 * without a recovery: `formatContractNote` throws.
 */
export function contractToNoteInput(
  contract: CompressionContract,
  extra: { kind?: string; kept?: string; notes?: string[] } = {},
): ContractNoteInput {
  const recovery = contract.recovery
    ? { handle: contract.recovery.handle, tool: contract.recovery.tool, args: contract.recovery.args }
    : undefined;
  return {
    level: contract.level,
    kind: extra.kind ?? defaultKind(contract.level),
    kept: extra.kept,
    omitted: contract.omitted,
    recovery,
    notes: extra.notes,
  };
}

function defaultKind(level: ContractLevel): string {
  if (level === 1) return "formatting only";
  if (level === 2) return "repeats only";
  return "focused";
}

/**
 * The one note builder shared by `compress.ts`, the recall/context producers
 * and the compaction handoff. Enforces the contract:
 *
 *   - level 3 without a handle throws (an unrecoverable omission is a bug);
 *   - level 1 with a non-zero omitted count throws (a level-1 view promises
 *     nothing was left out);
 *   - the result is a single line so it costs at most one line of context.
 */
export function formatContractNote(input: ContractNoteInput): string {
  const { level, kind } = input;
  const omitted = input.omitted ?? {};
  const omittedEntries = Object.entries(omitted).filter(([, n]) => Number.isFinite(n) && n > 0);

  const noCopy = (input.notes ?? []).some((n) => /no copy kept/i.test(n));
  if (level === 3 && !input.recovery?.handle && !noCopy) {
    throw new Error(
      "Compression contract violation: a level-3 view must carry a recovery handle",
    );
  }
  if (level === 1 && omittedEntries.length > 0) {
    throw new Error(
      "Compression contract violation: a level-1 view must not declare omitted content",
    );
  }
  if (level === 2) {
    const nonRepeat = omittedEntries.filter(([k]) => k !== "repeats");
    if (nonRepeat.length > 0) {
      throw new Error(
        `Compression contract violation: a level-2 view may only count repeats (got ${nonRepeat.map(([k]) => k).join(", ")})`,
      );
    }
  }

  const clauses: string[] = [];
  if (input.kept) clauses.push(input.kept);

  if (omittedEntries.length > 0) {
    const counts = omittedEntries.map(([k, n]) => `${n} ${k}`).join(", ");
    if (level === 2) {
      // Folding repeats keeps every distinct kind visible; only duplicates
      // were counted, so this is not a "do not guess" omission.
      clauses.push(`every kind of line shown, ${counts} counted`);
    } else {
      clauses.push(`${counts} NOT shown, do not guess them`);
    }
  } else if (level === 1) {
    clauses.push("all values preserved, nothing omitted");
  } else if (level === 2) {
    clauses.push("every kind of line shown, nothing omitted");
  }

  let line = `[muse: level ${level}, ${kind}: ${clauses.join("; ")}`;

  if (level === 3 && input.recovery) {
    line += `: ${formatRecoveryCall(input.recovery)}`;
  }

  for (const note of input.notes ?? []) {
    const trimmed = note.trim();
    if (trimmed) line += `; ${trimmed}`;
  }

  return `${line}]`;
}

export interface ParsedContractNote {
  level: ContractLevel;
  kind: string;
  handle?: string;
  /** True when the note explicitly says no copy was kept. */
  noCopy: boolean;
}

/**
 * Read a note back. Used by the compression audit (T-605) to check that a
 * stored view's declared level and recovery reference resolve to the original
 * it belongs to. Returns null for anything that is not a contract note.
 */
export function parseContractNote(note: string): ParsedContractNote | null {
  if (typeof note !== "string") return null;
  const head = note.match(/^\[muse: level ([123]), ([^:;\]]+)/);
  if (!head) return null;
  const level = Number(head[1]) as ContractLevel;
  const kind = head[2].trim();
  const handleMatch = note.match(/memory_more\(handle='([^']+)'/);
  return {
    level,
    kind,
    handle: handleMatch?.[1],
    noCopy: /no copy kept/i.test(note),
  };
}

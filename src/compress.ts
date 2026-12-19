import {
  formatContractNote,
  type CompressionContract,
  type ContractLevel,
} from "./context/contract.ts";

export interface CompressionResult {
  compressed: string;
  originalTokens: number;
  compressedTokens: number;
  savingsPercent: number;
  /** T-601: what this view promises about what it kept. */
  contract: CompressionContract;
  /** T-601: the one-line note that declares the contract. */
  note: string;
}

export interface CompressionOptions {
  level?: "light" | "aggressive";
}

/** Formatting transforms `level: "light"` applies. */
export const PROMPT_FORMAT_LIGHT = [
  "whitespace",
  "blank-lines",
  "decorative-separators",
  "header-labels",
] as const;

/** Formatting transforms `level: "aggressive"` applies (light + repeat folding). */
export const PROMPT_FORMAT_AGGRESSIVE = [
  ...PROMPT_FORMAT_LIGHT,
  "run-length-lines",
] as const;

export function estimateTokens(text: string): number {
  if (!text || text.trim().length === 0) return 0;
  // Cheap, deterministic estimate (~4 chars/token). Deliberately not a real
  // tokenizer: the number only has to be stable across runs (T-606).
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Level-1 transform: normalises formatting without removing any value.
 * Pure and deterministic — same bytes in, same bytes out, never longer.
 */
export function applyLightFormatting(text: string): string {
  return text
    // Replace multiple empty lines with single newline
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    // Simplify verbose headers
    .replace(/### Active Working Constraints \(CURRENT\.md\)/gi, "### Active Constraints")
    .replace(/### Active In-Flight Context & Session Handoff \(CURRENT\.md\)/gi, "### In-Flight Handoff")
    .replace(/### User Profile & Preferences \(USER\.md\)/gi, "### User Profile")
    .replace(/### Relevant Memories & Learned Patterns/gi, "### Memories")
    // Remove decorative horizontal lines
    .replace(/\n\s*---\s*\n/g, "\n")
    // Remove memory directive footer
    .replace(/\*Memory Directive: When learning durable facts[^\n]*\*/gi, "")
    // Normalize multi-spaces
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Fold runs of identical non-blank lines into `line  [×N]`. The first line of
 * the run is kept verbatim, so every distinct kind of line stays visible and
 * only the repeats are counted (level 2).
 */
export function foldRepeatedLines(text: string): { text: string; repeatsFolded: number } {
  const lines = text.split("\n");
  const out: string[] = [];
  let repeatsFolded = 0;
  let i = 0;
  while (i < lines.length) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i]) j++;
    const run = j - i;
    const runText = lines.slice(i, j).join("\n");
    const foldedLine = `${lines[i]}  [×${run}]`;
    // Never grow the text for a single run: short repeated lines can be
    // smaller as-is than with a count suffix. A run that would not shrink is
    // left untouched (still level 2: nothing was folded there).
    if (run >= 3 && lines[i]!.trim().length > 0 && foldedLine.length <= runText.length) {
      out.push(foldedLine);
      repeatsFolded += run - 1;
    } else {
      for (let k = 0; k < run; k++) out.push(lines[i]!);
    }
    i = j;
  }
  return { text: out.join("\n"), repeatsFolded };
}

/**
 * Compresses prompt Markdown text under a declared contract:
 *
 * - `light` (level 1): lossless formatting normalisation — whitespace, blank
 *   lines, decorative separators and four verbose header labels. Every value
 *   is still decodable from the view.
 * - `aggressive` (level 2): the same, plus runs of identical lines folded to
 *   one line with a `[×N]` count. Every distinct kind of line is still shown;
 *   repeats are counted. Never empties a non-empty input, never grows it.
 *
 * Both paths are deterministic (no clock, no randomness, no counters), so the
 * same input always yields the same bytes (T-606).
 */
export function compressPromptContext(
  text: string,
  options: CompressionOptions = {},
): CompressionResult {
  if (!text) {
    return {
      compressed: "",
      originalTokens: 0,
      compressedTokens: 0,
      savingsPercent: 0,
      contract: {
        level: 1,
        declaredFormatting: [...PROMPT_FORMAT_LIGHT],
        omitted: {},
      },
      note: formatContractNote({
        level: 1,
        kind: "formatting only",
        kept: "empty input",
      }),
    };
  }

  // T-606: a non-empty input never compresses to empty. Whitespace-only text
  // is returned byte for byte so the size invariant holds on every path.
  if (text.trim().length === 0) {
    return {
      compressed: text,
      originalTokens: 0,
      compressedTokens: 0,
      savingsPercent: 0,
      contract: { level: 1, declaredFormatting: [], omitted: {} },
      note: formatContractNote({
        level: 1,
        kind: "formatting only",
        kept: "whitespace preserved",
      }),
    };
  }

  const originalTokens = estimateTokens(text);
  const light = applyLightFormatting(text);

  let cleaned = light;
  let contract: CompressionContract;

  if (options.level === "aggressive") {
    const folded = foldRepeatedLines(light);
    cleaned = folded.text;
    contract = {
      level: 2,
      declaredFormatting: [...PROMPT_FORMAT_AGGRESSIVE],
      omitted: folded.repeatsFolded > 0 ? { repeats: folded.repeatsFolded } : {},
    };
  } else {
    contract = {
      level: 1,
      declaredFormatting: [...PROMPT_FORMAT_LIGHT],
      omitted: {},
    };
  }

  // Safety nets for the T-606 invariants: if a transform somehow grew the text
  // or emptied it, return the input unchanged under an honest identity
  // contract. Determinism is preserved because this depends only on the bytes.
  if (cleaned.length === 0 || cleaned.length > text.length) {
    cleaned = text;
    contract = { level: 1, declaredFormatting: [], omitted: {} };
  }

  const compressedTokens = estimateTokens(cleaned);
  const diff = originalTokens - compressedTokens;
  const savingsPercent =
    originalTokens > 0 ? Math.round((Math.max(0, diff) / originalTokens) * 100) : 0;

  const level = contract.level as ContractLevel;
  const note = formatContractNote({
    level,
    kind: level === 1 ? "formatting only" : "repeats only",
    omitted: contract.omitted,
  });

  return {
    compressed: cleaned,
    originalTokens,
    compressedTokens,
    savingsPercent,
    contract,
    note,
  };
}

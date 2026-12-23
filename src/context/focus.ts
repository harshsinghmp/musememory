/**
 * T-610: focus-aware passage selection.
 *
 * Recall ranks whole memories, but the expensive part is the text inside them.
 * This module keeps the paragraphs that answer the request and names what it
 * dropped, under a declared `keep` fraction of the entry's token count.
 *
 * Design (all local and deterministic — no model download, no clock):
 *   - split an entry into headings, paragraphs and fenced code blocks;
 *     oversized paragraphs split at sentence ends into bounded units;
 *   - score each unit against the focus with two local signals:
 *       BM25 over unit + nearest heading text, plus a 0.3 neighbor boost,
 *       and static hashed-trigram cosine similarity (256-dim, offline);
 *   - z-score-standardize each signal and blend `0.7 × cosine + 0.3 × bm25`;
 *   - budget is `keep × total tokens`; headings are pinned only when they cost
 *     ≤ 50% of the budget, otherwise a kept paragraph pulls in its nearest
 *     heading and pays for it;
 *   - preserve source order, emit `[… N paragraphs omitted …]` gaps;
 *   - entries under 4 units, `keep >= 1`, empty focus or no-gain pass through
 *     unchanged.
 */

import { tokenize } from "../retrieval/scoring.ts";
import { embed, cosineSimilarity } from "../retrieval/trigram.ts";
import { computeContentDigest } from "../util/digest.ts";

export type FocusMethod = "hashed-trigram+bm25" | "bm25-only" | "none";

export interface FocusSelectionOptions {
  /** Fraction of the entry's tokens to keep (default 0.5; `>= 1` disables selection). */
  keep?: number;
  /** Paragraphs over this many tokens split at sentence ends (default 160). */
  maxUnitTokens?: number;
  /** Entries with fewer units pass through whole (default 4). */
  minUnits?: number;
}

export interface FocusUnit {
  index: number;
  kind: "heading" | "paragraph" | "code";
  text: string;
  tokens: number;
  kept: boolean;
  score: number;
}

/** A parsed unit before selection, with its heading linkage and no score. */
export interface PreparedFocusUnit {
  index: number;
  kind: "heading" | "paragraph" | "code";
  text: string;
  tokens: number;
  /** Nearest preceding heading index (own index for headings). */
  headingIndex: number | null;
  /** Heading text folded into the unit's scoring document. */
  heading: string;
}

export interface FocusSelectionResult {
  /** The focused text, or the original when nothing was omitted. */
  text: string;
  /** True when at least one paragraph was omitted. */
  changed: boolean;
  keep: number;
  method: FocusMethod;
  totalUnits: number;
  keptUnits: number;
  /** Exact number of omitted non-heading units (matches the gap markers). */
  omittedUnits: number;
  tokensBefore: number;
  tokensAfter: number;
  budgetTokens: number;
  units: FocusUnit[];
}

export const DEFAULT_FOCUS_KEEP = 0.5;
export const DEFAULT_MAX_UNIT_TOKENS = 160;

const BM25_K1 = 1.5;
const BM25_B = 0.75;
const NEIGHBOR_BOOST = 0.3;
const COSINE_WEIGHT = 0.7;
const BM25_WEIGHT = 0.3;
const HEADING_PIN_RATIO = 0.5;

interface RawUnit {
  kind: "heading" | "paragraph" | "code";
  text: string;
  tokens: number;
}

type InternalUnit = PreparedFocusUnit;

export function estimateTokens(text: string): number {
  if (!text || text.trim().length === 0) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function parseRawUnits(text: string): RawUnit[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const units: RawUnit[] = [];
  let buf: string[] = [];
  let fence: string | null = null;

  const flush = (kind: "paragraph" | "code" = "paragraph") => {
    if (buf.length === 0) return;
    const joined = buf.join("\n").trimEnd();
    if (joined.trim().length > 0) {
      units.push({ kind, text: joined, tokens: estimateTokens(joined) });
    }
    buf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (fence) {
      buf.push(line);
      if (trimmed.startsWith(fence)) {
        fence = null;
        flush("code");
      }
      continue;
    }
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      flush();
      fence = trimmed.startsWith("```") ? "```" : "~~~";
      buf.push(line);
      continue;
    }
    if (/^#{1,6}\s+\S/.test(trimmed)) {
      flush();
      const heading = line.trimEnd();
      units.push({ kind: "heading", text: heading, tokens: estimateTokens(heading) });
      continue;
    }
    if (trimmed.length === 0) {
      flush();
      continue;
    }
    buf.push(line);
  }
  flush(fence ? "code" : "paragraph");
  return units;
}

function splitOversized(unit: RawUnit, maxTokens: number): RawUnit[] {
  if (unit.kind !== "paragraph" || unit.tokens <= maxTokens) return [unit];
  const sentences = unit.text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (sentences.length <= 1) return [unit];

  const out: RawUnit[] = [];
  let current = "";
  const push = () => {
    if (current.trim().length > 0) {
      out.push({ kind: "paragraph", text: current.trim(), tokens: estimateTokens(current) });
    }
    current = "";
  };
  for (const sentence of sentences) {
    const candidate = current ? `${current} ${sentence}` : sentence;
    if (current && estimateTokens(candidate) > maxTokens) {
      push();
      current = sentence;
    } else {
      current = candidate;
    }
  }
  push();
  return out.length > 0 ? out : [unit];
}

function bm25Scores(docs: string[][], queryTokens: string[]): number[] {
  const n = docs.length;
  const uniqueQuery = [...new Set(queryTokens)];
  if (n === 0 || uniqueQuery.length === 0) return docs.map(() => 0);

  const avgdl = docs.reduce((sum, d) => sum + d.length, 0) / n || 1;
  const df = new Map<string, number>();
  for (const doc of docs) {
    const set = new Set(doc);
    for (const term of uniqueQuery) {
      if (set.has(term)) df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  return docs.map((doc) => {
    if (doc.length === 0) return 0;
    const tf = new Map<string, number>();
    for (const token of doc) tf.set(token, (tf.get(token) ?? 0) + 1);
    const dl = doc.length;
    let score = 0;
    for (const term of uniqueQuery) {
      const freq = tf.get(term) ?? 0;
      if (freq === 0) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (n - docFreq + 0.5) / (docFreq + 0.5));
      const norm = BM25_K1 * (1 - BM25_B + BM25_B * (dl / avgdl));
      score += idf * ((freq * (BM25_K1 + 1)) / (freq + norm));
    }
    return score;
  });
}

function zScores(values: number[]): number[] {
  if (values.length === 0) return [];
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  const std = Math.sqrt(variance);
  if (!Number.isFinite(std) || std < 1e-12) return values.map(() => 0);
  return values.map((v) => (v - mean) / std);
}

function unchangedResult(
  original: string,
  keep: number,
  method: FocusMethod,
  totalUnits: number,
  units: FocusUnit[],
  budgetTokens: number,
): FocusSelectionResult {
  const tokens = estimateTokens(original);
  return {
    text: original,
    changed: false,
    keep,
    method,
    totalUnits,
    keptUnits: totalUnits,
    omittedUnits: 0,
    tokensBefore: tokens,
    tokensAfter: tokens,
    budgetTokens,
    units,
  };
}

/**
 * Parse `text` into scoring units without selecting anything. `startIndex`
 * lets a multi-document caller concatenate several entries while keeping
 * heading links and indices globally unique.
 */
export function prepareFocusUnits(
  text: string,
  options: { maxUnitTokens?: number; startIndex?: number } = {},
): PreparedFocusUnit[] {
  const maxUnitTokens =
    options.maxUnitTokens && options.maxUnitTokens > 0
      ? options.maxUnitTokens
      : DEFAULT_MAX_UNIT_TOKENS;
  const startIndex = Number.isFinite(options.startIndex) ? Number(options.startIndex) : 0;
  const raw = parseRawUnits(typeof text === "string" ? text : "");
  const expanded = raw.flatMap((u) => splitOversized(u, maxUnitTokens));
  const units: PreparedFocusUnit[] = [];
  let lastHeading: number | null = null;
  for (let i = 0; i < expanded.length; i++) {
    const u = expanded[i];
    const index = startIndex + i;
    if (u.kind === "heading") lastHeading = index;
    units.push({
      ...u,
      index,
      headingIndex: u.kind === "heading" ? index : lastHeading,
      heading: "",
    });
  }
  const headingText = new Map<number, string>();
  for (const u of units) {
    if (u.kind === "heading") headingText.set(u.index, u.text);
  }
  for (const u of units) {
    u.heading =
      u.kind === "heading"
        ? u.text
        : u.headingIndex != null
          ? headingText.get(u.headingIndex) ?? ""
          : "";
  }
  return units;
}

export interface FocusScoringOptions {
  /**
   * Contiguous index groups (start, endExclusive) that limit the 0.3 neighbor
   * boost to one document. Omit to treat the whole unit array as one document.
   */
  neighborGroups?: Array<[number, number]>;
}

/**
 * Score prepared units against `focus` on one scale. Both signals are
 * standardized across the supplied units, so a multi-document caller gets one
 * comparable ranking. Returns scores aligned with `units` array order.
 */
export function scoreFocusUnits(
  units: PreparedFocusUnit[],
  focus: string,
  options: FocusScoringOptions = {},
): { scores: number[]; method: FocusMethod } {
  const focusTokens = tokenize(focus);
  if (units.length === 0) return { scores: [], method: "none" };
  if (focusTokens.length === 0) {
    return { scores: units.map(() => 0), method: "none" };
  }

  const docs = units.map((u) =>
    tokenize(u.kind === "heading" ? u.text : `${u.heading}\n${u.text}`),
  );

  let method: FocusMethod = "hashed-trigram+bm25";
  let cosine: number[];
  try {
    const focusVec = embed(focus);
    cosine = units.map((u) =>
      cosineSimilarity(
        focusVec,
        embed(u.kind === "heading" ? u.text : `${u.heading}\n${u.text}`),
      ),
    );
  } catch {
    method = "bm25-only";
    cosine = units.map(() => 0);
  }

  const bm25Raw = bm25Scores(docs, focusTokens);
  let bm25Neighbor: number[];
  if (options.neighborGroups && options.neighborGroups.length > 0) {
    bm25Neighbor = bm25Raw.slice();
    for (const [start, end] of options.neighborGroups) {
      for (let i = Math.max(0, start); i < Math.min(end, bm25Raw.length); i++) {
        const prev = i > start ? bm25Raw[i - 1] : 0;
        const next = i + 1 < end ? bm25Raw[i + 1] : 0;
        bm25Neighbor[i] = bm25Raw[i] + NEIGHBOR_BOOST * Math.max(prev, next);
      }
    }
  } else {
    bm25Neighbor = bm25Raw.map((score, i) => {
      const prev = i > 0 ? bm25Raw[i - 1] : 0;
      const next = i < bm25Raw.length - 1 ? bm25Raw[i + 1] : 0;
      return score + NEIGHBOR_BOOST * Math.max(prev, next);
    });
  }

  const zCos = method === "bm25-only" ? units.map(() => 0) : zScores(cosine);
  const zBm25 = zScores(bm25Neighbor);
  const scores = units.map((_, i) =>
    method === "bm25-only"
      ? zBm25[i]
      : COSINE_WEIGHT * zCos[i] + BM25_WEIGHT * zBm25[i],
  );
  return { scores, method };
}

/**
 * Select the passages of `text` that best answer `focus` under `keep`.
 * Pure and deterministic: same text + focus + options always yields the same
 * bytes. See the module header for the signal blend and budget contract.
 */
export function selectFocusedPassages(
  text: string,
  focus: string = "",
  options: FocusSelectionOptions = {},
): FocusSelectionResult {
  const original = typeof text === "string" ? text : "";
  const rawKeep = options.keep ?? DEFAULT_FOCUS_KEEP;
  const keep = Number.isFinite(rawKeep)
    ? Math.min(1, Math.max(0.01, rawKeep))
    : DEFAULT_FOCUS_KEEP;
  const maxUnitTokens =
    options.maxUnitTokens && options.maxUnitTokens > 0
      ? options.maxUnitTokens
      : DEFAULT_MAX_UNIT_TOKENS;
  const minUnits = options.minUnits && options.minUnits >= 1 ? options.minUnits : 4;

  const tokensBefore = estimateTokens(original);
  const budgetTokens = Math.floor(tokensBefore * keep);
  const units = prepareFocusUnits(original, { maxUnitTokens });

  const makePublicUnits = (scores: number[], selected?: Set<number>): FocusUnit[] =>
    units.map((u) => ({
      index: u.index,
      kind: u.kind,
      text: u.text,
      tokens: u.tokens,
      kept: selected ? selected.has(u.index) : true,
      score: scores[u.index] ?? 0,
    }));

  const passThrough = (method: FocusMethod = "none"): FocusSelectionResult =>
    unchangedResult(original, keep, method, units.length, makePublicUnits([]), budgetTokens);

  const focusTokens = tokenize(focus);
  if (keep >= 1 || units.length < minUnits || budgetTokens <= 0 || focusTokens.length === 0) {
    return passThrough("none");
  }

  const { scores: blend, method } = scoreFocusUnits(units, focus);

  const headingUnits = units.filter((u) => u.kind === "heading");
  const headingCost = headingUnits.reduce((sum, u) => sum + u.tokens, 0);
  const pinHeadings =
    headingCost > 0 && headingCost <= Math.floor(budgetTokens * HEADING_PIN_RATIO);

  const render = (selected: Set<number>): { text: string; omittedUnits: number } => {
    const out: string[] = [];
    let omittedRun = 0;
    const flushGap = () => {
      if (omittedRun > 0) {
        out.push(
          `[… ${omittedRun} paragraph${omittedRun === 1 ? "" : "s"} omitted …]`,
        );
        omittedRun = 0;
      }
    };
    for (const u of units) {
      if (selected.has(u.index)) {
        flushGap();
        out.push(u.text);
      } else if (u.kind !== "heading") {
        omittedRun++;
      }
    }
    flushGap();
    const omittedUnits = units.filter(
      (u) => u.kind !== "heading" && !selected.has(u.index),
    ).length;
    return { text: out.join("\n\n"), omittedUnits };
  };

  const selected = new Set<number>();
  if (pinHeadings) {
    for (const h of headingUnits) selected.add(h.index);
  }

  const candidates = units
    .filter((u) => u.kind !== "heading")
    .sort((a, b) => blend[b.index] - blend[a.index] || a.index - b.index);

  const fits = (set: Set<number>): boolean =>
    estimateTokens(render(set).text) <= budgetTokens;

  for (const candidate of candidates) {
    const trial = new Set(selected);
    trial.add(candidate.index);

    if (!pinHeadings && candidate.headingIndex != null) {
      const h = units[candidate.headingIndex];
      if (h && h.kind === "heading" && !trial.has(h.index)) {
        const withHeading = new Set(trial);
        withHeading.add(h.index);
        if (fits(withHeading)) {
          selected.add(candidate.index);
          selected.add(h.index);
          continue;
        }
      }
    }

    if (fits(trial)) {
      selected.add(candidate.index);
    }
  }

  // A single oversized unit may exceed the budget when nothing fits.
  const keptContent = candidates.filter((c) => selected.has(c.index));
  if (keptContent.length === 0 && candidates.length > 0) {
    const best = candidates[0];
    selected.add(best.index);
    if (!pinHeadings && best.headingIndex != null) {
      const h = units[best.headingIndex];
      if (h && h.kind === "heading" && !selected.has(h.index)) {
        const withHeading = new Set(selected);
        withHeading.add(h.index);
        if (fits(withHeading)) selected.add(h.index);
      }
    }
  }

  const rendered = render(selected);
  const tokensAfter = estimateTokens(rendered.text);
  // No gain (everything kept, or the gaps cost more than they save): pass through.
  if (
    rendered.omittedUnits === 0 ||
    tokensAfter >= tokensBefore ||
    rendered.text.trim().length === 0
  ) {
    return unchangedResult(
      original,
      keep,
      method,
      units.length,
      makePublicUnits(blend),
      budgetTokens,
    );
  }

  return {
    text: rendered.text,
    changed: true,
    keep,
    method,
    totalUnits: units.length,
    keptUnits: selected.size,
    omittedUnits: rendered.omittedUnits,
    tokensBefore,
    tokensAfter,
    budgetTokens,
    units: makePublicUnits(blend, selected),
  };
}

/**
 * Apply focus selection to scored retrieval hits, replacing each entry's
 * content with the focused view while preserving the original provenance hash.
 * Returns the input array untouched when selection is off or changes nothing.
 */
export function focusScoredEntries<
  T extends { entry: { content: string; content_hash?: string } },
>(results: T[], focus: string, keep: number | undefined): T[] {
  if (keep === undefined || !Number.isFinite(keep) || keep >= 1) return results;
  let anyChanged = false;
  const mapped = results.map((r) => {
    const originalContent = r.entry.content ?? "";
    const selected = selectFocusedPassages(originalContent, focus, { keep });
    if (!selected.changed) return r;
    anyChanged = true;
    const entry = {
      ...r.entry,
      content: selected.text,
      content_hash: r.entry.content_hash ?? computeContentDigest(originalContent),
    };
    return { ...r, entry: entry as T["entry"] };
  });
  return anyChanged ? mapped : results;
}

/**
 * Replace an entry's content with its focused view when `keep < 1`.
 * Returns the original entry reference when no selection applies.
 */
export function focusEntryContent<T extends { content: string }>(
  entry: T,
  focus: string,
  keep: number | undefined,
): T {
  if (keep === undefined || !Number.isFinite(keep) || keep >= 1) return entry;
  const result = selectFocusedPassages(entry.content, focus, { keep });
  if (!result.changed) return entry;
  return { ...entry, content: result.text };
}

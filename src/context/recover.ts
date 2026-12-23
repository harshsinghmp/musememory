/**
 * T-603: recovery over a stored original.
 *
 * `memory_more` is the read side of the compression contract (T-601) and the
 * originals store (T-602). Every mode is read-only and returns a bounded
 * page: a client that asks for a 4,000-line original gets the first page and
 * the exact next call, not the whole thing.
 *
 * Modes:
 *   page   (default)     — numbered lines from `start_line`
 *   grep                 — case-insensitive matches with 2 lines before / 3 after
 *   about                — paragraphs relevant to a focus, never repeating text
 *                          the shortened view already showed
 *   item / record / field / path — structured access when the original is JSON
 */

import type { Store } from "../store.ts";
import { getOriginal, missingHandleMessage, readOriginalText } from "./originals.ts";
import { markHandleRecovered } from "./meter.ts";

export const DEFAULT_PAGE_LINES = 60;
export const MAX_PAGE_LINES = 200;
const MAX_GREP_MATCHES = 10;
const GREP_BEFORE = 2;
const GREP_AFTER = 3;
const ABOUT_BUDGET_CHARS = 6000;

export interface RecoverRequest {
  handle: string;
  start_line?: number;
  max_lines?: number;
  grep?: string;
  about?: string;
  item?: number;
  record?: string;
  field?: boolean | string;
  path?: string;
}

export interface RecoverResult {
  ok: boolean;
  /** Rendered text for CLI and MCP output. Empty on error. */
  text: string;
  error?: string;
}

function linesOf(text: string): string[] {
  return text.split("\n");
}

/** Rows of a JSON original, or null when the text is not JSON. */
function parseJson(text: string): unknown | null {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function clampPage(n: number | undefined): number {
  if (!Number.isFinite(n) || !n || n < 1) return DEFAULT_PAGE_LINES;
  return Math.min(Math.floor(n), MAX_PAGE_LINES);
}

function renderPage(handle: string, text: string, startLine: number, maxLines: number): string {
  const lines = linesOf(text);
  const total = lines.length;
  const start = Math.min(Math.max(1, Math.floor(startLine)), Math.max(1, total));
  const end = Math.min(total, start + maxLines - 1);
  const slice = lines.slice(start - 1, end);

  const out: string[] = [`[lines ${start}-${end} of ${total}]`];
  for (let i = 0; i < slice.length; i++) {
    const line = slice[i]!;
    if (line.length > 4000) {
      // A single line longer than a page: show its head and say how to reach
      // the rest instead of dumping it.
      out.push(`${start + i}: ${line.slice(0, 4000)}…`);
      out.push(
        `[line ${start + i} is ${line.length} characters; reach the rest with grep, item, record or path instead of paging]`,
      );
    } else {
      out.push(`${start + i}: ${line}`);
    }
  }
  if (end < total) {
    out.push(`[… lines ${start}-${end} of ${total}; next: memory_more(handle='${handle}', start_line=${end + 1})]`);
  } else {
    out.push(`[end of ${total} lines]`);
  }
  return out.join("\n");
}

function grepLines(lines: string[], pattern: RegExp): number[] {
  const out: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i]!)) out.push(i);
    pattern.lastIndex = 0;
  }
  return out;
}

function renderGrep(handle: string, text: string, query: string): string {
  const lines = linesOf(text);
  const lowered = query.toLowerCase();
  const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const attempts: Array<{ label: string; re: RegExp }> = [
    { label: query, re: new RegExp(escapeRe(query), "i") },
  ];
  // Fallbacks when the exact phrase has no hits: explicit `a|b` alternatives
  // or the whitespace-separated words as an OR, then every word together.
  const pipeParts = query
    .split("|")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const words = query.split(/\s+/).filter((w) => w.length >= 2);
  const orParts = pipeParts.length > 1 ? pipeParts : words;
  if (orParts.length > 1) {
    attempts.push({
      label: orParts.join("|"),
      re: new RegExp(orParts.map(escapeRe).join("|"), "i"),
    });
  }

  let matches: number[] = [];
  let used = attempts[0]!;
  let fellBack = false;
  for (const attempt of attempts) {
    matches = grepLines(lines, attempt.re);
    if (matches.length > 0) {
      used = attempt;
      fellBack = attempt !== attempts[0];
      break;
    }
  }

  if (matches.length === 0 && words.length > 1) {
    // Every word as its own requirement: matches where all words appear on
    // the same line, case-insensitive.
    matches = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.toLowerCase();
      if (words.every((w) => line.includes(w.toLowerCase()))) matches.push(i);
    }
    if (matches.length > 0) {
      used = { label: words.join(" + "), re: /./ };
      fellBack = true;
    }
  }

  if (matches.length === 0) {
    return [
      `no line contains "${query}" in ${lines.length} lines.`,
      `Try a shorter fragment, or a word from the line you expect, e.g. memory_more(handle='${handle}', grep='timeout').`,
      `[0 of ${lines.length} lines match ${JSON.stringify(lowered)}]`,
    ].join("\n");
  }

  const display = matches.slice(0, MAX_GREP_MATCHES);
  const out: string[] = [];
  let lastPrinted = -1;
  for (const idx of display) {
    const from = Math.max(0, idx - GREP_BEFORE);
    const to = Math.min(lines.length - 1, idx + GREP_AFTER);
    if (lastPrinted >= 0 && from > lastPrinted + 1) out.push("—");
    for (let i = Math.max(from, lastPrinted + 1); i <= to; i++) {
      const prefix = i === idx ? `${i + 1}:` : `${i + 1}-`;
      const line = lines[i]!;
      out.push(`${prefix} ${line.length > 500 ? `${line.slice(0, 500)}…` : line}`);
      lastPrinted = i;
    }
  }
  const trailer =
    matches.length > MAX_GREP_MATCHES
      ? `[${matches.length} of ${lines.length} lines match ${JSON.stringify(used.label)}; showing the first ${MAX_GREP_MATCHES}; narrow the query or page from a match line]`
      : `[${matches.length} of ${lines.length} lines match ${JSON.stringify(used.label)}${fellBack ? " (matched after fallback)" : ""}; 'N-' lines are the lines around each match]`;
  out.push(trailer);
  return out.join("\n");
}

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length >= 2);
}

function renderAbout(handle: string, text: string, about: string, shown: string | null): string {
  const terms = [...new Set(tokenize(about))];
  if (terms.length === 0) {
    return `nothing to search for in about=${JSON.stringify(about)}. Pass one or more words.`;
  }

  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const shownText = (shown ?? "").toLowerCase();
  const scored: Array<{ idx: number; score: number; text: string }> = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i]!;
    // Never repeat text the shortened view already showed.
    if (shownText && shownText.includes(p.toLowerCase())) continue;
    const tokens = tokenize(p);
    if (tokens.length === 0) continue;
    let score = 0;
    for (const t of terms) {
      for (const tok of tokens) {
        if (tok === t) score += 3;
        else if (tok.startsWith(t) || t.startsWith(tok)) score += 1;
      }
    }
    if (score > 0) scored.push({ idx: i, score, text: p });
  }

  if (scored.length === 0) {
    return [
      `no paragraph outside the view matches ${JSON.stringify(about)}.`,
      `Try grep with one word, or page through the original: memory_more(handle='${handle}', start_line=1)`,
    ].join("\n");
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const out: string[] = [];
  let used = 0;
  let shownCount = 0;
  for (const item of scored) {
    if (used + item.text.length > ABOUT_BUDGET_CHARS && shownCount > 0) break;
    out.push(`[paragraph ${item.idx + 1}]`);
    out.push(item.text);
    used += item.text.length;
    shownCount++;
  }
  out.push(
    `[${shownCount} of ${scored.length} matching paragraphs, highest match first; ${paragraphs.length} paragraphs total; full text: memory_more(handle='${handle}', start_line=1)]`,
  );
  return out.join("\n");
}

/** Minimal JSONPath subset: `$`, `.key`, `[index]`, `["key"]`. */
export function selectJsonPath(root: unknown, path: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = path.trim();
  if (!trimmed.startsWith("$")) {
    return { ok: false, error: `path must start with "$", e.g. $.items[2].tags` };
  }
  let rest = trimmed.slice(1);
  let current: unknown = root;
  while (rest.length > 0) {
    let m = rest.match(/^\.([A-Za-z0-9_$-]+)/);
    if (m) {
      const key = m[1]!;
      if (current === null || typeof current !== "object" || Array.isArray(current)) {
        return { ok: false, error: `path segment ".${key}" needs an object at that point` };
      }
      const record = current as Record<string, unknown>;
      if (!(key in record)) {
        return {
          ok: false,
          error: `no key "${key}" at that point; available keys: ${Object.keys(record).slice(0, 20).join(", ")}`,
        };
      }
      current = record[key];
      rest = rest.slice(m[0].length);
      continue;
    }
    m = rest.match(/^\[(\d+)\]/);
    if (m) {
      const idx = Number(m[1]);
      if (!Array.isArray(current)) {
        return { ok: false, error: `index [${idx}] needs an array at that point` };
      }
      if (idx < 0 || idx >= current.length) {
        return { ok: false, error: `index [${idx}] is out of range (array has ${current.length} items)` };
      }
      current = current[idx];
      rest = rest.slice(m[0].length);
      continue;
    }
    m = rest.match(/^\[['"]([^'"]+)['"]\]/);
    if (m) {
      const key = m[1]!;
      if (current === null || typeof current !== "object" || Array.isArray(current)) {
        return { ok: false, error: `key ${JSON.stringify(key)} needs an object at that point` };
      }
      const record = current as Record<string, unknown>;
      if (!(key in record)) {
        return {
          ok: false,
          error: `no key ${JSON.stringify(key)} at that point; available keys: ${Object.keys(record).slice(0, 20).join(", ")}`,
        };
      }
      current = record[key];
      rest = rest.slice(m[0].length);
      continue;
    }
    return { ok: false, error: `could not parse path at ${JSON.stringify(rest)}; supported: $.key, [index], ["key"]` };
  }
  return { ok: true, value: current };
}

/** A top-level array, or the first array-valued property of an object wrapper. */
function structuredArray(parsed: unknown): { items: unknown[] } | null {
  if (Array.isArray(parsed)) return { items: parsed };
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.items)) return { items: record.items };
    for (const value of Object.values(record)) {
      if (Array.isArray(value)) return { items: value };
    }
  }
  return null;
}

function stringifyValue(value: unknown, cap = 8000): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > cap ? `${text.slice(0, cap)}…` : text;
}

function structuredLookup(handle: string, text: string, req: RecoverRequest): string | null {
  const wantsStructured =
    req.item !== undefined || req.record !== undefined || req.field !== undefined || req.path !== undefined;
  if (!wantsStructured) return null;

  const parsed = parseJson(text);
  if (parsed === null) {
    return `this original is not JSON, so item/record/field/path do not apply. Try grep or about.`;
  }

  if (req.path !== undefined) {
    const selected = selectJsonPath(parsed, String(req.path));
    if (!selected.ok) return `path error: ${selected.error}`;
    return stringifyValue(selected.value);
  }

  if (req.item !== undefined) {
    const idx = Number(req.item);
    const target = Array.isArray(parsed) ? parsed : structuredArray(parsed)?.items ?? null;
    if (target === null) {
      if (idx === 0) return stringifyValue(parsed);
      return `this original is an object, not an array; item 0 returns the whole object.`;
    }
    if (!Number.isInteger(idx) || idx < 0 || idx >= target.length) {
      return `item ${req.item} is out of range: this array has ${target.length} items (0..${target.length - 1}).`;
    }
    return stringifyValue(target[idx]);
  }

  if (req.record !== undefined) {
    const raw = String(req.record).trim();
    const parts = raw.split(/\s+/);
    if (parts.length < 2) return `record needs KEY VALUE, e.g. record='id m_207'`;
    const key = parts[0]!;
    const value = parts.slice(1).join(" ");
    const target = Array.isArray(parsed) ? parsed : structuredArray(parsed)?.items ?? null;
    if (target === null) {
      const record = parsed as Record<string, unknown>;
      if (!(key in record)) {
        return `no key "${key}"; available keys: ${Object.keys(record).slice(0, 20).join(", ")}`;
      }
      return String(record[key]) === value
        ? stringifyValue(record)
        : `record.${key} is ${JSON.stringify(record[key])}, not ${JSON.stringify(value)}`;
    }
    const hits = target.filter(
      (item) => item && typeof item === "object" && String((item as Record<string, unknown>)[key]) === value,
    );
    if (hits.length === 0) {
      const keys = target[0] && typeof target[0] === "object" ? Object.keys(target[0] as object).slice(0, 20).join(", ") : "(none)";
      return `no record with ${key}=${JSON.stringify(value)} among ${target.length} items. Keys in the first item: ${keys}`;
    }
    if (hits.length > 1) {
      const choices = hits.slice(0, 12).map((h, i) => `${i}: ${JSON.stringify(h).slice(0, 160)}`);
      return `record ${key}=${JSON.stringify(value)} is ambiguous — ${hits.length} items match:\n${choices.join("\n")}\nNarrow with another field, or use path.`;
    }
    return stringifyValue(hits[0]);
  }

  if (req.field !== undefined) {
    const which = typeof req.field === "string" && req.field.length > 0 ? req.field : null;
    const target = Array.isArray(parsed) ? parsed : null;
    const sample = target ? target[0] : parsed;
    if (!sample || typeof sample !== "object" || Array.isArray(sample)) {
      return `field needs an array of objects or an object; this original has ${Array.isArray(parsed) ? "scalar array items" : typeof parsed}.`;
    }
    const keys = Object.keys(sample as object);
    if (!which) {
      return `top-level fields: ${keys.join(", ")}`;
    }
    if (target) {
      const values = target
        .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>)[which] : undefined))
        .filter((v) => v !== undefined);
      if (values.length === 0) return `no field "${which}" in any item; fields: ${keys.join(", ")}`;
      const uniq = [...new Set(values.map((v) => JSON.stringify(v)))];
      return `field "${which}" across ${values.length} items: ${uniq.slice(0, 60).join(", ")}${uniq.length > 60 ? `, … (${uniq.length} distinct)` : ""}`;
    }
    const record = parsed as Record<string, unknown>;
    // An object wrapper around a list (e.g. { items: [...] }) exposes the
    // fields of its items by name, and its own fields otherwise.
    const wrapped = structuredArray(parsed);
    if (wrapped) {
      const values = wrapped.items
        .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>)[which] : undefined))
        .filter((v) => v !== undefined);
      if (values.length > 0) {
        const uniq = [...new Set(values.map((v) => JSON.stringify(v)))];
        return `field "${which}" across ${values.length} items: ${uniq.slice(0, 60).join(", ")}${uniq.length > 60 ? `, … (${uniq.length} distinct)` : ""}`;
      }
    }
    if (!(which in record)) return `no field "${which}"; fields: ${keys.join(", ")}`;
    return stringifyValue(record[which]);
  }

  return null;
}

/**
 * Run one recovery request against a stored original. Never mutates the
 * original; renews its expiry on a successful read.
 */
export function recoverOriginal(store: Store, req: RecoverRequest): RecoverResult {
  const handle = typeof req.handle === "string" ? req.handle.trim() : "";
  if (!/^[0-9a-f]{16}$/.test(handle)) {
    return {
      ok: false,
      text: "",
      error: `handle must be 16 lowercase hex characters; got ${JSON.stringify(req.handle ?? "")}`,
    };
  }

  const row = getOriginal(store, handle);
  const text = row ? readOriginalText(store, handle) : null;
  if (!row || text === null) {
    return { ok: false, text: "", error: missingHandleMessage(store, handle) };
  }
  try {
    markHandleRecovered(store, handle);
  } catch {}

  const structured = structuredLookup(handle, text, req);
  if (structured !== null) return { ok: true, text: structured };

  if (req.grep !== undefined && String(req.grep).length > 0) {
    return { ok: true, text: renderGrep(handle, text, String(req.grep)) };
  }
  if (req.about !== undefined && String(req.about).length > 0) {
    return { ok: true, text: renderAbout(handle, text, String(req.about), row.shown) };
  }

  const startLine = req.start_line !== undefined ? Number(req.start_line) : 1;
  const maxLines = clampPage(req.max_lines !== undefined ? Number(req.max_lines) : undefined);
  return { ok: true, text: renderPage(handle, text, startLine, maxLines) };
}

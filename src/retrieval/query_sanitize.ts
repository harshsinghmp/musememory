/**
 * T-504: Query filter-token sanitization.
 *
 * Strips leading `#` filter/tag syntax (e.g., `#foo`, `#123`) from search queries
 * so they are not misread as lexical search terms, while preserving known
 * language tokens (`C#`, `F#`) and explicit intentional tags.
 */

export const KNOWN_HASH_LANGUAGE_TOKENS = new Set(["c#", "f#"]);

export interface SanitizeQueryOptions {
  /** Intentional tag names (with or without leading `#`) to retain as search terms. */
  intentionalTags?: Iterable<string>;
  /** When true, keep all leading `#tag` tokens (with the leading `#` removed). */
  preserveTags?: boolean;
}

/**
 * True when a token (ignoring trailing sentence punctuation) is a known
 * programming language identifier ending in `#` (`C#`, `F#`).
 */
export function isKnownHashLanguageToken(token: string): boolean {
  if (!token) return false;
  const trimmed = token.replace(/[.,;:!?)]+$/, "").toLowerCase();
  return KNOWN_HASH_LANGUAGE_TOKENS.has(trimmed);
}

/**
 * Sanitizes leading `#` tokens from search queries unless the token is a known
 * language token (`C#`, `F#`) or an intentional tag.
 */
export function sanitizeSearchQuery(query: string, options: SanitizeQueryOptions = {}): string {
  if (!query || typeof query !== "string") return "";
  const trimmed = query.trim();
  if (!trimmed) return "";

  const intentionalSet = new Set<string>();
  if (options.intentionalTags) {
    for (const raw of options.intentionalTags) {
      const normalized = String(raw).replace(/^#+/, "").trim().toLowerCase();
      if (normalized) intentionalSet.add(normalized);
    }
  }

  const kept: string[] = [];
  for (const token of trimmed.split(/\s+/)) {
    if (!token) continue;
    if (isKnownHashLanguageToken(token)) {
      kept.push(token);
      continue;
    }
    if (token.startsWith("#")) {
      const body = token.replace(/^#+/, "");
      if (!body) continue;
      if (options.preserveTags || intentionalSet.has(body.toLowerCase())) {
        kept.push(body);
      }
      continue;
    }
    kept.push(token);
  }

  return kept.join(" ");
}

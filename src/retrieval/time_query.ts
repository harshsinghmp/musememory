/**
 * T-618: Lightweight time-question detector for recency weighting.
 *
 * Intentionally incomplete: uses a short deterministic word list ("recent",
 * "latest", "today", "ago", and "last/this/past" + period) rather than
 * attempting semantic time parsing. Unknown phrasings miss on purpose so
 * recency stays a 10% tie-breaker instead of outranking stronger content.
 */

export const NON_TIME_RECENCY_WEIGHT = 0.1;

const TIME_KEYWORDS = new Set([
  "recent",
  "recently",
  "latest",
  "today",
  "yesterday",
  "newest",
  "ago",
]);

const RELATIVE_TIME_MODIFIERS = new Set(["last", "this", "past"]);

const TIME_PERIODS = new Set([
  "hour",
  "hours",
  "day",
  "days",
  "week",
  "weeks",
  "month",
  "months",
  "quarter",
  "quarters",
  "year",
  "years",
  "sprint",
  "session",
]);

/**
 * Returns `true` only when `queryTokens` explicitly asks about time using the
 * short documented word list above.
 */
export function isTimeQuery(queryTokens: string[]): boolean {
  for (let i = 0; i < queryTokens.length; i++) {
    const token = queryTokens[i]!.toLowerCase();
    if (TIME_KEYWORDS.has(token)) return true;
    if (RELATIVE_TIME_MODIFIERS.has(token) && i + 1 < queryTokens.length) {
      const next = queryTokens[i + 1]!.toLowerCase();
      if (TIME_PERIODS.has(next)) return true;
    }
  }
  return false;
}

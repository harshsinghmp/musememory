/**
 * Shared coercion for memory link fields (`supersedes`, `superseded_by`).
 *
 * Memory entries are hand-editable YAML, so a link field may be authored as a
 * single scalar id or as a list. The rule is pure coercion — it deliberately
 * does **not** trim, split on commas, drop empty values or dedupe, and an
 * already-normalised array is returned by reference rather than copied. Every
 * caller has always relied on those exact semantics, so they are preserved
 * verbatim; changing them is a product decision, not a refactor.
 */
export function normalizeIdArray(val: string | string[] | null | undefined): string[] {
  if (!val) return [];
  if (typeof val === "string") return [val];
  return val;
}

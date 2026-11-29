import { createHash } from "node:crypto";

/**
 * Normalises content for content-addressed digests.
 *
 * The rule is exactly one pass of: lowercase, collapse every whitespace run
 * (spaces, tabs, CRLF and LF alike) to a single space, then trim both ends.
 * Deliberately **not** applied: Unicode normalisation (NFC/NFD are left as
 * authored, so composed and decomposed accents hash differently), punctuation
 * or markdown stripping (that is `quality/dedup.ts` `normalizeText`, which is
 * stricter and must not be folded in here), and line-ending rewriting (the
 * whitespace collapse already makes CRLF and LF agree).
 *
 * Both dedup stores have recorded digests under these semantics, so they are
 * preserved verbatim — strengthening or weakening this changes stored hashes.
 */
export function normalizeContentForDigest(content: string): string {
  return content.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Full SHA-256 hex digest of {@link normalizeContentForDigest}. */
export function computeContentDigest(content: string): string {
  return createHash("sha256").update(normalizeContentForDigest(content)).digest("hex");
}

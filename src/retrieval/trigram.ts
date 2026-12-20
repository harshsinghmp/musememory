/**
 * Deterministic local trigram embedding — the offline fallback behind
 * `src/vector.ts` and the static embedding signal for T-610 focus selection.
 *
 * It lives in its own leaf module so selection code imported by the retrieval
 * formatter can reuse it without pulling in the vector-index facade (which
 * would create an import cycle through `retrieval.ts`). No model download, no
 * clocks, no randomness: the same text always produces the same vector.
 */

/** Embedding width. Also the `vec0` column dimension (`embedding float[DIMS]`). */
export const DIMS = 256;

/** Deterministic FNV-1a hash → trigram bucket. */
function hashTrigram(tri: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < tri.length; i++) {
    h ^= tri.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return Math.abs(h) % DIMS;
}

/**
 * Hashed char-trigram bag projected to a fixed 256-dim vector, L2-normalized.
 * Fully deterministic and offline — same text always yields the same vector.
 */
export function embed(text: string): number[] {
  const normalized = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const vec = new Array<number>(DIMS).fill(0);
  for (let i = 0; i + 3 <= normalized.length; i++) {
    vec[hashTrigram(normalized.slice(i, i + 3))]++;
  }
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  return norm > 0 ? vec.map((v) => v / norm) : vec;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < DIMS; i++) dot += a[i] * b[i];
  return dot; // both inputs are L2-normalized
}

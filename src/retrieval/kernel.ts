/**
 * Issue #506 (refactor half): mirrors `src/store/kernel.ts`.
 *
 * `formatPromptContext` moved to `format.ts`, but it renders the result of
 * `queryContext`, which stays in the facade. Importing `../retrieval.ts` from
 * `format.ts` would make the facade import a module that imports it back, so
 * the facade binds its query entry point here once at module load and
 * `format.ts` calls it through `retrievalKernel()`.
 *
 * This is the only runtime binding the split adds, and it holds a reference to
 * the same `queryContext` the facade exports — no wrapper, no re-resolution, so
 * the traced entry point and its span behaviour are unchanged.
 */
import type { Store } from "../store.ts";
import type { ContextQueryOptions, SearchResult } from "./contracts.ts";

export interface RetrievalKernel {
  queryContext(store: Store, query?: string, options?: ContextQueryOptions): SearchResult;
}

let kernel: RetrievalKernel | undefined;

/** Called once by `src/retrieval.ts` (the facade) after its declarations are hoisted. */
export function bindRetrievalKernel(next: RetrievalKernel): void {
  kernel = next;
}

/**
 * The facade's query entry point. Throws rather than guessing: a `retrieval/*`
 * module reached without the facade is a wiring bug, not a degraded mode.
 */
export function retrievalKernel(): RetrievalKernel {
  if (!kernel) {
    throw new Error(
      "retrieval kernel is not bound — import src/retrieval.ts (the retrieval facade) before calling src/retrieval/format.ts",
    );
  }
  return kernel;
}

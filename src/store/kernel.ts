import type { MemoryEntry } from "../types.ts";
import type { SqliteDatabase } from "../sqlite.ts";
import type { Store } from "../store.ts";

/**
 * #506: the primitives the split modules need but that stay in the facade —
 * `get`/`save` (the read + write paths), the tombstone marker, the write
 * transaction and the entry-level helpers. Importing them from `store.ts` would
 * make the facade import a module that imports it back, so `store.ts` binds this
 * kernel once at module load instead.
 *
 * The facade's module body runs after these modules are evaluated (they declare,
 * they do not call), so every binding is in place before the first call.
 */
export interface StoreKernel {
  get(store: Store, id: string): MemoryEntry | null;
  save(store: Store, entry: MemoryEntry): void;
  isTombstoned(store: Store, id: string): boolean;
  setTombstone(store: Store, id: string, marker: { at: string; by: string } | null): void;
  withTransaction<T>(db: SqliteDatabase | undefined, fn: () => T): T;
  nowIso(): string;
  closeOutValidity(entry: MemoryEntry, options?: { valid_to_exact?: boolean; valid_to?: string }): void;
  extractEntryText(entry: Partial<MemoryEntry>): string;
}

let kernel: StoreKernel | undefined;

/** Called once by `src/store.ts` (the facade) after its declarations are hoisted. */
export function bindStoreKernel(next: StoreKernel): void {
  kernel = next;
}

/**
 * The facade's primitives. Throws rather than returning a partial object: a
 * `store/*` module reached without the facade is a wiring bug, not a degraded mode.
 */
export function storeKernel(): StoreKernel {
  if (!kernel) {
    throw new Error("store kernel is not bound — import src/store.ts (the store facade) before calling src/store/*");
  }
  return kernel;
}

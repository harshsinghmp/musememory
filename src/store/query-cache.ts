import { existsSync, statSync } from "node:fs";
import type { MemoryEntry } from "../types.ts";
import type { Store } from "../store.ts";
import { getContentGeneration } from "../sqlite.ts";

/**
 * #506: the read-cache invalidation cluster — content generation, the access
 * telemetry overlay and the openStore dirty gate. Split out of `store.ts` behind
 * the facade; behaviour and SQL are unchanged. Imports the facade for types only,
 * so there is no runtime cycle back into it.
 */

/**
 * T-020 (revised): the read cache is invalidated by CONTENT writes, not by every
 * committed statement. The generation lives beside `insertOrReplaceMemory`
 * (`src/sqlite.ts`), which is the single write choke point, so a direct insert
 * outside `save()` still invalidates the cache. Access-telemetry UPDATEs do not.
 *
 * This does not weaken external-write detection: `total_changes()` is
 * per-connection, so another process's write never moved it either — the
 * directory-mtime guard covers YAML drops.
 */
export function contentGenerationOf(store: Store): number | undefined {
  if (!store.db) return undefined;
  return getContentGeneration(store.db);
}

/**
 * Access-telemetry overlay (T-020 revised companion).
 *
 * `recordAccessFor` writes `last_accessed_at`/`access_count` straight to SQLite.
 * Those writes no longer invalidate the list cache — that invalidation is what
 * made every ranked query re-parse the whole store — so a cache hit would serve
 * the counts from before the query. The overlay carries only the values written
 * since the cache was filled and is applied to the returned copies, which keeps
 * the visible contract at O(results) instead of O(store).
 */
interface AccessStamp {
  at: string;
  count: number;
}
const accessOverlay = new WeakMap<Store, Map<string, AccessStamp>>();

/** Record an access increment so cached listings reflect it immediately. */
export function noteAccess(store: Store, id: string, at: string, count: number): void {
  if (typeof id !== "string" || id.length === 0) return;
  let map = accessOverlay.get(store);
  if (!map) {
    map = new Map();
    accessOverlay.set(store, map);
  }
  map.set(id, { at, count });
}

/** Drop an overlay entry when the row itself is rewritten from content. */
export function clearAccessOverlay(store: Store, id: string): void {
  accessOverlay.get(store)?.delete(id);
}

export function withAccessOverlay(store: Store, entries: MemoryEntry[]): MemoryEntry[] {
  const map = accessOverlay.get(store);
  if (!map || map.size === 0) return entries;
  let changed = false;
  const out = entries.map((e) => {
    const stamp = map.get(e.id);
    if (!stamp) return e;
    changed = true;
    return { ...e, last_accessed_at: stamp.at, access_count: stamp.count };
  });
  return changed ? out : entries;
}

export function getStoreMemoriesFingerprint(store: Store): string {
  if (store.db) {
    try {
      const row = store.db.query<{ count: number; max_up: string }>(
        `SELECT count(*) AS count, coalesce(max(updated_at), '') AS max_up FROM memories`
      ).get();
      if (row) return `${row.count}:${row.max_up}`;
    } catch {}
  }
  if (existsSync(store.dir)) {
    try {
      return `dir:${statSync(store.dir).mtimeMs}`;
    } catch {}
  }
  return "none";
}

interface StoreDirtyState {
  lastWikiFingerprint?: string;
  lastConstraintsFingerprint?: string;
  lastConstraintsMtimeMs?: number;
}

const storeDirtyStateRegistry = new Map<string, StoreDirtyState>();

/**
 * Resets the in-process dirty gate state for a memory directory (or all directories).
 * Useful for test isolation or forced recompilation.
 */
export function resetStoreDirtyState(memoryDir?: string): void {
  if (memoryDir) {
    for (const key of storeDirtyStateRegistry.keys()) {
      if (key === memoryDir || key.startsWith(memoryDir)) {
        storeDirtyStateRegistry.delete(key);
      }
    }
  } else {
    storeDirtyStateRegistry.clear();
  }
}

/**
 * Get-or-create the dirty-gate record for a store key. `openStore` used to inline
 * this map get/set pair; the registry stays private to this module.
 */
export function storeDirtyStateFor(key: string): StoreDirtyState {
  let state = storeDirtyStateRegistry.get(key);
  if (!state) {
    state = {};
    storeDirtyStateRegistry.set(key, state);
  }
  return state;
}

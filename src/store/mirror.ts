import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as yaml from "js-yaml";
import type { MemoryEntry } from "../types.ts";
import type { Store } from "../store.ts";

/**
 * #506: the YAML mirror — the export/rollback surface beside SQLite. Path mapping
 * (`slugifyId`/`fileForId`), the reads (`getFromYaml`, `readYamlMirrorEntry`) and the
 * dual-write all live here. The `list()` reconciliation sweep stays in the facade:
 * it is interleaved with the read cache and the filter pushdown, so moving it would
 * drag the whole `list` flow. Types only from the facade — no runtime cycle.
 */

/** Safe slug from an id: keep [a-z0-9_-], trim leading/trailing dashes and underscores. */
export function slugifyId(id: string): string {
  if (typeof id !== "string") return "entry";
  const slug = id
    .replace(/[^a-z0-9_-]/gi, "")
    .replace(/^[-_]+|[-_]+$/g, "")
    .toLowerCase();
  return slug.length > 0 ? slug : "entry";
}

export function fileForId(store: Store, id: string): string {
  if (typeof id !== "string" || id.length === 0) {
    throw new TypeError("Invalid memory id: expected a non-empty string");
  }
  const safeFilename = `${slugifyId(id)}.yaml`;
  const target = resolve(store.dir, safeFilename);
  const base = resolve(store.dir);
  if (!target.startsWith(base)) {
    throw new Error(`Security Violation: Path traversal detected for id "${id}"`);
  }
  return target;
}

export function getFromYaml(store: Store, id: string): MemoryEntry | null {
  if (typeof id !== "string" || id.length === 0) return null;
  const file = fileForId(store, id);
  if (!existsSync(file)) return null;
  try {
    const raw = readFileSync(file, "utf8");
    const parsed = yaml.load(raw, { schema: yaml.JSON_SCHEMA });
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const entry = parsed as MemoryEntry;
    if (typeof entry.id !== "string" || entry.id.length === 0) return null;
    return entry;
  } catch {
    return null;
  }
}

/**
 * Issue #595: read one YAML mirror file by the path the directory listing already
 * gave us. The hydration path used to call `getFromYaml(store, stem)`, which
 * re-derived the filename as `slugifyId(stem) + ".yaml"` — a second stat plus a
 * path-mapping round trip per file, and a silent skip for any file whose stem did
 * not slugify back to itself.
 *
 * The validity contract is unchanged: unreadable file, invalid YAML, a non-object
 * (or array) document, or a document missing a field the `memories` schema
 * declares `NOT NULL` is skipped, never inserted. Those entries could not have
 * been written by the old path either — a NOT NULL violation threw and rolled
 * back the whole rehydrate — so skipping one keeps the rest of the mirror.
 */
export function readYamlMirrorEntry(memoriesDir: string, file: string): MemoryEntry | null {
  try {
    const parsed = yaml.load(readFileSync(join(memoriesDir, file), "utf8"), { schema: yaml.JSON_SCHEMA });
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const entry = parsed as MemoryEntry;
    if (typeof entry.id !== "string" || entry.id.length === 0) return null;
    if (typeof entry.title !== "string" || typeof entry.content !== "string") return null;
    if (typeof entry.project !== "string" || typeof entry.status !== "string") return null;
    if (typeof entry.created_at !== "string" || typeof entry.updated_at !== "string") return null;
    return entry;
  } catch {
    return null;
  }
}

/**
 * R29: write the per-entry YAML mirror beside SQLite (opt-out via
 * `StoreOptions.yamlMirror` / MUSE_YAML_MIRROR=0). Atomic: dump to a sibling
 * `.tmp` then rename. A failure is a single warning, never a failed write —
 * SQLite stays authoritative. Returns the mirror's mtime for the L0 cache stamp.
 */
export function writeYamlMirrorEntry(store: Store, entry: MemoryEntry): number | undefined {
  if (store.yamlMirror === false) return undefined;
  let mtimeMs: number | undefined;
  try {
    const file = fileForId(store, entry.id);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, yaml.dump(entry, { lineWidth: 120 }), "utf8");
    renameSync(tmp, file);
    try {
      mtimeMs = statSync(file).mtimeMs;
    } catch {}
  } catch (err: unknown) {
    console.warn(`[WARN] Dual-write YAML failed for memory '${entry.id}':`, err instanceof Error ? err.message : String(err));
  }
  return mtimeMs;
}

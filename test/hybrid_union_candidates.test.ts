/**
 * Issue #498 — candidate-generation half, opt-in: `candidateSource: "union"`.
 *
 * The shipped hybrid path scores only what the vector index can produce: the
 * vec0 KNN rows, or the index.json/cosine scan. A memory that never made it
 * into the vector index — no `memory_vec` row, no index.json entry — can
 * therefore never be a candidate, however well it matches lexically.
 *
 * `candidateSource: "union"` widens candidate generation to the lexical ∪
 * semantic union the `prefilter` stage already uses (`collectUnionCandidates`):
 * FTS5/BM25 hits plus vec0 KNN hits, deduped, over-fetched, and then scored with
 * the SAME cosine (`embed(indexedText(entry))`) and BM25 (`corpusStatistics`)
 * inputs the index path uses. It is opt-in and off by default precisely because
 * it narrows the corpus to an over-fetch window instead of scanning it.
 *
 * What these tests pin:
 * 1. a memory with no `memory_vec` row is absent from the default path and
 *    present with `"union"`, for a query it matches lexically;
 * 2. the default candidate source is exactly the shipped `"vec"` path;
 * 3. the lifecycle, trust and freshness gates still run on union candidates and
 *    still run BEFORE the page is cut, so the page is never short;
 * 4. the JSON fallback still answers with the default, and the union still
 *    returns results when vec0 is unavailable.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, confirm, supersede, type Store } from "../src/store.ts";
import { createCodeAnchor, attachAnchorToMemory } from "../src/anchors/index.ts";
import { clearFreshnessCache } from "../src/orchestrator/freshness.ts";
import { collectUnionCandidates } from "../src/retrieval.ts";
import { DIMS, embed, hybridSearch, rebuildIndex, saveIndex } from "../src/vector.ts";
import {
  getVecIndex,
  getVecLoaderMode,
  setVecLoaderMode,
  vecCount,
  vecKnn,
  vecMetaSet,
  type VecLoaderMode,
} from "../src/vector/vec-index.ts";
import { makeTempRoot } from "./helpers.ts";
import type { MemoryEntry } from "../src/types.ts";

/** Rare enough that nothing in the fixtures matches it by accident. */
const QUERY = "zebra quarantine protocol";

const ZEBRA_SOURCE = `export function quarantine(user: string): boolean {\n  return user.length > 0;\n}\n`;
const ZEBRA_DRIFTED = `export function quarantine(user: string, token?: string): boolean {\n  return user.length > 0 && !!token;\n}\n`;

const BACKENDS: Array<{ name: string; mode: VecLoaderMode }> = [
  { name: "vec0", mode: "auto" },
  { name: "json-fallback", mode: "disabled" },
];

const initialLoaderMode = getVecLoaderMode();

/** `memory_vec` only exists when sqlite-vec loads; the row-deletion case needs it. */
function probeVec0(): boolean {
  const root = makeTempRoot();
  try {
    const store = openStore(join(root, ".memory"));
    return getVecIndex(store.db ?? null, DIMS) !== null;
  } catch {
    return false;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const VEC0_LIVE = probeVec0();

type SeedOptions = Omit<Parameters<typeof propose>[1], "title" | "content" | "project">;

for (const backend of BACKENDS) {
  describe(`Issue #498: candidateSource union (${backend.name})`, () => {
    let root: string;
    let memoryDir: string;
    let store: Store;
    let lexicalOnly: MemoryEntry;
    let fresh: MemoryEntry;
    let untrusted: MemoryEntry;
    let superseded: MemoryEntry;
    let anchored: MemoryEntry;

    const seed = (title: string, content: string, extra: SeedOptions = {}): MemoryEntry =>
      confirm(store, propose(store, { title, content, project: "test", ...extra }).id!)!;

    beforeEach(() => {
      clearFreshnessCache();
      setVecLoaderMode(backend.mode);

      root = makeTempRoot();
      memoryDir = join(root, ".memory");
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "src", "zebra.ts"), ZEBRA_SOURCE, "utf8");

      store = openStore(memoryDir);

      // The memory the vector index will NOT hold (its row is deleted below).
      lexicalOnly = seed("Zebra quarantine protocol", QUERY);
      // A second, unanchored memory for the same query — always fresh.
      fresh = seed(
        "Zebra quarantine protocol fallback",
        "zebra quarantine protocol guidance for a fresh session and a second reader",
      );
      // Untrusted provenance — withheld by default (T-075).
      untrusted = seed("Zebra quarantine protocol untrusted", QUERY, { trust: "untrusted" });
      // Superseded lifecycle row — the gatherer includes it, the row gate drops it.
      superseded = seed("Zebra quarantine protocol legacy", QUERY);
      const replacement = seed("Zebra quarantine protocol current", "zebra quarantine protocol current answer");
      supersede(store, superseded.id, replacement.id);

      // A memory whose cited symbol has drifted out of the live workspace.
      anchored = seed("Zebra quarantine anchor", "zebra quarantine protocol src/zebra.ts");
      const anchor = createCodeAnchor(root, {
        kind: "symbol",
        filePath: "src/zebra.ts",
        symbolName: "quarantine",
      });
      attachAnchorToMemory(store, anchored.id, anchor, "test", { workspaceRoot: root });

      // The JSON/cosine snapshot the fallback backend reads.
      saveIndex(rebuildIndex(store), memoryDir);
    });

    afterEach(() => {
      setVecLoaderMode(initialLoaderMode);
      clearFreshnessCache();
      rmSync(root, { recursive: true, force: true });
    });

    it("defaults to the shipped vec candidate source", () => {
      const byDefault = hybridSearch(store, memoryDir, QUERY, { limit: 10, workspaceRoot: root });
      const explicitVec = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        candidateSource: "vec",
      });
      // Not "similar" — identical: `candidateSource` absent must take the same branch.
      expect(byDefault?.map((r) => r.entry.id)).toEqual(explicitVec?.map((r) => r.entry.id));
      expect(byDefault?.map((r) => r.score)).toEqual(explicitVec?.map((r) => r.score));
    });

    it("still applies the lifecycle row gate to union candidates", () => {
      // The gatherer is deliberately permissive — superseded rows are IN the pool.
      const pool = collectUnionCandidates(store, QUERY, 10).map((e) => e.id);
      expect(pool).toContain(superseded.id);

      const union = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        candidateSource: "union",
      })!;
      expect(union.map((r) => r.entry.id)).not.toContain(superseded.id);
      // The same gate the shipped path applies, still opt-out-able.
      const widened = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        candidateSource: "union",
        includeSuperseded: true,
      })!;
      expect(widened.map((r) => r.entry.id)).toContain(superseded.id);
    });

    it("still applies the trust gate to union candidates", () => {
      const union = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        candidateSource: "union",
      })!;
      expect(union.map((r) => r.entry.id)).not.toContain(untrusted.id);

      const widened = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        candidateSource: "union",
        includeUntrusted: true,
      })!;
      expect(widened.map((r) => r.entry.id)).toContain(untrusted.id);
    });

    it("still applies the freshness gate to union candidates", () => {
      writeFileSync(join(root, "src", "zebra.ts"), ZEBRA_DRIFTED, "utf8");
      clearFreshnessCache();

      const union = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        candidateSource: "union",
      })!;
      expect(union.map((r) => r.entry.id)).not.toContain(anchored.id);

      const widened = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        candidateSource: "union",
        includeDrifted: true,
      })!;
      const served = widened.find((r) => r.entry.id === anchored.id);
      expect(served).toBeDefined();
      // The gate stamps the provenance warning; the hybrid path never re-derives it.
      expect((served!.entry as MemoryEntry & { freshness_warning?: string }).freshness_warning).toContain(
        "FRESHNESS",
      );
    });

    it("returns results from the lexical half alone when vec0 is unavailable", () => {
      // In the json-fallback backend the vec0 table is never opened, so this is
      // the FTS5-only union — the reason the stage can answer with no vector
      // index at all. (In the vec0 backend it also pins the FTS5 half directly.)
      setVecLoaderMode("disabled");
      rmSync(join(memoryDir, "index.json"), { force: true });

      const union = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        candidateSource: "union",
      });
      expect(union).not.toBeNull();
      expect(union!.length).toBeGreaterThan(0);
      expect(union!.map((r) => r.entry.id)).toContain(fresh.id);
      for (const hit of union!) {
        expect(Number.isFinite(hit.score)).toBe(true);
        expect(Number.isFinite(hit.cosine)).toBe(true);
        expect(Number.isFinite(hit.bm25)).toBe(true);
      }
    });
  });
}

describe("Issue #498: candidateSource union with a missing vector row", () => {
  let root: string;
  let memoryDir: string;
  let store: Store;

  beforeEach(() => {
    clearFreshnessCache();
    setVecLoaderMode("auto");
    root = makeTempRoot();
    memoryDir = join(root, ".memory");
    mkdirSync(memoryDir, { recursive: true });
    store = openStore(memoryDir);
  });

  afterEach(() => {
    setVecLoaderMode(initialLoaderMode);
    clearFreshnessCache();
    rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(!VEC0_LIVE)("serves a lexically-matched memory the vector index never received", () => {
    const seed = (title: string, content: string): MemoryEntry =>
      confirm(store, propose(store, { title, content, project: "test" }).id!)!;

    const lexicalOnly = seed("Zebra quarantine protocol", QUERY);
    seed("Dark mode palette", "css variables for the dark theme colors");
    seed("Postgres pool sizing", "connection pool max clients for postgres under load");

    const vec = getVecIndex(store.db ?? null, DIMS)!;
    expect(vec).not.toBeNull();

    // The memory row and its FTS row survive; only its vector row is gone.
    store.db!.run(`DELETE FROM memory_vec WHERE memory_id = ?`, [lexicalOnly.id]);
    // Pin the lazy backfill as already done, or the first hybridSearch would
    // legitimately rebuild the row from the stored content.
    vecMetaSet(vec, "backfill_v1", "done");

    expect(vecCount(vec)).toBeGreaterThan(0);
    expect(vecKnn(vec, embed(QUERY), 10).map((h) => h.id)).not.toContain(lexicalOnly.id);

    const byDefault = hybridSearch(store, memoryDir, QUERY, { limit: 10, workspaceRoot: root })!;
    expect(byDefault.map((r) => r.entry.id)).not.toContain(lexicalOnly.id);

    const union = hybridSearch(store, memoryDir, QUERY, {
      limit: 10,
      workspaceRoot: root,
      candidateSource: "union",
    })!;
    const served = union.find((r) => r.entry.id === lexicalOnly.id);
    expect(served).toBeDefined();
    expect(served!.score).toBeGreaterThan(0);
    // Same scoring inputs as the index path: a full lexical match must win the
    // lexical signal, not merely appear.
    expect(served!.bm25).toBeGreaterThan(0);
  });

  it.skipIf(!VEC0_LIVE)("does not cut the page before the gates run", () => {
    // Two rows, both lexically matched. The untrusted one is the better match,
    // so it fuses first — and with limit 1 it would consume the only slot if the
    // trust gate ran after the slice.
    const blocked = confirm(
      store,
      propose(store, {
        title: "Zebra quarantine protocol",
        content: QUERY,
        project: "test",
        trust: "untrusted",
      }).id!,
    )!;
    const allowed = confirm(
      store,
      propose(store, {
        title: "Zebra quarantine protocol standard",
        content: "zebra quarantine protocol standard guidance for a second reader",
        project: "test",
      }).id!,
    )!;
    saveIndex(rebuildIndex(store), memoryDir);

    const widened = hybridSearch(store, memoryDir, QUERY, {
      limit: 1,
      workspaceRoot: root,
      candidateSource: "union",
      includeUntrusted: true,
    })!;
    // Proof the fixture is the disposition we think it is: the withheld row wins.
    expect(widened[0].entry.id).toBe(blocked.id);

    const gated = hybridSearch(store, memoryDir, QUERY, {
      limit: 1,
      workspaceRoot: root,
      candidateSource: "union",
    })!;
    expect(gated.length).toBe(1);
    expect(gated[0].entry.id).toBe(allowed.id);
  });
});

describe("Issue #498: JSON fallback keeps answering with the default source", () => {
  let root: string;
  let memoryDir: string;
  let store: Store;

  beforeEach(() => {
    clearFreshnessCache();
    setVecLoaderMode("disabled");
    root = makeTempRoot();
    memoryDir = join(root, ".memory");
    mkdirSync(memoryDir, { recursive: true });
    store = openStore(memoryDir);
    confirm(store, propose(store, { title: "Zebra quarantine protocol", content: QUERY, project: "test" }).id!);
    saveIndex(rebuildIndex(store), memoryDir);
  });

  afterEach(() => {
    setVecLoaderMode(initialLoaderMode);
    clearFreshnessCache();
    rmSync(root, { recursive: true, force: true });
  });

  it("still answers from index.json with vec0 unavailable", () => {
    const results = hybridSearch(store, memoryDir, QUERY, { limit: 5, workspaceRoot: root });
    expect(results).not.toBeNull();
    expect(results!.length).toBe(1);
    expect(results![0].cosine).toBeGreaterThan(0);
  });
});

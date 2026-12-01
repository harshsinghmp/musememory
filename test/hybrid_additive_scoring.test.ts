/**
 * Issue #498 — scoring-strategy half, opt-in: `scoring: "additive"`.
 *
 * `hybridSearch` has always ranked with its own fusion model (cosine + BM25 →
 * linear / soft-OR / RRF). `queryContext` ranks with a different scorer
 * entirely: `sortCandidates`, additive over the factors `computeFactors`
 * assembles. Until now `memory search --hybrid` could not use it, so the two
 * retrieval paths could disagree about ordering for reasons no gate explained.
 *
 * `scoring: "additive"` closes that seam without duplicating one line of factor
 * math: rows in (`list(store)`, or the FTS5 ∪ vec0 union), `sortCandidates` out,
 * `HybridResult` mapped back — behind the same row gate and the same
 * `gateFusedResults` (trust / veracity / revalidation / freshness) the fusion
 * path uses, still before the page is cut.
 *
 * What these tests pin:
 * 1. the default is still `"fusion"`: `scoring` absent and explicit `"fusion"`
 *    return the same ids AND scores, and still carry real cosine/BM25 signals;
 * 2. additive ordering is non-increasing in the additive score and matches
 *    `sortCandidates` run on the same rows — the point of the seam, since the
 *    scores must come from the shared scorer rather than be re-derived here;
 * 3. a lexical-only memory (its `memory_vec` row deleted) is served by
 *    `candidateSource: "union", scoring: "additive"`, and by the documented
 *    full-store additive path, while the fusion path cannot see it;
 * 4. additive mode still withholds untrusted / low-veracity / expired rows and
 *    still does not shorten the page;
 * 5. additive mode works with no vec0 extension at all (it only needs
 *    `list(store)` / FTS5), and an empty pool returns `[]`, not `null`.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, confirm, list, save, type Store } from "../src/store.ts";
import { clearFreshnessCache } from "../src/orchestrator/freshness.ts";
import { sortCandidates, tokenize } from "../src/retrieval.ts";
import { DIMS, embed, hybridSearch, rebuildIndex, saveIndex } from "../src/vector.ts";
import {
  getVecIndex,
  getVecLoaderMode,
  setVecLoaderMode,
  vecKnn,
  vecMetaSet,
  type VecLoaderMode,
} from "../src/vector/vec-index.ts";
import { makeTempRoot } from "./helpers.ts";
import type { MemoryEntry } from "../src/types.ts";

/** Rare enough that nothing else in a fixture matches it by accident. */
const QUERY = "zebra quarantine protocol";
/** Wall-clock expiry that no fixture clock can be before. */
const PAST = "2020-01-01T00:00:00.000Z";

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

const ids = (results: Array<{ entry: MemoryEntry }> | null): string[] =>
  (results ?? []).map((r) => r.entry.id);

for (const backend of BACKENDS) {
  describe(`Issue #498: additive scoring (${backend.name})`, () => {
    let root: string;
    let memoryDir: string;
    let store: Store;
    let untrusted: MemoryEntry;
    let lowVeracity: MemoryEntry;
    let expired: MemoryEntry;
    let plain: MemoryEntry;

    beforeEach(() => {
      clearFreshnessCache();
      setVecLoaderMode(backend.mode);
      root = makeTempRoot();
      memoryDir = join(root, ".memory");
      mkdirSync(memoryDir, { recursive: true });
      store = openStore(memoryDir);

      const seed = (
        title: string,
        content: string,
        extra: Omit<Parameters<typeof propose>[1], "title" | "content" | "project"> = {},
      ): MemoryEntry => confirm(store, propose(store, { title, content, project: "test", ...extra }).id!)!;

      untrusted = seed("Zebra quarantine protocol", QUERY, { trust: "untrusted" });
      lowVeracity = seed("Zebra quarantine protocol agent note", "zebra quarantine protocol inferred by an agent", {
        source: "agent",
      });
      expired = seed("Zebra quarantine protocol stale", "zebra quarantine protocol ttl");
      save(store, { ...expired, expires_at: PAST });
      // Deliberately a PARTIAL match (2 of 3 query tokens): the untrusted row
      // above is the only full match, so it ranks first and the "does not shorten
      // the page" case is a real one.
      plain = seed("Zebra quarantine runbook", "onboarding notes for the auth login flow");
      seed("Dark mode palette", "css variables for the dark theme colors");
      seed("Postgres pool sizing", "connection pool max clients for postgres under load");

      // The snapshot the fusion fallback reads; with vec0 live the KNN table
      // holds the same rows (store.save upserts them).
      saveIndex(rebuildIndex(store), memoryDir);
    });

    afterEach(() => {
      setVecLoaderMode(initialLoaderMode);
      clearFreshnessCache();
      rmSync(root, { recursive: true, force: true });
    });

    it("defaults to fusion: absent scoring is identical to explicit fusion", () => {
      const byDefault = hybridSearch(store, memoryDir, QUERY, { limit: 10, workspaceRoot: root });
      const explicit = hybridSearch(store, memoryDir, QUERY, {
        limit: 10,
        workspaceRoot: root,
        scoring: "fusion",
      });
      // Not "similar" — identical: `scoring` absent must take the same branch.
      expect(ids(byDefault)).toEqual(ids(explicit));
      expect(byDefault?.map((r) => r.score)).toEqual(explicit?.map((r) => r.score));
      // Fusion actually ran: it reports the signals it fused, which additive
      // mode deliberately zeroes rather than invents.
      expect(byDefault!.length).toBeGreaterThan(0);
      expect(byDefault!.some((r) => r.cosine > 0 && r.bm25 > 0)).toBe(true);
    });

    it("ranks by the shared additive scorer, non-increasing, matching sortCandidates", () => {
      const now = Date.now();
      const additive = hybridSearch(store, memoryDir, QUERY, {
        limit: 50,
        now,
        workspaceRoot: root,
        scoring: "additive",
      })!;

      // `sortCandidates` over the exact rows the additive path scores — the
      // whole store minus the row-gated expired row — and minus the untrusted
      // row, which `gateFusedResults` withholds after scoring (the gate decides
      // membership; it never re-orders or re-scores what survives).
      const expected = sortCandidates(
        list(store).filter((e) => e.id !== expired.id && e.trust !== "untrusted"),
        tokenize(QUERY),
        now,
        undefined,
        root,
      );
      expect(ids(additive)).toEqual(expected.map((s) => s.entry.id));
      expect(additive.map((r) => r.score)).toEqual(expected.map((s) => s.score));

      for (let i = 1; i < additive.length; i++) {
        expect(additive[i].score).toBeLessThanOrEqual(additive[i - 1].score);
      }
      // The fusion-only signals are zeroed, not fabricated.
      for (const hit of additive) {
        expect(hit.cosine).toBe(0);
        expect(hit.bm25).toBe(0);
        expect(Number.isFinite(hit.score)).toBe(true);
      }
    });

    it("still applies the trust, veracity and expiry gates", () => {
      const strict = hybridSearch(store, memoryDir, QUERY, {
        limit: 50,
        workspaceRoot: root,
        scoring: "additive",
      })!;
      expect(ids(strict)).not.toContain(untrusted.id);
      expect(ids(strict)).not.toContain(expired.id);
      expect(ids(strict)).toContain(plain.id);

      // Each gate widens through the same option the fusion path honours.
      expect(
        ids(hybridSearch(store, memoryDir, QUERY, { limit: 50, workspaceRoot: root, scoring: "additive", includeUntrusted: true })),
      ).toContain(untrusted.id);
      expect(
        ids(hybridSearch(store, memoryDir, QUERY, { limit: 50, workspaceRoot: root, scoring: "additive", includeExpired: true })),
      ).toContain(expired.id);

      // Veracity: unset filters nothing; `"user"` withholds the agent-inferred row.
      expect(ids(strict)).toContain(lowVeracity.id);
      expect(
        ids(hybridSearch(store, memoryDir, QUERY, { limit: 50, workspaceRoot: root, scoring: "additive", minVeracity: "user" })),
      ).not.toContain(lowVeracity.id);
    });

    it("does not cut the page before the gates run", () => {
      // The untrusted row is the ONLY full match (`applicability` is token
      // overlap), so it is additive rank 1 and would take the sole slot if the
      // trust gate ran after the slice.
      const widened = hybridSearch(store, memoryDir, QUERY, {
        limit: 1,
        workspaceRoot: root,
        scoring: "additive",
        includeUntrusted: true,
      })!;
      expect(widened[0].entry.id).toBe(untrusted.id);

      const gated = hybridSearch(store, memoryDir, QUERY, {
        limit: 1,
        workspaceRoot: root,
        scoring: "additive",
      })!;
      expect(gated.length).toBe(1);
      expect(gated[0].entry.id).not.toBe(untrusted.id);
    });
  });
}

describe("Issue #498: additive scoring candidate sources", () => {
  let root: string;
  let memoryDir: string;
  let store: Store;
  let lexicalOnly: MemoryEntry;

  beforeEach(() => {
    clearFreshnessCache();
    setVecLoaderMode("auto");
    root = makeTempRoot();
    memoryDir = join(root, ".memory");
    mkdirSync(memoryDir, { recursive: true });
    store = openStore(memoryDir);

    lexicalOnly = confirm(store, propose(store, { title: "Zebra quarantine protocol", content: QUERY, project: "test" }).id!)!;
    confirm(store, propose(store, { title: "Dark mode palette", content: "css variables for the dark theme", project: "test" }).id!);
    confirm(
      store,
      propose(store, { title: "Postgres pool sizing", content: "connection pool max clients under load", project: "test" }).id!,
    );

    // No index.json: in vec0 mode the fusion path is the KNN table, and the
    // additive paths never need a vector index at all.
    if (getVecIndex(store.db ?? null, DIMS)) {
      createLexicalOnlyRow();
    }
  });

  /** Delete the vector row but keep the memory row and its FTS row. */
  function createLexicalOnlyRow(): void {
    const vec = getVecIndex(store.db ?? null, DIMS)!;
    store.db!.run(`DELETE FROM memory_vec WHERE memory_id = ?`, [lexicalOnly.id]);
    // Pin the lazy backfill as already done, or the first hybridSearch would
    // legitimately rebuild the row from the stored content.
    vecMetaSet(vec, "backfill_v1", "done");
    expect(vecKnn(vec, embed(QUERY), 10).map((h) => h.id)).not.toContain(lexicalOnly.id);
  }

  afterEach(() => {
    setVecLoaderMode(initialLoaderMode);
    clearFreshnessCache();
    rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(!VEC0_LIVE)("serves a lexical-only memory with candidateSource union + additive", () => {
    // The fusion path cannot see it: its vector row is gone.
    const fused = hybridSearch(store, memoryDir, QUERY, { limit: 10, workspaceRoot: root })!;
    expect(ids(fused)).not.toContain(lexicalOnly.id);

    const additive = hybridSearch(store, memoryDir, QUERY, {
      limit: 10,
      workspaceRoot: root,
      candidateSource: "union",
      scoring: "additive",
    })!;
    const served = additive.find((r) => r.entry.id === lexicalOnly.id);
    expect(served).toBeDefined();
    // Scored by `sortCandidates`, so a full lexical match carries a real score.
    expect(served!.score).toBeGreaterThan(0);
  });

  it.skipIf(!VEC0_LIVE)("documents the full-store additive path", () => {
    // Default `candidateSource` with additive scoring is `list(store)`, so the
    // row the vector index never received is still scored — the cost profile
    // `queryContext` has, and the reason the mode stays opt-in.
    const full = hybridSearch(store, memoryDir, QUERY, { limit: 10, workspaceRoot: root, scoring: "additive" })!;
    expect(ids(full)).toContain(lexicalOnly.id);
  });
});

describe("Issue #498: additive scoring with no vec0 extension", () => {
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
  });

  afterEach(() => {
    setVecLoaderMode(initialLoaderMode);
    clearFreshnessCache();
    rmSync(root, { recursive: true, force: true });
  });

  it("answers from list(store)/FTS5 alone", () => {
    const entry = confirm(store, propose(store, { title: "Zebra quarantine protocol", content: QUERY, project: "test" }).id!)!;
    // No index.json was written: the fusion default has nothing to answer from.
    expect(hybridSearch(store, memoryDir, QUERY, { limit: 5, workspaceRoot: root })).toBeNull();

    const additive = hybridSearch(store, memoryDir, QUERY, { limit: 5, workspaceRoot: root, scoring: "additive" });
    expect(additive).not.toBeNull();
    expect(additive!.map((r) => r.entry.id)).toEqual([entry.id]);
    expect(additive![0].score).toBeGreaterThan(0);
  });

  it("returns an empty array, not null, for an empty pool", () => {
    const fullStore = hybridSearch(store, memoryDir, QUERY, { limit: 5, workspaceRoot: root, scoring: "additive" });
    expect(fullStore).toEqual([]);

    const union = hybridSearch(store, memoryDir, QUERY, {
      limit: 5,
      workspaceRoot: root,
      candidateSource: "union",
      scoring: "additive",
    });
    expect(union).toEqual([]);
  });
});

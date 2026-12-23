import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, save } from "../src/store.ts";
import { queryContext } from "../src/retrieval.ts";
import { collectUnionCandidates } from "../src/retrieval/candidates.ts";
import { hybridSearch, rebuildIndex, saveIndex } from "../src/vector.ts";
import type { MemoryEntry } from "../src/types.ts";

describe("T-503: pre-filter candidate pool expansion verification", () => {
  test("store with 100 newer irrelevant entries and 5 older matching entries returns all 5 older matches under as_of filter (default & prefilter)", () => {
    const dir = mkdtempSync(join(tmpdir(), "muse-t503-asof-"));
    try {
      const store = openStore(dir);

      const oldIso = "2026-01-10T00:00:00.000Z";
      const asOfIso = "2026-02-01T00:00:00.000Z";
      const newIso = "2026-10-01T00:00:00.000Z";

      // 5 older matching entries valid at asOfIso
      const olderIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        const id = `m_old_${i}`;
        olderIds.push(id);
        save(store, {
          id,
          title: `Legacy gateway routing rule ${i}`,
          content: `gateway shard routing policy revision ${i} active in Q1`,
          project: "core",
          status: "confirmed",
          trust: "trusted",
          type: "decision",
          created_at: oldIso,
          updated_at: oldIso,
          valid_from: oldIso,
        });
      }

      // 100 newer entries created AFTER asOfIso that share the "gateway" term
      // (more than a 4x/40 window so a 40-cap prefilter would miss older matches)
      for (let i = 0; i < 100; i++) {
        save(store, {
          id: `m_new_${i}`,
          title: `Newer gateway telemetry noise ${i}`,
          content: `gateway telemetry gateway shard noise entry ${i} created later`,
          project: "core",
          status: "confirmed",
          trust: "trusted",
          type: "discovery",
          created_at: newIso,
          updated_at: newIso,
          valid_from: newIso,
        });
      }

      // Default full-store path
      const fullRes = queryContext(store, "gateway shard", {
        limit: 5,
        as_of: asOfIso,
        prefilter: false,
      });
      expect(fullRes.prefilter_used).toBe(false);
      expect(fullRes.results.map((r) => r.entry.id).sort()).toEqual([...olderIds].sort());

      // Opt-in prefilter path (uses 20x / min 200 candidate pool in collectUnionCandidates)
      const preRes = queryContext(store, "gateway shard", {
        limit: 5,
        as_of: asOfIso,
        prefilter: true,
      });
      expect(preRes.prefilter_used).toBe(true);
      expect(preRes.prefilter_candidate_count).toBe(5);
      const returnedIds = preRes.results.map((r) => r.entry.id);
      expect(new Set(returnedIds).size).toBe(5);
      expect([...returnedIds].sort()).toEqual([...olderIds].sort());

      // Union collector itself surfaces >= 105 candidates (bounded by 200, not 40) without duplicates
      const pool = collectUnionCandidates(store, "gateway shard", 5);
      expect(pool.length).toBe(105);
      expect(new Set(pool.map((e) => e.id)).size).toBe(105);

      store.db?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("store with 100 newer candidate entries and 5 older confirmed entries returns all 5 confirmed matches under status filter", () => {
    const dir = mkdtempSync(join(tmpdir(), "muse-t503-status-"));
    try {
      const store = openStore(dir);
      const oldIso = "2026-01-05T00:00:00.000Z";
      const newIso = "2026-11-01T00:00:00.000Z";

      const olderIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        const id = `m_conf_${i}`;
        olderIds.push(id);
        save(store, {
          id,
          title: `Confirmed failover protocol ${i}`,
          content: `failover consensus quorum protocol ${i}`,
          project: "core",
          status: "confirmed",
          trust: "trusted",
          type: "decision",
          created_at: oldIso,
          updated_at: oldIso,
        });
      }

      for (let i = 0; i < 100; i++) {
        save(store, {
          id: `m_cand_${i}`,
          title: `Unverified failover rumor ${i}`,
          content: `failover consensus quorum draft rumor ${i}`,
          project: "core",
          status: "candidate",
          trust: "candidate",
          type: "discovery",
          created_at: newIso,
          updated_at: newIso,
        });
      }

      const preRes = queryContext(store, "failover consensus quorum", {
        limit: 5,
        status: "confirmed",
        prefilter: true,
      });
      expect(preRes.prefilter_used).toBe(true);
      expect(preRes.prefilter_candidate_count).toBe(5);
      expect(preRes.results.map((r) => r.entry.id).sort()).toEqual([...olderIds].sort());

      store.db?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("hybridSearch (default vec and opt-in union) returns all 5 older active matches despite 100 newer superseded entries", () => {
    const dir = mkdtempSync(join(tmpdir(), "muse-t503-hybrid-"));
    try {
      const store = openStore(dir);
      const oldIso = "2026-01-05T00:00:00.000Z";
      const newIso = "2026-11-01T00:00:00.000Z";

      const olderIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        const id = `m_hyb_old_${i}`;
        olderIds.push(id);
        save(store, {
          id,
          title: `Active replication invariant ${i}`,
          content: `replication raft log invariant ${i}`,
          project: "core",
          status: "confirmed",
          trust: "trusted",
          type: "constraint",
          created_at: oldIso,
          updated_at: oldIso,
        });
      }

      for (let i = 0; i < 100; i++) {
        save(store, {
          id: `m_hyb_sup_${i}`,
          title: `Superseded replication invariant ${i}`,
          content: `replication raft log invariant superseded ${i}`,
          project: "core",
          status: "superseded",
          trust: "trusted",
          type: "discovery",
          created_at: newIso,
          updated_at: newIso,
        });
      }

      saveIndex(rebuildIndex(store), dir);

      // Default vec/fusion path
      const vecResults = hybridSearch(store, dir, "replication raft log invariant", { limit: 5 });
      expect(vecResults).not.toBeNull();
      expect(vecResults!.map((r) => r.entry.id).sort()).toEqual([...olderIds].sort());

      // Opt-in union candidateSource path (20x / min 200 overfetch)
      const unionResults = hybridSearch(store, dir, "replication raft log invariant", {
        limit: 5,
        candidateSource: "union",
      });
      expect(unionResults).not.toBeNull();
      expect(unionResults!.map((r) => r.entry.id).sort()).toEqual([...olderIds].sort());

      // Additive scoring with union candidateSource
      const additiveUnion = hybridSearch(store, dir, "replication raft log invariant", {
        limit: 5,
        candidateSource: "union",
        scoring: "additive",
      });
      expect(additiveUnion).not.toBeNull();
      expect(additiveUnion!.map((r) => r.entry.id).sort()).toEqual([...olderIds].sort());

      store.db?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

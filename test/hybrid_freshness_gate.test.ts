import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, confirm, get, type Store } from "../src/store.ts";
import { createCodeAnchor, attachAnchorToMemory } from "../src/anchors/index.ts";
import { clearFreshnessCache, gateCandidates } from "../src/orchestrator/freshness.ts";
import { resolveMuseContext } from "../src/orchestrator/context.ts";
import { hybridSearch, rebuildIndex, saveIndex } from "../src/vector.ts";
import { getVecLoaderMode, setVecLoaderMode, type VecLoaderMode } from "../src/vector/vec-index.ts";
import { makeTempRoot, cleanup } from "./helpers.ts";
import type { MemoryEntry } from "../src/types.ts";

/**
 * Issue #498 — safety half: `hybridSearch` must apply the SAME recall-time
 * freshness gate `get_context` applies, on BOTH backends (vec0 and the
 * JSON/cosine fallback), after fusion and BEFORE the page is cut, so a withheld
 * memory can never consume a result slot.
 *
 * Every case runs twice: once with the vec0 backend enabled (used when
 * sqlite-vec is loadable, otherwise the JSON path serves the same assertions)
 * and once with the loader disabled so the JSON fallback is pinned.
 */
const AUTH_SOURCE = `export function login(user: string): boolean {\n  return user.length > 0;\n}\n`;
const AUTH_DRIFTED = `export function login(user: string, token?: string): boolean {\n  return user.length > 0 && !!token;\n}\n`;

const BACKENDS: Array<{ name: string; mode: VecLoaderMode }> = [
  { name: "vec0", mode: "auto" },
  { name: "json-fallback", mode: "disabled" },
];

const initialLoaderMode = getVecLoaderMode();

for (const backend of BACKENDS) {
  describe(`hybridSearch freshness gate (${backend.name})`, () => {
    let root: string;
    let workspaceRoot: string;
    let memoryDir: string;
    let store: Store;
    let anchored: MemoryEntry;
    let fresh: MemoryEntry;

    beforeEach(() => {
      clearFreshnessCache();
      setVecLoaderMode(backend.mode);

      root = makeTempRoot();
      workspaceRoot = root;
      memoryDir = join(root, ".memory");
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "src", "auth.ts"), AUTH_SOURCE, "utf8");

      store = openStore(memoryDir);
      anchored = confirm(
        store,
        propose(store, {
          content: "Auth login uses login() from src/auth.ts to admit a user",
          title: "Auth login entrypoint",
          project: "test",
        }).id!,
      )!;
      const anchor = createCodeAnchor(workspaceRoot, {
        kind: "symbol",
        filePath: "src/auth.ts",
        symbolName: "login",
      });
      attachAnchorToMemory(store, anchored.id, anchor, "test", { workspaceRoot });

      // A second, unanchored memory for the same query — always fresh.
      fresh = confirm(
        store,
        propose(store, {
          content: "Auth cookie rotation guidance for the login session",
          title: "Auth cookie rotation",
          project: "test",
        }).id!,
      )!;

      // Both backends read from this snapshot when vec0 is unavailable; with
      // vec0 live the KNN table holds the same rows (store.save upserts them).
      saveIndex(rebuildIndex(store), memoryDir);
    });

    afterEach(() => {
      setVecLoaderMode(initialLoaderMode);
      clearFreshnessCache();
      rmSync(root, { recursive: true, force: true });
    });

    it("serves a memory whose anchor still matches live code", () => {
      const results = hybridSearch(store, memoryDir, "auth login src/auth.ts", { workspaceRoot })!;
      expect(results.map((r) => r.entry.id)).toContain(anchored.id);
    });

    it("withholds a drifted memory by default and serves it with includeDrifted", () => {
      // The cited code evolves after the memory was written.
      writeFileSync(join(workspaceRoot, "src", "auth.ts"), AUTH_DRIFTED, "utf8");

      const withheld = hybridSearch(store, memoryDir, "auth login src/auth.ts", {
        workspaceRoot,
        limit: 10,
      })!;
      expect(withheld.map((r) => r.entry.id)).not.toContain(anchored.id);

      const included = hybridSearch(store, memoryDir, "auth login src/auth.ts", {
        workspaceRoot,
        limit: 10,
        includeDrifted: true,
      })!;
      const drifted = included.find((r) => r.entry.id === anchored.id);
      expect(drifted).toBeDefined();
      // The gate stamps the provenance warning itself; hybridSearch must not re-derive it.
      expect((drifted!.entry as MemoryEntry & { freshness_warning?: string }).freshness_warning).toContain(
        "FRESHNESS",
      );
    });

    it("withholds a memory whose cited file was deleted", () => {
      unlinkSync(join(workspaceRoot, "src", "auth.ts"));

      const results = hybridSearch(store, memoryDir, "auth login src/auth.ts", {
        workspaceRoot,
        limit: 10,
      })!;
      expect(results.map((r) => r.entry.id)).not.toContain(anchored.id);

      const included = hybridSearch(store, memoryDir, "auth login src/auth.ts", {
        workspaceRoot,
        limit: 10,
        includeDrifted: true,
      })!;
      expect(included.map((r) => r.entry.id)).toContain(anchored.id);
    });

    it("does not let a withheld memory consume a result slot", () => {
      writeFileSync(join(workspaceRoot, "src", "auth.ts"), AUTH_DRIFTED, "utf8");

      // The drifted memory outranks the fresh one, so with limit: 1 a gate that
      // ran after slice() would return an empty (silently short) page.
      const optedIn = hybridSearch(store, memoryDir, "auth login src/auth.ts", {
        workspaceRoot,
        limit: 1,
        includeDrifted: true,
      })!;
      expect(optedIn.map((r) => r.entry.id)).toEqual([anchored.id]);

      const full = hybridSearch(store, memoryDir, "auth login src/auth.ts", { workspaceRoot, limit: 10 })!;
      expect(full.map((r) => r.entry.id)).toEqual([fresh.id]);

      const page = hybridSearch(store, memoryDir, "auth login src/auth.ts", { workspaceRoot, limit: 1 })!;
      expect(page.map((r) => r.entry.id)).toEqual([fresh.id]);
      expect(page).toHaveLength(1);
    });

    it("agrees with gateCandidates and get_context on the withheld id", async () => {
      writeFileSync(join(workspaceRoot, "src", "auth.ts"), AUTH_DRIFTED, "utf8");

      // Re-read so the anchor attached after `confirm` is on the object the gate sees.
      const gate = gateCandidates(store, workspaceRoot, [get(store, anchored.id)!], { enforce: true });
      expect(gate.entries).toHaveLength(0);
      expect(gate.withheld.map((w) => w.memory_id)).toEqual([anchored.id]);

      const hybridIds = hybridSearch(store, memoryDir, "auth login src/auth.ts", {
        workspaceRoot,
        limit: 10,
      })!.map((r) => r.entry.id);
      expect(hybridIds).not.toContain(anchored.id);

      // The context path withholds the very same id for the very same reason.
      const context = await resolveMuseContext(store, workspaceRoot, {
        query: "auth login src/auth.ts",
        token_budget: 4000,
      });
      expect(context.relevant_memories.map((m) => m.id)).not.toContain(anchored.id);
      expect(context.withheld_memories?.map((m) => m.id)).toContain(anchored.id);
    });
  });
}

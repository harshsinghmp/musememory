import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { openStore, save, type Store } from "../src/store.ts";
import type { MemoryEntry } from "../src/types.ts";
import * as facade from "../src/retrieval.ts";
import * as scoring from "../src/retrieval/scoring.ts";
import * as wikilinks from "../src/retrieval/wikilinks.ts";
import * as candidates from "../src/retrieval/candidates.ts";
import * as format from "../src/retrieval/format.ts";

/**
 * Issue #506 (retrieval split): the guard rails for move 2.
 *
 * `src/retrieval.ts` is now a facade over `retrieval/scoring.ts`,
 * `retrieval/wikilinks.ts`, `retrieval/candidates.ts`, `retrieval/format.ts`
 * (plus the `contracts.ts` interfaces and the `kernel.ts` binding). These tests
 * pin the two properties the split must never lose — the facade re-exports the
 * very same bindings, and the graph stays one-way — and spot-check that the
 * moved stages still produce the ranking, expansion and rendering they did
 * before the move.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "src");

/** The modules the split added. `retrieval.ts` is the facade above them. */
const SPLIT_MODULES = [
  "contracts.ts",
  "kernel.ts",
  "scoring.ts",
  "wikilinks.ts",
  "candidates.ts",
  "format.ts",
] as const;

/**
 * Exports that are deliberately not part of the facade's public surface:
 * `STOPWORDS` is the scorer's own table, imported by the facade for query
 * analysis but never re-exported (it was private before the split).
 */
const MODULE_INTERNAL_EXPORTS = new Set(["STOPWORDS"]);

const NOW = Date.parse("2026-08-20T00:00:00Z");

function entry(over: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: "m_1_x",
    title: "t",
    content: "alpha beta gamma",
    project: "split-proj",
    status: "active",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    ...over,
  };
}

describe("issue #506: retrieval.ts facade over retrieval/*", () => {
  describe("facade identity", () => {
    const modules: Array<[string, Record<string, unknown>]> = [
      ["scoring", scoring as unknown as Record<string, unknown>],
      ["wikilinks", wikilinks as unknown as Record<string, unknown>],
      ["candidates", candidates as unknown as Record<string, unknown>],
      ["format", format as unknown as Record<string, unknown>],
    ];

    it("re-exports every split-module binding with identical identity", () => {
      for (const [label, mod] of modules) {
        const names = Object.keys(mod).filter((n) => !MODULE_INTERNAL_EXPORTS.has(n));
        // A module whose exports all vanished would make this test vacuous.
        expect(names.length).toBeGreaterThan(0);
        for (const name of names) {
          expect((facade as unknown as Record<string, unknown>)[name], `${label}.${name}`).toBe(
            mod[name],
          );
        }
      }
    });

    it("still exports the entry points every caller imports", () => {
      for (const name of [
        "queryContext",
        "searchMemories",
        "formatPromptContext",
        "collectUnionCandidates",
        "sortCandidates",
        "computeFactors",
        "scoreEntry",
        "expandFusedWikilinks",
        "extractWikilinks",
      ]) {
        expect(typeof (facade as unknown as Record<string, unknown>)[name], name).toBe("function");
      }
    });
  });

  describe("module graph", () => {
    const source = (file: string) => readFileSync(join(SRC, "retrieval", file), "utf8");

    /** Every relative module specifier a file names, in any import form. */
    function relativeEdges(code: string): string[] {
      const edges: string[] = [];
      const patterns = [
        /from\s+"(\.[^"]+)"/g,
        /import\s*\(\s*"(\.[^"]+)"\s*\)/g,
        /require\s*\(\s*"(\.[^"]+)"\s*\)/g,
        /import\s+"(\.[^"]+)"/g,
      ];
      for (const pattern of patterns) {
        for (const m of code.matchAll(pattern)) edges.push(m[1]!);
      }
      return edges;
    }

    it("has no import cycle among the split modules", () => {
      const graph = new Map<string, string[]>();
      for (const file of SPLIT_MODULES) {
        graph.set(
          file,
          relativeEdges(source(file)).filter((spec) => spec.endsWith(".ts")),
        );
      }

      const visiting = new Set<string>();
      const done = new Set<string>();
      const stack: string[] = [];
      const cycles: string[] = [];

      const walk = (file: string) => {
        if (done.has(file)) return;
        if (visiting.has(file)) {
          cycles.push([...stack.slice(stack.indexOf(file)), file].join(" -> "));
          return;
        }
        visiting.add(file);
        stack.push(file);
        for (const spec of graph.get(file) ?? []) {
          const target = spec.replace(/^\.\//, "");
          if (graph.has(target)) walk(target);
        }
        stack.pop();
        visiting.delete(file);
        done.add(file);
      };
      for (const file of SPLIT_MODULES) walk(file);

      expect(cycles).toEqual([]);
    });

    it("never imports the facade back", () => {
      for (const file of SPLIT_MODULES) {
        const edges = relativeEdges(source(file));
        expect(edges.filter((e) => e === "../retrieval.ts" || e === "../retrieval"), file).toEqual(
          [],
        );
      }
    });

    it("keeps retrieval.ts under 2,000 lines", () => {
      const lines = readFileSync(join(SRC, "retrieval.ts"), "utf8").split("\n").length - 1;
      expect(lines).toBeLessThan(2000);
      expect(lines).toBeGreaterThan(0);
    });
  });

  describe("behaviour parity", () => {
    let tmpDir: string;
    let store: Store;

    beforeEach(() => {
      tmpDir = mkdtempSync(join(tmpdir(), "muse-retrieval-split-"));
      mkdirSync(join(tmpDir, ".memory"), { recursive: true });
      store = openStore(join(tmpDir, ".memory"));
    });

    afterEach(() => {
      store.db?.close();
      rmSync(tmpDir, { recursive: true, force: true });
    });

    it("ranks the same candidates in the same order with the same scores", () => {
      const query = "postgres connection pool tuning";
      const entries: MemoryEntry[] = [
        entry({
          id: "m_pool",
          title: "Postgres connection pool sizing",
          content: "Postgres connection pool tuning: max connections and idle timeout.",
          tags: ["postgres"],
        }),
        entry({
          id: "m_unrelated",
          title: "Release checklist",
          content: "Tag the release, publish the changelog and announce it.",
          updated_at: "2026-08-15T00:00:00Z",
        }),
        entry({
          id: "m_tuning",
          title: "Database tuning notes",
          content: "Connection tuning for postgres under load.",
          status: "confirmed",
          verification: { level: "independently-verified" },
        }),
        entry({
          id: "m_superseded",
          title: "Old postgres pool",
          content: "Postgres connection pool tuning, superseded by the pool sizing note.",
          status: "superseded",
        }),
      ];

      const queryTokens = facade.tokenize(query);
      // Through the facade, over the candidate rows as given.
      const ranked = facade.sortCandidates(entries, queryTokens, NOW);
      // Through the moved module directly — same binding, same output.
      const rankedDirect = scoring.sortCandidates(entries, queryTokens, NOW);

      expect(rankedDirect.map((r) => [r.entry.id, r.score])).toEqual(
        ranked.map((r) => [r.entry.id, r.score]),
      );
      expect(ranked.map((r) => r.entry.id)).toEqual([
        "m_pool",
        "m_tuning",
        "m_superseded",
        "m_unrelated",
      ]);
      // Characterization snapshot of the factor math: a behaviour change in the
      // scorer shows up here even if the ordering happens to survive.
      expect(ranked.map((r) => r.score)).toEqual([1.85, 1.2999999999999998, 0, -0.35]);

      // And the end-to-end path agrees: same ranking, same scores, same order.
      for (const e of entries) save(store, e);
      const result = facade.queryContext(store, query, { now: NOW, limit: 20, project: "split-proj" });
      // The lifecycle gates drop the superseded row, so parity is "same subset,
      // same relative order, same scores" rather than "same set".
      const endToEndIds = result.results.map((r) => r.entry.id);
      expect(endToEndIds.length).toBeGreaterThan(0);
      expect(endToEndIds).toEqual(ranked.map((r) => r.entry.id).filter((id) => endToEndIds.includes(id)));
      for (const r of result.results) {
        const expected = ranked.find((x) => x.entry.id === r.entry.id)!;
        expect(r.score, r.entry.id).toBe(expected.score);
      }
    });

    it("expands fused wikilinks identically through the facade", () => {
      const target = entry({
        id: "m_target",
        title: "Target Database Configuration",
        content: "Postgres pool connection tuning and max connections = 20.",
      });
      const source = entry({
        id: "m_source",
        title: "API Service Postgres Connection Pool",
        content: "Use the shared pool, see [[Target Database Configuration]].",
        linked_memory_ids: [target.id],
      });
      save(store, target);
      save(store, source);

      const primary = [{ entry: source, score: 0.9 }];
      const throughFacade = facade.expandFusedWikilinks(store, primary);
      const throughModule = wikilinks.expandFusedWikilinks(store, primary);

      expect(throughModule).toEqual(throughFacade);
      expect(throughFacade.expanded.map((e) => [e.target, e.hop, e.entry?.id])).toEqual([
        ["Target Database Configuration", 1, "m_target"],
      ]);
      expect(throughFacade.tokensUsed).toBeGreaterThan(0);
    });

    it("renders a prompt context through the facade", () => {
      const memory = entry({
        id: "m_render",
        title: "Postgres pool tuning",
        content: "Keep the pool at 20 connections.",
        status: "confirmed",
      });
      save(store, memory);

      const rendered = facade.formatPromptContext(store, undefined, "postgres pool", { limit: 5 });
      expect(rendered.fromCache).toBe(false);
      expect(rendered.markdown).toContain("### Relevant Memories & Learned Patterns");
      expect(rendered.markdown).toContain("Postgres pool tuning");
      expect(rendered.markdown).toContain(
        "When learning durable facts, bug resolutions, or user preferences, call `memory_capture` immediately.",
      );
      expect(rendered.entries.map((e) => e.entry.id)).toContain("m_render");
    });
  });
});

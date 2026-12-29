import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openStore, propose, save } from "../src/store.ts";
import { queryContext } from "../src/retrieval.ts";
import { rankAndRetrieveMemories } from "../src/retrieval/ranking.ts";
import {
  INSUFFICIENT_EVIDENCE_HINT,
  INSUFFICIENT_EVIDENCE_MESSAGE,
  INSUFFICIENT_EVIDENCE_REASON,
  INSUFFICIENT_EVIDENCE_TEXT,
  hasContentSimilaritySignal,
} from "../src/retrieval/search_abstention.ts";
import { hybridSearch, rebuildIndex, saveIndex } from "../src/vector.ts";
import { handleRecallCommand, handleSearchCommand } from "../src/cli/retrieval.ts";
import { parseFlags } from "../src/cli/shared.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { SEARCH_OUTPUT_SCHEMA } from "../src/mcp/output-schemas.ts";
import { startUiServer } from "../src/ui.ts";
import type { MemoryEntry } from "../src/types.ts";
import { makeTempRoot } from "./helpers.ts";

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

function captureLogs(fn: () => Promise<number> | number): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  return Promise.resolve(fn())
    .then((code) => ({ code, out: lines.join("\n") }))
    .finally(() => {
      console.log = orig;
    });
}

function makeEntry(overrides: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: "m_base",
    title: "General note",
    content: "Unrelated alpha beta details.",
    project: "demo",
    status: "active",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-19T00:00:00Z",
    ...overrides,
  };
}

describe("T-616: zero-content search abstention", () => {
  test("project-tag-only, tag-only, recency, salience, reinforcement, and task context return empty", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);

    save(
      store,
      makeEntry({
        id: "m_project_only",
        title: "UI spacing note",
        content: "Button padding is 12 pixels.",
        project: "quantum",
        tags: ["quantum", "flux", "capacitor"],
        status: "confirmed",
        salience: 1.0,
        reinforcement: 5,
        verification: { level: "authoritative" },
        updated_at: "2026-12-20T00:00:00Z",
        graph: {
          provider: "codegraph",
          affected_paths: ["src/ui/button.ts"],
        },
      }),
    );

    const res = queryContext(store, "quantum flux capacitor", {
      limit: 5,
      recordAccess: false,
    });
    expect(res.results).toEqual([]);
    expect(res.mode).toBe("no_confident_match");
    expect(res.no_confident_match).toBe(true);
    expect(res.abstention_reason).toBe(INSUFFICIENT_EVIDENCE_REASON);
    expect(res.message).toBe(INSUFFICIENT_EVIDENCE_TEXT);

    // Caller task context (activeFilePath) cannot by itself admit a zero-content row.
    const ranked = await rankAndRetrieveMemories(store, "quantum flux capacitor", {
      limit: 5,
      activeFilePath: "src/ui/button.ts",
    });
    expect(ranked).toEqual([]);

    // Hybrid search with requireContentMatch also rejects tag/trigram-only hits.
    saveIndex(rebuildIndex(store), memoryDir);
    const hybrid = hybridSearch(store, memoryDir, "quantum flux capacitor", {
      requireContentMatch: true,
    })!;
    expect(hybrid).toEqual([]);

    // Direct helper check: empty query allows browsing; content/semantic pass.
    expect(hasContentSimilaritySignal(makeEntry({ project: "quantum", tags: ["quantum"] }), [])).toBe(true);
    expect(hasContentSimilaritySignal(makeEntry({ project: "quantum", tags: ["quantum"] }), ["quantum"])).toBe(false);
    expect(
      hasContentSimilaritySignal(makeEntry({ content: "Unrelated text." }), ["quantum"], {
        semanticScore: 0.45,
      }),
    ).toBe(true);
  });

  test("genuine keyword match and simple plural match still return; stopword overlap does not", () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);

    const pool = propose(store, {
      project: "infra",
      title: "Database pool sizing",
      content: "Use max 10 connections in pg.Pool.",
      confirmed: true,
    });

    // Keyword match
    const direct = queryContext(store, "database pool", { limit: 5, recordAccess: false });
    expect(direct.results.map((r) => r.entry.id)).toEqual([pool.id]);
    expect(direct.abstention_reason).toBeUndefined();

    // Simple plural fold (`connection` <-> `connections`)
    const plural = queryContext(store, "connection limit", { limit: 5, recordAccess: false });
    expect(plural.results.map((r) => r.entry.id)).toEqual([pool.id]);

    // Stopword `the`/`in` must not rescue an unrelated content query.
    const unrelated = queryContext(store, "the quantum flux capacitor in orbit", {
      limit: 5,
      recordAccess: false,
    });
    expect(unrelated.results).toEqual([]);
    expect(unrelated.abstention_reason).toBe(INSUFFICIENT_EVIDENCE_REASON);
  });

  test("filtering happens before applying limit so newer unrelated rows never hide a later match", () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);

    for (let i = 0; i < 8; i++) {
      save(
        store,
        makeEntry({
          id: `m_noise_${i}`,
          title: `Recent high-priority note ${i}`,
          content: "Unrelated deployment checklist and meeting summary.",
          status: "confirmed",
          salience: 1.0,
          reinforcement: 5,
          updated_at: `2026-12-20T0${i}:00:00Z`,
        }),
      );
    }

    const needle = makeEntry({
      id: "m_needle",
      title: "Old retry policy",
      content: "Backoff uses exponential retry jitter.",
      status: "active",
      salience: 0.1,
      updated_at: "2025-01-01T00:00:00Z",
    });
    save(store, needle);

    const res = queryContext(store, "exponential backoff jitter", { limit: 1, recordAccess: false });
    expect(res.results.map((r) => r.entry.id)).toEqual([needle.id]);

    saveIndex(rebuildIndex(store), memoryDir);
    const hybrid = hybridSearch(store, memoryDir, "exponential backoff jitter", {
      limit: 1,
      requireContentMatch: true,
    })!;
    expect(hybrid.map((r) => r.entry.id)).toEqual([needle.id]);
  });

  test("empty-text list mode and `memory recall --recent` are unaffected", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);

    save(
      store,
      makeEntry({
        id: "m_older",
        title: "Older note",
        content: "Older entry body.",
        updated_at: "2026-12-01T00:00:00Z",
      }),
    );
    save(
      store,
      makeEntry({
        id: "m_newer",
        title: "Newer note",
        content: "Newer entry body.",
        updated_at: "2026-12-20T00:00:00Z",
      }),
    );

    const empty = queryContext(store, "", { limit: 5, recordAccess: false });
    expect(empty.results.length).toBe(2);
    expect(empty.abstention_reason).toBeUndefined();

    const recent = await captureLogs(() =>
      handleRecallCommand(parseFlags(["--recent", "--dir", root, "--json"])),
    );
    expect(recent.code).toBe(0);
    const parsed = JSON.parse(recent.out);
    expect(parsed.results.map((r: any) => r.id)).toEqual(["m_newer", "m_older"]);
    expect(parsed.abstention_reason).toBeUndefined();
  });

  test("CLI search and recall print exact insufficient-evidence wording and JSON fields", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);

    save(
      store,
      makeEntry({
        id: "m_only",
        project: "quantum",
        tags: ["flux"],
        title: "CSS note",
        content: "Flexbox gap spacing guideline.",
      }),
    );
    saveIndex(rebuildIndex(store), memoryDir);

    const searchText = await captureLogs(() =>
      handleSearchCommand(parseFlags(["quantum flux capacitor", "--dir", root])),
    );
    expect(searchText.code).toBe(0);
    expect(searchText.out).toBe(`${INSUFFICIENT_EVIDENCE_MESSAGE}\n${INSUFFICIENT_EVIDENCE_HINT}`);

    const hybridText = await captureLogs(() =>
      handleSearchCommand(parseFlags(["quantum flux capacitor", "--hybrid", "--dir", root])),
    );
    expect(hybridText.code).toBe(0);
    expect(hybridText.out).toBe(INSUFFICIENT_EVIDENCE_TEXT);

    const recallText = await captureLogs(() =>
      handleRecallCommand(parseFlags(["quantum flux capacitor", "--dir", root])),
    );
    expect(recallText.code).toBe(0);
    expect(recallText.out).toBe(INSUFFICIENT_EVIDENCE_TEXT);

    const searchJson = await captureLogs(() =>
      handleSearchCommand(parseFlags(["quantum flux capacitor", "--dir", root, "--json"])),
    );
    expect(searchJson.code).toBe(0);
    const parsed = JSON.parse(searchJson.out);
    expect(parsed.results).toEqual([]);
    expect(parsed.abstention_reason).toBe(INSUFFICIENT_EVIDENCE_REASON);
    expect(parsed.message).toBe(INSUFFICIENT_EVIDENCE_TEXT);
  });

  test("MCP search/memory_recall and HTTP /api/search & /api/recall-debug return insufficient_evidence", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);

    save(
      store,
      makeEntry({
        id: "m_http",
        project: "quantum",
        tags: ["capacitor"],
        title: "Build note",
        content: "Bundle output lives in dist/index.js.",
      }),
    );

    const ctx = {
      name: "memory_context",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    const mcpSearch = await dispatchToolCall({ action: "search", query: "quantum flux capacitor" }, ctx);
    expect(mcpSearch.isError).toBeFalsy();
    const sPayload = mcpSearch.structuredContent as Record<string, unknown>;
    expect(sPayload.results).toEqual([]);
    expect(sPayload.abstention_reason).toBe(INSUFFICIENT_EVIDENCE_REASON);
    expect(sPayload.message).toBe(INSUFFICIENT_EVIDENCE_TEXT);
    expect(Object.keys(sPayload).every((k) => k in (SEARCH_OUTPUT_SCHEMA.properties as Record<string, unknown>))).toBe(true);

    const mcpRecall = await dispatchToolCall({ action: "recall", query: "quantum flux capacitor" }, ctx);
    expect(mcpRecall.isError).toBeFalsy();
    expect((mcpRecall.structuredContent as any).abstention_reason).toBe(INSUFFICIENT_EVIDENCE_REASON);

    const srv = await startUiServer({ port: 0, memoryDir, store });
    try {
      const apiSearch = await fetch(`http://localhost:${srv.port}/api/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "quantum flux capacitor", limit: 5 }),
      });
      expect(apiSearch.status).toBe(200);
      const searchBody = await apiSearch.json();
      expect(searchBody.search.results).toEqual([]);
      expect(searchBody.abstention_reason).toBe(INSUFFICIENT_EVIDENCE_REASON);
      expect(searchBody.message).toBe(INSUFFICIENT_EVIDENCE_TEXT);

      const apiDebug = await fetch(`http://localhost:${srv.port}/api/recall-debug`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "quantum flux capacitor", limit: 5 }),
      });
      expect(apiDebug.status).toBe(200);
      const debugBody = await apiDebug.json();
      expect(debugBody.results).toEqual([]);
      expect(debugBody.abstention_reason).toBe(INSUFFICIENT_EVIDENCE_REASON);
      expect(debugBody.message).toBe(INSUFFICIENT_EVIDENCE_TEXT);
    } finally {
      await srv.close?.();
    }
  });
});

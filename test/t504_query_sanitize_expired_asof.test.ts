import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, propose, expireEntry, save, sweepExpiredEntries } from "../src/store.ts";
import {
  sanitizeSearchQuery,
  tokenize,
  queryContext,
  formatPromptContext,
  evaluateAbstentionGate,
} from "../src/retrieval.ts";
import { RetrievalEngine } from "../src/retrieval/engine.ts";
import { buildSafeFtsQuery } from "../src/sqlite.ts";
import { hybridSearch, rebuildIndex, saveIndex } from "../src/vector.ts";
import { handleRecallCommand, handleSearchCommand, handleContextCommand } from "../src/cli/retrieval.ts";
import { handleRetrievalTool } from "../src/mcp/handlers/retrieval.ts";
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";

function captureStdout(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map((a) => String(a)).join(" "));
  };
  return fn()
    .then((code) => ({ code, out: lines.join("\n") }))
    .finally(() => {
      console.log = orig;
    });
}

describe("T-504: query filter-token sanitization, --expired, and historical --as-of", () => {
  test("preserves C# and F# language tokens while stripping leading #foo tokens", () => {
    expect(sanitizeSearchQuery("C# async streams")).toBe("C# async streams");
    expect(sanitizeSearchQuery("F# discriminated unions")).toBe("F# discriminated unions");
    expect(sanitizeSearchQuery("C#, F#. net8")).toBe("C#, F#. net8");
    expect(sanitizeSearchQuery("#foo auth token")).toBe("auth token");
    expect(sanitizeSearchQuery("#123 #wip deployment")).toBe("deployment");
    expect(sanitizeSearchQuery("#foo")).toBe("");
    expect(sanitizeSearchQuery("#security auth", { intentionalTags: ["security"] })).toBe("security auth");
    expect(sanitizeSearchQuery("#urgent deploy", { preserveTags: true })).toBe("urgent deploy");

    expect(tokenize("C# async")).toEqual(["c#", "async"]);
    expect(tokenize("F# union")).toEqual(["f#", "union"]);
    expect(buildSafeFtsQuery("#foo")).toBe("");
    expect(buildSafeFtsQuery("#foo C# async")).toBe('"C#"* OR "async"*');
    expect(evaluateAbstentionGate("#foo").abstain).toBe(true);
    expect(evaluateAbstentionGate("C#").abstain).toBe(false);
    expect(evaluateAbstentionGate("F#").abstain).toBe(false);
  });

  test("queryContext retrieves C# and F# memories and ignores #foo filter tokens", () => {
    const dir = mkdtempSync(join(tmpdir(), "muse-t504-sanitize-"));
    try {
      const store = openStore(dir);
      const csharp = propose(store, {
        title: "C# async enumerable",
        content: "Use IAsyncEnumerable in C# for streaming database rows.",
        project: "langs",
        confirmed: true,
      });
      const fsharp = propose(store, {
        title: "F# domain modeling",
        content: "Use F# discriminated unions for state machines.",
        project: "langs",
        confirmed: true,
      });
      const fooNote = propose(store, {
        title: "Unrelated foo note",
        content: "foo bar baz placeholder note with no language details.",
        project: "langs",
        confirmed: true,
      });

      const csRes = queryContext(store, "C# streaming", { project: "langs", limit: 5 });
      expect(csRes.results[0]?.entry.id).toBe(csharp.id);

      const fsRes = queryContext(store, "F# state machines", { project: "langs", limit: 5 });
      expect(fsRes.results[0]?.entry.id).toBe(fsharp.id);

      // Pure #foo filter token abstains instead of matching fooNote
      const strippedOnly = queryContext(store, "#foo", { project: "langs", limit: 5 });
      expect(strippedOnly.results).toHaveLength(0);
      expect(strippedOnly.no_confident_match).toBe(true);

      // Leading #foo alongside real terms does not boost fooNote
      const mixed = queryContext(store, "#foo discriminated unions", { project: "langs", limit: 5 });
      expect(mixed.results[0]?.entry.id).toBe(fsharp.id);
      expect(mixed.results[0]?.entry.id).not.toBe(fooNote.id);

      // Intentional tag opt-in preserves the tag term
      const tagged = propose(store, {
        title: "Security rollout checklist",
        content: "Run secret scan before deploy.",
        project: "langs",
        tags: ["secops"],
        confirmed: true,
      });
      const tagRes = queryContext(store, "#secops deploy", {
        project: "langs",
        tags: ["secops"],
        limit: 5,
      });
      expect(tagRes.results.map((r) => r.entry.id)).toContain(tagged.id);

      store.db?.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--expired recall mode labels expired entries [EXPIRED] and never mixes them into default results", async () => {
    const dir = mkdtempSync(join(tmpdir(), "muse-t504-expired-"));
    // CLI handlers resolve `flags.dir` as the project root, so point the store
    // resolver at the temp memory directory the test opened directly.
    const previousMemoryDir = process.env.MEMORY_DIR;
    process.env.MEMORY_DIR = dir;
    try {
      const store = openStore(dir);
      const active = propose(store, {
        title: "Active Redis config",
        content: "Redis cluster endpoint uses TLS port 6379.",
        project: "infra",
        confirmed: true,
      });
      const expiredByStatus = propose(store, {
        title: "Old Redis endpoint",
        content: "Legacy Redis endpoint used plaintext port 6379.",
        project: "infra",
        confirmed: true,
      });
      expireEntry(store, expiredByStatus.id, {
        rule: "manual_retire",
        expired_at: "2026-06-01T00:00:00.000Z",
      });

      const expiredByTtl = propose(store, {
        title: "Temporary Redis flag",
        content: "Temporary Redis endpoint migration flag.",
        project: "infra",
        confirmed: true,
        expires_at: "2026-05-01T00:00:00.000Z",
      });

      // Default recall never includes expired entries
      const defaultRes = queryContext(store, "Redis endpoint", { project: "infra", limit: 10 });
      const defaultIds = defaultRes.results.map((r) => r.entry.id);
      expect(defaultIds).toContain(active.id);
      expect(defaultIds).not.toContain(expiredByStatus.id);
      expect(defaultIds).not.toContain(expiredByTtl.id);

      // includeExpired surfaces expired entries with [EXPIRED] label
      const expRes = queryContext(store, "Redis endpoint", {
        project: "infra",
        limit: 10,
        includeExpired: true,
      });
      const expIds = expRes.results.map((r) => r.entry.id);
      expect(expIds).toContain(active.id);
      expect(expIds).toContain(expiredByStatus.id);
      expect(expIds).toContain(expiredByTtl.id);

      const statusHit = expRes.results.find((r) => r.entry.id === expiredByStatus.id)!;
      expect(statusHit.expired).toBe(true);
      expect(statusHit.expired_label).toBe("[EXPIRED]");
      const activeHit = expRes.results.find((r) => r.entry.id === active.id)!;
      expect(activeHit.expired).toBeUndefined();

      // Formatted markdown includes [EXPIRED] only on expired entries
      const formatted = formatPromptContext(store, dir, "Redis endpoint", {
        project: "infra",
        includeExpired: true,
        limit: 10,
      });
      expect(formatted.markdown).toContain("Old Redis endpoint [DISCOVERY]");
      expect(formatted.markdown).toContain("[EXPIRED]");
      const defaultFormatted = formatPromptContext(store, dir, "Redis endpoint", {
        project: "infra",
        limit: 10,
      });
      expect(defaultFormatted.markdown).not.toContain("[EXPIRED]");

      // Hybrid search respects includeExpired too
      saveIndex(rebuildIndex(store), dir);
      const hybDefault = hybridSearch(store, dir, "Redis endpoint", { project: "infra", limit: 10 });
      expect(hybDefault?.map((r) => r.entry.id)).not.toContain(expiredByStatus.id);
      const hybExpired = hybridSearch(store, dir, "Redis endpoint", {
        project: "infra",
        limit: 10,
        includeExpired: true,
      });
      expect(hybExpired?.map((r) => r.entry.id)).toContain(expiredByStatus.id);

      // CLI recall / search / context with --expired
      const cliDefault = await captureStdout(() =>
        handleRecallCommand({ positional: ["Redis endpoint"], flags: { dir, project: "infra" } }),
      );
      expect(cliDefault.code).toBe(0);
      expect(cliDefault.out).not.toContain("[EXPIRED]");
      expect(cliDefault.out).not.toContain(expiredByStatus.id);

      const cliExpired = await captureStdout(() =>
        handleRecallCommand({ positional: ["Redis endpoint"], flags: { dir, project: "infra", expired: "true" } }),
      );
      expect(cliExpired.code).toBe(0);
      expect(cliExpired.out).toContain("[EXPIRED]");
      expect(cliExpired.out).toContain(expiredByStatus.id);

      const cliSearchExpired = await captureStdout(() =>
        handleSearchCommand({ positional: ["Redis endpoint"], flags: { dir, project: "infra", expired: "true" } }),
      );
      expect(cliSearchExpired.code).toBe(0);
      expect(cliSearchExpired.out).toContain("[EXPIRED]");

      const cliContextExpired = await captureStdout(() =>
        handleContextCommand({ positional: ["Redis endpoint"], flags: { dir, project: "infra", expired: "true" } }),
      );
      expect(cliContextExpired.code).toBe(0);
      expect(cliContextExpired.out).toContain("[EXPIRED]");

      // MCP schema exposes include_expired and handler forwards it
      for (const toolName of ["get_context", "search", "memory_recall"]) {
        const tool = ACTION_CATALOG.find((t) => t.name === toolName)!;
        const props = (tool.inputSchema as { properties: Record<string, { type?: string }> }).properties;
        expect(props.include_expired?.type).toBe("boolean");
      }
      const mcpRes = await handleRetrievalTool(
        "memory_recall",
        { query: "Redis endpoint", project: "infra", include_expired: true },
        { name: "memory_recall", activeStore: store, activeMemoryDir: dir, activeRoot: dir, activeProfile: "full", enqueueWrites: () => {} },
      );
      const structured = mcpRes.structuredContent as { results: Array<{ id: string; expired_label?: string }> };
      expect(structured.results.some((r) => r.id === expiredByStatus.id && r.expired_label === "[EXPIRED]")).toBe(true);

      store.db?.close();
    } finally {
      if (previousMemoryDir === undefined) delete process.env.MEMORY_DIR;
      else process.env.MEMORY_DIR = previousMemoryDir;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--as-of reconstructs beliefs valid at target time even if they expired later", async () => {
    const dir = mkdtempSync(join(tmpdir(), "muse-t504-asof-"));
    const previousMemoryDir = process.env.MEMORY_DIR;
    process.env.MEMORY_DIR = dir;
    try {
      const store = openStore(dir);
      const t0 = "2026-01-01T00:00:00.000Z";
      const t1 = "2026-03-01T00:00:00.000Z"; // valid historical point
      const t2 = "2026-06-01T00:00:00.000Z"; // expiry instant
      const t3 = "2026-08-01T00:00:00.000Z"; // after expiry

      // 1. Entry expired via expireEntry at t2
      const beliefA = propose(store, {
        title: "Q1 deployment target",
        content: "Deployment target for Q1 is fly-iad cluster.",
        project: "ops",
        confirmed: true,
        created_at: t0,
        valid_from: t0,
      });
      expireEntry(store, beliefA.id, { rule: "ttl_policy", expired_at: t2 });

      // 2. Entry expired via expires_at + sweepExpiredEntries at t2
      const beliefB = propose(store, {
        title: "Q1 session TTL",
        content: "Session token TTL in Q1 is 12 hours.",
        project: "ops",
        confirmed: true,
        created_at: t0,
        valid_from: t0,
        expires_at: t2,
      });
      sweepExpiredEntries(store, { now: Date.parse(t2), rule: "cron_sweep" });

      // Current-time query excludes both expired entries
      const nowRes = queryContext(store, "fly-iad cluster session token", { project: "ops", limit: 10 });
      expect(nowRes.results.map((r) => r.entry.id)).not.toContain(beliefA.id);
      expect(nowRes.results.map((r) => r.entry.id)).not.toContain(beliefB.id);

      // Historical as_of at t1 (before expiry at t2) reconstructs BOTH beliefs as valid
      const atT1 = queryContext(store, "fly-iad cluster session token", {
        project: "ops",
        limit: 10,
        as_of: t1,
      });
      const t1Ids = atT1.results.map((r) => r.entry.id);
      expect(t1Ids).toContain(beliefA.id);
      expect(t1Ids).toContain(beliefB.id);
      // Historically valid entries must not be labeled [EXPIRED] at t1
      expect(atT1.results.every((r) => !r.expired)).toBe(true);

      // Historical as_of at t3 (after expiry at t2) excludes both
      const atT3 = queryContext(store, "fly-iad cluster session token", {
        project: "ops",
        limit: 10,
        as_of: t3,
      });
      expect(atT3.results.map((r) => r.entry.id)).not.toContain(beliefA.id);
      expect(atT3.results.map((r) => r.entry.id)).not.toContain(beliefB.id);

      // RetrievalEngine.searchAsOf reconstructs at t1 even when >100 entries + vec index exist
      saveIndex(rebuildIndex(store), dir);
      for (let i = 0; i < 105; i++) {
        save(store, {
          id: `m_filler_${i}`,
          title: `Filler ${i}`,
          content: `unrelated filler entry ${i}`,
          project: "other",
          status: "confirmed",
          created_at: t3,
          updated_at: t3,
        });
      }
      const engineAsOf = RetrievalEngine.searchAsOf(store, dir, "fly-iad cluster", t1, { project: "ops" });
      expect(engineAsOf.mode).toBe("exact");
      expect(engineAsOf.results.map((r) => r.entry.id)).toContain(beliefA.id);

      // CLI --as-of on recall and search
      const cliRecallAsOf = await captureStdout(() =>
        handleRecallCommand({ positional: ["fly-iad cluster"], flags: { dir, project: "ops", "as-of": t1 } }),
      );
      expect(cliRecallAsOf.code).toBe(0);
      expect(cliRecallAsOf.out).toContain(beliefA.id);
      expect(cliRecallAsOf.out).not.toContain("[EXPIRED]");

      const cliSearchAsOf = await captureStdout(() =>
        handleSearchCommand({ positional: ["fly-iad cluster"], flags: { dir, project: "ops", "as-of": t1 } }),
      );
      expect(cliSearchAsOf.code).toBe(0);
      expect(cliSearchAsOf.out).toContain(beliefA.id);
      expect(cliSearchAsOf.out).not.toContain("[EXPIRED]");

      // MCP memory_recall with as_of
      const mcpAsOf = await handleRetrievalTool(
        "memory_recall",
        { query: "fly-iad cluster", project: "ops", as_of: t1 },
        { name: "memory_recall", activeStore: store, activeMemoryDir: dir, activeRoot: dir, activeProfile: "full", enqueueWrites: () => {} },
      );
      const mcpStructured = mcpAsOf.structuredContent as { results: Array<{ id: string }> };
      expect(mcpStructured.results.map((r) => r.id)).toContain(beliefA.id);

      store.db?.close();
    } finally {
      if (previousMemoryDir === undefined) delete process.env.MEMORY_DIR;
      else process.env.MEMORY_DIR = previousMemoryDir;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

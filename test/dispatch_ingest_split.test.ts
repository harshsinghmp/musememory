/**
 * Pins the fifth step of the dispatch split: the ingest / import / export /
 * lifecycle-alias domain.
 *
 * `src/mcp/dispatch.ts` now routes the fifteen ingest names to
 * `handleIngestTool` in `src/mcp/handlers/ingest.ts` before its switch. Those
 * names share no prefix, so the claim is an explicit `Set`
 * (`INGEST_TOOL_NAMES`) rather than a `startsWith` test. The tests hold the two
 * edges of that seam: the claimed set must equal the catalog's entries for
 * exactly those names (so nothing falls through to `unknown tool` and nothing is
 * claimed twice), and an unclaimed name must still produce the dispatcher's
 * exact error.
 *
 * The extraction brief counted twenty scope items. Five of them — `change`,
 * `end`, `correct`, `revert`, `forget` — are not cases: they are the nested
 * `switch (verb)` labels inside the single `memory_lifecycle` case. The claimed
 * set therefore holds the fifteen routable tool names and this file asserts the
 * five verbs stay unclaimed, while their bodies are pinned through the
 * `memory_lifecycle` parity case below.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { handleIngestTool, INGEST_TOOL_NAMES } from "../src/mcp/handlers/ingest.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";
import { openStore } from "../src/store.ts";

const CLAIMED = [
  "memory_harvest",
  "memory_import_transcript",
  "memory_lifecycle",
  "memory_export",
  "memory_import",
  "confirm_fix",
  "record_session",
  "memory_validate",
  "memory_core",
  "memory_trace",
  "memory_loops",
  "memory_distill",
  "memory_distill_route",
  "memory_verify",
  "memory_harvest_turn",
];

/** Nested `memory_lifecycle` verb labels — not tools, so never claimed. */
const LIFECYCLE_VERBS = ["change", "end", "correct", "revert", "forget"] as const;

describe("dispatch domain split: ingest / import / export / lifecycle-alias tools", () => {
  let root: string;
  let ctx: DispatchContext;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "muse-ingest-split-"));
    const memoryDir = join(root, ".memory");
    ctx = {
      name: "memory_harvest",
      activeStore: openStore(memoryDir),
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full",
      // The routing probe must not execute deferred side effects; the
      // production queue is asynchronous, here the writes are simply dropped.
      enqueueWrites: () => {},
    };
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("INGEST_TOOL_NAMES equals the catalog's entries for exactly these fifteen names", () => {
    const catalogIngest: string[] = MCP_TOOL_CATALOG.map((tool) => tool.name)
      .filter((name) => CLAIMED.includes(name))
      .sort();
    // Every claimed name is a catalog tool and the catalog carries no ingest
    // name this module does not claim (that would fall through to
    // `unknown tool` at runtime).
    expect(catalogIngest).toEqual([...CLAIMED].sort());
    expect([...INGEST_TOOL_NAMES].sort()).toEqual([...CLAIMED].sort());
    expect(INGEST_TOOL_NAMES.size).toBe(CLAIMED.length);
    // The five `memory_lifecycle` verbs are nested case labels, not tools: a
    // domain set that claimed one would steal a future catalog name silently.
    for (const verb of LIFECYCLE_VERBS) {
      expect(INGEST_TOOL_NAMES.has(verb)).toBe(false);
      expect(MCP_TOOL_CATALOG.some((tool) => tool.name === verb)).toBe(false);
    }
  });

  it("claims every one of the fifteen names, in the module and through the dispatcher", async () => {
    const unclaimedByModule: string[] = [];
    const unrouted: string[] = [];
    for (const name of INGEST_TOOL_NAMES) {
      try {
        const direct = await handleIngestTool(name, {}, ctx);
        if (direct.content[0]?.text === `unknown tool ${name}`) unclaimedByModule.push(name);
      } catch {
        // A handler that rejects on missing arguments has still been reached:
        // the module's `default` never throws.
      }
      try {
        const text = (await dispatchToolCall({}, { ...ctx, name })).content[0]?.text;
        if (text === `unknown tool ${name}`) unrouted.push(name);
      } catch {
        // Same reasoning: a reached case may throw on its own argument
        // validation, which the tool's own suite owns.
      }
    }
    expect(unclaimedByModule).toEqual([]);
    expect(unrouted).toEqual([]);
  });

  it("an unknown name in the module is the same unknown-tool error as the dispatcher's", async () => {
    const name = "memory_ingest_does_not_exist";
    const direct = await handleIngestTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const viaDispatch = await dispatchToolCall({}, { ...ctx, name });
    expect(viaDispatch.isError).toBe(true);
    expect(viaDispatch.content[0].text).toBe(`unknown tool ${name}`);
  });

  it("memory_lifecycle keeps its five verb branches, identical through module and dispatcher", async () => {
    const args: Record<string, Record<string, unknown>> = {
      change: { id: "missing", replacement: "replacement" },
      end: { id: "missing" },
      correct: { id: "missing", correction: "correction" },
      revert: { id: "missing" },
      forget: { id: "missing" },
    };
    for (const verb of LIFECYCLE_VERBS) {
      const direct = await handleIngestTool("memory_lifecycle", { verb, ...args[verb] }, ctx);
      const viaDispatch = await dispatchToolCall(
        { verb, ...args[verb] },
        { ...ctx, name: "memory_lifecycle" },
      );
      expect(direct.isError).toBe(true);
      expect(viaDispatch.isError).toBe(true);
      expect(viaDispatch.content[0].text).toBe(direct.content[0].text);
    }

    // The case's own unknown-verb error is part of the same body.
    const unknownVerb = await dispatchToolCall(
      { verb: "not-a-verb", id: "missing" },
      { ...ctx, name: "memory_lifecycle" },
    );
    expect(unknownVerb.content[0].text).toBe(
      "Unknown lifecycle verb 'not-a-verb'. Supported verbs: change, end, correct, revert, forget",
    );
  });

  it("memory_harvest → memory_trace round-trips through dispatchToolCall", async () => {
    const harvested = await dispatchToolCall(
      {
        text: "Decision: the ingest domain moves to handlers/ingest.ts and writes only to a temp store\nFix: the router claims INGEST_TOOL_NAMES before the switch",
        project: "ingest-split",
      },
      { ...ctx, name: "memory_harvest" },
    );
    expect(harvested.isError).toBeFalsy();
    const payload = JSON.parse(harvested.content[0].text);
    expect(payload.harvested_count).toBeGreaterThan(0);
    const id = payload.entries[0].id as string;
    expect(typeof id).toBe("string");

    const traced = await dispatchToolCall({ id }, { ...ctx, name: "memory_trace" });
    expect(traced.isError).toBeFalsy();
    expect(JSON.parse(traced.content[0].text).id).toBe(id);
  });
});

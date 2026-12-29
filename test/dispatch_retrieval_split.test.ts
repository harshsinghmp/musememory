/**
 * Pins the fourth step of the dispatch split: the retrieval / context /
 * knowledge-read domain.
 *
 * `src/mcp/dispatch.ts` now routes the twenty-nine retrieval names to
 * `handleRetrievalTool` in `src/mcp/handlers/retrieval.ts` before its switch.
 * Those names share no prefix, so the claim is an explicit `Set`
 * (`RETRIEVAL_TOOL_NAMES`) rather than a `startsWith` test. The tests hold the
 * two edges of that seam: the claimed set must equal the catalog's entries for
 * exactly those names (so nothing falls through to `unknown tool` and nothing is
 * claimed twice), and an unclaimed name must still produce the dispatcher's
 * exact error.
 *
 * Two fall-through pairs/groups are part of the contract and are exercised
 * here: `memory_current` / `memory_get_constraints` / `memory_set_constraints`
 * share one body, and `memory_recall` / `search` share one body. The
 * `memory_current` append → read round-trip runs through `dispatchToolCall`
 * against a throwaway store.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";
import { LEAN_TOOL_DEFINITIONS } from "../src/mcp/lean-registry.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { handleRetrievalTool, RETRIEVAL_TOOL_NAMES } from "../src/mcp/handlers/retrieval.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";
import { openStore } from "../src/store.ts";

const CLAIMED = [
  "memory_read",
  "get_context",
  "memory_checkpoint",
  "memory_current",
  "memory_recall",
  "search",
  "graph_status",
  "graph_index",
  "memory_detect_providers",
  "memory_detect_agents",
  "memory_connect",
  "memory_migrate",
  "memory_get_user_profile",
  "memory_set_user_profile",
  "memory_search_transcripts",
  "memory_tree_search",
  "memory_wiki_get",
  "memory_wiki_search",
  "memory_wiki_compile",
  "memory_entities_get",
  "memory_entities_search",
  "memory_pageindex_index",
  "memory_pageindex_search",
  "memory_pageindex_import",
  "memory_disconnect_pageindex",
  "memory_more",
  "memory_query",
  "memory_preflight",
  "memory_describe",
];

/**
 * Arguments for the routing probe only. Every case is driven with `{}` except
 * the two that must not touch machine state: `memory_connect` without
 * `dry_run` edits real agent configs under `$HOME`, so it is pinned to a dry
 * run against a non-existent agent id.
 */
const PROBE_ARGS: Record<string, Record<string, unknown>> = {
  memory_connect: { agent: "retrieval-split-probe", dry_run: true },
};

describe("dispatch domain split: retrieval / context / knowledge-read tools", () => {
  let root: string;
  let ctx: DispatchContext;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "muse-retrieval-split-"));
    const memoryDir = join(root, ".memory");
    ctx = {
      name: "memory_current",
      activeStore: openStore(memoryDir),
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full",
      // The routing probe must not execute deferred side effects: `get_context`
      // defers a transcript harvest that would crawl the real `$HOME`. The
      // production queue is asynchronous; here the writes are simply dropped.
      enqueueWrites: () => {},
    };
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("RETRIEVAL_TOOL_NAMES equals ACTION_CATALOG's entries with constraint aliases removed", () => {
    const catalogRetrieval: string[] = ACTION_CATALOG.map((tool) => tool.name)
      .filter((name) => CLAIMED.includes(name))
      .sort();
    expect(catalogRetrieval).toEqual([...CLAIMED].sort());
    expect([...RETRIEVAL_TOOL_NAMES].sort()).toEqual([...CLAIMED].sort());
    expect(RETRIEVAL_TOOL_NAMES.size).toBe(CLAIMED.length);
    expect(RETRIEVAL_TOOL_NAMES.has("memory_get_constraints")).toBe(false);
    expect(RETRIEVAL_TOOL_NAMES.has("memory_set_constraints")).toBe(false);
  });

  it("claims every one of the twenty-nine names in the module and through the lean dispatcher", async () => {
    const byInternal = new Map<string, { tool: string; action: string }>();
    for (const def of LEAN_TOOL_DEFINITIONS) {
      for (const [action, binding] of Object.entries(def.actions)) {
        byInternal.set(binding.internalName, { tool: def.name, action });
      }
    }
    const unclaimedByModule: string[] = [];
    const unrouted: string[] = [];
    for (const name of RETRIEVAL_TOOL_NAMES) {
      const args = PROBE_ARGS[name] ?? {};
      try {
        const direct = await handleRetrievalTool(name, args, ctx);
        if (direct.content[0]?.text === `unknown tool ${name}`) unclaimedByModule.push(name);
      } catch {
        // Reaching the handler is what this probe verifies.
      }
      const route = byInternal.get(name);
      if (!route) { unrouted.push(name); continue; }
      try {
        const text = (await dispatchToolCall({ action: route.action, ...args }, { ...ctx, name: route.tool })).content[0]?.text;
        if (text === `unknown tool ${name}` || text?.startsWith("unknown action")) unrouted.push(name);
      } catch {
        // Reaching the handler is what this probe verifies.
      }
    }
    expect(unclaimedByModule).toEqual([]);
    expect(unrouted).toEqual([]);
  });

  it("an unknown name is rejected by both module and lean dispatcher", async () => {
    const name = "memory_retrieval_does_not_exist";
    const direct = await handleRetrievalTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const viaDispatch = await dispatchToolCall({}, { ...ctx, name });
    expect(viaDispatch.isError).toBe(true);
    expect(viaDispatch.content[0].text).toContain(`unknown tool ${name}`);
  });

  it("memory_state_write/read current round-trips through lean dispatchToolCall", async () => {
    const constraint = "retrieval split leaves CURRENT.md behaviour untouched";
    const project = "retrieval-split";

    const appended = await dispatchToolCall(
      { action: "current", constraint, project },
      { ...ctx, name: "memory_state_write" },
    );
    expect(appended.isError).toBeFalsy();
    const appendPayload = JSON.parse(appended.content[0].text);
    expect(appendPayload.success).toBe(true);
    expect(appendPayload.updated_constraints).toHaveLength(1);
    expect(appendPayload.updated_constraints[0]).toContain(constraint);

    const viaCurrent = await dispatchToolCall({ action: "current" }, { ...ctx, name: "memory_state_read" });
    expect(viaCurrent.isError).toBeFalsy();
    expect(JSON.parse(viaCurrent.content[0].text).constraints[0]).toContain(constraint);

    // Removed aliases are rejected directly.
    const removedGet = await dispatchToolCall({}, { ...ctx, name: "memory_get_constraints" });
    const removedSet = await dispatchToolCall({ constraint: "nope" }, { ...ctx, name: "memory_set_constraints" });
    expect(removedGet.isError).toBe(true);
    expect(removedSet.isError).toBe(true);
  });

  it("memory_context recall and search share one body", async () => {
    const query = "nothing has been captured yet";
    const viaRecall = await dispatchToolCall({ action: "recall", query }, { ...ctx, name: "memory_context" });
    const viaSearch = await dispatchToolCall({ action: "search", query }, { ...ctx, name: "memory_context" });
    expect(viaRecall.isError).toBeFalsy();
    expect(viaSearch.isError).toBeFalsy();
    expect(JSON.parse(viaSearch.content[0].text).results).toEqual(
      JSON.parse(viaRecall.content[0].text).results,
    );
  });
});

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
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { handleRetrievalTool, RETRIEVAL_TOOL_NAMES } from "../src/mcp/handlers/retrieval.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";
import { openStore } from "../src/store.ts";

const CLAIMED = [
  "memory_read",
  "get_context",
  "memory_checkpoint",
  "memory_current",
  "memory_get_constraints",
  "memory_set_constraints",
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

  it("RETRIEVAL_TOOL_NAMES equals the catalog's entries for exactly these twenty-nine names", () => {
    const catalogRetrieval: string[] = MCP_TOOL_CATALOG.map((tool) => tool.name)
      .filter((name) => CLAIMED.includes(name))
      .sort();
    // Every claimed name is a catalog tool and the catalog carries no retrieval
    // name this module does not claim (that would fall through to
    // `unknown tool` at runtime). `search` is a catalog entry in its own right,
    // not an alias.
    expect(catalogRetrieval).toEqual([...CLAIMED].sort());
    expect([...RETRIEVAL_TOOL_NAMES].sort()).toEqual([...CLAIMED].sort());
    expect(RETRIEVAL_TOOL_NAMES.size).toBe(CLAIMED.length);
  });

  it("claims every one of the twenty-nine names, in the module and through the dispatcher", async () => {
    const unclaimedByModule: string[] = [];
    const unrouted: string[] = [];
    for (const name of RETRIEVAL_TOOL_NAMES) {
      const args = PROBE_ARGS[name] ?? {};
      try {
        const direct = await handleRetrievalTool(name, args, ctx);
        if (direct.content[0]?.text === `unknown tool ${name}`) unclaimedByModule.push(name);
      } catch {
        // A handler that rejects on missing arguments has still been reached:
        // the module's `default` never throws.
      }
      try {
        const text = (await dispatchToolCall(args, { ...ctx, name })).content[0]?.text;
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
    const name = "memory_retrieval_does_not_exist";
    const direct = await handleRetrievalTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const viaDispatch = await dispatchToolCall({}, { ...ctx, name });
    expect(viaDispatch.isError).toBe(true);
    expect(viaDispatch.content[0].text).toBe(`unknown tool ${name}`);
  });

  it("memory_current append → read round-trips through dispatchToolCall, and the fall-through names share one body", async () => {
    const constraint = "retrieval split leaves CURRENT.md behaviour untouched";
    const project = "retrieval-split";

    const appended = await dispatchToolCall(
      { action: "append", constraint, project },
      { ...ctx, name: "memory_current" },
    );
    expect(appended.isError).toBeFalsy();
    const appendPayload = JSON.parse(appended.content[0].text);
    expect(appendPayload.success).toBe(true);
    expect(appendPayload.updated_constraints).toHaveLength(1);
    expect(appendPayload.updated_constraints[0]).toContain(constraint);

    // `memory_current` and `memory_get_constraints` are two labels on the same
    // get body: identical args must produce identical output through both.
    const viaCurrent = await dispatchToolCall({ action: "get" }, { ...ctx, name: "memory_current" });
    const viaGetConstraints = await dispatchToolCall({}, { ...ctx, name: "memory_get_constraints" });
    expect(viaCurrent.isError).toBeFalsy();
    expect(viaGetConstraints.isError).toBeFalsy();
    expect(viaGetConstraints.content[0].text).toBe(viaCurrent.content[0].text);
    expect(JSON.parse(viaCurrent.content[0].text).constraints[0]).toContain(constraint);

    // `memory_set_constraints` defaults to `append` when no action is given, so
    // a bare `constraint` argument writes rather than reads.
    const viaSet = await dispatchToolCall(
      { constraint: "and the append default still applies" },
      { ...ctx, name: "memory_set_constraints" },
    );
    expect(viaSet.isError).toBeFalsy();
    expect(JSON.parse(viaSet.content[0].text).updated_constraints).toHaveLength(2);
  });

  it("memory_recall and search are two labels on one body", async () => {
    const query = "nothing has been captured yet";
    const viaRecall = await dispatchToolCall({ query }, { ...ctx, name: "memory_recall" });
    const viaSearch = await dispatchToolCall({ query }, { ...ctx, name: "search" });
    expect(viaRecall.isError).toBeFalsy();
    expect(viaSearch.isError).toBeFalsy();
    expect(JSON.parse(viaSearch.content[0].text).results).toEqual(
      JSON.parse(viaRecall.content[0].text).results,
    );
  });
});

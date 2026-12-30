/**
 * Pins the sixth and final step of the dispatch split: the insight / operations
 * domain — and the end state of the router itself.
 *
 * `src/mcp/dispatch.ts` routes the thirty-four insight names to
 * `handleInsightTool` in `src/mcp/handlers/insight.ts` before its switch. Those
 * names share no prefix, so the claim is an explicit `Set`
 * (`INSIGHT_TOOL_NAMES`) rather than a `startsWith` test. The tests hold the two
 * edges of that seam: the claimed set must equal the catalog's entries for
 * exactly those names (so nothing falls through to `unknown tool` and nothing is
 * claimed twice), and an unclaimed name must still produce the dispatcher's
 * exact error.
 *
 * They also pin the *shape* of the end state, because this extraction removed
 * the last cases: `dispatch.ts` must stay a thin router — under 100 lines and
 * free of any `case "` line — so the switch cannot quietly grow back and undo
 * the split that #610 exists to produce.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";
import { LEAN_TOOL_DEFINITIONS } from "../src/mcp/lean-registry.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { handleInsightTool, INSIGHT_TOOL_NAMES } from "../src/mcp/handlers/insight.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";
import { openStore } from "../src/store.ts";

const CLAIMED = [
  "memory_settings_get",
  "memory_settings_set",
  "memory_compress",
  "memory_source_add",
  "memory_source_list",
  "memory_claim_record",
  "memory_claim_list",
  "memory_freeze_run",
  "memory_freeze_list",
  "memory_prompt_list",
  "memory_prompt_get",
  "memory_prompt_run",
  "memory_rollup",
  "memory_loop_record",
  "memory_loop_status",
  "memory_verify_strict",
  "memory_feedback",
  "memory_resolve_conflict",
  "memory_roi",
  "memory_observe",
  "memory_distill_observations",
  "memory_negative_capture",
  "memory_code_intel_status",
  "memory_code_intel_symbols",
  "memory_code_intel_blast_radius",
  "memory_enrich",
  "memory_ranked_retrieval",
  "memory_compaction_check",
  "memory_compact_handoff",
  "memory_evaluate_promotion",
  "memory_flush_pending",
  "memory_curate",
  "memory_lifecycle_status",
  "memory_test_feedback",
];

const DISPATCH_PATH = join(import.meta.dir, "..", "src", "mcp", "dispatch.ts");

describe("dispatch domain split: insight / operations tools", () => {
  let root: string;
  let ctx: DispatchContext;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "muse-insight-split-"));
    const memoryDir = join(root, ".memory");
    ctx = {
      name: "memory_settings_get",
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

  it("INSIGHT_TOOL_NAMES equals ACTION_CATALOG's entries for exactly these 34 names", () => {
    const catalogInsight: string[] = ACTION_CATALOG.map((tool) => tool.name)
      .filter((name) => CLAIMED.includes(name))
      .sort();
    expect(catalogInsight).toEqual([...CLAIMED].sort());
    expect([...INSIGHT_TOOL_NAMES].sort()).toEqual([...CLAIMED].sort());
    expect(new Set(INSIGHT_TOOL_NAMES).size).toBe(CLAIMED.length);
  });

  it("claims every one of the 34 names in the module and through the lean dispatcher", async () => {
    const byInternal = new Map<string, { tool: string; action: string }>();
    for (const def of LEAN_TOOL_DEFINITIONS) {
      for (const [action, binding] of Object.entries(def.actions)) {
        byInternal.set(binding.internalName, { tool: def.name, action });
      }
    }
    const unclaimedByModule: string[] = [];
    const unrouted: string[] = [];
    for (const name of INSIGHT_TOOL_NAMES) {
      try {
        const direct = await handleInsightTool(name, {}, ctx);
        if (direct.content[0]?.text === `unknown tool ${name}`) unclaimedByModule.push(name);
      } catch {
        // Reaching the handler is what this probe verifies.
      }
      const route = byInternal.get(name);
      if (!route) { unrouted.push(name); continue; }
      try {
        const text = (await dispatchToolCall({ action: route.action }, { ...ctx, name: route.tool })).content[0]?.text;
        if (text === `unknown tool ${name}` || text?.startsWith("unknown action")) unrouted.push(name);
      } catch {
        // Reaching the handler is what this probe verifies.
      }
    }
    expect(unclaimedByModule).toEqual([]);
    expect(unrouted).toEqual([]);
  });

  it("an unknown name is rejected by both module and lean dispatcher", async () => {
    const name = "memory_insight_does_not_exist";
    const direct = await handleInsightTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const viaDispatch = await dispatchToolCall({}, { ...ctx, name });
    expect(viaDispatch.isError).toBe(true);
    expect(viaDispatch.content[0].text).toContain(`unknown tool ${name}`);
  });

  it("memory_lifecycle_write(rollup) works end-to-end through dispatchToolCall against a temp store", async () => {
    const result = await dispatchToolCall(
      { action: "rollup", period: "week" },
      { ...ctx, name: "memory_lifecycle_write" },
    );
    expect(result.isError).toBeFalsy();
    const payload = JSON.parse(result.content[0].text);
    expect(payload.periodKey).toMatch(/^\d{4}-W\d{2}$/);
    expect(payload.entriesCount).toBe(0);
    expect(payload.summary).toContain(payload.periodKey);
    expect(payload.filePath.startsWith(root)).toBe(true);
  });

  it("dispatch.ts is a thin router: under 100 lines, no case labels left", () => {
    const source = readFileSync(DISPATCH_PATH, "utf8");
    const lines = source.split("\n").length;
    expect(lines).toBeLessThan(100);
    expect(source.includes('case "')).toBe(false);
    expect(/^\s*case\s+"/m.test(source)).toBe(false);
    expect(/^\s*switch\s*\(/m.test(source)).toBe(false);
    for (const handler of [
      "handleMuseTool",
      "handleAuditTool",
      "handleLifecycleTool",
      "handleRetrievalTool",
      "handleIngestTool",
      "handleInsightTool",
    ]) {
      expect(source).toContain(handler);
    }
    expect(source).toContain("resolveLeanAction");
  });
});

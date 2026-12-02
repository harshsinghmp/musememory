/**
 * Pins the first step of the dispatch split: the `muse_*` domain.
 *
 * `src/mcp/dispatch.ts` now routes every name starting with `muse_` to
 * `handleMuseTool` in `src/mcp/handlers/muse.ts` before its switch. These tests
 * hold the two edges of that seam: the module's claimed name list must equal
 * the catalog's `muse_*` names (so nothing falls through to `unknown tool` and
 * nothing is claimed twice), and an unclaimed `muse_*` name must still produce
 * the dispatcher's exact error. A representative tool is exercised end-to-end
 * through `dispatchToolCall` against a throwaway store.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { handleMuseTool, MUSE_TOOL_NAMES } from "../src/mcp/handlers/muse.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";
import { openStore } from "../src/store.ts";

describe("dispatch domain split: muse_* tools", () => {
  let root: string;
  let ctx: DispatchContext;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "muse-domain-split-"));
    const memoryDir = join(root, ".memory");
    ctx = {
      name: "muse_profile_list",
      activeStore: openStore(memoryDir),
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full",
      enqueueWrites: (writes) => {
        for (const write of writes) write();
      },
    };
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("MUSE_TOOL_NAMES equals the catalog's muse_* names — every one routed, no extras", () => {
    const catalogMuse = MCP_TOOL_CATALOG.map((tool) => tool.name)
      .filter((name) => name.startsWith("muse_"))
      .sort();
    const claimed: string[] = [...MUSE_TOOL_NAMES].sort();
    expect(claimed).toEqual(catalogMuse);
    // A duplicate would make "routed" ambiguous even with set equality above.
    expect(new Set(MUSE_TOOL_NAMES).size).toBe(MUSE_TOOL_NAMES.length);
  });

  it("routes every claimed name away from the dispatcher's unknown-tool default", async () => {
    const unrouted: string[] = [];
    for (const name of MUSE_TOOL_NAMES) {
      try {
        const text = (await dispatchToolCall({}, { ...ctx, name })).content[0]?.text;
        if (text === `unknown tool ${name}`) unrouted.push(name);
      } catch {
        // A handler that rejects (e.g. muse_code_for_memory with no id) has
        // still been reached — the unknown-tool default never throws. The
        // point here is routing, not each tool's argument validation, which
        // the tool's own suite owns.
      }
    }
    expect(unrouted).toEqual([]);
  });

  it("an unknown muse_* name is the same unknown-tool error in the module and the dispatcher", async () => {
    const name = "muse_does_not_exist";
    const direct = await handleMuseTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const routed = await dispatchToolCall({}, { ...ctx, name });
    expect(routed.isError).toBe(true);
    expect(routed.content[0].text).toBe(`unknown tool ${name}`);
  });

  it("a representative muse_* call still works end-to-end through dispatchToolCall", async () => {
    const result = await dispatchToolCall({}, ctx);
    expect(result.isError).toBeFalsy();
    const payload = JSON.parse(result.content[0].text);
    expect(payload.active_profile).toBe("full");
    expect(Array.isArray(payload.profiles)).toBe(true);
    expect(payload.profiles.some((profile: { profile: string }) => profile.profile === "full")).toBe(true);

    const health = await dispatchToolCall({ dir: root }, { ...ctx, name: "muse_health" });
    expect(health.isError).toBeFalsy();
    expect(JSON.parse(health.content[0].text).overall_grade).toBeDefined();
  });
});

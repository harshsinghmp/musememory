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
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";
import { LEAN_TOOL_DEFINITIONS } from "../src/mcp/lean-registry.ts";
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

  it("MUSE_TOOL_NAMES equals ACTION_CATALOG's muse_* names — every one routed via lean registry", () => {
    const catalogMuse = ACTION_CATALOG.map((tool) => tool.name)
      .filter((name) => name.startsWith("muse_"))
      .sort();
    const claimed: string[] = [...MUSE_TOOL_NAMES].sort();
    expect(claimed).toEqual(catalogMuse);
    expect(new Set(MUSE_TOOL_NAMES).size).toBe(MUSE_TOOL_NAMES.length);
  });

  it("routes every claimed name through its lean tool binding", async () => {
    const byInternal = new Map<string, { tool: string; action: string }>();
    for (const def of LEAN_TOOL_DEFINITIONS) {
      for (const [action, binding] of Object.entries(def.actions)) {
        byInternal.set(binding.internalName, { tool: def.name, action });
      }
    }
    const unrouted: string[] = [];
    for (const name of MUSE_TOOL_NAMES) {
      const route = byInternal.get(name);
      if (!route) { unrouted.push(name); continue; }
      try {
        const text = (await dispatchToolCall({ action: route.action }, { ...ctx, name: route.tool })).content[0]?.text;
        if (text === `unknown tool ${name}` || text?.startsWith("unknown action")) unrouted.push(name);
      } catch {
        // Reaching the handler is what this routing probe verifies.
      }
    }
    expect(unrouted).toEqual([]);
  });

  it("an unknown muse_* name is rejected by both module and lean dispatcher", async () => {
    const name = "muse_does_not_exist";
    const direct = await handleMuseTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const routed = await dispatchToolCall({}, { ...ctx, name });
    expect(routed.isError).toBe(true);
    expect(routed.content[0].text).toContain(`unknown tool ${name}`);
  });

  it("a representative muse_* call still works end-to-end through dispatchToolCall", async () => {
    const result = await dispatchToolCall({ action: "profiles" }, { ...ctx, name: "memory_verify" });
    expect(result.isError).toBeFalsy();
    const payload = JSON.parse(result.content[0].text);
    expect(payload.active_profile).toBe("full");
    expect(Array.isArray(payload.profiles)).toBe(true);
    expect(payload.profiles.some((profile: { profile: string }) => profile.profile === "full")).toBe(true);

    const health = await dispatchToolCall({ action: "health", dir: root }, { ...ctx, name: "memory_verify" });
    expect(health.isError).toBeFalsy();
    expect(JSON.parse(health.content[0].text).overall_grade).toBeDefined();
  });
});

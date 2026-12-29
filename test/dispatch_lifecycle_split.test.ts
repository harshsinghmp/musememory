/**
 * Pins the third step of the dispatch split: the memory write-lifecycle domain.
 *
 * `src/mcp/dispatch.ts` now routes the fourteen lifecycle names to
 * `handleLifecycleTool` in `src/mcp/handlers/lifecycle.ts` before its switch.
 * These names share no prefix, so the claim is an explicit `Set`
 * (`LIFECYCLE_TOOL_NAMES`) rather than a `startsWith` test. The tests hold the
 * two edges of that seam: the claimed set must equal the catalog's entries for
 * exactly those names (so nothing falls through to `unknown tool` and nothing is
 * claimed twice), and an unclaimed name must still produce the dispatcher's
 * exact error. `memory_capture` → `memory_delete` → `memory_restore` is
 * exercised end-to-end through `dispatchToolCall` against a throwaway store.
 *
 * `propose` is the one claimed name the catalog does not list: it is the
 * pre-rename spelling of `memory_capture` and shares its case body, exactly as
 * the two labels shared one body in the switch.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";
import { LEAN_TOOL_DEFINITIONS } from "../src/mcp/lean-registry.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { handleLifecycleTool, LIFECYCLE_TOOL_NAMES } from "../src/mcp/handlers/lifecycle.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";
import { openStore } from "../src/store.ts";

const CLAIMED = [
  "memory_capture",
  "memory_confirm",
  "memory_supersede",
  "memory_link",
  "memory_mark_stale",
  "memory_reject",
  "memory_delete",
  "memory_restore",
  "memory_consolidate",
  "memory_promote",
  "memory_generalize",
  "memory_archive",
  "memory_rehydrate",
];

describe("dispatch domain split: memory write-lifecycle tools", () => {
  let root: string;
  let ctx: DispatchContext;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "muse-lifecycle-split-"));
    const memoryDir = join(root, ".memory");
    ctx = {
      name: "memory_capture",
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

  it("LIFECYCLE_TOOL_NAMES equals ACTION_CATALOG's entries with dead propose removed", () => {
    const catalogLifecycle: string[] = ACTION_CATALOG.map((tool) => tool.name)
      .filter((name) => CLAIMED.includes(name))
      .sort();
    expect(catalogLifecycle).toEqual([...CLAIMED].sort());
    expect([...LIFECYCLE_TOOL_NAMES].sort()).toEqual([...CLAIMED].sort());
    expect(LIFECYCLE_TOOL_NAMES.size).toBe(CLAIMED.length);
    expect(LIFECYCLE_TOOL_NAMES.has("propose")).toBe(false);
    expect(ACTION_CATALOG.some((tool) => tool.name === "propose")).toBe(false);
  });

  it("claims every one of the thirteen names in the module and through the lean dispatcher", async () => {
    const byInternal = new Map<string, { tool: string; action: string }>();
    for (const def of LEAN_TOOL_DEFINITIONS) {
      for (const [action, binding] of Object.entries(def.actions)) {
        byInternal.set(binding.internalName, { tool: def.name, action });
      }
    }
    const unclaimedByModule: string[] = [];
    const unrouted: string[] = [];
    for (const name of LIFECYCLE_TOOL_NAMES) {
      try {
        const direct = await handleLifecycleTool(name, {}, ctx);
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
    const name = "memory_lifecycle_does_not_exist";
    const direct = await handleLifecycleTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const viaDispatch = await dispatchToolCall({}, { ...ctx, name });
    expect(viaDispatch.isError).toBe(true);
    expect(viaDispatch.content[0].text).toContain(`unknown tool ${name}`);
  });

  it("capture → delete → restore round-trips through lean dispatchToolCall", async () => {
    const project = "lifecycle-split";

    const captured = await dispatchToolCall(
      { action: "entry", content: "lifecycle split keeps the write path identical", project, title: "lifecycle probe" },
      { ...ctx, name: "memory_capture" },
    );
    expect(captured.isError).toBeFalsy();
    const entry = JSON.parse(captured.content[0].text);
    expect(entry.id).toBeString();
    expect(entry.project).toBe(project);
    expect(entry.content).toBe("lifecycle split keeps the write path identical");

    const visible = await dispatchToolCall({ action: "read", id: entry.id }, { ...ctx, name: "memory_context" });
    expect(visible.isError).toBeFalsy();
    expect(JSON.parse(visible.content[0].text).id).toBe(entry.id);

    const dryRun = await dispatchToolCall({ action: "delete", id: entry.id }, { ...ctx, name: "memory_destructive" });
    expect(dryRun.isError).toBeFalsy();
    expect(JSON.parse(dryRun.content[0].text).dry_run).toBe(true);
    expect((await dispatchToolCall({ action: "read", id: entry.id }, { ...ctx, name: "memory_context" })).isError).toBeFalsy();

    const deleted = await dispatchToolCall({ action: "delete", id: entry.id, confirm: true }, { ...ctx, name: "memory_destructive" });
    expect(deleted.isError).toBeFalsy();
    expect(JSON.parse(deleted.content[0].text)).toEqual({
      success: true,
      deleted_id: entry.id,
      tombstoned: true,
      dry_run: false,
    });

    const gone = await dispatchToolCall({ action: "read", id: entry.id }, { ...ctx, name: "memory_context" });
    expect(gone.isError).toBe(true);
    expect(gone.content[0].text).toBe(`no entry with id ${entry.id}`);

    const restored = await dispatchToolCall({ action: "restore", id: entry.id }, { ...ctx, name: "memory_destructive" });
    expect(restored.isError).toBeFalsy();
    const restorePayload = JSON.parse(restored.content[0].text);
    expect(restorePayload.success).toBe(true);
    expect(restorePayload.restored_id).toBe(entry.id);
    expect(restorePayload.entry.id).toBe(entry.id);

    const back = await dispatchToolCall({ action: "read", id: entry.id }, { ...ctx, name: "memory_context" });
    expect(back.isError).toBeFalsy();
    expect(JSON.parse(back.content[0].text).content).toBe("lifecycle split keeps the write path identical");
  });

  it("removed dead `propose` alias is rejected", async () => {
    const res = await dispatchToolCall(
      { content: "dead propose must fail", project: "lifecycle-split" },
      { ...ctx, name: "propose" },
    );
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("unknown tool propose");
  });
});

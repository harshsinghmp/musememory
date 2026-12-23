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
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { handleLifecycleTool, LIFECYCLE_TOOL_NAMES } from "../src/mcp/handlers/lifecycle.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";
import { openStore } from "../src/store.ts";

const CLAIMED = [
  "propose",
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

  it("LIFECYCLE_TOOL_NAMES equals the catalog's entries for exactly these fourteen names", () => {
    const catalogLifecycle: string[] = MCP_TOOL_CATALOG.map((tool) => tool.name)
      .filter((name) => CLAIMED.includes(name))
      .sort();
    // `propose` is the pre-catalog alias for `memory_capture`; every other
    // claimed name must be a catalog tool, and the catalog must not carry a
    // lifecycle name this module does not claim (that would fall through to
    // `unknown tool` at runtime).
    expect(catalogLifecycle).toEqual(CLAIMED.filter((name) => name !== "propose").sort());
    expect([...LIFECYCLE_TOOL_NAMES].sort()).toEqual([...CLAIMED].sort());
    expect(LIFECYCLE_TOOL_NAMES.size).toBe(CLAIMED.length);
    expect(MCP_TOOL_CATALOG.some((tool) => tool.name === "propose")).toBe(false);
  });

  it("claims every one of the fourteen names, in the module and through the dispatcher", async () => {
    const unclaimedByModule: string[] = [];
    const unrouted: string[] = [];
    for (const name of LIFECYCLE_TOOL_NAMES) {
      try {
        const direct = await handleLifecycleTool(name, {}, ctx);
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
    const name = "memory_lifecycle_does_not_exist";
    const direct = await handleLifecycleTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const viaDispatch = await dispatchToolCall({}, { ...ctx, name });
    expect(viaDispatch.isError).toBe(true);
    expect(viaDispatch.content[0].text).toBe(`unknown tool ${name}`);
  });

  it("capture → delete → restore round-trips through dispatchToolCall", async () => {
    const project = "lifecycle-split";

    const captured = await dispatchToolCall(
      { content: "lifecycle split keeps the write path identical", project, title: "lifecycle probe" },
      { ...ctx, name: "memory_capture" },
    );
    expect(captured.isError).toBeFalsy();
    const entry = JSON.parse(captured.content[0].text);
    expect(entry.id).toBeString();
    expect(entry.project).toBe(project);
    expect(entry.content).toBe("lifecycle split keeps the write path identical");

    const visible = await dispatchToolCall({ id: entry.id }, { ...ctx, name: "memory_read" });
    expect(visible.isError).toBeFalsy();
    expect(JSON.parse(visible.content[0].text).id).toBe(entry.id);

    // Dry-run stays the default: a delete with no `confirm`/`dry_run:false`
    // must report what it would do and leave the entry in place.
    const dryRun = await dispatchToolCall({ id: entry.id }, { ...ctx, name: "memory_delete" });
    expect(dryRun.isError).toBeFalsy();
    expect(JSON.parse(dryRun.content[0].text).dry_run).toBe(true);
    expect((await dispatchToolCall({ id: entry.id }, { ...ctx, name: "memory_read" })).isError).toBeFalsy();

    const deleted = await dispatchToolCall({ id: entry.id, confirm: true }, { ...ctx, name: "memory_delete" });
    expect(deleted.isError).toBeFalsy();
    expect(JSON.parse(deleted.content[0].text)).toEqual({
      success: true,
      deleted_id: entry.id,
      tombstoned: true,
      dry_run: false,
    });

    const gone = await dispatchToolCall({ id: entry.id }, { ...ctx, name: "memory_read" });
    expect(gone.isError).toBe(true);
    expect(gone.content[0].text).toBe(`no entry with id ${entry.id}`);

    const restored = await dispatchToolCall({ id: entry.id }, { ...ctx, name: "memory_restore" });
    expect(restored.isError).toBeFalsy();
    const restorePayload = JSON.parse(restored.content[0].text);
    expect(restorePayload.success).toBe(true);
    expect(restorePayload.restored_id).toBe(entry.id);
    expect(restorePayload.entry.id).toBe(entry.id);

    const back = await dispatchToolCall({ id: entry.id }, { ...ctx, name: "memory_read" });
    expect(back.isError).toBeFalsy();
    expect(JSON.parse(back.content[0].text).content).toBe("lifecycle split keeps the write path identical");
  });

  it("the legacy `propose` alias still shares the capture body", async () => {
    const captured = await dispatchToolCall(
      { content: "legacy propose still captures", project: "lifecycle-split" },
      { ...ctx, name: "propose" },
    );
    expect(captured.isError).toBeFalsy();
    const entry = JSON.parse(captured.content[0].text);
    expect(entry.project).toBe("lifecycle-split");
    expect(entry.content).toBe("legacy propose still captures");
  });
});

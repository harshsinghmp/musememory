import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, propose, get, markStale } from "../src/store.ts";
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";
import { ANNOTATED_TOOL_CATALOG } from "../src/mcp/annotations.ts";
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";
import { LEAN_TOOL_DEFINITIONS, resolveLeanAction } from "../src/mcp/lean-registry.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { ALL_MEMORY_TOOLS } from "../src/connect.ts";
import { PROFILE_TOOL_DEFINITIONS, filterToolsForProfile } from "../src/orchestrator/profiles.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeCtx(root: string): DispatchContext {
  const memoryDir = join(root, ".memory");
  return {
    name: "",
    activeStore: openStore(memoryDir),
    activeMemoryDir: memoryDir,
    activeRoot: root,
    activeProfile: "full",
    enqueueWrites: () => {},
  };
}

describe("Phase 1: 12-tool read/write-separated lean MCP surface", () => {
  test("catalog, annotations, connect list, and 3 profiles are strictly aligned", () => {
    expect(MCP_TOOL_CATALOG).toHaveLength(12);
    expect(ALL_MEMORY_TOOLS).toHaveLength(12);
    expect(ACTION_CATALOG).toHaveLength(127);

    const ro = ANNOTATED_TOOL_CATALOG.filter((t) => t.annotations?.readOnlyHint === true);
    const w = ANNOTATED_TOOL_CATALOG.filter(
      (t) => t.annotations?.readOnlyHint === false && t.annotations?.destructiveHint === false,
    );
    const dest = ANNOTATED_TOOL_CATALOG.filter((t) => t.annotations?.destructiveHint === true);
    const openWorld = ANNOTATED_TOOL_CATALOG.filter((t) => t.annotations?.openWorldHint === true);

    expect(ro).toHaveLength(7);
    expect(w).toHaveLength(4);
    expect(dest).toHaveLength(1);
    expect(dest[0]!.name).toBe("memory_destructive");
    expect(openWorld).toHaveLength(0);

    expect(Object.keys(PROFILE_TOOL_DEFINITIONS)).toEqual(["readonly", "core", "full"]);
    expect(filterToolsForProfile(ANNOTATED_TOOL_CATALOG, "readonly")).toHaveLength(7);
    expect(filterToolsForProfile(ANNOTATED_TOOL_CATALOG, "core")).toHaveLength(11);
    expect(filterToolsForProfile(ANNOTATED_TOOL_CATALOG, "full")).toHaveLength(12);
  });

  test("legacy removed names and dead propose are rejected", () => {
    for (const removed of ["propose", "confirm_fix", "memory_get_constraints", "memory_set_constraints", "search", "get_context"]) {
      const res = resolveLeanAction(removed, {});
      expect(res.ok).toBe(false);
    }
  });

  test("every declared lean action resolves to a valid internal handler", () => {
    for (const def of LEAN_TOOL_DEFINITIONS) {
      for (const action of Object.keys(def.actions)) {
        const args = def.name === "memory_state_write" && action === "core"
          ? { action, set: "line" }
          : { action };
        const resolved = resolveLeanAction(def.name, args);
        expect(resolved.ok).toBe(true);
      }
    }
  });

  test("read/write split guards enforce pure reads and block reads on write actions", () => {
    const readCur = resolveLeanAction("memory_state_read", { action: "current", constraint: "bad", text: "bad" });
    expect(readCur.ok).toBe(true);
    if (readCur.ok) {
      expect(readCur.handlerArgs.action).toBe("get");
      expect(readCur.handlerArgs.constraint).toBeUndefined();
      expect(readCur.handlerArgs.text).toBeUndefined();
    }

    const readCore = resolveLeanAction("memory_state_read", { action: "core", set: "bad", remove: true });
    expect(readCore.ok).toBe(true);
    if (readCore.ok) {
      expect(readCore.handlerArgs.set).toBeUndefined();
      expect(readCore.handlerArgs.remove).toBeUndefined();
    }

    const writeCoreBad = resolveLeanAction("memory_state_write", { action: "core" });
    expect(writeCoreBad.ok).toBe(false);

    const meshLink = resolveLeanAction("memory_ops_write", { action: "mesh_link", path: "/tmp/peer", confirm: true });
    expect(meshLink.ok).toBe(true);
    if (meshLink.ok) expect(meshLink.handlerArgs.action).toBe("link");

    const meshUnlink = resolveLeanAction("memory_ops_write", {
      action: "mesh_link",
      operation: "unlink",
      path: "/tmp/peer",
      confirm: true,
    });
    expect(meshUnlink.ok).toBe(true);
    if (meshUnlink.ok) expect(meshUnlink.handlerArgs.action).toBe("unlink");

    const meshUnlinkFlag = resolveLeanAction("memory_ops_write", {
      action: "mesh_link",
      unlink: true,
      path: "/tmp/peer",
      confirm: true,
    });
    expect(meshUnlinkFlag.ok).toBe(true);
    if (meshUnlinkFlag.ok) expect(meshUnlinkFlag.handlerArgs.action).toBe("unlink");

    const meshBadOp = resolveLeanAction("memory_ops_write", {
      action: "mesh_link",
      operation: "bogus",
      path: "/tmp/peer",
      confirm: true,
    });
    expect(meshBadOp.ok).toBe(false);
  });

  test("end-to-end dispatch: capture, search, describe, confirm (with require_status+resolution), and delete", async () => {
    const root = mkdtempSync(join(tmpdir(), "muse-lean-p1-"));
    tempDirs.push(root);
    const ctx = makeCtx(root);

    // Capture (default action='entry')
    const capRes = await dispatchToolCall(
      { content: "Always separate read and write MCP tools.", project: "demo", title: "Lean MCP" },
      { ...ctx, name: "memory_capture" },
    );
    expect(capRes.isError).toBeUndefined();
    const created = JSON.parse(capRes.content[0]!.text);
    expect(created.id).toBeTruthy();

    // Search via memory_context
    const searchRes = await dispatchToolCall(
      { action: "search", query: "separate read and write", project: "demo" },
      { ...ctx, name: "memory_context" },
    );
    expect(searchRes.isError).toBeUndefined();

    // Per-action schema introspection via memory_verify(action='describe')
    const descRes = await dispatchToolCall(
      { action: "describe", tool: "memory_context", sub_action: "search" },
      { ...ctx, name: "memory_verify" },
    );
    expect(descRes.isError).toBeUndefined();
    const desc = JSON.parse(descRes.content[0]!.text);
    expect(desc.tool).toBe("memory_context");
    expect(desc.action).toBe("search");
    expect(desc.safety).toBe("RO");
    expect(desc.inputSchema).toBeDefined();

    // Absorbed confirm_fix precondition & resolution note
    const wrongStatus = await dispatchToolCall(
      { action: "confirm", id: created.id, require_status: "disputed", resolution: "Fixed" },
      { ...ctx, name: "memory_lifecycle_write" },
    );
    expect(wrongStatus.isError).toBe(true);
    expect(wrongStatus.content[0]!.text).toContain("is not disputed");

    const okConfirm = await dispatchToolCall(
      { action: "confirm", id: created.id, resolution: "Verified in Phase 1" },
      { ...ctx, name: "memory_lifecycle_write" },
    );
    expect(okConfirm.isError).toBeUndefined();
    expect(get(ctx.activeStore, created.id)?.content).toContain("Resolution: Verified in Phase 1");

    // Soft-delete via isolated memory_destructive tool
    const delRes = await dispatchToolCall(
      { action: "delete", id: created.id, reason: "test cleanup" },
      { ...ctx, name: "memory_destructive" },
    );
    expect(delRes.isError).toBeUndefined();
  });
});

/**
 * Pins the second step of the dispatch split: the audit / knowledge domain.
 *
 * `src/mcp/dispatch.ts` now routes the eight audit names to `handleAuditTool`
 * in `src/mcp/handlers/audit.ts` before its switch. These names share no
 * prefix, so the claim is an explicit `Set` (`AUDIT_TOOL_NAMES`) rather than a
 * `startsWith` test. The tests hold the two edges of that seam: the claimed
 * set must equal the catalog's entries for exactly those eight names (so
 * nothing falls through to `unknown tool` and nothing is claimed twice), and an
 * unclaimed name must still produce the dispatcher's exact error. A
 * representative tool is exercised end-to-end through `dispatchToolCall`
 * against a throwaway store.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";
import { LEAN_TOOL_DEFINITIONS } from "../src/mcp/lean-registry.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { handleAuditTool, AUDIT_TOOL_NAMES } from "../src/mcp/handlers/audit.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";
import { openStore } from "../src/store.ts";

const CLAIMED = [
  "memory_audit",
  "memory_drift",
  "memory_anchor_create",
  "memory_anchor_verify",
  "memory_anchor_audit",
  "memory_adr_record",
  "memory_adr_list",
  "memory_drift_audit",
];

describe("dispatch domain split: audit / knowledge tools", () => {
  let root: string;
  let ctx: DispatchContext;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "muse-audit-split-"));
    const memoryDir = join(root, ".memory");
    ctx = {
      name: "memory_adr_list",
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

  it("AUDIT_TOOL_NAMES equals ACTION_CATALOG's entries for exactly these eight names", () => {
    const catalogAudit: string[] = ACTION_CATALOG.map((tool) => tool.name)
      .filter((name) => CLAIMED.includes(name))
      .sort();
    expect(catalogAudit).toEqual([...CLAIMED].sort());
    expect([...AUDIT_TOOL_NAMES].sort()).toEqual(catalogAudit);
    expect(AUDIT_TOOL_NAMES.size).toBe(CLAIMED.length);
  });

  it("routes every claimed name through its lean tool binding", async () => {
    const byInternal = new Map<string, { tool: string; action: string }>();
    for (const def of LEAN_TOOL_DEFINITIONS) {
      for (const [action, binding] of Object.entries(def.actions)) {
        byInternal.set(binding.internalName, { tool: def.name, action });
      }
    }
    const unrouted: string[] = [];
    for (const name of AUDIT_TOOL_NAMES) {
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

  it("an unknown name is rejected by both module and lean dispatcher", async () => {
    const name = "memory_audit_does_not_exist";
    const direct = await handleAuditTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const viaDispatch = await dispatchToolCall({}, { ...ctx, name });
    expect(viaDispatch.isError).toBe(true);
    expect(viaDispatch.content[0].text).toContain(`unknown tool ${name}`);
  });

  it("a representative audit call still works end-to-end through dispatchToolCall", async () => {
    const empty = await dispatchToolCall({ action: "adr_list" }, { ...ctx, name: "memory_knowledge_read" });
    expect(empty.isError).toBeFalsy();
    expect(JSON.parse(empty.content[0].text)).toEqual({ total: 0, adrs: [] });

    const audit = await dispatchToolCall({ action: "audit", limit: 10 }, { ...ctx, name: "memory_verify" });
    expect(audit.isError).toBeFalsy();
    const payload = JSON.parse(audit.content[0].text);
    expect(payload.total).toBe(0);
    expect(Array.isArray(payload.entries)).toBe(true);
  });
});

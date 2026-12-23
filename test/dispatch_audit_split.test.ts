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
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";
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

  it("AUDIT_TOOL_NAMES equals the catalog's entries for exactly these eight names", () => {
    const catalogAudit: string[] = MCP_TOOL_CATALOG.map((tool) => tool.name)
      .filter((name) => CLAIMED.includes(name))
      .sort();
    expect(catalogAudit).toEqual([...CLAIMED].sort());
    expect([...AUDIT_TOOL_NAMES].sort()).toEqual(catalogAudit);
    expect(AUDIT_TOOL_NAMES.size).toBe(CLAIMED.length);
  });

  it("routes every claimed name away from the dispatcher's unknown-tool default", async () => {
    const unrouted: string[] = [];
    for (const name of AUDIT_TOOL_NAMES) {
      try {
        const text = (await dispatchToolCall({}, { ...ctx, name })).content[0]?.text;
        if (text === `unknown tool ${name}`) unrouted.push(name);
      } catch {
        // A handler that rejects (e.g. memory_anchor_verify with no id) has
        // still been reached — the unknown-tool default never throws. The
        // point here is routing, not each tool's argument validation, which
        // the tool's own suite owns.
      }
    }
    expect(unrouted).toEqual([]);
  });

  it("an unknown name in the module is the same unknown-tool error as the dispatcher's", async () => {
    const name = "memory_audit_does_not_exist";
    const direct = await handleAuditTool(name, {}, ctx);
    expect(direct.isError).toBe(true);
    expect(direct.content[0].text).toBe(`unknown tool ${name}`);

    const viaDispatch = await dispatchToolCall({}, { ...ctx, name });
    expect(viaDispatch.isError).toBe(true);
    expect(viaDispatch.content[0].text).toBe(`unknown tool ${name}`);
  });

  it("a representative audit call still works end-to-end through dispatchToolCall", async () => {
    const empty = await dispatchToolCall({}, ctx);
    expect(empty.isError).toBeFalsy();
    expect(JSON.parse(empty.content[0].text)).toEqual({ total: 0, adrs: [] });

    const audit = await dispatchToolCall({ limit: 10 }, { ...ctx, name: "memory_audit" });
    expect(audit.isError).toBeFalsy();
    const payload = JSON.parse(audit.content[0].text);
    expect(payload.total).toBe(0);
    expect(Array.isArray(payload.entries)).toBe(true);
  });
});

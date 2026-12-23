/**
 * Audit / knowledge MCP tool handlers, extracted verbatim from
 * `src/mcp/dispatch.ts`.
 *
 * Second domain of the dispatch split: the eight audit cases (audit trail,
 * documentation-code drift, code anchors, ADRs) were moved here as-is and in
 * their original order. These names share no prefix — `memory_audit`,
 * `memory_drift`, `memory_anchor_*`, `memory_adr_*` and `memory_drift_audit`
 * are unrelated spellings — so `dispatchToolCall` claims them by an explicit
 * name set rather than a `startsWith` check.
 *
 * Behaviour is identical, including the `unknown tool <name>` error an
 * unclaimed name still produces, and the two dynamic `await import(...)`s
 * inside the case bodies stay dynamic so module load order is unchanged.
 *
 * Everything else (the non-audit cases) moved on to its own domain module in
 * the rest of the #610 split; `src/mcp/dispatch.ts` is a router with no cases.
 */
import { get } from "../../store.ts";
import { clampLimit } from "../../retrieval.ts";
import { getAuditTrail } from "../../audit.ts";
import {
  createCodeAnchor,
  verifyCodeAnchor,
  attachAnchorToMemory,
  auditMemoryAnchors,
} from "../../anchors/index.ts";
import { recordAdr, listAdrs, detectDocumentationCodeDrift } from "../../adrs/index.ts";
import { resolveProjectName, formatAvailable } from "../../health/index.ts";
import type { DispatchContext } from "./context.ts";
import { toolResult, toolResultStructured, toolError, parseRequiredId, type ToolResultLike } from "../tool-result.ts";

/**
 * Every tool name this module claims.
 *
 * A `Set`, not a prefix: these names share no prefix, so the router asks
 * `AUDIT_TOOL_NAMES.has(name)`. Pinned against the catalog by
 * `test/dispatch_audit_split.test.ts`: a tool added to one side and not the
 * other fails there rather than falling through to `unknown tool` at runtime.
 */
export const AUDIT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "memory_audit",
  "memory_drift",
  "memory_anchor_create",
  "memory_anchor_verify",
  "memory_anchor_audit",
  "memory_adr_record",
  "memory_adr_list",
  "memory_drift_audit",
]);

export async function handleAuditTool(
  name: string,
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const { activeStore, activeMemoryDir, activeRoot } = ctx;
  const a = args;

  switch (name) {
  case "memory_audit": {
    // T-605: a compression audit checks every stored original's view against
    // its declared contract. Different payload shape from the audit trail, so
    // it answers text-only rather than through the trail's output schema.
    if (a.mode === "compression") {
      const { auditCompressionContracts, formatCompressionAuditReport } = await import(
        "../../context/verify.ts"
      );
      const report = auditCompressionContracts(activeStore);
      return toolResult({ ...report, text: formatCompressionAuditReport(report) });
    }
    const trail = getAuditTrail(activeMemoryDir, {
      operation: a.operation ? String(a.operation) : undefined,
      entryId: a.entry_id ? String(a.entry_id) : undefined,
      limit: clampLimit(a.limit, 50, 500, 1),
    });
    // #495: same object, both channels.
    return toolResultStructured({ total: trail.length, entries: trail });
  }
  case "memory_drift": {
    const { scanCodeDrift } = await import("../../drift.ts");
    const report = scanCodeDrift({ workspaceRoot: activeRoot, memoryDir: activeMemoryDir });
    return toolResult(report);
  }
  case "memory_anchor_create": {
    const kind = (a.kind ? String(a.kind) : (a.symbol_name ? "symbol" : "file")) as any;
    const anchor = createCodeAnchor(activeRoot, {
      kind,
      filePath: String(a.file_path),
      basePath: a.base_path ? String(a.base_path) : undefined,
      symbolName: a.symbol_name ? String(a.symbol_name) : undefined,
      qualifiedName: a.qualified_name ? String(a.qualified_name) : undefined,
      providerMetadata: (a.provider_metadata && typeof a.provider_metadata === "object") ? a.provider_metadata as Record<string, any> : undefined,
    });
    // Write-time anchor trust gate: a hallucinated citation (orphaned anchor) is
    // refused with an explicit error so it can never enter storage.
    if (anchor.status === "orphaned") {
      return toolError(
        `Hallucinated citation rejected: ${anchor.file_path}${anchor.symbol_name ? `#${anchor.symbol_name}` : ""} does not exist in the workspace. Verify the file/symbol exists, then retry.`,
      );
    }
    const updatedEntry = attachAnchorToMemory(activeStore, String(a.memory_id), anchor, a.agent ? String(a.agent) : undefined);
    return toolResult({
      anchor,
      entry_id: updatedEntry.id,
      total_anchors: updatedEntry.anchors?.length || 0,
      verification: anchor.status === "drifted" ? "drifted: code body changed since memory was recorded" : "valid",
    });
  }
  case "memory_anchor_verify": {
    const parsed = parseRequiredId(a.memory_id, "memory_id");
    if (!parsed.ok) return parsed.error;
    const entry = get(activeStore, parsed.id);
    if (!entry) return toolError(`entry '${parsed.id}' not found`);
    const anchors = entry.anchors || [];
    const results = anchors.map((anc) => verifyCodeAnchor(activeRoot, anc));
    return toolResult({
      entry_id: entry.id,
      anchors_count: anchors.length,
      verification: results,
    });
  }
  case "memory_anchor_audit": {
    // T-321: optional project scope filter.
    // T-406 fan-out: the requested name resolves case-insensitively to the
    // canonical store spelling; an unknown project is a loud tool error
    // naming what IS available — not a silent empty report.
    const requestedProject = a.project ? String(a.project).trim() || undefined : undefined;
    const canonicalProject = resolveProjectName(activeStore, requestedProject);
    if (requestedProject && canonicalProject === undefined) {
      return toolError(
        `no memories for project "${requestedProject}" — available: ${formatAvailable(activeStore)}`,
      );
    }
    const report = auditMemoryAnchors(activeStore, activeRoot, {
      project: canonicalProject,
    });
    return toolResult(report);
  }
  case "memory_adr_record": {
    const adrEntry = recordAdr(activeStore, activeRoot, {
      title: String(a.title),
      context_and_drivers: Array.isArray(a.context_and_drivers) ? a.context_and_drivers.map(String) : [],
      decision: String(a.decision),
      consequences: (a.consequences && typeof a.consequences === "object") ? a.consequences as any : {},
      options_considered: Array.isArray(a.options_considered) ? a.options_considered as any : undefined,
      affected_files: Array.isArray(a.affected_files) ? a.affected_files.map(String) : undefined,
      affected_symbols: Array.isArray(a.affected_symbols) ? a.affected_symbols.map(String) : undefined,
      supersedes: a.supersedes ? String(a.supersedes) : undefined,
      status: a.status as any,
      project: a.project ? String(a.project) : "architecture",
      tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
      actor: a.agent ? String(a.agent) : undefined,
    });
    return toolResult({
      adr: adrEntry,
      adr_number: adrEntry.adr?.adr_number,
      id: adrEntry.id,
    });
  }
  case "memory_adr_list": {
    const adrs = listAdrs(activeStore, a.status as any);
    return toolResult({
      total: adrs.length,
      adrs: adrs.map((e) => ({
        id: e.id,
        adr_number: e.adr?.adr_number,
        title: e.title,
        status: e.adr?.status,
        decision: e.adr?.decision,
        updated_at: e.updated_at,
      })),
    });
  }
  case "memory_drift_audit": {
    // T-321: optional project scope filter.
    // T-406 fan-out: the requested name resolves case-insensitively to the
    // canonical store spelling; an unknown project is a loud tool error
    // naming what IS available — not a silent empty report.
    const requestedProject = a.project ? String(a.project).trim() || undefined : undefined;
    const canonicalProject = resolveProjectName(activeStore, requestedProject);
    if (requestedProject && canonicalProject === undefined) {
      return toolError(
        `no memories for project "${requestedProject}" — available: ${formatAvailable(activeStore)}`,
      );
    }
    const report = detectDocumentationCodeDrift(activeStore, activeRoot, {
      project: canonicalProject,
    });
    return toolResult(report);
  }
  default:
    // Same wording the dispatcher produced before the split: an unclaimed
    // audit name is an unknown tool, not a silent success.
    return toolError(`unknown tool ${name}`);
  }
}

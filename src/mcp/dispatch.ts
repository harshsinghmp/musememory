/**
 * Tool-call dispatch for the MUSE MCP server.
 *
 * Every `CallTool` request resolves its store and profile in `createServer()`
 * (see `src/mcp.ts`), which then hands the validated arguments and the
 * per-request context to `dispatchToolCall`. This file is now a thin router:
 * the 132-case switch it used to hold was split by tool domain (#610) and every
 * case lives in `./handlers/`, claimed here in extraction order.
 *
 *   1. `muse_*`                        -> `./handlers/muse.ts`        (29 cases, prefix)
 *   2. audit / knowledge               -> `./handlers/audit.ts`       (8 cases, set)
 *   3. memory write lifecycle          -> `./handlers/lifecycle.ts`   (14 cases, set)
 *   4. retrieval / context / reads     -> `./handlers/retrieval.ts`   (27 cases, set)
 *   5. ingest / import / export        -> `./handlers/ingest.ts`      (15 cases, set)
 *   6. insight / operations            -> `./handlers/insight.ts`     (34 cases, set)
 *
 * The claims are ordered and disjoint, and each domain module carries its own
 * `default: return toolError(...)` for an unknown name, so a name only reaches
 * the rejection below when no module claims it. The name sets are pinned to the
 * catalog by `test/dispatch_*_split.test.ts`; the last of them also asserts
 * that this file holds no switch cases and stays under 100 lines, so the switch
 * cannot creep back in.
 */
import { toolError, type ToolResultLike } from "./tool-result.ts";
import { handleMuseTool } from "./handlers/muse.ts";
import { handleAuditTool, AUDIT_TOOL_NAMES } from "./handlers/audit.ts";
import { handleLifecycleTool, LIFECYCLE_TOOL_NAMES } from "./handlers/lifecycle.ts";
import { handleRetrievalTool, RETRIEVAL_TOOL_NAMES } from "./handlers/retrieval.ts";
import { handleIngestTool, INGEST_TOOL_NAMES } from "./handlers/ingest.ts";
import { handleInsightTool, INSIGHT_TOOL_NAMES } from "./handlers/insight.ts";
import type { DispatchContext } from "./handlers/context.ts";

export type { ToolResultLike };
export type { DispatchContext };

export async function dispatchToolCall(
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const { name } = ctx;
  const a = args;

  // Domain router: the `muse_*` cases live in `./handlers/muse.ts`. Every
  // `muse_*` name is claimed there, including the `unknown tool` rejection,
  // so they never reach the next line.
  if (name.startsWith("muse_")) return handleMuseTool(name, a, ctx);
  // Audit / knowledge cases live in `./handlers/audit.ts`. They share no
  // prefix, so they are claimed by an explicit name set rather than a
  // `startsWith` test; the set is pinned to the catalog by
  // `test/dispatch_audit_split.test.ts`.
  if (AUDIT_TOOL_NAMES.has(name)) return handleAuditTool(name, a, ctx);
  // Memory write-lifecycle cases live in `./handlers/lifecycle.ts`. Same
  // explicit-set claim, for the same reason: those fourteen names share no
  // prefix. The set is pinned to the catalog by
  // `test/dispatch_lifecycle_split.test.ts`.
  if (LIFECYCLE_TOOL_NAMES.has(name)) return handleLifecycleTool(name, a, ctx);
  // Retrieval / context / knowledge-read cases live in
  // `./handlers/retrieval.ts`. Same explicit-set claim, for the same reason:
  // those twenty-seven names share no prefix. The set is pinned to the catalog
  // by `test/dispatch_retrieval_split.test.ts`.
  if (RETRIEVAL_TOOL_NAMES.has(name)) return handleRetrievalTool(name, a, ctx);
  // Ingest / import / export / lifecycle-alias cases live in
  // `./handlers/ingest.ts`. Same explicit-set claim, for the same reason: those
  // fifteen names share no prefix. The set is pinned to the catalog by
  // `test/dispatch_ingest_split.test.ts`.
  if (INGEST_TOOL_NAMES.has(name)) return handleIngestTool(name, a, ctx);
  // Insight / operations cases live in `./handlers/insight.ts` — the sixth and
  // final domain. Same explicit-set claim, for the same reason: those
  // thirty-four names share no prefix. The set is pinned to the catalog by
  // `test/dispatch_insight_split.test.ts`.
  if (INSIGHT_TOOL_NAMES.has(name)) return handleInsightTool(name, a, ctx);

  // No domain is left to route to: every catalog name was claimed above, so a
  // name that reaches here is not a tool this server knows. Byte-identical to
  // the `default` branch the pre-split switch produced.
  return toolError(`unknown tool ${name}`);
}

/**
 * Tool-call dispatch for the musememory MCP server.
 *
 * Resolves the 12 read/write-separated lean tools via `./lean-registry.ts` and
 * routes each action straight into the existing domain handler modules under
 * `./handlers/` — zero business-logic rewrites and zero lost mechanisms.
 *
 * Domain handlers (claimed in order, disjoint):
 *   1. `muse_*`                    -> `./handlers/muse.ts`        (29 cases)
 *   2. audit / knowledge           -> `./handlers/audit.ts`       (8 cases)
 *   3. memory write lifecycle      -> `./handlers/lifecycle.ts`   (13 cases; dead `propose` removed)
 *   4. retrieval / context / reads -> `./handlers/retrieval.ts`   (29 cases; constraint aliases removed)
 *   5. ingest / import / export    -> `./handlers/ingest.ts`      (14 cases; `confirm_fix` merged)
 *   6. insight / operations        -> `./handlers/insight.ts`     (34 cases)
 */
import { toolError, type ToolResultLike } from "./tool-result.ts";
import { resolveLeanAction } from "./lean-registry.ts";
import { handleMuseTool } from "./handlers/muse.ts";
import { handleAuditTool, AUDIT_TOOL_NAMES } from "./handlers/audit.ts";
import { handleLifecycleTool, LIFECYCLE_TOOL_NAMES } from "./handlers/lifecycle.ts";
import { handleRetrievalTool, RETRIEVAL_TOOL_NAMES } from "./handlers/retrieval.ts";
import { handleIngestTool, INGEST_TOOL_NAMES } from "./handlers/ingest.ts";
import { handleInsightTool, INSIGHT_TOOL_NAMES } from "./handlers/insight.ts";
import type { DispatchContext } from "./handlers/context.ts";

export type { ToolResultLike };
export type { DispatchContext };

function routeInternal(
  internalName: string,
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const internalCtx: DispatchContext = { ...ctx, name: internalName };
  if (internalName.startsWith("muse_")) return handleMuseTool(internalName, args, internalCtx);
  if (AUDIT_TOOL_NAMES.has(internalName)) return handleAuditTool(internalName, args, internalCtx);
  if (LIFECYCLE_TOOL_NAMES.has(internalName)) return handleLifecycleTool(internalName, args, internalCtx);
  if (RETRIEVAL_TOOL_NAMES.has(internalName)) return handleRetrievalTool(internalName, args, internalCtx);
  if (INGEST_TOOL_NAMES.has(internalName)) return handleIngestTool(internalName, args, internalCtx);
  if (INSIGHT_TOOL_NAMES.has(internalName)) return handleInsightTool(internalName, args, internalCtx);
  return Promise.resolve(toolError(`unknown internal handler ${internalName}`));
}

export async function dispatchToolCall(
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const resolved = resolveLeanAction(ctx.name, args);
  if (!resolved.ok) return toolError(resolved.error);
  return routeInternal(resolved.internalName, resolved.handlerArgs, ctx);
}

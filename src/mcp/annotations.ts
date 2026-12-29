/**
 * Safety hints for every tool on `tools/list` (the 12 lean read/write-separated tools).
 *
 * Unlike the legacy 130-tool flat catalog, every tool here holds strictly ONE
 * safety class:
 *   - 7 pure read-only tools (`readOnlyHint: true`, auto-approvable)
 *   - 4 non-destructive write tools (`readOnlyHint: false, destructiveHint: false`)
 *   - 1 isolated destructive tool (`destructiveHint: true`)
 *
 * `openWorldHint` remains `false` on all 12 tools.
 */
import type { Tool, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { MCP_TOOL_CATALOG } from "./catalog.ts";
import { LEAN_TOOL_DEFINITIONS } from "./lean-registry.ts";

/** Conservative fallback for any unknown tool name. */
export function defaultAnnotation(_name: string): ToolAnnotations {
  return Object.freeze({
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  });
}

export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = Object.freeze(
  Object.fromEntries(LEAN_TOOL_DEFINITIONS.map((def) => [def.name, def.annotations])),
);

export function annotationsFor(name: string): ToolAnnotations {
  return TOOL_ANNOTATIONS[name] ?? defaultAnnotation(name);
}

export const ANNOTATED_TOOL_CATALOG: Tool[] = MCP_TOOL_CATALOG.map((tool) => ({
  ...tool,
  annotations: annotationsFor(tool.name),
}));

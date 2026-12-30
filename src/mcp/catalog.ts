/**
 * The MCP tool catalog: the 12 read/write-separated lean tools advertised on
 * `tools/list`.
 *
 * Full per-action schemas remain in `./action-catalog.ts` and are served on
 * demand via `memory_verify(action="describe", tool=..., sub_action=...)`.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { LEAN_TOOL_DEFINITIONS, buildLeanCatalogTool } from "./lean-registry.ts";

export const MCP_TOOL_CATALOG: Tool[] = LEAN_TOOL_DEFINITIONS.map(buildLeanCatalogTool);

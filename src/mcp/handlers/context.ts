/**
 * Per-request context shared by the MCP tool-domain handlers.
 *
 * Extracted verbatim from `src/mcp/dispatch.ts` so a domain module (today
 * `./muse.ts`, later the remaining domains) can take the context without
 * importing the router that calls it. This file imports types only, so the
 * dependency edge is erased at runtime and no cycle can exist in either
 * direction.
 */
import type { Store } from "../../store.ts";
import type { McpProfile } from "../../orchestrator/index.ts";

/** Everything a tool case needs from `createServer()`; nothing is imported back. */
export interface DispatchContext {
  /** Tool name from the request; every case below switches on it. */
  name: string;
  activeStore: Store;
  activeMemoryDir: string;
  activeRoot: string;
  activeProfile: McpProfile;
  enqueueWrites: (writes: Array<() => void>) => void;
}

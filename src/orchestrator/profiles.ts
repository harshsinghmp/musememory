import type { McpProfile } from "./types.ts";
import {
  LEAN_NON_DESTRUCTIVE_TOOL_NAMES,
  LEAN_READ_ONLY_TOOL_NAMES,
} from "../mcp/lean-registry.ts";

export const PROFILE_TOOL_DEFINITIONS: Record<McpProfile, string[]> = {
  readonly: [...LEAN_READ_ONLY_TOOL_NAMES],
  core: [...LEAN_NON_DESTRUCTIVE_TOOL_NAMES],
  full: [], // empty list means include all registered tools (all 12)
};

const PROFILE_DESCRIPTIONS: Record<McpProfile, string> = {
  readonly: "All 7 pure read-only tools (auto-approvable for audits, reviews, and Q&A)",
  core: "All 7 read-only + 4 non-destructive write tools (default everyday development)",
  full: "All 12 lean tools including memory_destructive (maintenance, imports, and cleanup)",
};

/**
 * Returns the tool names allowed for a given profile.
 */
export function getProfileToolNames(profile: McpProfile): string[] {
  return PROFILE_TOOL_DEFINITIONS[profile] || [];
}

/**
 * Filters an array of tool objects based on the selected MCP profile.
 */
export function filterToolsForProfile<T extends { name: string }>(
  allTools: T[],
  profile: McpProfile = "full",
): T[] {
  if (!profile || profile === "full") return allTools;
  const allowed = new Set(getProfileToolNames(profile));
  return allTools.filter((tool) => allowed.has(tool.name));
}

/**
 * Resolves the active MCP profile from environment or explicit setting.
 */
export function getActiveMcpProfile(envProfile?: string): McpProfile {
  const profile = envProfile || process.env.MUSE_MCP_PROFILE;
  if (profile && Object.keys(PROFILE_TOOL_DEFINITIONS).includes(profile as McpProfile)) {
    return profile as McpProfile;
  }
  return "full";
}

/**
 * Lists all available MCP profiles and their metadata.
 */
export function listMcpProfiles(): Array<{
  profile: McpProfile;
  description: string;
  tools: string[];
}> {
  return (Object.keys(PROFILE_TOOL_DEFINITIONS) as McpProfile[]).map((p) => ({
    profile: p,
    description: PROFILE_DESCRIPTIONS[p],
    tools: PROFILE_TOOL_DEFINITIONS[p],
  }));
}

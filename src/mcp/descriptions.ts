/**
 * T-613: lazy MCP tool descriptions.
 *
 * The full catalog ships 128 tools whose descriptions and input schemas cost
 * tens of thousands of input tokens on every session. Most sessions call a
 * handful of them. `MUSE_TOOL_DESCRIPTIONS` lets a client trade schema detail
 * for context at list time without removing a single tool:
 *
 *   full    (default) — exactly the shipped catalog
 *   compact           — one-line description + schema structure without prose
 *                       (`description` keys stripped recursively)
 *   lazy              — one-line description + a generic object schema; the
 *                       full entry is one `memory_describe(tool)` call away
 *
 * Every tool stays callable in every mode. Invalid values fall back to `full`.
 */

import { estimateTokens } from "../compress.ts";

export type ToolDescriptionMode = "full" | "compact" | "lazy";

export function getToolDescriptionMode(env: Record<string, string | undefined> = process.env): ToolDescriptionMode {
  const raw = env.MUSE_TOOL_DESCRIPTIONS;
  return raw === "compact" || raw === "lazy" ? raw : "full";
}

/** First sentence of a description, capped so one tool costs one line. */
export function shortDescription(description: string | undefined): string {
  if (!description) return "";
  const firstSentence = description.split(/(?<=[.!?])\s/)[0] ?? description;
  const trimmed = firstSentence.trim();
  if (trimmed.length <= 90) return trimmed;
  return `${trimmed.slice(0, 87).trimEnd()}...`;
}

/** Remove every `description` key from a JSON schema, keeping structure. */
export function stripSchemaDescriptions(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(stripSchemaDescriptions);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === "description") continue;
    out[key] = stripSchemaDescriptions(value);
  }
  return out;
}

const GENERIC_SCHEMA = { type: "object", properties: {} } as const;

export function projectToolForMode<
  T extends { name: string; description?: string; inputSchema?: unknown; outputSchema?: unknown },
>(tool: T, mode: ToolDescriptionMode): T {
  if (mode === "full") return tool;
  const description = shortDescription(tool.description);
  if (mode === "compact") {
    const out: T = {
      ...tool,
      description,
      inputSchema: stripSchemaDescriptions(tool.inputSchema) as T["inputSchema"],
    };
    if ("outputSchema" in out) {
      out.outputSchema = stripSchemaDescriptions(tool.outputSchema) as T["outputSchema"];
    }
    return out;
  }
  // Lazy advertises one generic input shape and no output schema; the full
  // entry (schemas included) is one `memory_describe(tool)` call away.
  const { outputSchema: _outputSchema, ...rest } = tool;
  return {
    ...rest,
    description,
    inputSchema: { ...GENERIC_SCHEMA },
  } as T;
}

/** Token estimate of a tool list as it is served (JSON wire form / 4). */
export function toolSurfaceTokens(tools: unknown[]): number {
  return estimateTokens(JSON.stringify(tools));
}

export interface ProfileToolSurface {
  count: number;
  tokens: number;
}

/**
 * T-613: the measured cost of the tool list for every profile under one
 * description mode. Used by `memory doctor` and pinned by a snapshot test so a
 * new tool or a longer description cannot silently grow every session's input.
 */
export async function toolSurfaceByProfile(
  mode: ToolDescriptionMode = getToolDescriptionMode(),
): Promise<Record<string, ProfileToolSurface>> {
  const { ANNOTATED_TOOL_CATALOG } = await import("./annotations.ts");
  const { PROFILE_TOOL_DEFINITIONS, filterToolsForProfile } = await import("../orchestrator/profiles.ts");
  const out: Record<string, ProfileToolSurface> = {};
  for (const profile of Object.keys(PROFILE_TOOL_DEFINITIONS)) {
    const filtered = filterToolsForProfile(ANNOTATED_TOOL_CATALOG, profile as keyof typeof PROFILE_TOOL_DEFINITIONS);
    const shaped =
      mode === "full" ? filtered : filtered.map((tool) => projectToolForMode(tool, mode));
    out[profile] = { count: shaped.length, tokens: toolSurfaceTokens(shaped) };
  }
  return out;
}

/**
 * T-622: honest agent capability matrix and independent per-capability doctor.
 *
 * Every platform in `AGENT_REGISTRY` declares three independent booleans with
 * concrete evidence:
 *   - `access`   — automated MCP read/write config wiring (`src/connect.ts`)
 *   - `capture`  — automatic recording via a verified hook pack (`src/hooks/pack.ts`)
 *   - `guidance` — memory-use instructions installed (`AGENTS.md` directive)
 *
 * Only verified hook harnesses (backed by a hook test in `test/`) may claim
 * `capture.supported = true`. Today that is `claude-code` only.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AgentCapabilities,
  AgentDefinition,
  DetectedAgent,
} from "./types.ts";

/**
 * Harnesses with BOTH a documented hook settings path in `src/hooks/pack.ts`
 * AND an automated hook test (`test/preflight_hooks_mcp.test.ts`).
 */
export const VERIFIED_HOOK_HARNESSES: ReadonlySet<string> = new Set(["claude-code"]);

/**
 * Manual-format agents that still lack an automated MCP writer in
 * `src/connect.ts` (`aider` has a YAML writer at `mcp-servers`).
 */
const NO_AUTOMATED_MCP_WRITER: ReadonlySet<string> = new Set(["warp", "github-copilot"]);

/** Derive honest capability claims with evidence for one registry entry. */
export function buildAgentCapabilities(
  def: Omit<AgentDefinition, "capabilities">,
): AgentCapabilities {
  const hasWriter = def.mcpFormat !== "manual" || !NO_AUTOMATED_MCP_WRITER.has(def.id);
  const access = hasWriter
    ? {
        supported: true,
        evidence: `src/connect.ts wires ${def.mcpFormat} into ${def.configPaths[0]}`,
      }
    : {
        supported: false,
        evidence: "manual configuration only (no automated writer in src/connect.ts)",
      };

  const capture = VERIFIED_HOOK_HARNESSES.has(def.id)
    ? {
        supported: true,
        evidence: "verified hook pack in src/hooks/pack.ts (HARNESS_HOOK_PATHS) + test/preflight_hooks_mcp.test.ts",
      }
    : {
        supported: false,
        evidence: "no verified hook pack",
      };

  const guidance = {
    supported: true,
    evidence: "AGENTS.md directive installed by memory install (src/cli/ecosystem.ts:ensureProjectAgentInstructions)",
  };

  return { access, capture, guidance };
}

export function withAgentCapabilities(
  defs: Array<Omit<AgentDefinition, "capabilities">>,
): AgentDefinition[] {
  return defs.map((def) => ({
    ...def,
    capabilities: buildAgentCapabilities(def),
  }));
}

export type CapabilityCheckStatus = "pass" | "missing" | "broken" | "unsupported";

export interface CapabilityCheckResult {
  status: CapabilityCheckStatus;
  reason?: string;
}

export interface AgentCapabilityDoctorRow {
  id: string;
  name: string;
  access: CapabilityCheckResult;
  capture: CapabilityCheckResult;
  guidance: CapabilityCheckResult;
  /** True when at least one installed capability is malformed/broken on disk. */
  broken: boolean;
}

export interface AgentCapabilityDoctorReport {
  rows: AgentCapabilityDoctorRow[];
  hasBrokenInstalled: boolean;
}

function readIfExists(path: string): string | null {
  if (!existsSync(path)) return null;
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function checkAccessCapability(
  def: AgentDefinition,
  agent: DetectedAgent,
): CapabilityCheckResult {
  if (!def.capabilities.access.supported) {
    return { status: "unsupported", reason: "manual setup only" };
  }
  const configPath = agent.configPath;
  if (!configPath) {
    return { status: "missing", reason: `not wired in ${def.configPaths[0]}` };
  }
  const raw = readIfExists(configPath);
  if (raw === null) {
    return { status: "missing", reason: `not wired in ${configPath}` };
  }
  const mentionsMemory =
    raw.includes('"memory"') ||
    raw.includes("'memory'") ||
    raw.includes("command: memory") ||
    raw.includes('"command": "memory"');
  if (!mentionsMemory) {
    return { status: "missing", reason: `not wired in ${configPath}` };
  }
  if (configPath.endsWith(".json")) {
    try {
      JSON.parse(raw);
    } catch {
      return { status: "broken", reason: `malformed JSON in ${configPath}` };
    }
  }
  return agent.connected
    ? { status: "pass" }
    : { status: "missing", reason: `not wired in ${configPath}` };
}

function checkCaptureCapability(def: AgentDefinition, home: string): CapabilityCheckResult {
  if (!def.capabilities.capture.supported) {
    return { status: "unsupported", reason: "no verified hook" };
  }
  const settingsPath = join(home, ".claude", "settings.json");
  const raw = readIfExists(settingsPath);
  if (raw === null || !raw.includes("memory hooks")) {
    return { status: "missing", reason: "hook pack not installed" };
  }
  try {
    const parsed = JSON.parse(raw) as { hooks?: Record<string, unknown> };
    if (!parsed || typeof parsed !== "object" || typeof parsed.hooks !== "object" || parsed.hooks === null) {
      return { status: "broken", reason: `invalid hooks structure in ${settingsPath}` };
    }
    return { status: "pass" };
  } catch {
    return { status: "broken", reason: `malformed JSON in ${settingsPath}` };
  }
}

function checkGuidanceCapability(
  def: AgentDefinition,
  home: string,
  projectRoot?: string,
): CapabilityCheckResult {
  if (!def.capabilities.guidance.supported) {
    return { status: "unsupported", reason: "guidance unsupported" };
  }
  const guidanceFiles = [
    ...(projectRoot ? [join(projectRoot, "AGENTS.md"), join(projectRoot, "CLAUDE.md")] : []),
    join(home, ".agents", "AGENTS.md"),
  ];
  let sawBrokenDirective = false;
  for (const file of guidanceFiles) {
    const raw = readIfExists(file);
    if (raw === null) continue;
    const hasStart = raw.includes("<!-- musememory:start -->");
    const hasEnd = raw.includes("<!-- musememory:end -->");
    if (hasStart && !hasEnd) {
      sawBrokenDirective = true;
      continue;
    }
    if ((hasStart && hasEnd) || raw.includes("musememory") || raw.includes("Muse Memory")) {
      return { status: "pass" };
    }
  }
  if (sawBrokenDirective) {
    return { status: "broken", reason: "incomplete musememory directive block" };
  }
  return { status: "missing", reason: "not installed" };
}

/**
 * Check `access`, `capture`, and `guidance` independently for every installed
 * coding agent. Unsupported and not-yet-installed capabilities never count as
 * broken; only malformed/corrupt installed capabilities set `broken: true`.
 */
export function evaluateInstalledAgentCapabilities(
  registry: AgentDefinition[],
  detected: DetectedAgent[],
  home: string,
  projectRoot?: string,
): AgentCapabilityDoctorReport {
  const rows: AgentCapabilityDoctorRow[] = [];
  for (const agent of detected) {
    if (!agent.installed) continue;
    const def = registry.find((r) => r.id === agent.id);
    if (!def) continue;

    const access = checkAccessCapability(def, agent);
    const capture = checkCaptureCapability(def, home);
    const guidance = checkGuidanceCapability(def, home, projectRoot);

    const broken =
      access.status === "broken" || capture.status === "broken" || guidance.status === "broken";

    rows.push({
      id: agent.id,
      name: agent.name,
      access,
      capture,
      guidance,
      broken,
    });
  }

  return {
    rows,
    hasBrokenInstalled: rows.some((r) => r.broken),
  };
}

/** Format the generated Markdown capability matrix from `AGENT_REGISTRY`. */
export function renderAgentCapabilityMatrixMarkdown(registry: AgentDefinition[]): string {
  const yesNo = (ok: boolean) => (ok ? "✓" : "✗");
  const lines: string[] = [
    "# Agent Capability Matrix",
    "",
    "<!-- Generated by scripts/generate-agent-matrix.ts from src/agents/registry.ts. Do not hand-edit. -->",
    "",
    "> **Legacy TypeScript baseline:** this matrix is generated from `src/agents/registry.ts`. Pure Blood `musememory connect` prints MCP config snippets and `musememory connect --auto --with-hooks` detects installed harnesses to merge-wire MCP + hooks; automatic capture also runs through `musememory hooks run`, `musememory ingest`, and `musememory harvest` (see [`agent-reference.md`](./agent-reference.md)). For the exact tested Pure Blood adapter matrix (MCP auto-wire / hooks / plugin / harvest / ingest), see [`harness-capability-matrix.md`](./harness-capability-matrix.md).",
    "",
    `Covers **${registry.length} platforms** with three independent capabilities:`,
    "",
    "- **access**: automated MCP read/write config wiring via `src/connect.ts`",
    "- **capture**: automatic recording via a verified hook pack (`src/hooks/pack.ts` + automated hook test)",
    "- **guidance**: memory-use directive installed via `AGENTS.md` (`memory install`)",
    "",
    "| Platform | Access | Capture | Guidance | Evidence |",
    "| :--- | :---: | :---: | :---: | :--- |",
  ];
  for (const def of registry) {
    const ev = [
      `access: ${def.capabilities.access.evidence}`,
      `capture: ${def.capabilities.capture.evidence}`,
      `guidance: ${def.capabilities.guidance.evidence}`,
    ].join("; ");
    lines.push(
      `| \`${def.id}\` | ${yesNo(def.capabilities.access.supported)} | ${yesNo(def.capabilities.capture.supported)} | ${yesNo(def.capabilities.guidance.supported)} | ${ev} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

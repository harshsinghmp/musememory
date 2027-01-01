/**
 * Generates `docs/cli-reference.md` — the complete CLI and MCP surface,
 * derived from the source rather than transcribed by hand.
 *
 * Why
 * ---
 * The README's tool table had drifted badly: it listed `memory_capture_negative`
 * (the real name is `memory_negative_capture`), `memory_promote_scope` (real:
 * `memory_promote`), `memory_lifecycle_stats` / `memory_lifecycle_sweep` (real:
 * `memory_lifecycle_status`), `profile_list` (real: `muse_profile_list`) and
 * `anchor_create` (real: `memory_anchor_create`). An agent following that
 * table would call tools that do not exist.
 *
 * A generated reference cannot drift. Regenerate after any CLI or MCP change:
 *   bun run scripts/generate-cli-reference.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { USAGE } from "../src/cli.ts";
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";
import { LEAN_TOOL_DEFINITIONS } from "../src/mcp/lean-registry.ts";
import { PROFILE_TOOL_DEFINITIONS } from "../src/orchestrator/profiles.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT = join(ROOT, "docs/cli-reference.md");

/* ── MCP tools ────────────────────────────────────────────────────────────
   Derived directly from `MCP_TOOL_CATALOG` / `LEAN_TOOL_DEFINITIONS` so this
   reference can never drift from the live `tools/list` surface. */
interface Tool {
  name: string;
  description: string;
  required: string[];
  safety: "RO" | "W" | "DEST";
  actions: string[];
}

const leanByName = new Map(LEAN_TOOL_DEFINITIONS.map((d) => [d.name, d]));
const tools: Tool[] = MCP_TOOL_CATALOG.map((t) => {
  const def = leanByName.get(t.name);
  return {
    name: t.name,
    description: (t.description ?? "").replace(/\s+/g, " ").trim(),
    required: Array.isArray(t.inputSchema?.required) ? [...t.inputSchema.required] : [],
    safety: def?.safety ?? "DEST",
    actions: def ? Object.keys(def.actions) : [],
  };
});

/* ── Grouping by safety class ───────────────────────────────────────────── */
const GROUPS: Array<{ title: string; match: (t: Tool) => boolean }> = [
  { title: "Read-only tools (auto-approvable)", match: (t) => t.safety === "RO" },
  { title: "Non-destructive write tools", match: (t) => t.safety === "W" },
  { title: "Destructive tools (isolated gate)", match: (t) => t.safety === "DEST" },
];

const grouped = new Map<string, Tool[]>();
for (const g of GROUPS) grouped.set(g.title, []);
const orphans: Tool[] = [];
for (const t of tools) {
  const g = GROUPS.find((x) => x.match(t));
  if (g) grouped.get(g.title)!.push(t);
  else orphans.push(t);
}

const claims = JSON.parse(readFileSync(join(ROOT, "claims.json"), "utf8"));

function esc(s: string): string {
  return s.replace(/\|/g, "\\|");
}

const lines: string[] = [];

lines.push(`# CLI & MCP Reference`);
lines.push("");
lines.push(
  `> **Generated file** — produced by \`scripts/generate-cli-reference.ts\` from ` +
    `\`src/cli.ts\` and \`src/mcp.ts\`. Do not hand-edit: regenerate it after any ` +
    `CLI or MCP change (\`bun run scripts/generate-cli-reference.ts\`).`,
);
lines.push("");
lines.push(
  `> **Legacy surface:** this file is generated from the legacy TypeScript/Bun ` +
    `\`src/cli.ts\` and \`src/mcp.ts\` (v3.7.1). Pure Blood \`v4.1.1\` uses a grouped CLI ` +
    `and 12 lean MCP tools; see [\`agent-reference.md\`](./agent-reference.md) for the ` +
    `current contract. Do not treat the legacy flags below as v4 commands.`,
);
lines.push("");
lines.push(
  `This is the complete legacy machine-facing surface. For narrative guidance see ` +
    `[\`agent-reference.md\`](./agent-reference.md); for the human walkthrough see ` +
    `[\`user-guide.md\`](./user-guide.md).`,
);
lines.push("");

lines.push("## Command line");
lines.push("");
lines.push("```bash");
lines.push("memory <command> [arguments] [options]   # alias: musememory");
lines.push("```");
lines.push("");
lines.push("```");
lines.push(USAGE.trim());
lines.push("```");
lines.push("");

lines.push("## MCP tools");
lines.push("");
const profileList = Object.keys(PROFILE_TOOL_DEFINITIONS)
  .map((p) => `\`${p}\``)
  .join(", ");
lines.push(
  `**${tools.length} lean read/write-separated tools** are registered, exposed through **${claims.mcpProfiles} ` +
    `profiles** (${profileList}). The authoritative machine-readable list is ` +
    `[\`mcp-tool-matrix.json\`](./mcp-tool-matrix.json).`,
);
lines.push("");
lines.push(
  `Select a profile with the \`MUSE_MCP_PROFILE\` environment variable. ` +
    `Call \`memory_verify(action="profiles")\` for the live mapping, and ` +
    `\`memory_verify(action="describe", tool="<tool>", sub_action="<action>")\` for full per-action parameter schemas.`,
);
lines.push("");

for (const g of GROUPS) {
  const list = grouped.get(g.title)!;
  if (list.length === 0) continue;
  lines.push(`### ${g.title}`);
  lines.push("");
  lines.push("| Tool | Required | Actions | Description |");
  lines.push("| --- | --- | --- | --- |");
  for (const t of list) {
    const req = t.required.length ? t.required.map((r) => `\`${r}\``).join(", ") : "—";
    const acts = t.actions.map((a) => `\`${a}\``).join(", ");
    lines.push(`| \`${t.name}\` | ${req} | ${acts} | ${esc(t.description)} |`);
  }
  lines.push("");
}

if (orphans.length) {
  lines.push("### Other");
  lines.push("");
  lines.push("| Tool | Required parameters | Description |");
  lines.push("| --- | --- | --- |");
  for (const t of orphans) {
    const req = t.required.length ? t.required.map((r) => `\`${r}\``).join(", ") : "—";
    lines.push(`| \`${t.name}\` | ${req} | ${esc(t.description)} |`);
  }
  lines.push("");
}

lines.push("---");
lines.push("");
lines.push(
  `Counts in this file are generated from the same source as ` +
    `[\`claims.json\`](../claims.json): ${claims.mcpTools} tools, ` +
    `${claims.mcpProfiles} profiles, ` +
    `${claims.migratorProviders} import formats, ` +
    `${claims.credentialRuleFamilies} credential rule families.`,
);
lines.push("");

const serialized = lines.join("\n");
// `claims:check` gates claims.json and the tool matrix; this file had no gate
// at all, so a stale reference could ship while every check reported green.
const checkOnly = process.argv.includes("--check");
if (checkOnly) {
  const current = readFileSync(OUT, "utf8");
  if (current !== serialized) {
    console.error(`STALE: ${OUT} — regenerate with "bun run scripts/generate-cli-reference.ts"`);
    process.exit(1);
  }
  console.log(`${OUT} is up to date.`);
  process.exit(0);
}

writeFileSync(OUT, serialized);
console.log(`Wrote ${OUT} — ${tools.length} MCP tools, ${USAGE.trim().split("\n").length} usage lines.`);
process.exit(0);

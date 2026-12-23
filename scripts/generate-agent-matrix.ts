/**
 * Generates `docs/agent-capabilities.md` directly from `AGENT_REGISTRY`
 * (T-622). Pass `--check` to fail on drift without modifying the file.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_REGISTRY } from "../src/agents/registry.ts";
import { renderAgentCapabilityMatrixMarkdown } from "../src/agents/capabilities.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT = join(ROOT, "docs/agent-capabilities.md");
const expected = renderAgentCapabilityMatrixMarkdown(AGENT_REGISTRY);
const checkOnly = process.argv.includes("--check");

if (checkOnly) {
  const actual = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  if (actual !== expected) {
    console.error("STALE: docs/agent-capabilities.md disagrees with src/agents/registry.ts");
    console.error("Run: bun scripts/generate-agent-matrix.ts");
    process.exit(1);
  }
  console.log(`docs/agent-capabilities.md is up to date (${AGENT_REGISTRY.length} platforms).`);
  process.exit(0);
}

writeFileSync(OUT, expected, "utf8");
console.log(`Wrote ${OUT} (${AGENT_REGISTRY.length} platforms)`);

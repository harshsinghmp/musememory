/**
 * Competition-attribution ledger & active-surface check (T-516).
 *
 * Enforces the single-ledger rule:
 *   1. `docs/research/musememory-comparison.html` exists and carries the canonical
 *      ledger comment immediately after `<!DOCTYPE html>`.
 *   2. Active source, docs, context, skills, standards, and website source files
 *      contain no competitor URLs, copied-source attribution phrases, or
 *      competitor marketing references outside the designated ledger.
 *
 * Functional interoperability identifiers (`src/migrator/**`,
 * `src/agents/registry.ts`, `src/settings/defaults.ts`, `src/harness/**`, and
 * `memory_migrate` provider schema hints) and historical records
 * (`CHANGELOG.md`, gitignored `.agents/archive/**`) are exempt.
 *
 * Usage:
 *   bun run scripts/check-attribution.ts
 *   bun run scripts/check-attribution.ts --quiet
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const QUIET = process.argv.includes("--quiet");

const LEDGER_REL = "docs/research/musememory-comparison.html";
const CANONICAL_LEDGER_COMMENT =
  "<!-- Canonical competition-attribution ledger for musememory. No competitor names or URLs outside this file. -->";

const SCAN_ROOTS = [
  "README.md",
  "AGENTS.md",
  "src",
  "docs",
  "apps/website/src",
  ".agents/context",
  ".agents/standards",
  ".agents/skills",
  "skills",
  "scripts",
];

const TEXT_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".md", ".mdx", ".astro", ".html", ".json", ".yml", ".yaml"]);

const EXEMPT_EXACT = new Set([
  LEDGER_REL,
  "CHANGELOG.md",
  "scripts/check-attribution.ts",
  "src/agents/registry.ts",
  "src/settings/defaults.ts",
  "src/migrator/detect.ts",
  "docs/cli-reference.md", // generated from src/mcp/catalog.ts functional provider hint
]);

const EXEMPT_PREFIXES = [
  ".agents/archive/",
  "docs/reviews/",
  "src/migrator/adapters/",
  "src/harness/",
];

/** Paths where functional provider IDs appear as interoperability options, not marketing. */
const FUNCTIONAL_PROVIDER_FILES = new Set([
  "src/migrator/engine.ts",
  "src/mcp/catalog.ts",
  "src/mcp/action-catalog.ts",
]);

const COMPETITOR_URL_RE =
  /https?:\/\/(?:www\.)?(?:github\.com\/(?:mem0ai|topoteretes|plastic-labs|campfirein|supermemoryai|mnemosyne-oss|greyhaven-ai|volcengine|garrytan|vectorize-io|getzep|letta-ai|vshulcz|cnkang|praggybuilds|aean0x|kuehnberger|kerrz2020|ashmoonori-afk|carsteneu|memvid|thedotmack|samvallad33|christopherkarani|Gentleman-Programming|kage-core|rohitg00|savantskie|elie222|milind-soni|CopilotKit|ieaves|VectorSpaceLab|akitaonrails|zhangfengcdt|fpytloun|tencent-ailab-hunter|braindb)\b|(?:mem0\.ai|get\.mem\.ai|byterover\.dev|walrus\.xyz|neurakeep\.com|brainctl\.org|carsteneu\.github\.io)\b)/i;

const ATTRIBUTION_PHRASE_RE =
  /\b(?:borrowed\s+from|adapted\s+from|inspired\s+by\s+(?:mem0|graphiti|letta|memgpt|kage|deja-vu|hindsight|langmem|hyatlas|mnemosyne|supermemory|cognee|honcho|byterover|openviking|gbrain|vestige|walrus)|(?:graphiti|letta|memgpt)[-\s]+style|(?:mem0|kage|deja-vu|qdrant-memory)\s+pattern|qdrant-memory\s+plugin|hindsight\s+recall-time|langmem\s+logarithmic|langmem\s+frequency|hyatlas\s+supersede|graphiti\s*#1728)\b/i;

const COMPETITOR_NAME_RE =
  /\b(?:graphiti|mem0|supermemory|cognee|mnemosyne|honcho|byterover|openviking|gbrain|autocontext|mem\.ai|memgpt|deja-vu|qdrant-memory|langmem|hyatlas|memwal|hipporag|lightrag|everos)\b/i;

function isExempt(rel: string): boolean {
  if (EXEMPT_EXACT.has(rel)) return true;
  return EXEMPT_PREFIXES.some((prefix) => rel.startsWith(prefix));
}

function collectFiles(entry: string, out: string[]): void {
  const full = join(ROOT, entry);
  if (!existsSync(full)) return;
  const st = statSync(full);
  if (st.isFile()) {
    if (TEXT_EXTENSIONS.has(extname(full))) out.push(entry);
    return;
  }
  if (!st.isDirectory()) return;
  for (const child of readdirSync(full)) {
    if (child === "node_modules" || child === ".git" || child === ".astro" || child === "dist") continue;
    collectFiles(`${entry}/${child}`, out);
  }
}

interface Violation {
  file: string;
  line: number;
  rule: string;
  snippet: string;
}

function main(): void {
  const ledgerPath = join(ROOT, LEDGER_REL);
  if (!existsSync(ledgerPath)) {
    console.error(`✗ Missing canonical competition-attribution ledger: ${LEDGER_REL}`);
    process.exit(1);
  }

  const ledgerHead = readFileSync(ledgerPath, "utf8").split("\n").slice(0, 5).join("\n");
  if (!ledgerHead.includes(CANONICAL_LEDGER_COMMENT)) {
    console.error(
      `✗ ${LEDGER_REL} is missing the canonical HTML ledger comment immediately after <!DOCTYPE html>.`,
    );
    process.exit(1);
  }

  const files: string[] = [];
  for (const root of SCAN_ROOTS) collectFiles(root, files);

  const violations: Violation[] = [];
  for (const rel of files) {
    if (isExempt(rel)) continue;
    const text = readFileSync(join(ROOT, rel), "utf8");
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (COMPETITOR_URL_RE.test(line)) {
        violations.push({ file: rel, line: i + 1, rule: "competitor-url", snippet: line.trim().slice(0, 120) });
      }
      if (ATTRIBUTION_PHRASE_RE.test(line)) {
        violations.push({ file: rel, line: i + 1, rule: "attribution-phrase", snippet: line.trim().slice(0, 120) });
      }
      if (!FUNCTIONAL_PROVIDER_FILES.has(rel) && COMPETITOR_NAME_RE.test(line)) {
        violations.push({ file: rel, line: i + 1, rule: "competitor-name", snippet: line.trim().slice(0, 120) });
      }
    }
  }

  if (violations.length > 0) {
    console.error(`✗ ${violations.length} attribution/competitor violation(s) outside ${LEDGER_REL}:\n`);
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.rule}] ${v.snippet}`);
    }
    process.exit(1);
  }

  if (!QUIET) {
    console.log(
      `✓ Attribution check clean across ${files.length} active files; sole ledger: ${LEDGER_REL}.`,
    );
  }
  process.exit(0);
}

main();

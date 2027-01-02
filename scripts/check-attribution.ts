/**
 * Active-surface competitor/attribution check (T-516).
 *
 * Scans current source, docs, skills, and website source for competitor URLs,
 * copied-source attribution phrases, or competitor marketing references. The
 * retired comparison ledger and the legacy TypeScript tree were removed with
 * the Pure Blood cutover, so active files must stay clean.
 *
 * Historical records (`CHANGELOG.md`, gitignored `.agents/**`) are exempt.
 *
 * Usage:
 *   bun run scripts/check-attribution.ts
 *   bun run scripts/check-attribution.ts --quiet
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const QUIET = process.argv.includes("--quiet");

const SCAN_ROOTS = [
  "README.md",
  "AGENTS.md",
  "docs",
  "blood",
  "skills",
  "scripts",
  "apps/widget",
];

const TEXT_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".rs", ".md", ".mdx", ".blood", ".html", ".json", ".yml", ".yaml"]);

const EXEMPT_EXACT = new Set([
  "CHANGELOG.md",
  "scripts/check-attribution.ts",
]);

const EXEMPT_PREFIXES = [
  ".agents/",
  "docs/reviews/",
];

/** Paths where functional provider IDs appear as interoperability options, not marketing. */
const FUNCTIONAL_PROVIDER_FILES = new Set<string>([
  "blood/packages/mcp/dispatch.blood",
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
    if (child === "node_modules" || child === ".git" || child === "dist") continue;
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
    console.error(`✗ ${violations.length} attribution/competitor violation(s) in active files:\n`);
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.rule}] ${v.snippet}`);
    }
    process.exit(1);
  }

  if (!QUIET) {
    console.log(`✓ Attribution check clean across ${files.length} active files.`);
  }
  process.exit(0);
}

main();

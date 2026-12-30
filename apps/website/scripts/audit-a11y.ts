/**
 * WCAG 2.2 AA audit for the Muse Memory site.
 *
 * 1. axe-core against every built page (zero critical/serious tolerance,
 *    per .agents/brand/a11y.md).
 * 2. Manual computed-contrast verification of every text/background token
 *    pair actually used (axe only samples rendered pairs; this checks the
 *    token system itself, incl. gradient fallbacks and table cells).
 *
 * Usage: bun run apps/website/scripts/audit-a11y.ts
 */
import { chromium } from "playwright-core";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(__dirname, "../dist");

function chromiumPath(): string {
  const base = join(process.env.HOME || "", ".cache", "ms-playwright");
  for (const dir of readdirSync(base)) {
    if (dir.startsWith("chromium_headless_shell-")) {
      return join(base, dir, "chrome-headless-shell-linux64", "chrome-headless-shell");
    }
  }
  throw new Error("chromium headless shell not found");
}

// ─── Contrast math ───────────────────────────────────────────────────────────
function parseColor(raw: string): [number, number, number, number] {
  // Handles #rgb/#rrggbb and rgb()/rgba() as returned by getComputedStyle.
  const m = raw.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const [r, g, b, a = "1"] = m[1].split(",").map((s) => parseFloat(s.trim()));
    return [r, g, b, a];
  }
  const hex = raw.replace("#", "");
  const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
    1,
  ];
}

function composite(fg: [number, number, number, number], bg: [number, number, number, number]): [number, number, number] {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
}

function relLum([r, g, b]: [number, number, number]): number {
  const ch = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrast(fg: string, bg: string): number {
  const f = relLum(composite(parseColor(fg), parseColor(bg)));
  const b = relLum(parseColor(bg) as any);
  const [hi, lo] = f > b ? [f, b] : [b, f];
  return (hi + 0.05) / (lo + 0.05);
}

// ─── Token pairs actually used on the site (from global.css + page styles) ──
const PAIRS: Array<{ label: string; fg: string; bg: string; min: number; where: string }> = [
  // Body text on canvases (light theme)
  { label: "body text", fg: "#1F2A2E", bg: "#FFFFFF", min: 4.5, where: "body on --surface-canvas" },
  { label: "body text panel", fg: "#1F2A2E", bg: "#E4F0F1", min: 4.5, where: "text on --surface-panel (cards, terms)" },
  { label: "body text inset", fg: "#1F2A2E", bg: "#F3F8F8", min: 4.5, where: "text on --surface-inset (code, inputs)" },
  // Secondary text (descriptions, leads)
  { label: "secondary text", fg: "#3E4F55", bg: "#FFFFFF", min: 4.5, where: "sub/lede text on canvas" },
  { label: "secondary text panel", fg: "#3E4F55", bg: "#E4F0F1", min: 4.5, where: "card body on panel" },
  { label: "secondary text inset", fg: "#3E4F55", bg: "#F3F8F8", min: 4.5, where: "meta text on inset" },
  // Tertiary text (small meta)
  { label: "tertiary text", fg: "#566A70", bg: "#FFFFFF", min: 4.5, where: "meta/captions on canvas" },
  { label: "tertiary text panel", fg: "#566A70", bg: "#E4F0F1", min: 4.5, where: "meta on panel" },
  { label: "tertiary text inset", fg: "#566A70", bg: "#F3F8F8", min: 4.5, where: "meta on inset" },
  // Links & accents as text
  { label: "teal link", fg: "#1C5D5F", bg: "#FFFFFF", min: 4.5, where: "links on canvas" },
  { label: "teal link panel", fg: "#1C5D5F", bg: "#E4F0F1", min: 4.5, where: "links/code on panel" },
  { label: "teal eyebrow", fg: "#1C5D5F", bg: "#FFFFFF", min: 4.5, where: "eyebrow on canvas" },
  { label: "purple chip", fg: "#6E3187", bg: "#F1E8F5", min: 4.5, where: "chip-violet text on soft purple" },
  { label: "teal chip", fg: "#1C5D5F", bg: "#E4F0F1", min: 4.5, where: "chip-cyan text on panel" },
  { label: "amber chip", fg: "#8A5600", bg: "#F6EEDC", min: 4.5, where: "chip-amber text on soft warning" },
  { label: "green chip", fg: "#1B6E52", bg: "#E6F3EE", min: 4.5, where: "chip-green text on soft success" },
  { label: "red chip", fg: "#A82634", bg: "#F8E6E8", min: 4.5, where: "chip-red text on soft danger" },
  // Table cells
  { label: "table yes", fg: "#1B6E52", bg: "#FFFFFF", min: 4.5, where: "✓ cells on table surface" },
  { label: "table no", fg: "#566A70", bg: "#FFFFFF", min: 4.5, where: "✕ cells on table surface" },
  { label: "table part", fg: "#8A5600", bg: "#FFFFFF", min: 4.5, where: "~ cells on table surface (compare page)" },
  { label: "th label", fg: "#3E4F55", bg: "#E4F0F1", min: 4.5, where: "thead on panel" },
  // Buttons and color-block bands
  { label: "btn-primary text", fg: "#FFFFFF", bg: "#1C5D5F", min: 4.5, where: "white on primary teal" },
  { label: "btn-primary hover", fg: "#FFFFFF", bg: "#156152", min: 4.5, where: "white on deep teal hover" },
  { label: "band text", fg: "#FFFFFF", bg: "#1C5D5F", min: 4.5, where: "white on teal hero/footer band" },
  { label: "band soft text", fg: "#E4F0F1", bg: "#1C5D5F", min: 4.5, where: "soft white on teal band" },
  { label: "band outline pill", fg: "#E4F0F1", bg: "#1C5D5F", min: 4.5, where: "hero eyebrow pill text on teal" },
  // Surfaces & chrome
  { label: "bento body", fg: "#3E4F55", bg: "#E4F0F1", min: 4.5, where: "bento card body text on panel" },
  { label: "bento title", fg: "#1F2A2E", bg: "#E4F0F1", min: 4.5, where: "bento card title on panel" },
  { label: "bento faint", fg: "#566A70", bg: "#E4F0F1", min: 4.5, where: "bento foot / metric chip label on panel" },
  { label: "cmd text", fg: "#1F2A2E", bg: "#F3F8F8", min: 4.5, where: "command preview on inset" },
  { label: "metric number", fg: "#1C5D5F", bg: "#FFFFFF", min: 4.5, where: "metric number on card" },
  { label: "nav dim", fg: "#3E4F55", bg: "#FFFFFF", min: 4.5, where: "nav links on white bar" },
  { label: "footer link", fg: "#FFFFFF", bg: "#1C5D5F", min: 4.5, where: "footer links on teal band" },
  { label: "footer dim", fg: "#E4F0F1", bg: "#1C5D5F", min: 4.5, where: "footer meta on teal band" },
];

// ─── Static server ───────────────────────────────────────────────────────────
const MIME: Record<string, string> = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".svg": "image/svg+xml", ".png": "image/png", ".mp4": "video/mp4",
  ".woff2": "font/woff2", ".json": "application/json",
};

function serveSite(port: number): void {
  const BASE = "/musememory"; // must match astro.config.mjs
  const srv = createServer((req, res) => {
    let p = (req.url || "/").split("?")[0];
    // Strip the site base path the way the real host does; without this the
    // built asset URLs (/_astro/* under /musememory) 404 and the page renders
    // unstyled, collapsing every measured touch target.
    if (p.startsWith(BASE)) p = p.slice(BASE.length) || "/";
    // GitHub Pages semantics: a directory path (/docs) serves /docs/index.html.
    // Without this, directory routes 404'd and the audit silently measured the 404 page.
    const candidates = p.endsWith("/")
      ? [join(DIST, p, "index.html")]
      : p.endsWith(".html")
        ? [join(DIST, p)]
        : [join(DIST, p, "index.html"), join(DIST, p)];
    let file = "";
    for (const c of candidates) {
      try { readFileSync(c); file = c; break; } catch { /* try next candidate */ }
    }
    try {
      readFileSync(file);
      res.writeHead(200, { "content-type": MIME[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    } catch {
      // Astro 404 page for anything unknown
      try {
        const nf = join(DIST, "404.html");
        res.writeHead(404, { "content-type": "text/html" });
        res.end(readFileSync(nf));
      } catch {
        res.writeHead(500); res.end();
      }
    }
  });
  srv.listen(port, "127.0.0.1");
}

const PAGES = ["/", "/docs", "/compare", "/benchmarks", "/nope-404"];
const DEBUG_AXE = process.env.A11Y_DEBUG === "1";

async function main() {
  let failures = 0;

  // 1. Token-pair contrast audit
  console.log("\n== Token contrast audit (WCAG 2.2 AA) ==");
  for (const p of PAIRS) {
    const ratio = contrast(p.fg, p.bg);
    const ok = ratio >= p.min;
    if (!ok) failures++;
    console.log(
      `  ${ok ? "PASS" : "FAIL"}  ${ratio.toFixed(2)}:1 (min ${p.min})  ${p.label}  [${p.where}]`,
    );
  }

  // 2. axe-core page audit
  console.log("\n== axe-core page audit (zero critical/serious tolerance) ==");
  serveSite(4630);
  const browser = await chromium.launch({ executablePath: chromiumPath(), args: ["--no-sandbox"] });

  for (const path of PAGES) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`http://127.0.0.1:4630${path === "/nope-404" ? "/does-not-exist" : path}`, { waitUntil: "networkidle" });
    // Reveal all .reveal elements, then FREEZE all motion so axe measures the
    // settled presentation state. Without the freeze, staggered scroll-reveal
    // transitions are caught mid-flight and partially-faded text produces
    // phantom contrast failures (WCAG evaluates the end state, and users with
    // prefers-reduced-motion already get the frozen state via our media query).
    await page.evaluate(() => {
      document.querySelectorAll(".reveal").forEach((el) => el.classList.add("is-visible"));
      const style = document.createElement("style");
      style.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
      document.head.appendChild(style);
    });
    await page.waitForTimeout(120);

    const axeSource = readFileSync(resolve(__dirname, "../node_modules/axe-core/axe.min.js"), "utf8");
    await page.addScriptTag({ content: axeSource });
    const debug = DEBUG_AXE;
    const results = await page.evaluate(async (debugFlag: boolean) => {
      const r = await (window as any).axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
      return {
        violations: r.violations.map((v: any) => ({
          id: v.id, impact: v.impact, help: v.help,
          nodes: v.nodes.slice(0, 3).map((n: any) =>
            debugFlag
              ? JSON.stringify({ t: n.target.join(" "), d: n.any[0]?.data, m: (n.any[0]?.message || "").slice(0, 150) })
              : n.target.join(" ")),
        })),
        passes: r.passes.length,
      };
    }, debug);

    const bad = results.violations.filter((v: any) => v.impact === "critical" || v.impact === "serious");
    const minor = results.violations.filter((v: any) => v.impact !== "critical" && v.impact !== "serious");
    failures += bad.length;
    console.log(`  ${path} — ${results.passes} passes, ${bad.length} critical/serious, ${minor.length} minor`);
    for (const v of [...bad, ...minor]) {
      console.log(`     [${v.impact}] ${v.id}: ${v.help}  e.g. ${v.nodes[0] ?? "?"}`);
    }
    await page.close();
  }

  await browser.close();
  console.log(`\n${failures === 0 ? "✅ ALL CHECKS PASSED" : `❌ ${failures} failure(s)`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });

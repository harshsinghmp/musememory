/**
 * Release gate for the deployed Pure Blood single-page site.
 *
 * This replaces the retired Astro QA scripts. It exercises the real static
 * build (`index.html`, `404.html`, `styles.css`, `llms.txt`, `llms-full.txt`
 * and the copied fonts) in Chromium at desktop and mobile widths:
 *
 *   1. required files, base-path assets and metadata
 *   2. critical content and section anchors
 *   3. no horizontal overflow at 320px, 768px, 1280px
 *   4. keyboard skip link, visible focus, single h1, landmark structure
 *   5. axe-core WCAG 2.2 AA scan (zero critical/serious violations)
 *   6. readable first frame with JavaScript disabled
 *   7. 404 route recovery link
 *   8. no console errors, page errors or failed asset requests
 *
 * Usage:
 *   bun run site:build
 *   bun run site:qa
 *   bun run site:qa --dir /tmp/release-site
 */
import axe from "axe-core";
import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { extname } from "node:path";

const args = process.argv.slice(2);
const dirIndex = args.indexOf("--dir");
const DIST = resolve(dirIndex >= 0 && args[dirIndex + 1] ? args[dirIndex + 1]! : process.env.SITE_DIR || "release-site");
const BASE_PATH = "/musememory";
const FONT_FILES = [
  "public-sans-var.woff2",
  "stix-two-text-400.woff2",
  "space-mono-400.woff2",
  "space-mono-700.woff2",
];
const REQUIRED_FILES = ["index.html", "404.html", "styles.css", "llms.txt", "llms-full.txt"];
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

interface Check {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  severity: "P0" | "P1" | "P2";
}
const checks: Check[] = [];
const record = (id: string, label: string, ok: boolean, detail: string, severity: Check["severity"] = "P1") =>
  checks.push({ id, label, ok, detail, severity });

function startServer(dist: string): Promise<{ server: Server; base: string }> {
  return new Promise((resolveStart) => {
    const server = createServer((req, res) => {
      let url = decodeURIComponent((req.url ?? "/").split("?")[0]!);
      if (url === BASE_PATH) url = `${BASE_PATH}/`;
      if (url.startsWith(BASE_PATH)) url = url.slice(BASE_PATH.length) || "/";
      let file = join(dist, url);
      if (url === "/") file = join(dist, "index.html");
      else if (!existsSync(file)) file = join(dist, "404.html");
      try {
        const body = readFileSync(file);
        const status = url !== "/" && !existsSync(join(dist, url)) ? 404 : 200;
        res.writeHead(status, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
        res.end(body);
      } catch {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolveStart({ server, base: `http://127.0.0.1:${port}${BASE_PATH}` });
    });
  });
}

function staticChecks(): void {
  const missing = REQUIRED_FILES.filter((f) => !existsSync(join(DIST, f)));
  record(
    "static:required",
    "All five Pure Blood SSG files exist",
    missing.length === 0,
    missing.length ? `missing: ${missing.join(", ")}` : REQUIRED_FILES.join(", "),
    "P0",
  );

  const missingFonts = FONT_FILES.filter((f) => !existsSync(join(DIST, "fonts", f)));
  record(
    "static:fonts",
    "Self-hosted woff2 fonts are present",
    missingFonts.length === 0,
    missingFonts.length ? `missing: ${missingFonts.join(", ")}` : `${FONT_FILES.length} fonts copied`,
    "P0",
  );

  if (missing.length) return;
  const html = readFileSync(join(DIST, "index.html"), "utf8");
  const css = readFileSync(join(DIST, "styles.css"), "utf8");
  const noPlaceholders = !/\b(?:lorem ipsum|TODO|FIXME|placeholder)\b/i.test(html);
  record("static:placeholders", "No placeholder copy in the built HTML", noPlaceholders, noPlaceholders ? "clean" : "found placeholder marker");

  record(
    "static:base-path",
    "Stylesheet, font and llms links use /musememory/",
    html.includes(`href="${BASE_PATH}/styles.css"`) &&
      html.includes(`href="${BASE_PATH}/llms.txt"`) &&
      css.includes(`url("${BASE_PATH}/fonts/public-sans-var.woff2")`),
    "base path wired",
    "P0",
  );

  record(
    "static:metadata",
    "Document metadata is present",
    html.includes('lang="en"') &&
      html.includes('name="description"') &&
      html.includes('name="viewport"') &&
      html.includes('name="color-scheme"'),
    "lang, description, viewport, color-scheme",
  );

  record(
    "static:claims",
    "Published figures match the v4.1.0 claims manifest",
    html.includes("12 lean MCP tools") &&
      html.includes("3 profiles") &&
      html.includes("v4.1.0") &&
      html.includes("0 background daemons"),
    "12 tools, 3 profiles, v4.1.0, 0 daemons",
  );
}

async function browserChecks(browser: Browser, base: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  const failed: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("requestfailed", (r) => failed.push(`${r.url()} (${r.failure()?.errorText ?? "failed"})`));

  const response = await page.goto(`${base}/`, { waitUntil: "networkidle" });
  record(
    "browser:load",
    "Landing page loads with a 200 response",
    response?.status() === 200,
    `status=${response?.status() ?? "none"}`,
    "P0",
  );

  const structure = await page.evaluate(() => {
    const h1 = [...document.querySelectorAll("h1")];
    const sectionIds = ["how", "benchmarks", "install", "questions"];
    const anchors = [...document.querySelectorAll('a[href^="#"]')];
    const missingAnchors = anchors
      .map((a) => (a.getAttribute("href") ?? "").slice(1))
      .filter((id) => id && !document.getElementById(id));
    const skip = document.querySelector("a.skip-link") as HTMLAnchorElement | null;
    return {
      h1Count: h1.length,
      h1Text: (h1[0]?.textContent ?? "").trim(),
      hasMain: !!document.querySelector("main#main"),
      sections: sectionIds.filter((id) => !document.getElementById(id)),
      missingAnchors,
      skipHref: skip?.getAttribute("href") ?? "",
      fontFamily: getComputedStyle(document.body).fontFamily,
      lang: document.documentElement.lang,
    };
  });
  record(
    "browser:structure",
    "Single h1, main landmark, valid in-page anchors and skip link",
    structure.h1Count === 1 &&
      structure.h1Text.length > 10 &&
      structure.hasMain &&
      structure.sections.length === 0 &&
      structure.missingAnchors.length === 0 &&
      structure.skipHref === "#main" &&
      structure.lang === "en",
    `h1=${structure.h1Count} main=${structure.hasMain} missingSections=${structure.sections.length} missingAnchors=${structure.missingAnchors.length} skip=${structure.skipHref}`,
    "P0",
  );
  record(
    "browser:fonts",
    "Public Sans is applied to the document",
    structure.fontFamily.includes("Public Sans"),
    structure.fontFamily,
  );

  await page.keyboard.press("Tab");
  const focus = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return { tag: "none", visible: false, outline: "" };
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      visible: rect.width > 0 && rect.height > 0,
      outline: `${style.outlineStyle} ${style.outlineWidth}`,
    };
  });
  record(
    "browser:keyboard",
    "First Tab reaches a visible skip link with a focus outline",
    focus.tag === "a" && focus.visible && !focus.outline.startsWith("none"),
    `focus=${focus.tag} outline=${focus.outline}`,
  );

  // viewport reflow: no horizontal overflow on phone, tablet, desktop
  for (const [width, height] of [
    [320, 640],
    [768, 1024],
    [1280, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`${base}/`, { waitUntil: "networkidle" });
    const overflow = await page.evaluate(() => {
      const doc = document.documentElement;
      const offenders = [...document.querySelectorAll("body *")]
        .filter((el) => {
          if (el.classList.contains("skip-link")) return false;
          if (el.closest("pre, code")) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
        })
        .slice(0, 3)
        .map((el) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className || "?"}`);
      return {
        scrollWidth: doc.scrollWidth,
        innerWidth: window.innerWidth,
        offenders,
      };
    });
    record(
      `browser:overflow:${width}`,
      `No horizontal overflow at ${width}px`,
      overflow.scrollWidth <= overflow.innerWidth + 1 && overflow.offenders.length === 0,
      `scrollWidth=${overflow.scrollWidth} innerWidth=${overflow.innerWidth} offenders=${overflow.offenders.join(",") || "none"}`,
      "P0",
    );
  }

  // axe-core WCAG 2.2 AA scan at desktop
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  await page.addScriptTag({ content: axe.source });
  const axeResult = await page.evaluate(async () => {
    // @ts-expect-error injected at runtime
    const result = await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return result.violations.map((v: { id: string; impact?: string; nodes: unknown[] }) => ({
      id: v.id,
      impact: v.impact ?? "unknown",
      nodes: v.nodes.length,
    }));
  });
  const serious = axeResult.filter((v: { impact: string }) => v.impact === "critical" || v.impact === "serious");
  record(
    "browser:axe",
    "axe-core finds zero critical/serious WCAG 2.2 AA violations",
    serious.length === 0,
    axeResult.length === 0 ? "0 violations" : `${serious.length} serious/critical of ${axeResult.length}: ${serious.map((v: { id: string }) => v.id).join(",")}`,
    "P0",
  );

  // no-JavaScript first frame
  const noJs = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
  const noJsPage = await noJs.newPage();
  await noJsPage.goto(`${base}/`, { waitUntil: "load" });
  const noJsText = await noJsPage.evaluate(() => ({
    h1: document.querySelector("h1")?.textContent?.trim() ?? "",
    facts: /hot cache/i.test(document.body.textContent ?? ""),
  }));
  record(
    "browser:no-js",
    "First frame is readable without JavaScript",
    noJsText.h1.length > 10 && noJsText.facts,
    `h1=${noJsText.h1.length} chars facts=${noJsText.facts}`,
  );
  await noJs.close();

  record(
    "browser:console",
    "No console errors, page errors or failed requests",
    errors.length === 0 && failed.length === 0,
    errors.length || failed.length ? [...errors, ...failed].slice(0, 3).join(" | ") : "clean",
    "P0",
  );

  // 404 route (the browser logs the expected 404 response; check recovery copy only)
  const nf = await page.goto(`${base}/not-a-route`, { waitUntil: "domcontentloaded" });
  const nfInfo = await page.evaluate(() => ({
    heading: document.querySelector("h1")?.textContent?.trim() ?? "",
    homeHref: document.querySelector(".hero-links a")?.getAttribute("href") ?? "",
  }));
  record(
    "browser:404",
    "404 route renders recovery copy and a home link",
    nf?.status() === 404 && nfInfo.heading.length > 5 && nfInfo.homeHref === `${BASE_PATH}/`,
    `status=${nf?.status()} heading="${nfInfo.heading}" home=${nfInfo.homeHref}`,
  );

  await page.close();
  await context.close();
}

async function main(): Promise<void> {
  staticChecks();
  if (!existsSync(join(DIST, "index.html"))) {
    report();
    return;
  }
  const { server, base } = await startServer(DIST);
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    await browserChecks(browser, base);
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
  report();
}

function report(): void {
  let failed = 0;
  for (const c of checks) {
    if (!c.ok) failed += 1;
    console.log(`${c.ok ? "PASS" : "FAIL"} [${c.severity}] ${c.id}: ${c.label} — ${c.detail}`);
  }
  console.log(`\n${checks.length - failed}/${checks.length} site checks passed.`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

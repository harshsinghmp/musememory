import { describe, it, expect } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Published-copy contracts.
 *
 * Two rules that are easy to state and easy to break:
 *
 * 1. THE COPY RULE. No user-facing surface may state a count of supported
 *    agents. The claim is "the majority of coding agents" — a number would
 *    both age badly and invite a precision the registry cannot promise.
 *    The precise count stays in `claims.json`.
 *
 * 2. ONE LATENCY SOURCE. The published latency bounds live once, in
 *    `claims.json`, and the Pure Blood site reads its manifest-backed
 *    `SiteClaims` copy instead of hardcoding a second set of numbers.
 *
 * The legacy Astro site is retired: these contracts now point at the Pure
 * Blood single-page source, the retained brand/showreel assets, and README.
 */
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const claims = JSON.parse(readFileSync(join(ROOT, "claims.json"), "utf8"));

/** Surfaces a visitor or a social scraper actually sees. */
const USER_FACING = [
  "README.md",
  "llms.txt",
  "blood/packages/site/pages.blood",
  "blood/packages/site/layout.blood",
  "scripts/build-brand-assets.ts",
  "assets/showreel/index.html",
];

/**
 * A count of agents, written out: `52 agents`, `52 coding agents`,
 * `52+ platforms`, `80+ agents`. The number may be any digits.
 */
const AGENT_COUNT = /\b\d+\+?\s+(?:coding\s+|AI\s+|supported\s+)?(?:agents?|platforms?)\b|\b(?:agents?|platforms?)\s*[:=]?\s*\d+\b/gi;

describe("Published-copy contracts", () => {
  describe("the copy rule: no count of supported agents", () => {
    for (const file of USER_FACING) {
      it(`${file} states coverage without a number`, () => {
        const path = join(ROOT, file);
        expect(existsSync(path)).toBe(true);
        const text = readFileSync(path, "utf8");

        // Comments and code identifiers are allowed to mention the real
        // number; only rendered copy is constrained. Strip comments and
        // interpolated template/string literals before scanning.
        const prose = text
          .replace(/\/\*[\s\S]*?\*\//g, " ")
          .replace(/(^|[^:])\/\/.*$/gm, "$1 ")
          .replace(/<!--[\s\S]*?-->/g, " ")
          .replace(/`[^`]*`/g, (m) => (m.includes("${") ? " " : m));

        const hits = prose.match(AGENT_COUNT) ?? [];
        expect(hits).toEqual([]);
      });
    }

    it("the website makes the majority claim explicitly", () => {
      const pages = readFileSync(join(ROOT, "blood/packages/site/pages.blood"), "utf8");
      expect(pages).toContain("the majority of coding agents");
    });

    it("the site FAQ says majority, not a count", () => {
      const pages = readFileSync(join(ROOT, "blood/packages/site/pages.blood"), "utf8");
      expect(pages).toContain("the majority of");
      expect(pages).not.toMatch(/\b\d+\s+(?:coding\s+)?(?:agents?|platforms?)\s+people\s+run\b/i);
    });

    it("the showreel composition does not publish an agent count", () => {
      const composition = readFileSync(join(ROOT, "assets/showreel/index.html"), "utf8");
      expect(composition).not.toMatch(AGENT_COUNT);
    });
  });

  describe("one latency source", () => {
    it("claims.json publishes the latency bounds once", () => {
      expect(claims.latency).toBeDefined();
      expect(claims.latency.hotCacheMicros).toBe(50);
      expect(claims.latency.recallMillis).toBe(2);
      expect(claims.latency.semanticMillis).toBe(4);
      expect(claims.latency.networkMillis).toBe(300);
    });

    it("the Pure Blood site keeps benchmark facts while avoiding version/tool counts", () => {
      const pages = readFileSync(join(ROOT, "blood/packages/site/pages.blood"), "utf8");
      expect(pages).toContain("claims.blood_cold_start_ms");
      expect(pages).not.toContain("claims.mcp_tools");
      expect(pages).not.toContain("claims.mcp_profiles");
      expect(pages).not.toContain("claims.background_daemons");
    });

    it("the site does not hardcode the latency string that SiteClaims owns", () => {
      const pages = readFileSync(join(ROOT, "blood/packages/site/pages.blood"), "utf8");
      expect(pages).toContain("${claims.blood_cold_start_ms}");
    });

    it("the README and site do not claim the retired 7-route Astro build", () => {
      const readme = readFileSync(join(ROOT, "README.md"), "utf8");
      expect(readme).not.toContain("Astro + `node_modules`");
      expect(readme).not.toContain("apps/website");
    });
  });

  describe("the Astro site is retired and its assets relocated", () => {
    it("removes apps/website and keeps no Astro package references", () => {
      expect(existsSync(join(ROOT, "apps/website"))).toBe(false);
      const pkg = readFileSync(join(ROOT, "package.json"), "utf8");
      expect(pkg).not.toContain("apps/website");
      expect(pkg).not.toContain("astro");
      expect(pkg).not.toContain("site:audit");
    });

    it("keeps the Pure Blood site and shared fonts in live locations", () => {
      for (const file of [
        "blood/packages/site/pages.blood",
        "blood/packages/site/layout.blood",
        "blood/packages/site/landing_theme.blood",
        "assets/fonts/public-sans-var.woff2",
        "assets/fonts/stix-two-text-400.woff2",
        "assets/fonts/space-mono-400.woff2",
        "assets/fonts/space-mono-700.woff2",
        "assets/brand/readme-banner.png",
        "assets/showreel/showreel.mp4",
        "scripts/build-brand-assets.ts",
        "scripts/build-showreel.ts",
        "scripts/site-qa.ts",
      ]) {
        expect(existsSync(join(ROOT, file))).toBe(true);
      }
    });

    it("the showreel is a new composition at the retained assets path", () => {
      expect(existsSync(join(ROOT, "assets/showreel/index.html"))).toBe(true);
      expect(existsSync(join(ROOT, "assets/showreel-hf"))).toBe(false);

      for (const file of [
        "scripts/build-showreel.ts",
        "scripts/build-brand-assets.ts",
        ".github/workflows/pages.yml",
        ".github/workflows/ci.yml",
      ]) {
        const text = readFileSync(join(ROOT, file), "utf8");
        expect(text).not.toContain("showreel-hf");
      }
    });

    it("brand generation uses the relocated shared font assets", () => {
      const brand = readFileSync(join(ROOT, "scripts/build-brand-assets.ts"), "utf8");
      expect(brand).toContain('join(ASSETS_DIR, "fonts")');
      expect(brand).toContain('resolve(__dirname, "../assets")');
      expect(existsSync(join(ROOT, "assets/fonts/inter-var.woff2"))).toBe(true);
    });
  });
});

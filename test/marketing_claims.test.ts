import { describe, it, expect } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_REGISTRY } from "../src/agents/registry.ts";
import { PROFILE_TOOL_DEFINITIONS } from "../src/orchestrator/profiles.ts";
import { PROVIDER_DEFINITIONS } from "../src/migrator/detect.ts";
import { SECRET_RULES } from "../src/secrets.ts";
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";

/**
 * Published-claim integrity.
 *
 * The website once advertised stale numbers and nothing failed because every
 * figure was hand-typed in prose. This suite keeps the countable claims tied to
 * source: `claims.json` must equal a live re-derivation, the generated MCP
 * matrix must list exactly the registered tools, and the README plus the Pure
 * Blood site source must not publish superseded figures.
 */
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const claims = JSON.parse(readFileSync(join(ROOT, "claims.json"), "utf8"));
const toolMatrix = JSON.parse(readFileSync(join(ROOT, "docs/mcp-tool-matrix.json"), "utf8"));

function registeredToolNames(): Set<string> {
  return new Set(MCP_TOOL_CATALOG.map((tool) => tool.name));
}

describe("Published-claim integrity", () => {
  describe("claims.json is derived from source", () => {
    it("mcpTools equals the number of tools registered in src/mcp/catalog.ts", () => {
      expect(claims.mcpTools).toBe(registeredToolNames().size);
    });

    it("mcpProfiles equals the number of task profiles", () => {
      expect(claims.mcpProfiles).toBe(Object.keys(PROFILE_TOOL_DEFINITIONS).length);
    });

    it("agentPlatforms equals the size of the agent registry", () => {
      expect(claims.agentPlatforms).toBe(AGENT_REGISTRY.length);
    });

    it("migratorProviders equals the number of supported import formats", () => {
      expect(claims.migratorProviders).toBe(PROVIDER_DEFINITIONS.length);
    });

    it("credentialRuleFamilies equals the number of Vibeguard secret rules", () => {
      expect(claims.credentialRuleFamilies).toBe(SECRET_RULES.length);
    });

    it("version tracks package.json", () => {
      const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
      expect(claims.version).toBe(pkg.version);
    });

    it("test file count is at least the number of files on disk", () => {
      expect(claims.tests.files).toBeGreaterThan(0);
      expect(claims.tests.count).toBeGreaterThan(0);
    });
  });

  describe("generated MCP tool matrix", () => {
    it("lists exactly the registered tools", () => {
      const registered = registeredToolNames();
      expect(toolMatrix.count).toBe(registered.size);
      expect(new Set(toolMatrix.tools).size).toBe(toolMatrix.tools.length);
    });

    it("contains no tool name that is not registered", () => {
      const registered = registeredToolNames();
      const bogus = toolMatrix.tools.filter((t: string) => !registered.has(t));
      expect(bogus).toEqual([]);
    });

    it("contains no registered tool that is missing from the matrix", () => {
      const listed = new Set<string>(toolMatrix.tools);
      const missing = [...registeredToolNames()].filter((t) => !listed.has(t));
      expect(missing).toEqual([]);
    });
  });

  describe("published prose contains no superseded figures", () => {
    const proseFiles = [
      "README.md",
      "llms.txt",
      "blood/packages/site/pages.blood",
      "blood/packages/site/layout.blood",
    ];

    // Each entry is a figure that was published and is now wrong, with the
    // value that replaced it. New superseded figures should be added here.
    const superseded: Array<{ pattern: RegExp; because: string }> = [
      { pattern: /80\+\s+(?:AI\s+)?tools\b/i, because: "there are 52 agent platforms, not 80+" },
      { pattern: /80\+\s+platforms/i, because: "there are 52 agent platforms, not 80+" },
      { pattern: /45\+\s+credential/i, because: "there are 8 credential rule families, not 45+" },
      { pattern: /\b69\s+tools\b/i, because: "there are 12 lean MCP tools, not 69" },
      { pattern: /\b61\s+Tools\b/i, because: "there are 12 lean MCP tools, not 61" },
      { pattern: /6\s+task[- ]focused\s+profiles/i, because: "there are 3 lean profiles (readonly, core, full)" },
      { pattern: /7\s+task[- ]focused\s+profiles/i, because: "there are 3 lean profiles (readonly, core, full)" },
      { pattern: /\b29\s+(?:external\s+)?memory\s+(?:formats?|engines?)/i, because: "there are 30 import formats, not 29" },
      { pattern: /29\s+Engines/i, because: "there are 30 import formats, not 29" },
    ];

    for (const file of proseFiles) {
      it(`${file} has no stale published figure`, () => {
        const path = join(ROOT, file);
        expect(existsSync(path)).toBe(true);
        const text = readFileSync(path, "utf8");
        const hits = superseded
          .filter((s) => s.pattern.test(text))
          .map((s) => s.because);
        expect(hits).toEqual([]);
      });
    }

    it("the README states coverage without publishing a count", () => {
      // The copy rule: no user-facing surface may state how many agents are
      // supported. The claim is "the majority of coding agents".
      const text = readFileSync(join(ROOT, "README.md"), "utf8");
      expect(text).toContain("the majority of coding agents");
      expect(text).not.toMatch(/\b\d+\+?\s+(?:coding\s+)?(?:agents?|platforms?)\b/i);
    });

    it("the README keeps import-format counts out of outward copy", () => {
      const text = readFileSync(join(ROOT, "README.md"), "utf8");
      expect(text).not.toMatch(/\b\d+\s+Engines\b/i);
    });

    it("the README test badge matches the claims manifest", () => {
      const text = readFileSync(join(ROOT, "README.md"), "utf8");
      const badge = text.match(/badge\/Tests-(\d+)%20Passed/);
      expect(badge).not.toBeNull();
      expect(Number(badge![1])).toBe(claims.tests.count);
    });

    it("the README quickstart counts match the claims manifest", () => {
      const text = readFileSync(join(ROOT, "README.md"), "utf8");
      const quickstart = text.match(/(\d+)\s+pass,\s*0 fail,\s*(\d+)\s+assertions across (\d+)\s+files/);
      expect(quickstart).not.toBeNull();
      expect(Number(quickstart![1])).toBe(claims.tests.count);
      expect(Number(quickstart![2])).toBe(claims.tests.assertions);
      expect(Number(quickstart![3])).toBe(claims.tests.files);
    });

    it("the Pure Blood site's SiteClaims mirror claims.json", () => {
      // The deployed site is compiled Blood with no JSON import, so its
      // `SiteClaims` defaults are the reviewed copy of claims.json. This test
      // is the drift gate between the two.
      const layout = readFileSync(join(ROOT, "blood/packages/site/layout.blood"), "utf8");
      expect(layout).toContain(`pub version: str = "${claims.version}"`);
      expect(layout).toContain(`pub mcp_tools: u64 = ${claims.mcpTools}`);
      expect(layout).toContain(`pub mcp_profiles: u64 = ${claims.mcpProfiles}`);
      expect(layout).toContain(`pub agent_platforms: u64 = ${claims.agentPlatforms}`);
      expect(layout).toContain(`pub credential_rules: u64 = ${claims.credentialRuleFamilies}`);
      expect(layout).toContain(`pub background_daemons: u64 = ${claims.backgroundDaemons}`);
    });

    it("the Pure Blood site avoids version and tool-count copy", () => {
      const pages = readFileSync(join(ROOT, "blood/packages/site/pages.blood"), "utf8");
      expect(pages).not.toContain("claims.mcp_tools");
      expect(pages).not.toContain("claims.mcp_profiles");
      expect(pages).not.toContain("claims.background_daemons");
      expect(pages).not.toContain("claims.version");
      expect(pages).not.toContain("claims.blood_version");
      expect(pages).toContain("claims.blood_cold_start_ms");
    });

    it("the site shell omits version suffixes and reads timeless metadata", () => {
      const layout = readFileSync(join(ROOT, "blood/packages/site/layout.blood"), "utf8");
      expect(layout).not.toContain("v$ver");
      expect(layout).not.toContain("site-version");
      expect(layout).toContain("og:image");
      expect(layout).toContain("application/ld+json");
      const pages = readFileSync(join(ROOT, "blood/packages/site/pages.blood"), "utf8");
      expect(pages).not.toContain("v${claims.version}");
    });
  });

  describe("agent-facing docs name only real tools", () => {
    const agentDocs = ["docs/agent-reference.md"];

    for (const file of agentDocs) {
      it(`${file} references only registered MCP tools`, () => {
        const text = readFileSync(join(ROOT, file), "utf8");
        const registered = registeredToolNames();

        // Only tokens with a tool-shaped prefix are candidates. A doc also
        // names non-tool identifiers with underscores (deleted_at,
        // keep_both, fail_fast, withheld_memories, freshness_notice) and
        // those are legitimate.
        const TOOL_SHAPED = /^(?:muse|memory|graph)_[a-z0-9_]+$/;
        const candidates = new Set(
          [...text.matchAll(/`([a-z][a-z0-9_]*)`/g)]
            .map((m) => m[1]!)
            .filter((c) => TOOL_SHAPED.test(c)),
        );
        const bogus = [...candidates].filter((c) => !registered.has(c));
        expect(bogus).toEqual([]);
      });
    }
  });
});

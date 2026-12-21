import { describe, test, expect, afterEach } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_REGISTRY } from "../src/agents/registry.ts";
import { detectAgents } from "../src/agents/detect.ts";
import {
  VERIFIED_HOOK_HARNESSES,
  evaluateInstalledAgentCapabilities,
  renderAgentCapabilityMatrixMarkdown,
} from "../src/agents/capabilities.ts";
import { makeTempRoot } from "./helpers.ts";

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

describe("T-622: agent capability matrix and per-capability doctor", () => {
  test("every registry entry declares access, capture, and guidance with evidence", () => {
    expect(AGENT_REGISTRY.length).toBeGreaterThan(45);
    for (const def of AGENT_REGISTRY) {
      for (const cap of [def.capabilities.access, def.capabilities.capture, def.capabilities.guidance]) {
        expect(typeof cap.supported).toBe("boolean");
        expect(cap.evidence.trim().length).toBeGreaterThan(0);
      }
      // Only verified hook harnesses may claim capture.
      if (def.capabilities.capture.supported) {
        expect(VERIFIED_HOOK_HARNESSES.has(def.id)).toBe(true);
      }
    }
    expect([...VERIFIED_HOOK_HARNESSES]).toEqual(["claude-code"]);
    expect(AGENT_REGISTRY.find((a) => a.id === "warp")!.capabilities.access.supported).toBe(false);
    expect(AGENT_REGISTRY.find((a) => a.id === "github-copilot")!.capabilities.access.supported).toBe(false);
    expect(AGENT_REGISTRY.find((a) => a.id === "cursor")!.capabilities.capture.supported).toBe(false);
  });

  test("docs/agent-capabilities.md matches generated matrix from AGENT_REGISTRY", () => {
    const docPath = join(process.cwd(), "docs", "agent-capabilities.md");
    expect(existsSync(docPath)).toBe(true);
    const actual = readFileSync(docPath, "utf8");
    const expected = renderAgentCapabilityMatrixMarkdown(AGENT_REGISTRY);
    expect(actual).toBe(expected);
  });

  test("evaluates installed agent capabilities independently", () => {
    const home = makeTempRoot();
    const project = makeTempRoot();
    cleanups.push(home, project);

    // Claude Code installed with MCP wired, hook pack missing, guidance missing.
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { memory: { command: "memory", args: ["mcp"] } } }),
      "utf8",
    );
    // Cursor installed with MCP wired; capture is unsupported (must not count as broken).
    mkdirSync(join(home, ".cursor"), { recursive: true });
    writeFileSync(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { memory: { command: "memory", args: ["mcp"] } } }),
      "utf8",
    );

    const detected = detectAgents(home);
    const partial = evaluateInstalledAgentCapabilities(AGENT_REGISTRY, detected, home, project);
    const claudeRow = partial.rows.find((r) => r.id === "claude-code")!;
    const cursorRow = partial.rows.find((r) => r.id === "cursor")!;

    expect(claudeRow.access.status).toBe("pass");
    expect(claudeRow.capture.status).toBe("missing");
    expect(claudeRow.guidance.status).toBe("missing");
    expect(claudeRow.broken).toBe(false);
    expect(cursorRow.access.status).toBe("pass");
    expect(cursorRow.capture.status).toBe("unsupported");
    expect(cursorRow.guidance.status).toBe("missing");
    expect(partial.hasBrokenInstalled).toBe(false);

    // Corrupt installed Claude hook settings and truncated AGENTS.md directive → broken.
    writeFileSync(join(home, ".claude", "settings.json"), '{"hooks": [ "memory hooks" ', "utf8");
    writeFileSync(join(project, "AGENTS.md"), "<!-- musememory:start -->\ntruncated", "utf8");
    const broken = evaluateInstalledAgentCapabilities(AGENT_REGISTRY, detectAgents(home), home, project);
    expect(broken.hasBrokenInstalled).toBe(true);
    expect(broken.rows.find((r) => r.id === "claude-code")!.capture.status).toBe("broken");
    expect(broken.rows.find((r) => r.id === "claude-code")!.guidance.status).toBe("broken");

    // Install valid Claude hook pack + project AGENTS.md directive → all supported checks pass.
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ hooks: { PreToolUse: [{ command: "memory hooks pre-tool-use" }] } }),
      "utf8",
    );
    writeFileSync(join(project, "AGENTS.md"), "<!-- musememory:start -->\n<!-- musememory:end -->\n", "utf8");
    const ok = evaluateInstalledAgentCapabilities(AGENT_REGISTRY, detectAgents(home), home, project);
    expect(ok.hasBrokenInstalled).toBe(false);
    expect(ok.rows.find((r) => r.id === "claude-code")!.capture.status).toBe("pass");
    expect(ok.rows.find((r) => r.id === "cursor")!.capture.status).toBe("unsupported");
  });
});

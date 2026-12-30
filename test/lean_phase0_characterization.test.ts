import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, propose } from "../src/store.ts";
import { handleMuseTool } from "../src/mcp/handlers/muse.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeCtx(root: string): DispatchContext {
  const memoryDir = join(root, ".memory");
  const store = openStore(memoryDir);
  return {
    name: "",
    activeStore: store,
    activeMemoryDir: memoryDir,
    activeRoot: root,
    activeProfile: "full",
    enqueueWrites: () => {},
  };
}

function parseText(res: { content: Array<{ text: string }> }): any {
  return JSON.parse(res.content[0]!.text);
}

describe("Phase 0 characterization: untested muse_* handlers", () => {
  test("muse_sync_ingest validates missing packet and ingests a broadcast SyncPacket", async () => {
    const srcRoot = mkdtempSync(join(tmpdir(), "muse-p0-sync-src-"));
    const dstRoot = mkdtempSync(join(tmpdir(), "muse-p0-sync-dst-"));
    tempDirs.push(srcRoot, dstRoot);

    const srcCtx = makeCtx(srcRoot);
    const dstCtx = makeCtx(dstRoot);

    // Missing packet returns a tool error
    const missing = await handleMuseTool("muse_sync_ingest", {}, { ...dstCtx, name: "muse_sync_ingest" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain("packet");

    // Broadcast from source store and ingest into destination store
    propose(srcCtx.activeStore, {
      title: "Shared decision",
      content: "Use read/write-separated MCP tools.",
      project: "demo",
      confirmed: true,
    });
    const packetRes = await handleMuseTool(
      "muse_sync_broadcast",
      { project: "demo", agent_id: "peer-a" },
      { ...srcCtx, name: "muse_sync_broadcast" },
    );
    expect(packetRes.isError).toBeUndefined();
    const packet = parseText(packetRes);

    const ingestRes = await handleMuseTool(
      "muse_sync_ingest",
      { packet, agent_id: "peer-b" },
      { ...dstCtx, name: "muse_sync_ingest" },
    );
    expect(ingestRes.isError).toBeUndefined();
    const result = parseText(ingestRes);
    expect(result).toBeDefined();
    expect(typeof result).toBe("object");
  });

  test("muse_code_impact validates missing file_path and analyzes a repo file", async () => {
    const root = mkdtempSync(join(tmpdir(), "muse-p0-impact-"));
    tempDirs.push(root);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "foo.ts"), "export function greet() { return 'hi'; }\n", "utf8");

    const ctx = makeCtx(root);
    const missing = await handleMuseTool("muse_code_impact", {}, { ...ctx, name: "muse_code_impact" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain("file_path");

    const res = await handleMuseTool(
      "muse_code_impact",
      { file_path: "src/foo.ts", symbol_name: "greet" },
      { ...ctx, name: "muse_code_impact" },
    );
    expect(res.isError).toBeUndefined();
    const payload = parseText(res);
    expect(payload).toBeDefined();
    expect(typeof payload).toBe("object");
  });

  test("muse_pr_context returns a structured PR context object for a git repo", async () => {
    const root = mkdtempSync(join(tmpdir(), "muse-p0-pr-"));
    tempDirs.push(root);
    execFileSync("git", ["init", "-b", "main"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: root, stdio: "ignore" });
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n", "utf8");
    execFileSync("git", ["add", "a.ts"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: root, stdio: "ignore" });

    execFileSync("git", ["checkout", "-b", "feat/x"], { cwd: root, stdio: "ignore" });
    writeFileSync(join(root, "a.ts"), "export const a = 2;\n", "utf8");
    execFileSync("git", ["add", "a.ts"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "update a"], { cwd: root, stdio: "ignore" });

    const ctx = makeCtx(root);
    const res = await handleMuseTool(
      "muse_pr_context",
      { base_branch: "main" },
      { ...ctx, name: "muse_pr_context" },
    );
    expect(res.isError).toBeUndefined();
    const payload = parseText(res);
    expect(payload).toBeDefined();
    expect(typeof payload).toBe("object");
  });
});

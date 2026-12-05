import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  addProjectToRegistry,
  discoverProjects,
  listProjects,
  removeProjectFromRegistry,
} from "../src/projects/registry.ts";
import { openStore, propose } from "../src/store.ts";
import { main as cliMain } from "../src/cli.ts";

describe("T-512 Phase 1: memory projects registry & bounded discovery", () => {
  let tmpDir: string;
  let registryPath: string;
  let fakeGlobalDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "muse-projects-test-"));
    registryPath = join(tmpDir, "config", "musememory", "projects.json");
    fakeGlobalDir = join(tmpDir, "fake-home", ".memory");
  });

  afterEach(() => {
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("add, list, remove, and open --dry-run operate without writing .memory directly", async () => {
    const projA = join(tmpDir, "repo-a");
    const projB = join(tmpDir, "repo-b");
    mkdirSync(projA, { recursive: true });
    mkdirSync(projB, { recursive: true });

    // Seed projA with a store, leave projB without .memory
    const storeA = openStore(join(projA, ".memory"));
    propose(storeA, { title: "A1", content: "Content A1", project: "repo-a", confirmed: true });

    const addedA = addProjectToRegistry(projA, { name: "alpha", registryPath });
    expect(addedA.name).toBe("alpha");
    expect(existsSync(registryPath)).toBe(true);

    const addedB = addProjectToRegistry(projB, { name: "beta", registryPath });
    expect(addedB.name).toBe("beta");
    // Adding projB must NOT create projB/.memory
    expect(existsSync(join(projB, ".memory"))).toBe(false);

    const items = listProjects({
      cwd: projA,
      globalMemoryDir: fakeGlobalDir,
      registryPath,
    });
    const alpha = items.find((p) => p.name === "alpha");
    const beta = items.find((p) => p.name === "beta");
    expect(alpha?.status).toBe("ready");
    expect(alpha?.memoryCount).toBe(1);
    expect(alpha?.discovered).toBe(true);
    expect(beta?.status).toBe("missing");
    expect(beta?.memoryCount).toBe(0);
    expect(existsSync(join(projB, ".memory"))).toBe(false);

    // CLI open --dry-run resolves project and outputs spawn command without writing
    const out: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => out.push(args.join(" "));
    let openCode = 1;
    try {
      openCode = await cliMain([
        "projects",
        "open",
        "alpha",
        "--dry-run",
        "--registry",
        registryPath,
        "--dir",
        projA,
      ]);
    } finally {
      console.log = origLog;
    }
    expect(openCode).toBe(0);
    const openPayload = JSON.parse(out.join("\n"));
    expect(openPayload.dryRun).toBe(true);
    expect(openPayload.command).toContain("studio");
    expect(openPayload.command).toContain(projA);

    const rem = removeProjectFromRegistry("beta", { registryPath });
    expect(rem.removed).toBe(true);
    const saved = JSON.parse(readFileSync(registryPath, "utf8"));
    expect(saved.projects).toHaveLength(1);
    expect(saved.projects[0].name).toBe("alpha");
  });

  test("bounded discovery finds ~/.memory and current .memory without whole-home crawl", () => {
    mkdirSync(join(fakeGlobalDir, "memories"), { recursive: true });
    const workspace = join(tmpDir, "workspace");
    const nested = join(workspace, "sub-a");
    const tooDeep = join(workspace, "sub-a", "deep-b", "deeper-c");
    mkdirSync(join(nested, ".memory", "memories"), { recursive: true });
    mkdirSync(join(tooDeep, ".memory", "memories"), { recursive: true });

    const discovered = discoverProjects({
      cwd: workspace,
      globalMemoryDir: fakeGlobalDir,
      scanRoots: [workspace],
      maxDepth: 1,
    });

    expect(discovered.some((d) => d.scope === "global")).toBe(true);
    expect(discovered.some((d) => d.path === nested)).toBe(true);
    // Depth 3 must NOT be discovered when maxDepth=1
    expect(discovered.some((d) => d.path === tooDeep)).toBe(false);
  });
});

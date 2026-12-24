import { describe, test, expect, afterEach } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import {
  collectUpgradeTargets,
  findWorkspaceLockOwner,
  getCurrentVersion,
  handleUpgradeCommand,
  parseJsonc,
  readLockedMusememoryVersion,
  readStoreSchemaVersionReadOnly,
  UPGRADE_PREV_VERSION_ENV,
  UPGRADE_REEXEC_ENV,
  UPGRADE_TARGET_VERSION_ENV,
  type UpgradeTargetResult,
} from "../src/cli/upgrade.ts";
import { addProjectToRegistry } from "../src/projects/registry.ts";
import { LATEST_SCHEMA_VERSION } from "../src/migrate.ts";
import type { MemoryPermissionsReport } from "../src/permissions.ts";

const hasAclTools =
  process.platform === "linux" &&
  spawnSync("getfacl", ["--version"], { encoding: "utf8" }).status === 0 &&
  spawnSync("setfacl", ["--version"], { encoding: "utf8" }).status === 0;
const aclTest = hasAclTools ? test : test.skip;

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    if (hasAclTools) {
      spawnSync("setfacl", ["-m", "u::rwx", root], { encoding: "utf8" });
      spawnSync("setfacl", ["-R", "-m", "u::rwX,m::rwX", root], { encoding: "utf8" });
    }
    rmSync(root, { recursive: true, force: true });
  }
});

function makeTemp(): string {
  const dir = mkdtempSync(join(tmpdir(), "muse-upgrade-unified-"));
  tempRoots.push(dir);
  return dir;
}

function makeFixture(root: string) {
  const home = join(root, "home");
  const globalMemoryDir = join(home, ".memory");
  const registryPath = join(home, ".config", "musememory", "projects.json");
  mkdirSync(home, { recursive: true });
  return {
    home,
    globalMemoryDir,
    registryPath,
    env: {
      HOME: home,
      MUSE_PROJECTS_REGISTRY: registryPath,
      PATH: process.env.PATH,
    } as Record<string, string | undefined>,
  };
}

function writeSyntheticBunLock(dir: string, version: string, extraPkg?: [string, string]): string {
  const extraLine = extraPkg
    ? `\n    "${extraPkg[0]}": ["${extraPkg[0]}@${extraPkg[1]}", "", {}, "sha512-extra"],`
    : "";
  const extraDep = extraPkg ? `\n        "${extraPkg[0]}": "${extraPkg[1]}",` : "";
  const content = `{
  // synthetic bun.lock with comments and trailing commas
  "lockfileVersion": 1,
  "configVersion": 1,
  "workspaces": {
    "": {
      "name": "fixture-app",
      "dependencies": {
        "musememory": "latest",${extraDep}
      },
    },
  },
  "packages": {
    "musememory": ["musememory@${version}", "", {}, "sha512-fake"],${extraLine}
  },
}
`;
  const lockPath = join(dir, "bun.lock");
  writeFileSync(lockPath, content, "utf8");
  return lockPath;
}

function createOldSchemaStore(memoryDir: string, version = 2): void {
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  writeFileSync(join(memoryDir, "CURRENT.md"), "# Active Constraints\n", "utf8");
  writeFileSync(join(memoryDir, "USER.md"), "# User\n", "utf8");
  const dbPath = join(memoryDir, "memory.db");
  const db = new Database(dbPath, { create: true });
  try {
    db.exec(`PRAGMA user_version = ${version}`);
  } finally {
    db.close();
  }
}

describe("unified musememory upgrade", () => {
  test("parseJsonc handles comments, trailing commas, and strings with slashes or braces", () => {
    const raw = `{
      // line comment
      "url": "https://example.com/a,}",
      /* block comment */
      "packages": {
        "musememory": ["musememory@3.6.0",],
      },
    }`;
    const parsed = parseJsonc(raw) as { url: string; packages: { musememory: string[] } };
    expect(parsed.url).toBe("https://example.com/a,}");
    expect(parsed.packages.musememory[0]).toBe("musememory@3.6.0");
  });

  test("default upgrade attempts global store and two project stores, reporting each and deduplicating", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const projA = join(root, "proj-a");
    const projB = join(root, "proj-b");
    mkdirSync(join(projA, ".memory", "memories"), { recursive: true });
    mkdirSync(join(projB, ".memory", "memories"), { recursive: true });
    mkdirSync(join(fx.globalMemoryDir, "memories"), { recursive: true });

    // Register projA and projB; also set cwd=projA to verify deduplication.
    addProjectToRegistry(projA, { name: "alpha", registryPath: fx.registryPath });
    addProjectToRegistry(projB, { name: "beta", registryPath: fx.registryPath });

    const targets = collectUpgradeTargets({
      cwd: projA,
      globalMemoryDir: fx.globalMemoryDir,
      registryPath: fx.registryPath,
      env: fx.env,
    });
    expect(targets.map((t) => t.name)).toEqual(["global", "alpha", "beta"]);

    let results: UpgradeTargetResult[] = [];
    const current = getCurrentVersion();
    const code = await handleUpgradeCommand(
      { positional: [], flags: {} },
      {
        cwd: projA,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: current,
        packageManager: "bun",
        getLatestVersion: async () => current,
        skipAgentConnect: true,
        onResults: (r) => {
          results = r;
        },
      },
    );

    expect(code).toBe(0);
    expect(results.map((r) => `${r.scope}:${r.name}`)).toEqual([
      "global:global",
      "project:alpha",
      "project:beta",
    ]);
    for (const r of results) {
      expect(["upgraded", "up to date"]).toContain(r.status);
      expect(r.schemaStatus).toBe("migrated");
      expect(r.schemaVersionAfter).toBe(LATEST_SCHEMA_VERSION);
    }

    // Running again should be idempotent ("up to date").
    let secondResults: UpgradeTargetResult[] = [];
    const secondCode = await handleUpgradeCommand(
      { positional: [], flags: {} },
      {
        cwd: projA,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: current,
        packageManager: "bun",
        getLatestVersion: async () => current,
        skipAgentConnect: true,
        onResults: (r) => {
          secondResults = r;
        },
      },
    );
    expect(secondCode).toBe(0);
    for (const r of secondResults) {
      expect(r.status).toBe("up to date");
      expect(r.schemaStatus).toBe("up to date");
    }
  });

  test("--global-only restricts upgrade to the global store", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const proj = join(root, "proj");
    mkdirSync(join(proj, ".memory", "memories"), { recursive: true });
    addProjectToRegistry(proj, { name: "alpha", registryPath: fx.registryPath });

    let results: UpgradeTargetResult[] = [];
    const current = getCurrentVersion();
    const code = await handleUpgradeCommand(
      { positional: [], flags: { "global-only": "true" } },
      {
        cwd: proj,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: current,
        packageManager: "bun",
        getLatestVersion: async () => current,
        skipAgentConnect: true,
        onResults: (r) => {
          results = r;
        },
      },
    );

    expect(code).toBe(0);
    expect(results).toHaveLength(1);
    expect(results[0]!.scope).toBe("global");
    expect(existsSync(join(proj, ".memory", "CURRENT.md"))).toBe(false);
  });

  test("refreshes stale Bun lockfile without unrelated dependency churn and deduplicates monorepo roots", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const mono = join(root, "mono");
    const pkgA = join(mono, "packages", "a");
    const pkgB = join(mono, "packages", "b");
    const unrelated = join(root, "unrelated");
    const noLock = join(root, "no-lock");
    const localSpec = join(root, "local-spec");

    mkdirSync(join(pkgA, ".memory", "memories"), { recursive: true });
    mkdirSync(join(pkgB, ".memory", "memories"), { recursive: true });
    mkdirSync(join(unrelated, ".memory", "memories"), { recursive: true });
    mkdirSync(join(noLock, ".memory", "memories"), { recursive: true });
    mkdirSync(join(localSpec, ".memory", "memories"), { recursive: true });
    mkdirSync(join(fx.globalMemoryDir, "memories"), { recursive: true });

    writeFileSync(
      join(mono, "package.json"),
      JSON.stringify({ name: "mono", workspaces: ["packages/*"], dependencies: { "other-lib": "1.2.3" } }, null, 2),
    );
    writeFileSync(
      join(pkgA, "package.json"),
      JSON.stringify({ name: "a", dependencies: { musememory: "latest" } }, null, 2),
    );
    writeFileSync(
      join(pkgB, "package.json"),
      JSON.stringify({ name: "b", dependencies: { musememory: "latest" } }, null, 2),
    );
    writeFileSync(
      join(unrelated, "package.json"),
      JSON.stringify({ name: "unrelated", dependencies: { zod: "^3.0.0" } }, null, 2),
    );
    writeSyntheticBunLock(mono, "3.6.0", ["other-lib", "1.2.3"]);
    writeSyntheticBunLock(unrelated, "3.6.0", ["zod", "3.23.0"]);
    writeFileSync(
      join(noLock, "package.json"),
      JSON.stringify({ name: "no-lock", dependencies: { musememory: "latest" } }, null, 2),
    );
    writeFileSync(
      join(localSpec, "package.json"),
      JSON.stringify({ name: "local-spec", dependencies: { musememory: "workspace:*" } }, null, 2),
    );
    writeSyntheticBunLock(localSpec, "3.6.0");

    // Non-registry spec is ignored.
    expect(findWorkspaceLockOwner(localSpec, fx.home)).toBeNull();
    // Unrelated project is ignored.
    expect(findWorkspaceLockOwner(unrelated, fx.home)).toBeNull();

    addProjectToRegistry(pkgA, { name: "pkg-a", registryPath: fx.registryPath });
    addProjectToRegistry(pkgB, { name: "pkg-b", registryPath: fx.registryPath });
    addProjectToRegistry(unrelated, { name: "unrelated", registryPath: fx.registryPath });
    addProjectToRegistry(noLock, { name: "no-lock", registryPath: fx.registryPath });
    addProjectToRegistry(localSpec, { name: "local-spec", registryPath: fx.registryPath });

    const lockCalls: Array<{ root: string; spec: string }> = [];
    let results: UpgradeTargetResult[] = [];
    const code = await handleUpgradeCommand(
      { positional: [], flags: {} },
      {
        cwd: pkgA,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        runLockfileUpdate: (wsRoot, spec) => {
          lockCalls.push({ root: wsRoot, spec });
          writeSyntheticBunLock(wsRoot, "3.7.0", ["other-lib", "1.2.3"]);
          return { status: 0 };
        },
        skipAgentConnect: true,
        onResults: (r) => {
          results = r;
        },
      },
    );

    expect(code).toBe(0);
    // Owning monorepo root lockfile refreshed exactly once.
    expect(lockCalls).toEqual([{ root: mono, spec: "musememory@latest" }]);
    expect(readLockedMusememoryVersion(join(mono, "bun.lock"), mono)).toBe("3.7.0");
    // Unrelated dependency preserved.
    const monoLock = parseJsonc(readFileSync(join(mono, "bun.lock"), "utf8")) as {
      packages: Record<string, string[]>;
    };
    expect(monoLock.packages["other-lib"]![0]).toBe("other-lib@1.2.3");
    // Project without lockfile did NOT get one created.
    expect(existsSync(join(noLock, "bun.lock"))).toBe(false);
    // Per-target statuses reported.
    expect(results.find((r) => r.name === "pkg-a")?.lockfileStatus).toBe("refreshed");
    expect(results.find((r) => r.name === "pkg-b")?.lockfileStatus).toBe("refreshed");
    expect(results.find((r) => r.name === "unrelated")?.lockfileStatus).toBe("not present");
    expect(results.find((r) => r.name === "no-lock")?.lockfileStatus).toBe("not present");
    expect(results.find((r) => r.name === "local-spec")?.lockfileStatus).toBe("not present");

    // Second run sees lockfile already current and makes zero update calls.
    lockCalls.length = 0;
    const secondCode = await handleUpgradeCommand(
      { positional: [], flags: {} },
      {
        cwd: pkgA,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        runLockfileUpdate: (wsRoot, spec) => {
          lockCalls.push({ root: wsRoot, spec });
          return { status: 0 };
        },
        skipAgentConnect: true,
        onResults: (r) => {
          results = r;
        },
      },
    );
    expect(secondCode).toBe(0);
    expect(lockCalls).toEqual([]);
    expect(results.find((r) => r.name === "pkg-a")?.lockfileStatus).toBe("already current");
  });

  test("ACL-blocked project fails with host remediation without touching files; healthy targets still succeed", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const blocked = join(root, "blocked-proj");
    const healthy = join(root, "healthy-proj");
    mkdirSync(join(blocked, ".memory", "memories"), { recursive: true });
    mkdirSync(join(healthy, ".memory", "memories"), { recursive: true });
    mkdirSync(join(fx.globalMemoryDir, "memories"), { recursive: true });

    const sentinel = join(blocked, ".memory", "CURRENT.md");
    writeFileSync(sentinel, "# original sentinel\n", "utf8");

    addProjectToRegistry(blocked, { name: "blocked", registryPath: fx.registryPath });
    addProjectToRegistry(healthy, { name: "healthy", registryPath: fx.registryPath });

    let repairAclCalled = false;
    let results: UpgradeTargetResult[] = [];
    const code = await handleUpgradeCommand(
      { positional: [], flags: {} },
      {
        cwd: healthy,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        skipAgentConnect: true,
        canRepairAclPath: () => false,
        repairAcl: () => {
          repairAclCalled = true;
          return { repaired: false, commandsRun: [], failed: [], unauthorizedPaths: [join(blocked, ".memory")] };
        },
        inspectPermissions: (dir): MemoryPermissionsReport => {
          if (dir === join(blocked, ".memory")) {
            return {
              ok: false,
              inspected: true,
              path: dir,
              currentUser: "openbot",
              issues: [
                {
                  path: dir,
                  kind: "acl_mask",
                  scope: "access",
                  message: `POSIX ACL mask on '${dir}' is ---, which masks user:999:rwx (effective ---); expected at least rwx.`,
                  fix: `setfacl -m m::rwx '${dir}'`,
                },
              ],
            };
          }
          return { ok: true, inspected: true, path: dir, currentUser: "openbot", issues: [] };
        },
        onResults: (r) => {
          results = r;
        },
      },
    );

    expect(code).toBe(1);
    expect(repairAclCalled).toBe(false);
    // Sentinel file left untouched.
    expect(readFileSync(sentinel, "utf8")).toBe("# original sentinel\n");

    const blockedRes = results.find((r) => r.name === "blocked")!;
    expect(blockedRes.status).toBe("failed");
    expect(blockedRes.errorKind).toBe("acl");
    expect(blockedRes.remediation).toContain("getfacl -p -n");
    expect(blockedRes.remediation).toContain("setfacl -m m::rwx");
    expect(blockedRes.remediation).toContain("setfacl -d -m m::rwx");
    expect(blockedRes.remediation).toContain("chmod");

    // Healthy targets still succeeded!
    expect(results.find((r) => r.name === "global")?.status).toBe("upgraded");
    expect(results.find((r) => r.name === "healthy")?.status).toBe("upgraded");

    // Source guarantee: upgrade.ts never invokes chmod or chown.
    const upgradeSrc = readFileSync(join(process.cwd(), "src/cli/upgrade.ts"), "utf8");
    expect(upgradeSrc).not.toMatch(/\b(chmodSync|chownSync|chmod\(|chown\()/);
  });

  aclTest("owner repair fixes a real POSIX ACL mask mismatch with setfacl and keeps named-user access effective", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const shared = join(root, "shared");
    const memDir = join(shared, ".memory");
    const identity = userInfo();
    mkdirSync(join(memDir, "memories"), { recursive: true });
    mkdirSync(join(fx.globalMemoryDir, "memories"), { recursive: true });

    // Apply shared ACL then simulate #512 damage (mask::--- hiding the named-user grant).
    spawnSync("setfacl", ["-m", `u:${identity.username}:rwx`, memDir], { encoding: "utf8" });
    spawnSync("setfacl", ["-d", "-m", `u::rwx,u:${identity.username}:rwx,g::---,m::rwx,o::---`, memDir], {
      encoding: "utf8",
    });
    spawnSync("setfacl", ["-m", "m::---", memDir], { encoding: "utf8" });

    const beforeAcl = spawnSync("getfacl", ["-p", "-n", "--", memDir], { encoding: "utf8" }).stdout;
    expect(beforeAcl).toContain("mask::---");

    addProjectToRegistry(shared, { name: "shared", registryPath: fx.registryPath });
    let results: UpgradeTargetResult[] = [];
    const code = await handleUpgradeCommand(
      { positional: [], flags: {} },
      {
        cwd: shared,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        skipAgentConnect: true,
        onResults: (r) => {
          results = r;
        },
      },
    );

    expect(code).toBe(0);
    const afterAcl = spawnSync("getfacl", ["-p", "-n", "--", memDir], { encoding: "utf8" }).stdout;
    expect(afterAcl).toContain("mask::rwx");
    expect(afterAcl).not.toContain("#effective:---");
    expect(afterAcl).toContain(`user:${identity.uid}:rwx`);
    expect(results.find((r) => r.name === "shared")?.status).toBe("upgraded");
  });

  test("missing registered project is reported as failed instead of silently dropped", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const ghost = join(root, "deleted-proj");
    mkdirSync(ghost, { recursive: true });
    mkdirSync(join(fx.globalMemoryDir, "memories"), { recursive: true });
    addProjectToRegistry(ghost, { name: "ghost", registryPath: fx.registryPath });
    rmSync(ghost, { recursive: true, force: true });

    let results: UpgradeTargetResult[] = [];
    const code = await handleUpgradeCommand(
      { positional: [], flags: {} },
      {
        cwd: root,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        skipAgentConnect: true,
        onResults: (r) => {
          results = r;
        },
      },
    );

    expect(code).toBe(1);
    const ghostRes = results.find((r) => r.name === "ghost")!;
    expect(ghostRes.status).toBe("failed");
    expect(ghostRes.errorKind).toBe("missing");
    expect(ghostRes.error).toContain(ghost);
    expect(results.find((r) => r.name === "global")?.status).toBe("upgraded");
  });

  test("--dry-run makes zero filesystem, lockfile, install, or agent-wiring changes", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const proj = join(root, "proj");
    mkdirSync(proj, { recursive: true });
    createOldSchemaStore(join(proj, ".memory"), 2);
    writeFileSync(
      join(proj, "package.json"),
      JSON.stringify({ name: "proj", dependencies: { musememory: "latest" } }, null, 2),
    );
    const lockPath = writeSyntheticBunLock(proj, "3.6.0");
    const lockBefore = readFileSync(lockPath, "utf8");
    addProjectToRegistry(proj, { name: "proj", registryPath: fx.registryPath });

    let globalUpgradeCalled = false;
    let lockUpdateCalled = false;
    let agentDryRunFlags: boolean[] = [];

    const code = await handleUpgradeCommand(
      { positional: [], flags: { "dry-run": "true" } },
      {
        cwd: proj,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.6.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        runGlobalUpgrade: () => {
          globalUpgradeCalled = true;
        },
        runLockfileUpdate: () => {
          lockUpdateCalled = true;
          return { status: 0 };
        },
        connectAgents: (isDry) => {
          agentDryRunFlags.push(isDry);
          return 0;
        },
      },
    );

    expect(code).toBe(0);
    expect(globalUpgradeCalled).toBe(false);
    expect(lockUpdateCalled).toBe(false);
    expect(agentDryRunFlags).toEqual([true]);
    expect(existsSync(fx.globalMemoryDir)).toBe(false);
    expect(readFileSync(lockPath, "utf8")).toBe(lockBefore);
    expect(readStoreSchemaVersionReadOnly(join(proj, ".memory")).version).toBe(2);
    // Read-only check must not create WAL/SHM sidecars.
    expect(existsSync(join(proj, ".memory", "memory.db-wal"))).toBe(false);
    expect(existsSync(join(proj, ".memory", "memory.db-shm"))).toBe(false);
  });

  test("--check --strict detects stale project lockfile and outdated schema without mutating stores", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const proj = join(root, "proj");
    mkdirSync(proj, { recursive: true });
    createOldSchemaStore(join(proj, ".memory"), 2);
    mkdirSync(join(fx.globalMemoryDir, "memories"), { recursive: true });
    writeFileSync(
      join(proj, "package.json"),
      JSON.stringify({ name: "proj", dependencies: { musememory: "latest" } }, null, 2),
    );
    writeSyntheticBunLock(proj, "3.6.0");
    addProjectToRegistry(proj, { name: "proj", registryPath: fx.registryPath });

    // CLI is already 3.7.0, but project lockfile (3.6.0) and schema (v2) are stale!
    const advisory = await handleUpgradeCommand(
      { positional: [], flags: { check: "true" } },
      {
        cwd: proj,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        skipAgentConnect: true,
      },
    );
    expect(advisory).toBe(0);

    let results: UpgradeTargetResult[] = [];
    const strict = await handleUpgradeCommand(
      { positional: [], flags: { check: "true", strict: "true" } },
      {
        cwd: proj,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        skipAgentConnect: true,
        onResults: (r) => {
          results = r;
        },
      },
    );
    expect(strict).toBe(1);
    const projRes = results.find((r) => r.name === "proj")!;
    expect(projRes.lockfileVersionBefore).toBe("3.6.0");
    expect(projRes.schemaStatus).toBe("outdated");
    expect(readStoreSchemaVersionReadOnly(join(proj, ".memory")).version).toBe(2);
    expect(existsSync(join(proj, ".memory", "memory.db-wal"))).toBe(false);
  });

  test("re-execs newly installed binary with recursion guard and never loops when MUSE_UPGRADE_REEXEC=1", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    mkdirSync(join(fx.globalMemoryDir, "memories"), { recursive: true });

    let globalCalls = 0;
    let spawnCalls: Array<{ bin: string; args: string[]; env: Record<string, string | undefined> }> = [];

    const firstCode = await handleUpgradeCommand(
      { positional: [], flags: { "global-only": "true" } },
      {
        cwd: root,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.6.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        runGlobalUpgrade: () => {
          globalCalls++;
        },
        resolveReexecBinary: () => "/fake/bin/musememory",
        spawnReexec: (bin, args, env) => {
          spawnCalls.push({ bin, args, env });
          return { status: 0 };
        },
        skipAgentConnect: true,
      },
    );

    expect(firstCode).toBe(0);
    expect(globalCalls).toBe(1);
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]!.bin).toBe("/fake/bin/musememory");
    expect(spawnCalls[0]!.args).toContain("--global-only");
    expect(spawnCalls[0]!.env[UPGRADE_REEXEC_ENV]).toBe("1");
    expect(spawnCalls[0]!.env[UPGRADE_PREV_VERSION_ENV]).toBe("3.6.0");
    expect(spawnCalls[0]!.env[UPGRADE_TARGET_VERSION_ENV]).toBe("3.7.0");

    // Inside the re-exec'd process, guard prevents both global reinstall and another re-exec!
    globalCalls = 0;
    spawnCalls = [];
    let reexecResults: UpgradeTargetResult[] = [];
    const secondCode = await handleUpgradeCommand(
      { positional: [], flags: { "global-only": "true" } },
      {
        cwd: root,
        env: {
          ...fx.env,
          [UPGRADE_REEXEC_ENV]: "1",
          [UPGRADE_PREV_VERSION_ENV]: "3.6.0",
          [UPGRADE_TARGET_VERSION_ENV]: "3.7.0",
        },
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        runGlobalUpgrade: () => {
          globalCalls++;
        },
        resolveReexecBinary: () => "/fake/bin/musememory",
        spawnReexec: (bin, args, env) => {
          spawnCalls.push({ bin, args, env });
          return { status: 0 };
        },
        skipAgentConnect: true,
        onResults: (r) => {
          reexecResults = r;
        },
      },
    );

    expect(secondCode).toBe(0);
    expect(globalCalls).toBe(0);
    expect(spawnCalls).toHaveLength(0);
    expect(reexecResults[0]!.cliVersionBefore).toBe("3.6.0");
    expect(reexecResults[0]!.cliVersionAfter).toBe("3.7.0");
    expect(reexecResults[0]!.status).toBe("upgraded");
  });

  test("fails target when lockfile remains older than latest after bun update", async () => {
    const root = makeTemp();
    const fx = makeFixture(root);
    const proj = join(root, "stuck");
    mkdirSync(join(proj, ".memory", "memories"), { recursive: true });
    mkdirSync(join(fx.globalMemoryDir, "memories"), { recursive: true });
    writeFileSync(
      join(proj, "package.json"),
      JSON.stringify({ name: "stuck", dependencies: { musememory: "latest" } }, null, 2),
    );
    writeSyntheticBunLock(proj, "3.6.0");
    addProjectToRegistry(proj, { name: "stuck", registryPath: fx.registryPath });

    let results: UpgradeTargetResult[] = [];
    const code = await handleUpgradeCommand(
      { positional: [], flags: {} },
      {
        cwd: proj,
        env: fx.env,
        globalMemoryDir: fx.globalMemoryDir,
        currentVersion: "3.7.0",
        packageManager: "bun",
        getLatestVersion: async () => "3.7.0",
        runLockfileUpdate: () => ({ status: 0 }), // Resolver exited 0 but left bun.lock at 3.6.0!
        skipAgentConnect: true,
        onResults: (r) => {
          results = r;
        },
      },
    );

    expect(code).toBe(1);
    const res = results.find((r) => r.name === "stuck")!;
    expect(res.lockfileStatus).toBe("failed");
    expect(res.errorKind).toBe("lockfile");
    expect(res.error).toContain("3.6.0");
  });
});

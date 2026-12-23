/**
 * POSIX ACL safety for shared stores (post-#512).
 *
 * `chmod 0700/0600` and restrictive creation modes rewrite the POSIX ACL mask,
 * which hides named-user grants on a shared multi-user store. These tests cover
 * the helpers, `doctor` diagnostics, and MCP error formatting. They are skipped
 * when `getfacl`/`setfacl` are unavailable.
 */
import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { findOrCreateProjectRoot } from "../src/root.ts";
import {
  diagnosePermissionError,
  formatMemoryAccessError,
  inspectAcl,
  inspectMemoryPermissions,
} from "../src/permissions.ts";
import { runDoctor, printDoctorReport } from "../src/doctor.ts";
import { createServer } from "../src/mcp.ts";
import { openDatabase } from "../src/sqlite.ts";
import { toolErrorFrom } from "../src/mcp/tool-result.ts";

const hasAclTools =
  process.platform === "linux" &&
  spawnSync("getfacl", ["--version"], { encoding: "utf8" }).status === 0 &&
  spawnSync("setfacl", ["--version"], { encoding: "utf8" }).status === 0;
const aclTest = hasAclTools ? test : test.skip;

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    // Restore access on intentionally denied roots before deleting the tree.
    spawnSync("setfacl", ["-m", "u::rwx", root], { encoding: "utf8" });
    spawnSync("setfacl", ["-R", "-m", "u::rwX,m::rwX", root], { encoding: "utf8" });
    rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "muse-perm-"));
  tempRoots.push(root);
  return root;
}

function setfacl(args: string[]): void {
  const res = spawnSync("setfacl", args, { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`setfacl ${args.join(" ")} failed: ${res.stderr || res.error?.message}`);
  }
}

function getfacl(path: string): string {
  const res = spawnSync("getfacl", ["-p", "-n", "--", path], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`getfacl ${path} failed: ${res.stderr || res.error?.message}`);
  }
  return res.stdout;
}

describe("POSIX ACL-safe store permissions", () => {
  aclTest("new directories and files preserve an inherited named-user ACL and default mask", () => {
    const root = makeRoot();
    const memoryDir = join(root, ".memory");
    const identity = userInfo();
    mkdirSync(memoryDir);
    setfacl(["-m", `u:${identity.username}:rwx`, memoryDir]);
    setfacl([
      "-d",
      "-m",
      `u::rwx,u:${identity.username}:rwx,g::---,m::rwx,o::---`,
      memoryDir,
    ]);

    const resolved = findOrCreateProjectRoot(root);
    expect(resolved.memoryDir).toBe(memoryDir);

    const report = inspectMemoryPermissions(memoryDir);
    expect(report.inspected).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);

    const memoriesAcl = getfacl(join(memoryDir, "memories"));
    expect(memoriesAcl).toContain(`user:${identity.uid}:rwx`);
    expect(memoriesAcl).toContain("mask::rwx");
    expect(memoriesAcl).toContain("default:mask::rwx");

    const currentAcl = getfacl(join(memoryDir, "CURRENT.md"));
    expect(currentAcl).toContain(`user:${identity.uid}:rwx`);
    expect(currentAcl).toContain("mask::rw-");

    const userAcl = getfacl(join(memoryDir, "USER.md"));
    expect(userAcl).toContain(`user:${identity.uid}:rwx`);
    expect(userAcl).toContain("mask::rw-");

    // The shared store kept its effective mask: the owner did not chmod it back.
    expect(inspectAcl(memoryDir).entries.some((entry) => entry.kind === "mask" && entry.perms === "rwx")).toBe(true);
  });

  aclTest("SQLite database and WAL sidecars are created with an effective ACL mask", () => {
    const root = makeRoot();
    const memoryDir = join(root, ".memory");
    const identity = userInfo();
    mkdirSync(memoryDir);
    setfacl(["-m", `u:${identity.username}:rwx`, memoryDir]);
    setfacl([
      "-d",
      "-m",
      `u::rwx,u:${identity.username}:rwx,g::---,m::rwx,o::---`,
      memoryDir,
    ]);

    const dbPath = join(memoryDir, "memory.db");
    const db = openDatabase(dbPath);
    try {
      db.exec("CREATE TABLE IF NOT EXISTS acl_probe (x TEXT)");
      db.run("INSERT INTO acl_probe(x) VALUES (?)", ["ok"]);
      expect(db.query<{ x: string }>("SELECT x FROM acl_probe").all()[0]?.x).toBe("ok");

      for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
        const acl = getfacl(path);
        expect(acl).toContain(`user:${identity.uid}:rwx`);
        expect(acl).toContain("mask::rw-");
      }
    } finally {
      db.close();
    }

    // Reopen after the clean close removed the sidecars; they must be recreated
    // with the same ACL-compatible mask before SQLite touches them.
    const reopened = openDatabase(dbPath);
    try {
      reopened.run("INSERT INTO acl_probe(x) VALUES (?)", ["again"]);
      expect(getfacl(dbPath)).toContain("mask::rw-");
      expect(getfacl(`${dbPath}-wal`)).toContain("mask::rw-");
    } finally {
      reopened.close();
    }
  });

  aclTest("permission failures report the exact path, ACL mismatch and safe setfacl fix", () => {
    const root = makeRoot();
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const currentPath = join(memoryDir, "CURRENT.md");
    writeFileSync(currentPath, "# Active Project Constraints\n");
    const identity = userInfo();
    setfacl(["-m", `u:${identity.username}:rwx`, memoryDir, join(memoryDir, "memories")]);
    setfacl(["-m", `u:${identity.username}:rw`, currentPath]);
    setfacl(["-R", "-m", "m::---", memoryDir]);

    const failingPath = join(memoryDir, "memories");
    const err = Object.assign(
      new Error(`EACCES: permission denied, mkdir '${failingPath}'`),
      { code: "EACCES", path: failingPath },
    );

    const diagnosis = diagnosePermissionError(err, memoryDir);
    expect(diagnosis).not.toBeNull();
    expect(diagnosis!.failedPath).toBe(failingPath);
    expect(diagnosis!.issues.some((issue) => issue.kind === "acl_mask" && issue.path === memoryDir)).toBe(true);
    expect(diagnosis!.issues.some((issue) => issue.kind === "acl_mask" && issue.path === currentPath)).toBe(true);

    const message = formatMemoryAccessError(err, memoryDir)!;
    expect(message).toContain(`Failing path: ${failingPath}`);
    expect(message).toContain("POSIX ACL mask");
    expect(message).toContain(`setfacl -m m::rwx '${memoryDir}'`);
    expect(message).toContain(`setfacl -m m::rw- '${currentPath}'`);
    expect(message).toContain("do not run 'chmod 0700'");

    const toolError = toolErrorFrom(err, memoryDir);
    expect(toolError.isError).toBe(true);
    expect(toolError.content[0].text).toBe(message);

    expect(formatMemoryAccessError(Object.assign(new Error("ENOENT: missing"), { code: "ENOENT" }), memoryDir)).toBeNull();
  });

  aclTest("doctor reports ACL mask mismatches with a safe fix and nonzero status", async () => {
    const root = makeRoot();
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    writeFileSync(join(memoryDir, "CURRENT.md"), "# Active Project Constraints\n");
    const identity = userInfo();
    setfacl(["-m", `u:${identity.username}:rwx`, memoryDir, join(memoryDir, "memories")]);
    setfacl(["-m", `u:${identity.username}:rw`, join(memoryDir, "CURRENT.md")]);
    setfacl(["-R", "-m", "m::---", memoryDir]);

    const report = await runDoctor(root);
    expect(report.permissions.ok).toBe(false);
    expect(report.permissions.path).toBe(memoryDir);
    expect(report.permissions.issues.some((issue) => issue.kind === "acl_mask" && issue.path === memoryDir)).toBe(true);
    expect(report.permissions.safeFix ?? "").not.toMatch(/\bchmod\b/);
    expect(report.permissions.safeFix ?? "").toContain("setfacl");

    const logs: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => logs.push(args.join(" "));
    try {
      printDoctorReport(report);
    } finally {
      console.log = original;
    }
    const output = logs.join("\n");
    expect(output).toContain("[PERMISSIONS]");
    expect(output).toContain(memoryDir);
    expect(output).toContain("setfacl");
  });

  aclTest("doctor survives a store the current user cannot traverse and explains the denial", async () => {
    const root = makeRoot();
    const memoryDir = join(root, ".memory");
    const identity = userInfo();
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    setfacl(["-m", `u:${identity.username}:rwx`, memoryDir]);
    setfacl(["-m", "u::---,m::---", memoryDir]);

    const report = await runDoctor(root);
    expect(report.storage.path).toBe(memoryDir);
    expect(report.permissions.ok).toBe(false);
    expect(report.permissions.issues.length).toBeGreaterThan(0);
    expect(report.permissions.issues.some((issue) => issue.path === memoryDir)).toBe(true);
    expect(report.permissions.safeFix ?? "").toContain(memoryDir);
    expect(report.validation.valid).toBe(false);
  });

  aclTest("MCP server creation surfaces an actionable store permission error", () => {
    const root = makeRoot();
    const memoryDir = join(root, ".memory");
    const identity = userInfo();
    mkdirSync(memoryDir);
    setfacl(["-m", `u:${identity.username}:rwx`, memoryDir]);
    setfacl(["-m", "u::---,m::---", memoryDir]);

    let thrown: unknown;
    try {
      createServer(root);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toContain("Permission denied accessing the musememory store");
    expect(message).toContain(memoryDir);
    expect(message).toContain("setfacl");
    expect(message).toContain("getfacl -p");
  });
});

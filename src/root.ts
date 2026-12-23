import { existsSync, readdirSync } from "node:fs";
import { dirname, join, parse, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { initUserProfile, userFilePath } from "./user.ts";
import { ensureWikiStructure } from "./wiki/index.ts";
import {
  enforcePrivateModeSync,
  ensurePrivateDirSync,
  writePrivateFileSync,
} from "./permissions.ts";

export type MarkerKind = "memory" | "git" | "global" | "env" | "auto" | null;

/** Recognized memory storage directory names. */
const MEMORY_DIR_NAMES = [".memory", ".musememory", ".muse-memory"] as const;

/** True when path points at a memory storage dir (.memory/.musememory/.muse-memory suffix). */
function isMemoryDirPath(path: string): boolean {
  return MEMORY_DIR_NAMES.some((n) => path.endsWith(n));
}

/** Workspace root for a memory dir path (its parent); non-memory paths returned unchanged. */
export function workspaceRootFor(memoryDir: string): string {
  return isMemoryDirPath(memoryDir) ? dirname(memoryDir) : memoryDir;
}

export interface RootResult {
  root: string | null;
  marker: MarkerKind;
  memoryDirName?: string;
}

export interface ResolveOptions {
  global?: boolean;
}

/**
 * Returns the global memory system directory (~/.memory or $MEMORY_DIR / $MUSEMEMORY_DIR).
 */
export function getGlobalMemoryDir(): string {
  const customGlobal = process.env.MUSEMEMORY_GLOBAL_DIR || process.env.MEMORY_GLOBAL_DIR;
  if (customGlobal) return customGlobal;
  const custom = process.env.MEMORY_DIR || process.env.MUSEMEMORY_DIR;
  if (custom) return custom;
  const home = process.env.HOME || process.env.USERPROFILE || homedir();
  return join(home, ".memory");
}

/**
 * Create the memory directory tree, or tighten one that already exists.
 *
 * #512: this used plain `mkdirSync(..., { recursive: true })` and a default
 * `writeFileSync`, so a fresh store landed at 0755/0644 — on a shared host any
 * other user could read the constraints, decisions and audit actors inside it.
 *
 * The permission helpers keep that 0700/0600 default for an unshared store
 * while preserving POSIX ACLs: on an ACL-enabled directory `chmod`/`mode:0700`
 * rewrites the ACL mask and hides named-user grants. New entries under a
 * parent with a default ACL inherit it with an effective mask instead.
 */
function ensureMemoryDirectory(memoryDir: string): void {
  const memoriesDir = join(memoryDir, "memories");
  ensurePrivateDirSync(memoryDir);
  ensurePrivateDirSync(memoriesDir);

  const currentPath = join(memoryDir, "CURRENT.md");
  if (!existsSync(currentPath)) {
    writePrivateFileSync(currentPath, "# Active Project Constraints\n", { encoding: "utf8" });
  } else {
    enforcePrivateModeSync(currentPath, 0o600);
  }

  // Ensure USER.md exists (local points to global; global creates default developer template)
  const uPath = userFilePath(memoryDir);
  if (!existsSync(uPath)) {
    const isGlobal = memoryDir === getGlobalMemoryDir();
    initUserProfile(memoryDir, "developer", false, !isGlobal);
  }

  // Ensure wiki directory structure exists
  ensureWikiStructure(memoryDir);
}

/**
 * Hierarchical upward scan from startDir:
 * 1. If options.global is true -> global ~/.memory
 * 2. If $MEMORY_DIR or $MUSEMEMORY_DIR is set -> custom path
 * 3. Nearest ancestor dir containing `.memory/` (or `.musememory/`, `.muse-memory/`) wins
 * 4. Else nearest containing `.git/` (defaults to `.memory/` inside it)
 * 5. Else null
 */
export function findProjectRoot(startDir: string, options: ResolveOptions = {}): RootResult {
  if (options.global) {
    const gDir = getGlobalMemoryDir();
    return { root: gDir, marker: "global", memoryDirName: "" };
  }

  const envDir = process.env.MEMORY_DIR || process.env.MUSEMEMORY_DIR;
  if (envDir) {
    return { root: envDir, marker: "env", memoryDirName: "" };
  }

  // T-449: never treat the user's home directory (or anything above it) as a
  // project root. The global store lives at ~/.memory, so an upward scan from
  // a temp dir beneath $HOME would otherwise adopt the global store.
  const ancestors = projectCandidateChain(startDir);
  for (const dir of ancestors) {
    if (existsSync(join(dir, ".memory"))) return { root: dir, marker: "memory", memoryDirName: ".memory" };
    if (existsSync(join(dir, ".musememory"))) return { root: dir, marker: "memory", memoryDirName: ".musememory" };
    if (existsSync(join(dir, ".muse-memory"))) return { root: dir, marker: "memory", memoryDirName: ".muse-memory" };
  }
  for (const dir of ancestors) {
    if (existsSync(join(dir, ".git"))) {
      let dirName = ".memory";
      if (existsSync(join(dir, ".musememory"))) dirName = ".musememory";
      else if (existsSync(join(dir, ".muse-memory"))) dirName = ".muse-memory";
      return { root: dir, marker: "git", memoryDirName: dirName };
    }
  }
  return { root: null, marker: null };
}

/**
 * Resolve the project root and memory directory path without creating or
 * tightening anything. Safe for diagnostics and error fallbacks on stores the
 * current user cannot access.
 */
export function resolveMemoryRoot(
  startDir: string,
  options: ResolveOptions = {},
): { root: string; memoryDir: string; marker: MarkerKind } {
  if (options.global) {
    const globalDir = getGlobalMemoryDir();
    return { root: globalDir, memoryDir: globalDir, marker: "global" };
  }

  const res = findProjectRoot(startDir, options);
  if (res.marker === "env" || res.marker === "global") {
    const memoryDir = res.root!;
    return { root: memoryDir, memoryDir, marker: res.marker };
  }

  const root = res.root ?? startDir;
  const memoryDirName =
    res.memoryDirName ?? MEMORY_DIR_NAMES.find((n) => existsSync(join(root, n))) ?? ".memory";
  return { root, memoryDir: join(root, memoryDirName), marker: res.marker ?? "auto" };
}

/**
 * Resolve project root or automatically initialize `.memory/` (and CURRENT.md) in startDir (or global) if none found.
 */
export function findOrCreateProjectRoot(
  startDir: string,
  options: ResolveOptions = {},
): { root: string; memoryDir: string; marker: MarkerKind } {
  const resolved = resolveMemoryRoot(startDir, options);
  ensureMemoryDirectory(resolved.memoryDir);
  return resolved;
}

function projectCandidateChain(startDir: string): string[] {
  const home = resolve(process.env.HOME || process.env.USERPROFILE || homedir());
  const root = parse(home).root;
  return ancestorChain(startDir).filter((dir) => {
    const resolved = resolve(dir);
    if (resolved === root) return false;
    if (resolved === home) return false;
    // resolved is an ancestor of home (e.g. /home on POSIX).
    if (home.startsWith(resolved + sep)) return false;
    return true;
  });
}

function ancestorChain(startDir: string): string[] {
  const chain: string[] = [];
  let dir = startDir;
  for (;;) {
    chain.push(dir);
    const parent = join(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return chain;
}

/**
 * Convenience helper resolving active memory directory.
 */
export function resolveMemoryDir(options: { global?: boolean; root?: string } = {}): string {
  return findOrCreateProjectRoot(options.root || process.cwd(), options).memoryDir;
}

/**
 * T-153: Resolve SQLite database path for a given tenant or team in a memory directory.
 * Maps 'team' to 'team.db', custom tenants to 'tenant_<id>.db', and default to 'memory.db'.
 */
export function resolveTenantDbPath(memoryDir: string, tenantId?: string): string {
  if (!tenantId || tenantId === "default") return join(memoryDir, "memory.db");
  if (tenantId === "team") return join(memoryDir, "team.db");
  const normalized = tenantId.startsWith("tenant_") ? tenantId : `tenant_${tenantId}`;
  return join(memoryDir, normalized.endsWith(".db") ? normalized : `${normalized}.db`);
}

/**
 * T-153: Returns true if filename is a recognized database file (memory.db, team.db, or tenant_*.db).
 */
export function isTenantDb(filename: string): boolean {
  return filename === "memory.db" || filename === "team.db" || /^tenant_[a-zA-Z0-9_-]+\.db$/.test(filename);
}

/**
 * T-153: List all tenant and team databases present in a memory directory.
 */
export function listTenantDatabases(memoryDir: string): string[] {
  if (!existsSync(memoryDir)) return [];
  try {
    const files = readdirSync(memoryDir);
    return files.filter(isTenantDb);
  } catch {
    return [];
  }
}


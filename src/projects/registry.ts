import { existsSync, lstatSync, readdirSync, realpathSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { findProjectRoot, getGlobalMemoryDir } from "../root.ts";
import { ensurePrivateDirSync, writePrivateFileSync } from "../permissions.ts";

export interface RegisteredProject {
  name: string;
  path: string;
  memoryDir: string;
  scope: "global" | "project";
  addedAt: string;
}

export interface ProjectsRegistry {
  version: 1;
  projects: RegisteredProject[];
}

export interface ProjectListEntry {
  name: string;
  path: string;
  memoryDir: string;
  scope: "global" | "project";
  registered: boolean;
  discovered: boolean;
  status: "ready" | "missing" | "unreadable";
  memoryCount: number;
  error?: string;
}

const MEMORY_DIR_NAMES = [".memory", ".musememory", ".muse-memory"] as const;
const MAX_SCAN_DIRS = 200;
const MAX_SCAN_DEPTH = 2;

export function resolveProjectsRegistryPath(env: Record<string, string | undefined> = process.env): string {
  if (env.MUSE_PROJECTS_REGISTRY?.trim()) {
    return resolve(env.MUSE_PROJECTS_REGISTRY.trim());
  }
  const home = env.HOME || env.USERPROFILE || homedir();
  const configRoot = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(configRoot, "musememory", "projects.json");
}

export function loadProjectsRegistry(registryPath: string = resolveProjectsRegistryPath()): ProjectsRegistry {
  if (!existsSync(registryPath)) {
    return { version: 1, projects: [] };
  }
  try {
    const raw = readFileSync(registryPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<ProjectsRegistry>;
    const projects = Array.isArray(parsed.projects)
      ? parsed.projects.filter(
          (p): p is RegisteredProject =>
            Boolean(p && typeof p.name === "string" && typeof p.path === "string" && typeof p.memoryDir === "string"),
        )
      : [];
    return { version: 1, projects };
  } catch {
    return { version: 1, projects: [] };
  }
}

export function saveProjectsRegistry(
  registry: ProjectsRegistry,
  registryPath: string = resolveProjectsRegistryPath(),
): void {
  const dir = dirname(registryPath);
  ensurePrivateDirSync(dir);
  writePrivateFileSync(registryPath, JSON.stringify(registry, null, 2) + "\n", { encoding: "utf8" });
}

function isAccessError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "EACCES" || code === "EPERM";
}

function canonicalPathKey(targetPath: string): string {
  const resolved = resolve(targetPath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Read-only store inspection: never creates `.memory/` or opens SQLite.
 */
export function inspectProjectStore(
  memoryDir: string,
): { status: "ready" | "missing" | "unreadable"; memoryCount: number; error?: string } {
  try {
    lstatSync(memoryDir);
  } catch (err) {
    if (isAccessError(err)) {
      return {
        status: "unreadable",
        memoryCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return { status: "missing", memoryCount: 0 };
  }

  // Verify the store root itself can be listed before inspecting memories/.
  try {
    readdirSync(memoryDir);
  } catch (err) {
    if (isAccessError(err)) {
      return {
        status: "unreadable",
        memoryCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const memoriesDir = join(memoryDir, "memories");
  try {
    lstatSync(memoriesDir);
  } catch (err) {
    if (isAccessError(err)) {
      return {
        status: "unreadable",
        memoryCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return { status: "ready", memoryCount: 0 };
  }

  try {
    const entries = readdirSync(memoriesDir);
    const count = entries.filter((f) => f.endsWith(".yaml") || f.endsWith(".yml")).length;
    return { status: "ready", memoryCount: count };
  } catch (err) {
    if (isAccessError(err)) {
      return {
        status: "unreadable",
        memoryCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return { status: "ready", memoryCount: 0 };
  }
}

function resolveProjectPaths(targetPath: string): { path: string; memoryDir: string; defaultName: string } {
  const resolved = resolve(targetPath);
  const base = basename(resolved);
  if ((MEMORY_DIR_NAMES as readonly string[]).includes(base)) {
    const parent = dirname(resolved);
    return { path: parent, memoryDir: resolved, defaultName: basename(parent) || "project" };
  }
  const existingMem = MEMORY_DIR_NAMES.map((n) => join(resolved, n)).find((p) => existsSync(p));
  const memoryDir = existingMem ?? join(resolved, ".memory");
  return { path: resolved, memoryDir, defaultName: base || "project" };
}

export function addProjectToRegistry(
  targetPath: string,
  options: { name?: string; registryPath?: string } = {},
): RegisteredProject {
  const resolvedTarget = resolve(targetPath);
  if (!existsSync(resolvedTarget)) {
    throw new Error(`Project path does not exist: ${resolvedTarget}`);
  }
  const registryPath = options.registryPath ?? resolveProjectsRegistryPath();
  const reg = loadProjectsRegistry(registryPath);
  const { path, memoryDir, defaultName } = resolveProjectPaths(resolvedTarget);
  const name = options.name?.trim() || defaultName;
  const globalDir = resolve(getGlobalMemoryDir());
  const scope: "global" | "project" = resolve(memoryDir) === globalDir ? "global" : "project";

  const entry: RegisteredProject = {
    name: scope === "global" && !options.name ? "global" : name,
    path,
    memoryDir,
    scope,
    addedAt: new Date().toISOString(),
  };

  const existingIdx = reg.projects.findIndex((p) => resolve(p.memoryDir) === resolve(memoryDir));
  if (existingIdx >= 0) {
    reg.projects[existingIdx] = entry;
  } else {
    reg.projects.push(entry);
  }
  saveProjectsRegistry(reg, registryPath);
  return entry;
}

export function removeProjectFromRegistry(
  nameOrPath: string,
  options: { registryPath?: string } = {},
): { removed: boolean; project?: RegisteredProject } {
  const registryPath = options.registryPath ?? resolveProjectsRegistryPath();
  const reg = loadProjectsRegistry(registryPath);
  const needle = nameOrPath.trim();
  const resolvedNeedle = resolve(needle);

  const idx = reg.projects.findIndex(
    (p) =>
      p.name === needle ||
      resolve(p.path) === resolvedNeedle ||
      resolve(p.memoryDir) === resolvedNeedle,
  );
  if (idx === -1) {
    return { removed: false };
  }
  const [removed] = reg.projects.splice(idx, 1);
  saveProjectsRegistry(reg, registryPath);
  return { removed: true, project: removed };
}

/**
 * Bounded discovery: inspects global `~/.memory`, current `cwd` `.memory`, and
 * optional explicit `scanRoots` up to `maxDepth` (hard-capped at 2).
 * Never crawls `$HOME` directly. Never creates `.memory/` directories.
 */
export function discoverProjects(options: {
  cwd?: string;
  globalMemoryDir?: string;
  scanRoots?: string[];
  maxDepth?: number;
} = {}): Array<{ name: string; path: string; memoryDir: string; scope: "global" | "project" }> {
  const found: Array<{ name: string; path: string; memoryDir: string; scope: "global" | "project" }> = [];
  const seen = new Set<string>();
  const homeResolved = resolve(process.env.HOME || process.env.USERPROFILE || homedir());

  const pushUnique = (item: { name: string; path: string; memoryDir: string; scope: "global" | "project" }) => {
    const key = resolve(item.memoryDir);
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ ...item, memoryDir: key, path: resolve(item.path) });
  };

  // 1. Global ~/.memory
  const globalDir = resolve(options.globalMemoryDir ?? getGlobalMemoryDir());
  if (existsSync(globalDir)) {
    pushUnique({
      name: "global",
      path: dirname(globalDir),
      memoryDir: globalDir,
      scope: "global",
    });
  }

  // 2. Current workspace .memory (without creating one)
  const cwd = resolve(options.cwd ?? process.cwd());
  const rootHit = findProjectRoot(cwd);
  if (rootHit.marker === "memory" && rootHit.root && rootHit.memoryDirName) {
    const memDir = join(rootHit.root, rootHit.memoryDirName);
    if (existsSync(memDir)) {
      pushUnique({
        name: basename(rootHit.root) || "current",
        path: rootHit.root,
        memoryDir: memDir,
        scope: "project",
      });
    }
  } else {
    for (const memName of MEMORY_DIR_NAMES) {
      const memDir = join(cwd, memName);
      if (existsSync(memDir)) {
        pushUnique({
          name: basename(cwd) || "current",
          path: cwd,
          memoryDir: memDir,
          scope: "project",
        });
        break;
      }
    }
  }

  // 3. Optional bounded scan over explicit roots (never whole-home crawl)
  const depthCap = Math.min(MAX_SCAN_DEPTH, Math.max(0, options.maxDepth ?? 1));
  let visited = 0;
  const skipNames = new Set(["node_modules", ".git", "dist", ".astro", ".memory", ".musememory", ".muse-memory"]);

  const scanDir = (dir: string, depth: number) => {
    if (visited >= MAX_SCAN_DIRS || depth > depthCap) return;
    const resolvedDir = resolve(dir);
    if (resolvedDir === homeResolved || resolvedDir === "/") return;
    visited++;

    for (const memName of MEMORY_DIR_NAMES) {
      const candidate = join(resolvedDir, memName);
      if (existsSync(candidate)) {
        pushUnique({
          name: basename(resolvedDir) || "project",
          path: resolvedDir,
          memoryDir: candidate,
          scope: "project",
        });
        break;
      }
    }

    if (depth === depthCap) return;
    let entries: string[];
    try {
      entries = readdirSync(resolvedDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (visited >= MAX_SCAN_DIRS) break;
      if (entry.startsWith(".") || skipNames.has(entry)) continue;
      const full = join(resolvedDir, entry);
      try {
        if (statSync(full).isDirectory()) {
          scanDir(full, depth + 1);
        }
      } catch {}
    }
  };

  for (const root of options.scanRoots ?? []) {
    scanDir(root, 0);
  }

  return found;
}

export function listProjects(options: {
  cwd?: string;
  globalMemoryDir?: string;
  registryPath?: string;
  scanRoots?: string[];
  discover?: boolean;
} = {}): ProjectListEntry[] {
  const reg = loadProjectsRegistry(options.registryPath);
  const byMemoryDir = new Map<string, ProjectListEntry>();

  for (const p of reg.projects) {
    const resolvedDir = resolve(p.memoryDir);
    const key = canonicalPathKey(resolvedDir);
    const stats = inspectProjectStore(resolvedDir);
    byMemoryDir.set(key, {
      name: p.name,
      path: resolve(p.path),
      memoryDir: resolvedDir,
      scope: p.scope,
      registered: true,
      discovered: false,
      status: stats.status,
      memoryCount: stats.memoryCount,
      ...(stats.error ? { error: stats.error } : {}),
    });
  }

  if (options.discover !== false) {
    const discovered = discoverProjects({
      cwd: options.cwd,
      globalMemoryDir: options.globalMemoryDir,
      scanRoots: options.scanRoots,
    });
    for (const d of discovered) {
      const resolvedDir = resolve(d.memoryDir);
      const key = canonicalPathKey(resolvedDir);
      const existing = byMemoryDir.get(key);
      if (existing) {
        existing.discovered = true;
      } else {
        const stats = inspectProjectStore(resolvedDir);
        byMemoryDir.set(key, {
          name: d.name,
          path: d.path,
          memoryDir: resolvedDir,
          scope: d.scope,
          registered: false,
          discovered: true,
          status: stats.status,
          memoryCount: stats.memoryCount,
          ...(stats.error ? { error: stats.error } : {}),
        });
      }
    }
  }

  return [...byMemoryDir.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveRegisteredOrDiscoveredProject(
  target: string,
  options: Parameters<typeof listProjects>[0] = {},
): ProjectListEntry | null {
  const needle = target.trim();
  const resolvedNeedle = resolve(needle);
  const items = listProjects(options);
  return (
    items.find(
      (p) =>
        p.name === needle ||
        resolve(p.path) === resolvedNeedle ||
        resolve(p.memoryDir) === resolvedNeedle,
    ) ?? null
  );
}

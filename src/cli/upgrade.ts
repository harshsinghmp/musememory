import { execSync, execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import pkg from "../../package.json" with { type: "json" };
import { resolveMemoryDir } from "../root.ts";
import { initUserProfile, userFilePath } from "../user.ts";
import { connectAgent } from "../connect.ts";
import { indexGraph } from "../graph.ts";
import { installGitHook } from "../hook.ts";
import { scanSecrets } from "../secrets.ts";
import { openStore, getStorageLayout } from "../store.ts";
import { getSchemaVersion, LATEST_SCHEMA_VERSION } from "../migrate.ts";
import {
  loadProjectsRegistry,
  discoverProjects,
  resolveProjectsRegistryPath,
} from "../projects/registry.ts";
import {
  canRepairAcl,
  diagnosePermissionError,
  ensurePrivateDirSync,
  formatAclRemediation,
  inspectMemoryPermissions,
  isAclIssueReport,
  isPermissionError,
  repairAclMasksSync,
  writePrivateFileSync,
  type AclRepairResult,
  type MemoryPermissionsReport,
} from "../permissions.ts";
import { type ParsedArgs } from "./shared.ts";

export const UPGRADE_REEXEC_ENV = "MUSE_UPGRADE_REEXEC";
export const UPGRADE_PREV_VERSION_ENV = "MUSE_UPGRADE_PREV_VERSION";
export const UPGRADE_TARGET_VERSION_ENV = "MUSE_UPGRADE_TARGET_VERSION";

export interface UpgradeMilestone {
  stage: string;
  description: string;
  level: number;
}

export interface UpgradeStep {
  title: string;
  level: number;
  action: () => Promise<void> | void;
}

export type LockfileStatus =
  | "refreshed"
  | "already current"
  | "removed"
  | "not present"
  | "failed"
  | "skipped";

export type TargetStatus = "upgraded" | "up to date" | "skipped" | "failed";

export type TargetErrorKind =
  | "acl"
  | "missing"
  | "permission"
  | "lockfile"
  | "schema"
  | "secrets"
  | "package"
  | "other";

export type SchemaStatus =
  | "up to date"
  | "migrated"
  | "outdated"
  | "missing"
  | "unreadable"
  | "skipped"
  | "n/a";

export interface UpgradeTarget {
  scope: "global" | "project";
  name: string;
  path: string;
  memoryDir: string;
  registered: boolean;
  discovered: boolean;
  createStoreIfMissing: boolean;
}

export interface UpgradeTargetResult {
  scope: "global" | "project";
  name: string;
  path: string;
  memoryDir: string;
  registered: boolean;
  cliVersionBefore: string;
  cliVersionAfter: string;
  schemaVersionBefore: number | null;
  schemaVersionAfter: number | null;
  schemaStatus: SchemaStatus;
  lockfileStatus: LockfileStatus;
  lockfilePath?: string;
  lockfileVersionBefore?: string | null;
  lockfileVersionAfter?: string | null;
  status: TargetStatus;
  errorKind?: TargetErrorKind;
  error?: string;
  remediation?: string;
  actionsTaken: string[];
}

export interface RepairOptions {
  workspaceRoot?: string;
  memoryDir?: string;
  global?: boolean;
  skipAgentConnect?: boolean;
  dryRun?: boolean;
  createIfMissing?: boolean;
  autoRepairAcl?: boolean;
  inspectPermissions?: (memoryDir: string) => MemoryPermissionsReport;
  repairAcl?: (memoryDir: string) => AclRepairResult;
}

export interface RepairResult {
  repaired: boolean;
  actionsTaken: string[];
  agentsConnected: number;
  memoryDir: string;
  errors?: string[];
  errorKind?: TargetErrorKind;
  remediation?: string;
  schemaVersionBefore?: number | null;
  schemaVersionAfter?: number | null;
  schemaStatus?: SchemaStatus;
  permissionReport?: MemoryPermissionsReport;
  aclRepaired?: boolean;
}

export interface UpgradeRuntimeOverrides {
  cwd?: string;
  env?: Record<string, string | undefined>;
  globalMemoryDir?: string;
  currentVersion?: string;
  packageManager?: "bun" | "npm" | "pnpm" | "yarn";
  getLatestVersion?: () => Promise<string | null>;
  runGlobalUpgrade?: (
    pm: "bun" | "npm" | "pnpm" | "yarn",
    targetVersion: string | undefined,
    dryRun: boolean,
  ) => void;
  runLockfileUpdate?: (
    workspaceRoot: string,
    targetSpec: string,
    pm: "bun" | "npm" | "pnpm" | "yarn",
  ) => { status: number | null; stdout?: string; stderr?: string; error?: Error };
  resolveReexecBinary?: (pm: "bun" | "npm" | "pnpm" | "yarn") => string | null;
  spawnReexec?: (
    bin: string,
    args: string[],
    env: Record<string, string | undefined>,
  ) => { status: number | null; error?: Error };
  inspectPermissions?: (memoryDir: string) => MemoryPermissionsReport;
  repairAcl?: (memoryDir: string) => AclRepairResult;
  canRepairAclPath?: (path: string) => boolean;
  connectAgents?: (dryRun: boolean) => number;
  skipAgentConnect?: boolean;
  onResults?: (results: UpgradeTargetResult[]) => void;
}

export interface PandaProgressOptions {
  panda?: string | string[];
  trailChar?: string;
  trackChar?: string;
  target?: string;
  frame?: number;
}

export interface PandaLoaderOptions {
  title?: string;
  width?: number;
  isTTY?: boolean;
  stream?: NodeJS.WritableStream;
  fps?: number;
  target?: string;
  panda?: string | string[];
  trailChar?: string;
  trackChar?: string;
  tickIntervalMs?: number;
}

export interface PandaLoaderResult {
  success: boolean;
  failedSteps: Array<{ step: UpgradeStep; error: any }>;
}

const DEFAULT_PANDA_FRAMES = [
  "ʕ•ᴥ•ʔ",
  "ʕ •ᴥ•ʔ",
  "ʕ-ᴥ-ʔ",
  "ʕ•ᴥ•ʔﾉ",
];

const NON_REGISTRY_SPEC_PREFIXES = [
  "workspace:",
  "file:",
  "link:",
  "portal:",
  "git:",
  "git+",
  "http:",
  "https:",
  "github:",
  "gitlab:",
  "bitbucket:",
  "patch:",
];

const DEP_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function isAccessErrno(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "EACCES" || code === "EPERM";
}

function canonicalKey(targetPath: string): string {
  const resolved = resolve(targetPath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function resolveEffectiveHome(env: Record<string, string | undefined>): string {
  return env.HOME || env.USERPROFILE || homedir();
}

function resolveEffectiveGlobalMemoryDir(env: Record<string, string | undefined>): string {
  const customGlobal = env.MUSEMEMORY_GLOBAL_DIR || env.MEMORY_GLOBAL_DIR;
  if (customGlobal) return resolve(customGlobal);
  const custom = env.MEMORY_DIR || env.MUSEMEMORY_DIR;
  if (custom) return resolve(custom);
  return join(resolveEffectiveHome(env), ".memory");
}

function pathStatus(targetPath: string): "exists" | "missing" | "unreadable" {
  try {
    lstatSync(targetPath);
    return "exists";
  } catch (err) {
    if (isAccessErrno(err)) return "unreadable";
    return "missing";
  }
}

/**
 * Formats a dynamic single-line ASCII progress bar featuring a panda moving towards 100%.
 */
export function formatPandaProgressBar(
  percent: number,
  width: number = 20,
  options: PandaProgressOptions = {},
): string {
  const p = Math.max(0, Math.min(100, percent));
  const trailChar = options.trailChar ?? "━";
  const trackChar = options.trackChar ?? "─";
  const target = options.target;
  const frame = options.frame ?? 0;

  let pandaChar = "ʕ•ᴥ•ʔ";
  if (Array.isArray(options.panda) && options.panda.length > 0) {
    pandaChar = options.panda[frame % options.panda.length];
  } else if (typeof options.panda === "string") {
    pandaChar = options.panda;
  }

  const pos = Math.round((p / 100) * width);
  const trail = trailChar.repeat(pos);

  let empty = "";
  if (target) {
    if (pos >= width) {
      empty = target;
    } else {
      const remaining = width - pos;
      empty = trackChar.repeat(remaining) + target;
    }
  } else {
    empty = trackChar.repeat(Math.max(0, width - pos));
  }

  return `[${trail}${pandaChar}${empty}] ${Math.round(p)}%`;
}

/**
 * Formats a clean gamified ASCII progress bar.
 */
export function formatProgressBar(percent: number, width: number = 20): string {
  const p = Math.max(0, Math.min(100, percent));
  const filledCount = Math.round((p / 100) * width);
  const emptyCount = Math.max(0, width - filledCount);
  const filled = "█".repeat(filledCount);
  const empty = "░".repeat(emptyCount);
  return `[${filled}${empty}] ${Math.round(p)}%`;
}

/**
 * Detects the active package manager on the host system.
 */
export function detectPackageManager(): "bun" | "npm" | "pnpm" | "yarn" {
  try {
    if (typeof (process as any).isBun !== "undefined" || process.versions.bun) {
      return "bun";
    }
  } catch {}

  try {
    execSync("bun --version", { stdio: "ignore" });
    return "bun";
  } catch {}

  try {
    execSync("pnpm --version", { stdio: "ignore" });
    return "pnpm";
  } catch {}

  try {
    execSync("yarn --version", { stdio: "ignore" });
    return "yarn";
  } catch {}

  return "npm";
}

const SAFE_NPM_NAME_REGEX = /^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+$/;

/**
 * Fetches the latest published release version from npm registry.
 */
export async function getLatestNpmVersion(packageName: string = "musememory"): Promise<string | null> {
  if (!packageName || typeof packageName !== "string" || !SAFE_NPM_NAME_REGEX.test(packageName)) {
    return null;
  }

  try {
    const res = await fetch(`https://registry.npmjs.org/${packageName}/latest`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const data: any = await res.json();
      if (data && typeof data.version === "string") {
        return data.version;
      }
    }
  } catch {}

  // Fallback to npm view via execFileSync (no shell interpolation)
  try {
    const out = execFileSync("npm", ["show", packageName, "version"], {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out && !out.includes("error")) return out;
  } catch {}

  return null;
}

/**
 * Returns structured gamified upgrade milestones.
 */
export function getUpgradeMilestones(): UpgradeMilestone[] {
  return [
    {
      level: 1,
      stage: "LEVEL 1 [🛡️ Vibeguard Pre-Flight Check]",
      description: "Auditing environment credentials, ACL masks & storage integrity",
    },
    {
      level: 2,
      stage: "LEVEL 2 [📦 Package Manager & Lockfile Sync]",
      description: "Updating global CLI and refreshing owning project Bun lockfiles",
    },
    {
      level: 3,
      stage: "LEVEL 3 [🧠 Synaptic Database & Schema Alignment]",
      description: "Migrating global and project SQLite schemas, CURRENT.md & USER.md",
    },
    {
      level: 4,
      stage: "LEVEL 4 [🤖 Agent Auto-Wiring Matrix]",
      description: "Scanning workstation platforms and auto-wiring newly detected agents",
    },
    {
      level: 5,
      stage: "LEVEL 5 [✨ Cognitive Ascendance Complete]",
      description: "Global CLI, all known stores, and lockfiles checked and reported",
    },
  ];
}

/**
 * Plays a dynamic single-line animated ASCII panda progress loader.
 */
export async function playPandaLoader(
  steps: UpgradeStep[],
  options: PandaLoaderOptions = {},
): Promise<PandaLoaderResult> {
  const stream = options.stream ?? process.stdout;
  const isTTY =
    options.isTTY ??
    (typeof (stream as any).isTTY === "boolean"
      ? (stream as any).isTTY
      : process.stdout.isTTY ?? false);
  const width = options.width ?? 20;
  const total = steps.length;
  const tickIntervalMs = options.tickIntervalMs ?? 60;
  const target = options.target;
  const panda = options.panda ?? DEFAULT_PANDA_FRAMES;

  const cleanTitle = options.title || "SYSTEM LEVEL-UP & RECOVERY MATRIX";
  const titleLine = `\n┌──────────────────────────────────────────────────────────────────┐\n│  🧠 musememory · ${cleanTitle.padEnd(47)}│\n└──────────────────────────────────────────────────────────────────┘\n`;
  stream.write(titleLine);

  let frameIndex = 0;
  let currentPercent = 0;
  const failedSteps: Array<{ step: UpgradeStep; error: any }> = [];

  for (let i = 0; i < total; i++) {
    const step = steps[i];
    const targetPercent = Math.round(((i + 1) / total) * 100);
    const stepStartPercent = Math.round((i / total) * 100);
    currentPercent = stepStartPercent;

    let timer: ReturnType<typeof setInterval> | null = null;
    let stepFailed = false;

    if (isTTY) {
      timer = setInterval(() => {
        frameIndex++;
        if (currentPercent < targetPercent - 1) {
          currentPercent += Math.max(0.5, (targetPercent - currentPercent) * 0.15);
        }
        const bar = formatPandaProgressBar(Math.round(currentPercent), width, {
          panda,
          frame: frameIndex,
          target,
          trailChar: options.trailChar,
          trackChar: options.trackChar,
        });
        stream.write(`\r\x1b[K  ${bar} 🐾 [${i + 1}/${total}] ${step.title}...`);
      }, tickIntervalMs);

      const bar = formatPandaProgressBar(stepStartPercent, width, {
        panda,
        frame: frameIndex,
        target,
        trailChar: options.trailChar,
        trackChar: options.trackChar,
      });
      stream.write(`\r\x1b[K  ${bar} 🐾 [${i + 1}/${total}] ${step.title}...`);
    } else {
      const bar = formatPandaProgressBar(targetPercent, width, {
        panda,
        frame: i,
        target,
        trailChar: options.trailChar,
        trackChar: options.trackChar,
      });
      stream.write(`  ${bar} 🐾 [${i + 1}/${total}] ${step.title}\n`);
    }

    try {
      await step.action();
    } catch (err: any) {
      stepFailed = true;
      failedSteps.push({ step, error: err });
      if (timer) clearInterval(timer);
      stream.write(`  [!] Warning during step "${step.title}": ${err.message || err}\n`);
    } finally {
      if (timer) clearInterval(timer);
    }

    if (isTTY) {
      currentPercent = targetPercent;
      frameIndex++;
      const bar = formatPandaProgressBar(targetPercent, width, {
        panda,
        frame: frameIndex,
        target,
        trailChar: options.trailChar,
        trackChar: options.trackChar,
      });
      if (stepFailed) {
        stream.write(`\r\x1b[K  ${bar} ✗ [${i + 1}/${total}] ${step.title} [FAILED]\n`);
      } else {
        stream.write(`\r\x1b[K  ${bar} ✓ [${i + 1}/${total}] ${step.title} [OK]`);
      }
      await new Promise((r) => setTimeout(r, 40));
    } else if (stepFailed) {
      const bar = formatPandaProgressBar(targetPercent, width, {
        panda,
        frame: i,
        target,
        trailChar: options.trailChar,
        trackChar: options.trackChar,
      });
      stream.write(`  ${bar} ✗ [${i + 1}/${total}] ${step.title} [FAILED]\n`);
    }
  }

  const finalBar = formatPandaProgressBar(100, width, {
    panda,
    frame: frameIndex,
    target: target ?? "🎋",
    trailChar: options.trailChar,
    trackChar: options.trackChar,
  });

  if (failedSteps.length > 0) {
    const msg = `  ${finalBar} ⚠️ [${total - failedSteps.length}/${total}] Completed with ${failedSteps.length} error(s).\n\n`;
    stream.write(isTTY ? `\r\x1b[K${msg}` : msg);
  } else {
    const msg = `  ${finalBar} ✨ [${total}/${total}] Complete!\n\n`;
    stream.write(isTTY ? `\r\x1b[K${msg}` : msg);
  }

  return {
    success: failedSteps.length === 0,
    failedSteps,
  };
}

/**
 * Backward-compatible alias for playPandaLoader.
 */
export const playGamifiedLoader = playPandaLoader;

/**
 * Safely parse JSONC (as used by `bun.lock`: comments and trailing commas).
 */
export function parseJsonc(text: string): unknown {
  let out = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    out += ch;
  }

  // Strip trailing commas outside strings before `}` or `]`.
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i]!;
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j]!)) j++;
      if (out[j] === "}" || out[j] === "]") {
        continue;
      }
    }
    cleaned += ch;
  }

  return JSON.parse(cleaned);
}

export interface MuseDependencyInfo {
  section: string;
  spec: string;
}

export function getMusememoryDependency(pkgJsonPath: string): MuseDependencyInfo | null {
  if (!existsSync(pkgJsonPath)) return null;
  try {
    const raw = readFileSync(pkgJsonPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const section of DEP_SECTIONS) {
      const block = parsed[section];
      if (!block || typeof block !== "object") continue;
      const spec = (block as Record<string, unknown>)["musememory"];
      if (typeof spec !== "string" || !spec.trim()) continue;
      const trimmed = spec.trim();
      if (NON_REGISTRY_SPEC_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
        return null;
      }
      return { section, spec: trimmed };
    }
    return null;
  } catch {
    return null;
  }
}

function getWorkspacePatterns(pkgJsonPath: string): string[] {
  if (!existsSync(pkgJsonPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as Record<string, unknown>;
    const ws = parsed.workspaces;
    if (Array.isArray(ws)) {
      return ws.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    }
    if (ws && typeof ws === "object" && Array.isArray((ws as Record<string, unknown>).packages)) {
      return ((ws as Record<string, unknown>).packages as unknown[]).filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      );
    }
  } catch {}
  return [];
}

function matchWorkspaceGlob(relPath: string, pattern: string): boolean {
  const normRel = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const normPat = pattern.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normPat || normPat.startsWith("!")) return false;
  const escaped = normPat
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]+")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${escaped}$`).test(normRel);
}

function expandWorkspaceMemberDirs(workspaceRoot: string, patterns: string[]): string[] {
  const members: string[] = [];
  const skip = new Set(["node_modules", ".git", "dist", ".memory", ".musememory", ".muse-memory"]);
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skip.has(entry)) continue;
      const full = join(dir, entry);
      try {
        if (!lstatSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      const rel = relative(workspaceRoot, full);
      if (patterns.some((pat) => matchWorkspaceGlob(rel, pat))) {
        if (existsSync(join(full, "package.json"))) {
          members.push(full);
        }
      } else {
        walk(full, depth + 1);
      }
    }
  };
  walk(workspaceRoot, 0);
  return members;
}

export interface WorkspaceLockOwner {
  workspaceRoot: string;
  lockfilePath?: string;
  lockfileKind: "bun.lock" | "bun.lockb" | "none";
  dependency: MuseDependencyInfo;
}

/**
 * Find the owning Bun workspace root (with `bun.lock` or `bun.lockb`) for a
 * project that declares a registry dependency on `musememory`.
 */
export function findWorkspaceLockOwner(
  projectPath: string,
  homeDir: string = homedir(),
): WorkspaceLockOwner | null {
  const resolvedProject = resolve(projectPath);
  if (pathStatus(resolvedProject) !== "exists") return null;

  const resolvedHome = resolve(homeDir);
  const projectDep = getMusememoryDependency(join(resolvedProject, "package.json"));

  const detectLock = (dir: string): { path: string; kind: "bun.lock" | "bun.lockb" } | null => {
    const textLock = join(dir, "bun.lock");
    if (existsSync(textLock)) return { path: textLock, kind: "bun.lock" };
    const binLock = join(dir, "bun.lockb");
    if (existsSync(binLock)) return { path: binLock, kind: "bun.lockb" };
    return null;
  };

  // Walk up looking for an owning workspace root carrying bun.lock / bun.lockb.
  let current = resolvedProject;
  for (;;) {
    if (current === resolvedHome || dirname(current) === current) {
      break;
    }
    const lock = detectLock(current);
    if (lock) {
      if (current === resolvedProject) {
        if (projectDep) {
          return {
            workspaceRoot: current,
            lockfilePath: lock.path,
            lockfileKind: lock.kind,
            dependency: projectDep,
          };
        }
        // Root workspace itself may contain a member depending on musememory.
        const patterns = getWorkspacePatterns(join(current, "package.json"));
        for (const member of expandWorkspaceMemberDirs(current, patterns)) {
          const memberDep = getMusememoryDependency(join(member, "package.json"));
          if (memberDep) {
            return {
              workspaceRoot: current,
              lockfilePath: lock.path,
              lockfileKind: lock.kind,
              dependency: memberDep,
            };
          }
        }
        return null;
      }

      const patterns = getWorkspacePatterns(join(current, "package.json"));
      const rel = relative(current, resolvedProject);
      const isMember = patterns.some((pat) => matchWorkspaceGlob(rel, pat));
      if (isMember) {
        const dep = projectDep ?? getMusememoryDependency(join(current, "package.json"));
        if (dep) {
          return {
            workspaceRoot: current,
            lockfilePath: lock.path,
            lockfileKind: lock.kind,
            dependency: dep,
          };
        }
        // Also check other members of this owning workspace root? Only if this project itself
        // didn't have a dep we return null so unrelated projects stay untouched.
        return null;
      }
    }

    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  // No lockfile found, but project declares a registry dependency on musememory.
  if (projectDep) {
    return {
      workspaceRoot: resolvedProject,
      lockfilePath: undefined,
      lockfileKind: "none",
      dependency: projectDep,
    };
  }
  return null;
}

/**
 * Read the resolved `musememory` version from `bun.lock` (JSONC) or, for
 * legacy binary `bun.lockb`, from `node_modules/musememory/package.json`.
 */
export function readLockedMusememoryVersion(
  lockfilePath: string | undefined,
  workspaceRoot: string,
): string | null {
  if (lockfilePath && lockfilePath.endsWith("bun.lock") && existsSync(lockfilePath)) {
    try {
      const raw = readFileSync(lockfilePath, "utf8");
      const parsed = parseJsonc(raw) as { packages?: Record<string, unknown> };
      const entry = parsed?.packages?.["musememory"];
      const descriptor = Array.isArray(entry) ? entry[0] : entry;
      if (typeof descriptor === "string") {
        const match = /^musememory@(.+)$/.exec(descriptor.trim());
        if (match) return match[1]!;
      }
      // Fallback regex if JSONC contained unexpected syntax.
      const fallback = /["']musememory["']\s*:\s*\[\s*["']musememory@([^"']+)["']/.exec(raw);
      if (fallback) return fallback[1]!;
    } catch {
      try {
        const raw = readFileSync(lockfilePath, "utf8");
        const fallback = /["']musememory["']\s*:\s*\[\s*["']musememory@([^"']+)["']/.exec(raw);
        if (fallback) return fallback[1]!;
      } catch {}
    }
    return null;
  }

  // For binary bun.lockb (or fallback), inspect installed node_modules copy.
  const installedPkg = join(workspaceRoot, "node_modules", "musememory", "package.json");
  if (existsSync(installedPkg)) {
    try {
      const data = JSON.parse(readFileSync(installedPkg, "utf8")) as { version?: unknown };
      if (typeof data.version === "string" && data.version.trim()) {
        return data.version.trim();
      }
    } catch {}
  }
  return null;
}

/**
 * Read a store's `PRAGMA user_version` strictly read-only without creating
 * database files or WAL/SHM sidecars.
 */
export function readStoreSchemaVersionReadOnly(
  memoryDir: string,
): { version: number | null; status: "ok" | "missing" | "unreadable"; error?: string } {
  const dbPath = getStorageLayout(memoryDir).dbPath;
  const st = pathStatus(dbPath);
  if (st === "missing") return { version: null, status: "missing" };
  if (st === "unreadable") {
    return {
      version: null,
      status: "unreadable",
      error: `Permission denied reading ${dbPath}`,
    };
  }

  try {
    if (typeof (globalThis as any).Bun !== "undefined") {
      const { Database } = require("bun:sqlite");
      const db = new Database(dbPath, { readonly: true });
      try {
        const row = db.query("PRAGMA user_version").get() as { user_version?: number } | null;
        return { version: Number(row?.user_version ?? 0), status: "ok" };
      } finally {
        db.close();
      }
    }
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
      return { version: Number(row?.user_version ?? 0), status: "ok" };
    } finally {
      db.close();
    }
  } catch (err) {
    return {
      version: null,
      status: "unreadable",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Collect upgrade targets: global store plus (unless globalOnly) all entries
 * from the projects registry (including missing/unreadable ones) and bounded
 * project discovery. Deduplicated by canonical memoryDir path.
 */
export function collectUpgradeTargets(options: {
  cwd?: string;
  globalOnly?: boolean;
  globalMemoryDir?: string;
  registryPath?: string;
  env?: Record<string, string | undefined>;
} = {}): UpgradeTarget[] {
  const env = options.env ?? process.env;
  const cwd = resolve(options.cwd ?? process.cwd());
  const globalMemoryDir = resolve(options.globalMemoryDir ?? resolveEffectiveGlobalMemoryDir(env));
  const registryPath = options.registryPath ?? resolveProjectsRegistryPath(env);
  const byKey = new Map<string, UpgradeTarget>();

  const globalKey = canonicalKey(globalMemoryDir);
  byKey.set(globalKey, {
    scope: "global",
    name: "global",
    path: dirname(globalMemoryDir),
    memoryDir: globalMemoryDir,
    registered: false,
    discovered: pathStatus(globalMemoryDir) === "exists",
    createStoreIfMissing: true,
  });

  if (options.globalOnly) {
    return [...byKey.values()];
  }

  // 1. All registered projects — never silently drop missing or unreadable entries.
  const registry = loadProjectsRegistry(registryPath);
  for (const entry of registry.projects) {
    const memDir = resolve(entry.memoryDir);
    const key = canonicalKey(memDir);
    const existing = byKey.get(key);
    if (existing) {
      existing.registered = true;
      if (existing.scope !== "global") {
        existing.name = entry.name;
        existing.path = resolve(entry.path);
      }
      continue;
    }
    byKey.set(key, {
      scope: entry.scope === "global" ? "global" : "project",
      name: entry.name,
      path: resolve(entry.path),
      memoryDir: memDir,
      registered: true,
      discovered: false,
      createStoreIfMissing: entry.scope === "global",
    });
  }

  // 2. Bounded discovery (global ~/.memory and current cwd .memory; never crawls $HOME).
  const discovered = discoverProjects({
    cwd,
    globalMemoryDir,
  });
  for (const d of discovered) {
    const memDir = resolve(d.memoryDir);
    const key = canonicalKey(memDir);
    const existing = byKey.get(key);
    if (existing) {
      existing.discovered = true;
      continue;
    }
    byKey.set(key, {
      scope: d.scope,
      name: d.name,
      path: resolve(d.path),
      memoryDir: memDir,
      registered: false,
      discovered: true,
      createStoreIfMissing: d.scope === "global",
    });
  }

  // 3. Current cwd with a musememory dependency & lockfile, even if .memory does not exist yet.
  const homeDir = resolveEffectiveHome(env);
  if (cwd !== homeDir && !byKey.has(canonicalKey(join(cwd, ".memory")))) {
    const lockOwner = findWorkspaceLockOwner(cwd, homeDir);
    if (lockOwner) {
      const memDir = join(cwd, ".memory");
      const key = canonicalKey(memDir);
      if (!byKey.has(key)) {
        byKey.set(key, {
          scope: "project",
          name: basename(cwd) || "current",
          path: cwd,
          memoryDir: memDir,
          registered: false,
          discovered: true,
          createStoreIfMissing: false,
        });
      }
    }
  }

  // Keep global first, then projects sorted by name.
  return [...byKey.values()].sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === "global" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Recovers lost files, ensures CURRENT.md and USER.md exist (ACL-safely),
 * migrates SQLite schema, auto-connects agents, and indexes AST symbols.
 *
 * Never calls `chmod`/`chown` on shared stores and never initializes over an
 * existing unreadable `.memory` directory.
 */
export async function repairInstallation(options: RepairOptions = {}): Promise<RepairResult> {
  const root = options.workspaceRoot || process.cwd();
  const isGlobal = options.global === true;
  const isDryRun = options.dryRun === true;
  const createIfMissing = options.createIfMissing !== false;
  const inspectPerms = options.inspectPermissions ?? inspectMemoryPermissions;
  const runAclRepair = options.repairAcl ?? repairAclMasksSync;
  const memoryDir =
    options.memoryDir || (isGlobal ? resolveEffectiveGlobalMemoryDir(process.env) : resolveMemoryDir({ root }));
  const actionsTaken: string[] = [];
  const errors: string[] = [];

  const memStatus = pathStatus(memoryDir);
  if (memStatus === "unreadable") {
    const report = inspectPerms(memoryDir);
    const remediation = formatAclRemediation(memoryDir, report);
    return {
      repaired: false,
      actionsTaken,
      agentsConnected: 0,
      memoryDir,
      errorKind: isAclIssueReport(report) ? "acl" : "permission",
      remediation,
      permissionReport: report,
      errors: [`Cannot access memory store at ${memoryDir} (permission denied).\n${remediation}`],
    };
  }

  let aclRepaired = false;
  if (memStatus === "exists") {
    let isDir = false;
    try {
      isDir = lstatSync(memoryDir).isDirectory();
    } catch {}
    if (!isDir) {
      return {
        repaired: false,
        actionsTaken,
        agentsConnected: 0,
        memoryDir,
        errorKind: "other",
        errors: [`Failed creating memories directory: ENOTDIR: '${memoryDir}' is not a directory`],
      };
    }

    let report = inspectPerms(memoryDir);
    if (!report.ok) {
      const aclIssue = isAclIssueReport(report);
      if (aclIssue && !isDryRun && options.autoRepairAcl !== false) {
        const repairRes = runAclRepair(memoryDir);
        if (repairRes.commandsRun.length > 0) {
          aclRepaired = repairRes.repaired;
          for (const cmd of repairRes.commandsRun) {
            actionsTaken.push(`Repaired POSIX ACL mask: ${cmd}`);
          }
          report = inspectPerms(memoryDir);
        }
      }
      if (!report.ok) {
        const remediation = formatAclRemediation(memoryDir, report);
        return {
          repaired: false,
          actionsTaken,
          agentsConnected: 0,
          memoryDir,
          errorKind: isAclIssueReport(report) ? "acl" : "permission",
          remediation,
          permissionReport: report,
          aclRepaired,
          errors: [
            ...report.issues.map((i) => i.message),
            ...(remediation ? [remediation] : []),
          ],
        };
      }
    }
  } else if (!createIfMissing) {
    return {
      repaired: true,
      actionsTaken,
      agentsConnected: 0,
      memoryDir,
      schemaVersionBefore: null,
      schemaVersionAfter: null,
      schemaStatus: "missing",
    };
  }

  // Record schema version before any writes or migrations.
  const schemaBefore = memStatus === "exists" ? readStoreSchemaVersionReadOnly(memoryDir) : { version: null, status: "missing" as const };
  let schemaVersionBefore: number | null = schemaBefore.version;
  let schemaVersionAfter: number | null = schemaBefore.version;
  let schemaStatus: SchemaStatus =
    schemaBefore.status === "unreadable"
      ? "unreadable"
      : schemaBefore.status === "missing"
        ? "missing"
        : schemaBefore.version !== null && schemaBefore.version < LATEST_SCHEMA_VERSION
          ? "outdated"
          : "up to date";

  // 1. Ensure .memory directory and memories folder exist (ACL-safe helpers, never raw mkdirSync/chmod).
  const memoriesDir = join(memoryDir, "memories");
  if (!existsSync(memoriesDir)) {
    if (!isDryRun) {
      try {
        ensurePrivateDirSync(memoriesDir);
      } catch (err: unknown) {
        const diag = isPermissionError(err) ? diagnosePermissionError(err, memoryDir) : null;
        return {
          repaired: false,
          actionsTaken,
          agentsConnected: 0,
          memoryDir,
          errorKind: diag ? (diag.issues.some((i) => i.kind === "acl_mask") ? "acl" : "permission") : "other",
          remediation: diag?.message,
          errors: [`Failed creating memories directory: ${diag ? diag.message : err instanceof Error ? err.message : String(err)}`],
        };
      }
    }
    actionsTaken.push(
      isDryRun
        ? `[dry-run] Would create missing memories directory: ${memoriesDir}`
        : `Created missing memories directory: ${memoriesDir}`,
    );
  }

  // 2. Ensure CURRENT.md exists
  const currentPath = join(memoryDir, "CURRENT.md");
  if (!existsSync(currentPath)) {
    if (!isDryRun) {
      try {
        writePrivateFileSync(
          currentPath,
          "# Active Project Constraints\n\n- [ ] Initial session constraints initialized.\n",
          { encoding: "utf8" },
        );
      } catch (err: unknown) {
        const diag = isPermissionError(err) ? diagnosePermissionError(err, memoryDir) : null;
        errors.push(`Failed creating CURRENT.md: ${diag ? diag.message : err instanceof Error ? err.message : String(err)}`);
      }
    }
    actionsTaken.push(
      isDryRun
        ? `[dry-run] Would recover missing CURRENT.md at ${currentPath}`
        : `Recovered missing CURRENT.md at ${currentPath}`,
    );
  }

  // 3. Ensure USER.md exists
  const uPath = userFilePath(memoryDir);
  if (!existsSync(uPath)) {
    if (!isDryRun) {
      try {
        initUserProfile(memoryDir, "developer", false, !isGlobal);
      } catch (err: unknown) {
        const diag = isPermissionError(err) ? diagnosePermissionError(err, memoryDir) : null;
        errors.push(`Failed initializing USER.md: ${diag ? diag.message : err instanceof Error ? err.message : String(err)}`);
      }
    }
    actionsTaken.push(
      isDryRun
        ? `[dry-run] Would recover missing USER.md profile at ${uPath}`
        : `Recovered missing USER.md profile at ${uPath}`,
    );
  }

  // 4. SQLite schema migration (read-write only when not dryRun and earlier steps succeeded).
  if (isDryRun) {
    if (schemaVersionBefore !== null && schemaVersionBefore < LATEST_SCHEMA_VERSION) {
      actionsTaken.push(
        `[dry-run] Would migrate SQLite schema from v${schemaVersionBefore} to v${LATEST_SCHEMA_VERSION}`,
      );
    }
  } else if (errors.length === 0) {
    try {
      const store = openStore(memoryDir, { skipSyncConstraints: true, skipAutoWiki: true });
      try {
        if (store.db) {
          schemaVersionAfter = getSchemaVersion(store.db);
          if (schemaVersionBefore === null) {
            schemaStatus = schemaVersionAfter >= LATEST_SCHEMA_VERSION ? "migrated" : "outdated";
            actionsTaken.push(`Initialized SQLite schema at v${schemaVersionAfter}`);
          } else if (schemaVersionAfter > schemaVersionBefore) {
            schemaStatus = "migrated";
            actionsTaken.push(`Migrated SQLite schema from v${schemaVersionBefore} to v${schemaVersionAfter}`);
          } else {
            schemaStatus = schemaVersionAfter >= LATEST_SCHEMA_VERSION ? "up to date" : "outdated";
          }
        }
      } finally {
        try {
          store.db?.close();
        } catch {}
      }
    } catch (err: unknown) {
      const diag = isPermissionError(err) ? diagnosePermissionError(err, memoryDir) : null;
      errors.push(`Failed migrating SQLite store: ${diag ? diag.message : err instanceof Error ? err.message : String(err)}`);
      schemaStatus = "unreadable";
    }
  }

  // 5. Re-wire agents if not skipped
  let agentsConnected = 0;
  if (!options.skipAgentConnect) {
    try {
      const reports = connectAgent("all", undefined, { dryRun: isDryRun, force: false });
      agentsConnected = reports.filter((r) => r.updated || r.installed).length;
      if (agentsConnected > 0) {
        actionsTaken.push(
          isDryRun
            ? `[dry-run] Would auto-wire ${agentsConnected} detected agent platform(s)`
            : `Auto-wired ${agentsConnected} detected agent platform(s)`,
        );
      }
    } catch (err: unknown) {
      errors.push(`Failed auto-wiring agents: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 6. Re-index AST symbols & git hook for project stores
  if (!isGlobal && existsSync(root)) {
    if (!isDryRun) {
      try {
        const index = indexGraph(root, memoryDir);
        if (index.symbolCount > 0) {
          actionsTaken.push(`Indexed ${index.symbolCount} AST symbols from ${index.provider}`);
        }
      } catch (err: unknown) {
        errors.push(`Failed indexing AST symbols: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      actionsTaken.push(`[dry-run] Would re-index AST symbols from active provider`);
    }

    if (existsSync(join(root, ".git"))) {
      if (!isDryRun) {
        try {
          const hookRes = installGitHook(root);
          if (hookRes.installed) {
            actionsTaken.push(`Installed Git pre-commit transcript harvester hook`);
          }
        } catch (err: unknown) {
          errors.push(`Failed installing Git pre-commit hook: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else {
        actionsTaken.push(`[dry-run] Would install Git pre-commit transcript harvester hook`);
      }
    }
  }

  return {
    repaired: errors.length === 0,
    actionsTaken,
    agentsConnected,
    memoryDir,
    errors: errors.length > 0 ? errors : undefined,
    schemaVersionBefore,
    schemaVersionAfter,
    schemaStatus,
    aclRepaired,
  };
}

export interface HealBunOptions {
  enabled?: boolean;
  backup?: boolean;
  packagePath?: string;
}

export interface HealBunResult {
  healed: boolean;
  backupCreated: boolean;
  skipped: boolean;
  reason?: string;
  error?: string;
}

/**
 * Sanitizes ~/.bun/install/global/package.json from empty/corrupted dependency keys.
 * Gated behind explicit opt-in (enabled: true or MUSE_HEAL_BUN_CONFIG=true).
 */
export function healBunGlobalConfig(options: HealBunOptions = {}): HealBunResult {
  const isOptedIn =
    options.enabled === true ||
    process.env.MUSE_HEAL_BUN_CONFIG === "1" ||
    process.env.MUSE_HEAL_BUN_CONFIG === "true";

  if (!isOptedIn) {
    return {
      healed: false,
      backupCreated: false,
      skipped: true,
      reason: "Opt-in required via enabled: true or MUSE_HEAL_BUN_CONFIG=true",
    };
  }

  const globalPkgPath =
    options.packagePath ||
    (() => {
      const home = process.env.HOME || process.env.USERPROFILE || "";
      return home ? join(home, ".bun", "install", "global", "package.json") : "";
    })();

  if (!globalPkgPath || !existsSync(globalPkgPath)) {
    return {
      healed: false,
      backupCreated: false,
      skipped: true,
      reason: `Global bun package.json not found at ${globalPkgPath || "unknown"}`,
    };
  }

  try {
    const raw = readFileSync(globalPkgPath, "utf-8");
    const data = JSON.parse(raw);
    let changed = false;

    if (data.dependencies && typeof data.dependencies === "object") {
      for (const key of Object.keys(data.dependencies)) {
        if (!key || key.trim() === "") {
          delete data.dependencies[key];
          changed = true;
        }
      }
    }

    if (changed) {
      if (options.backup !== false) {
        writeFileSync(`${globalPkgPath}.bak`, raw, "utf-8");
      }
      writeFileSync(globalPkgPath, JSON.stringify(data, null, 2), "utf-8");
      return {
        healed: true,
        backupCreated: options.backup !== false,
        skipped: false,
      };
    }

    return {
      healed: false,
      backupCreated: false,
      skipped: false,
      reason: "No corrupt empty keys found in package.json",
    };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return {
      healed: false,
      backupCreated: false,
      skipped: false,
      error: `Failed to heal bun global package.json: ${errorMsg}`,
    };
  }
}

/**
 * Compares two semantic version strings. Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

/**
 * Heals ~/.local/bin/memory symlink if it points to an obsolete directory
 * or shadows the active global package manager installation.
 */
function healLocalBinSymlinks(homeDir: string = homedir()): boolean {
  try {
    const localBin = join(homeDir, ".local", "bin");
    const localMemory = join(localBin, "memory");
    const localMuse = join(localBin, "musememory");
    const bunMemory = join(homeDir, ".bun", "bin", "memory");
    const bunMuse = join(homeDir, ".bun", "bin", "musememory");

    if (existsSync(localMemory) && existsSync(bunMemory)) {
      const stat = lstatSync(localMemory);
      if (stat.isSymbolicLink()) {
        const target = realpathSync(localMemory);
        if (target !== realpathSync(bunMemory)) {
          unlinkSync(localMemory);
          symlinkSync(bunMemory, localMemory);
          if (existsSync(localMuse) && existsSync(bunMuse)) {
            try { unlinkSync(localMuse); } catch {}
            symlinkSync(bunMuse, localMuse);
          }
          return true;
        }
      }
    }
  } catch {}
  return false;
}

/**
 * Executes a global package manager update command.
 */
function executePackageUpgrade(
  pm: "bun" | "npm" | "pnpm" | "yarn",
  dryRun: boolean = false,
  options: { healBunConfig?: boolean; targetVersion?: string; homeDir?: string } = {},
): string {
  const versionTag = options.targetVersion ? `@${options.targetVersion}` : "@latest";
  let cmd = "";
  let bin = "";
  let args: string[] = [];
  switch (pm) {
    case "bun":
      if (options.healBunConfig) {
        healBunGlobalConfig({ enabled: true });
      }
      bin = "bun";
      args = ["add", "-g", `musememory${versionTag}`];
      cmd = `bun add -g musememory${versionTag}`;
      break;
    case "pnpm":
      bin = "pnpm";
      args = ["add", "-g", `musememory${versionTag}`];
      cmd = `pnpm add -g musememory${versionTag}`;
      break;
    case "yarn":
      bin = "yarn";
      args = ["global", "add", `musememory${versionTag}`];
      cmd = `yarn global add musememory${versionTag}`;
      break;
    default:
      bin = "npm";
      args = ["install", "-g", `musememory${versionTag}`];
      cmd = `npm install -g musememory${versionTag}`;
      break;
  }

  if (!dryRun) {
    try {
      execFileSync(bin, args, { stdio: "pipe" });
    } catch (err: any) {
      throw new Error(`Failed running upgrade command "${cmd}": ${err.message || err}`);
    }
    healLocalBinSymlinks(options.homeDir);
  }
  return cmd;
}

/**
 * Resolve the newly installed global `musememory` binary for re-exec after a
 * global package upgrade, so store migrations run with the new release code.
 */
export function resolveInstalledMuseBinary(
  pm: "bun" | "npm" | "pnpm" | "yarn",
  env: Record<string, string | undefined> = process.env,
): string | null {
  const home = resolveEffectiveHome(env);
  const candidates: string[] = [];
  if (pm === "bun") {
    candidates.push(join(home, ".bun", "bin", "musememory"), join(home, ".bun", "bin", "memory"));
  }
  candidates.push(join(home, ".local", "bin", "musememory"), join(home, ".local", "bin", "memory"));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  try {
    const which = spawnSync("which", ["musememory"], { encoding: "utf8" });
    if (which.status === 0 && which.stdout.trim()) return which.stdout.trim().split(/\r?\n/)[0]!;
  } catch {}
  try {
    const which = spawnSync("which", ["memory"], { encoding: "utf8" });
    if (which.status === 0 && which.stdout.trim()) return which.stdout.trim().split(/\r?\n/)[0]!;
  } catch {}
  return null;
}

function defaultRunLockfileUpdate(
  workspaceRoot: string,
  targetSpec: string,
): { status: number | null; stdout?: string; stderr?: string; error?: Error } {
  const res = spawnSync("bun", ["update", targetSpec], {
    cwd: workspaceRoot,
    encoding: "utf8",
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    error: res.error,
  };
}

function defaultSpawnReexec(
  bin: string,
  args: string[],
  env: Record<string, string | undefined>,
): { status: number | null; error?: Error } {
  const res = spawnSync(bin, args, {
    stdio: "inherit",
    env: env as NodeJS.ProcessEnv,
  });
  return { status: res.status, error: res.error };
}

function buildReexecArgs(flags: Record<string, string>): string[] {
  const args = ["upgrade"];
  for (const [k, v] of Object.entries(flags)) {
    if (k === "dry-run" || k === "check") continue;
    if (v === "true") {
      args.push(k.length === 1 ? `-${k}` : `--${k}`);
    } else if (v !== undefined) {
      args.push(k.length === 1 ? `-${k}` : `--${k}`, v);
    }
  }
  return args;
}

export function getCurrentVersion(): string {
  if (pkg && typeof pkg.version === "string") {
    return pkg.version;
  }
  try {
    const pkgPath = join(__dirname, "..", "..", "package.json");
    if (existsSync(pkgPath)) {
      const data = JSON.parse(readFileSync(pkgPath, "utf-8"));
      if (data.version) return data.version;
    }
  } catch {}
  try {
    const pkgPath = join(__dirname, "..", "package.json");
    if (existsSync(pkgPath)) {
      const data = JSON.parse(readFileSync(pkgPath, "utf-8"));
      if (data.version) return data.version;
    }
  } catch {}
  return "3.2.0";
}

interface WorkspaceLockOutcome {
  status: LockfileStatus;
  lockfilePath?: string;
  versionBefore?: string | null;
  versionAfter?: string | null;
  stale: boolean;
  error?: string;
  remediation?: string;
  action?: string;
}

function processWorkspaceLockfile(
  lockOwner: WorkspaceLockOwner | null,
  options: {
    latestVersion: string | null;
    dryRun: boolean;
    checkOnly: boolean;
    force: boolean;
    pm: "bun" | "npm" | "pnpm" | "yarn";
    runLockfileUpdate: (
      workspaceRoot: string,
      targetSpec: string,
      pm: "bun" | "npm" | "pnpm" | "yarn",
    ) => { status: number | null; stdout?: string; stderr?: string; error?: Error };
  },
): WorkspaceLockOutcome {
  if (!lockOwner || lockOwner.lockfileKind === "none" || !lockOwner.lockfilePath) {
    return { status: "not present", stale: false };
  }

  const { workspaceRoot, lockfilePath } = lockOwner;
  const before = readLockedMusememoryVersion(lockfilePath, workspaceRoot);
  const isStale = Boolean(
    before && options.latestVersion && compareVersions(before, options.latestVersion) < 0,
  );
  const isCurrent = Boolean(
    before && options.latestVersion && compareVersions(before, options.latestVersion) >= 0,
  );

  if (isCurrent && !options.force) {
    return {
      status: "already current",
      lockfilePath,
      versionBefore: before,
      versionAfter: before,
      stale: false,
    };
  }

  if (options.checkOnly) {
    if (isStale) {
      return {
        status: "skipped",
        lockfilePath,
        versionBefore: before,
        versionAfter: before,
        stale: true,
        error: `Lockfile resolves musememory@${before}, latest is @${options.latestVersion}.`,
        remediation: `cd ${shellQuote(workspaceRoot)} && bun update musememory@latest`,
      };
    }
    return {
      status: before ? "already current" : "skipped",
      lockfilePath,
      versionBefore: before,
      versionAfter: before,
      stale: false,
    };
  }

  if (options.dryRun) {
    if (isStale || !before || options.force) {
      const targetLabel = options.latestVersion ? `v${options.latestVersion}` : "latest";
      return {
        status: "skipped",
        lockfilePath,
        versionBefore: before,
        versionAfter: before,
        stale: isStale,
        action: `[dry-run] Would refresh ${lockfilePath} (${before ? `v${before}` : "unknown"} -> ${targetLabel}) via bun update musememory@latest`,
      };
    }
    return {
      status: "already current",
      lockfilePath,
      versionBefore: before,
      versionAfter: before,
      stale: false,
    };
  }

  const res = options.runLockfileUpdate(workspaceRoot, "musememory@latest", options.pm);
  if (res.error || res.status !== 0) {
    const detail = res.error?.message || res.stderr?.trim() || `bun update exited with status ${res.status}`;
    return {
      status: "failed",
      lockfilePath,
      versionBefore: before,
      versionAfter: before,
      stale: isStale,
      error: `Failed refreshing lockfile ${lockfilePath}: ${detail}`,
      remediation: `cd ${shellQuote(workspaceRoot)} && bun update musememory@latest`,
    };
  }

  const after = readLockedMusememoryVersion(lockfilePath, workspaceRoot);
  if (options.latestVersion && (!after || compareVersions(after, options.latestVersion) < 0)) {
    return {
      status: "failed",
      lockfilePath,
      versionBefore: before,
      versionAfter: after,
      stale: true,
      error: after
        ? `Lockfile still resolves musememory@${after} after update (expected >= ${options.latestVersion}).`
        : `Could not verify resolved musememory version in ${lockfilePath} after update (expected >= ${options.latestVersion}).`,
      remediation: `cd ${shellQuote(workspaceRoot)} && bun update musememory@latest`,
    };
  }

  return {
    status: "refreshed",
    lockfilePath,
    versionBefore: before,
    versionAfter: after,
    stale: false,
    action: `Refreshed ${lockfilePath} (${before ? `v${before}` : "unknown"} -> ${after ? `v${after}` : "latest"})`,
  };
}

function formatTargetSummary(results: UpgradeTargetResult[]): void {
  console.log(`\nPer-target upgrade summary:`);
  for (const r of results) {
    const icon =
      r.status === "failed"
        ? "✗"
        : r.status === "upgraded"
          ? "✓"
          : r.status === "up to date"
            ? "✓"
            : "•";
    const schemaLabel =
      r.schemaVersionBefore !== null || r.schemaVersionAfter !== null
        ? `${r.schemaStatus} (v${r.schemaVersionBefore ?? "?"} -> v${r.schemaVersionAfter ?? r.schemaVersionBefore ?? "?"})`
        : r.schemaStatus;
    const lockLabel = r.lockfilePath
      ? `${r.lockfileStatus}${r.lockfileVersionBefore || r.lockfileVersionAfter ? ` (${r.lockfileVersionBefore ?? "?"} -> ${r.lockfileVersionAfter ?? r.lockfileVersionBefore ?? "?"})` : ""}`
      : r.lockfileStatus;
    console.log(`  ${icon} [${r.scope}] ${r.name} — ${r.status.toUpperCase()}`);
    console.log(`      path:     ${r.path}`);
    console.log(`      store:    ${r.memoryDir}`);
    console.log(`      cli:      v${r.cliVersionBefore} -> v${r.cliVersionAfter}`);
    console.log(`      schema:   ${schemaLabel}`);
    console.log(`      lockfile: ${lockLabel}`);
    if (r.errorKind) {
      console.log(`      kind:     ${r.errorKind === "acl" ? "POSIX ACL (requires store owner/admin)" : r.errorKind}`);
    }
    if (r.error) {
      console.log(`      error:    ${r.error.replace(/\n/g, "\n                ")}`);
    }
    if (r.remediation) {
      console.log(`      fix:      ${r.remediation.replace(/\n/g, "\n                ")}`);
    }
  }
}

/**
 * Main CLI handler for `memory upgrade` and `memory update`.
 *
 * Default (no flags): upgrades the global CLI, global memory store, and every
 * known project store (registry + bounded discovery), refreshing owning Bun
 * lockfiles in one invocation. Pass `--global` / `--global-only` to limit the
 * run to the global CLI and global memory store only.
 */
export async function handleUpgradeCommand(
  { flags }: ParsedArgs,
  overrides: UpgradeRuntimeOverrides = {},
): Promise<number> {
  try {
    const env = overrides.env ?? process.env;
    const cwd = resolve(flags["dir"] || overrides.cwd || process.cwd());
    const globalOnly =
      flags["global"] === "true" ||
      flags["g"] === "true" ||
      flags["global-only"] === "true";
    const dryRun = flags["dry-run"] === "true";
    const force = flags["force"] === "true";
    const checkOnly = flags["check"] === "true";
    const failOnUpdate = flags["fail-on-update"] === "true" || flags["strict"] === "true";
    const isReexec = env[UPGRADE_REEXEC_ENV] === "1";

    const homeDir = resolveEffectiveHome(env);
    const globalMemoryDir = resolve(overrides.globalMemoryDir ?? resolveEffectiveGlobalMemoryDir(env));
    const registryPath = flags["registry"] ? resolve(flags["registry"]) : resolveProjectsRegistryPath(env);
    const pm = overrides.packageManager ?? detectPackageManager();
    const currentVersion = overrides.currentVersion ?? getCurrentVersion();
    const cliVersionBefore =
      isReexec && env[UPGRADE_PREV_VERSION_ENV] ? env[UPGRADE_PREV_VERSION_ENV]! : currentVersion;
    const inspectPerms = overrides.inspectPermissions ?? inspectMemoryPermissions;
    const runAclRepair = overrides.repairAcl ?? repairAclMasksSync;
    const canRepairPath = overrides.canRepairAclPath ?? canRepairAcl;
    const runLockfileUpdate = overrides.runLockfileUpdate ?? defaultRunLockfileUpdate;

    console.log(`[Upgrade] Checking for updates (detected package manager: ${pm})...`);
    const latestVersion = await (overrides.getLatestVersion
      ? overrides.getLatestVersion()
      : getLatestNpmVersion());

    if (latestVersion) {
      console.log(`  * Installed version: v${currentVersion}`);
      console.log(`  * Latest release:    v${latestVersion}`);
    }

    const targets = collectUpgradeTargets({
      cwd,
      globalOnly,
      globalMemoryDir,
      registryPath,
      env,
    });

    // Lockfile outcomes are cached by owning workspace root so monorepo roots
    // are inspected/refreshed at most once per invocation.
    const lockfileCache = new Map<string, WorkspaceLockOutcome>();
    const getWorkspaceLockOutcome = (projectPath: string, scope: "global" | "project"): WorkspaceLockOutcome => {
      if (scope === "global") return { status: "not present", stale: false };
      const owner = findWorkspaceLockOwner(projectPath, homeDir);
      if (!owner) return { status: "not present", stale: false };
      const cacheKey = owner.lockfilePath ? canonicalKey(owner.lockfilePath) : `nolock:${canonicalKey(owner.workspaceRoot)}`;
      const cached = lockfileCache.get(cacheKey);
      if (cached) return cached;
      const outcome = processWorkspaceLockfile(owner, {
        latestVersion,
        dryRun,
        checkOnly,
        force,
        pm,
        runLockfileUpdate,
      });
      lockfileCache.set(cacheKey, outcome);
      return outcome;
    };

    // ── --check mode (read-only) ─────────────────────────────────────────────
    if (checkOnly) {
      if (!latestVersion) {
        console.error(`\n❌ Failed to check for updates: Could not reach registry or resolve latest version.`);
        return 1;
      }

      const cliOutdated = compareVersions(currentVersion, latestVersion) < 0;
      const results: UpgradeTargetResult[] = [];
      let hasIssues = cliOutdated;

      for (const target of targets) {
        const res: UpgradeTargetResult = {
          scope: target.scope,
          name: target.name,
          path: target.path,
          memoryDir: target.memoryDir,
          registered: target.registered,
          cliVersionBefore: currentVersion,
          cliVersionAfter: currentVersion,
          schemaVersionBefore: null,
          schemaVersionAfter: null,
          schemaStatus: "n/a",
          lockfileStatus: "not present",
          status: cliOutdated ? "skipped" : "up to date",
          actionsTaken: [],
        };

        const lockOutcome = getWorkspaceLockOutcome(target.path, target.scope);
        res.lockfileStatus = lockOutcome.status;
        res.lockfilePath = lockOutcome.lockfilePath;
        res.lockfileVersionBefore = lockOutcome.versionBefore;
        res.lockfileVersionAfter = lockOutcome.versionAfter;
        if (lockOutcome.stale) {
          hasIssues = true;
          res.errorKind = "lockfile";
          res.error = lockOutcome.error;
          res.remediation = lockOutcome.remediation;
        }

        const pStatus = pathStatus(target.path);
        const mStatus = pathStatus(target.memoryDir);
        if (target.registered && pStatus === "missing" && mStatus === "missing") {
          hasIssues = true;
          res.status = "failed";
          res.schemaStatus = "missing";
          res.errorKind = "missing";
          res.error = `Registered project path does not exist: ${target.path}`;
          res.remediation = `Verify the path or remove it with 'memory projects remove ${shellQuote(target.name)}'`;
          results.push(res);
          continue;
        }

        if (mStatus === "unreadable") {
          hasIssues = true;
          const report = inspectPerms(target.memoryDir);
          res.status = "failed";
          res.schemaStatus = "unreadable";
          res.errorKind = isAclIssueReport(report) ? "acl" : "permission";
          res.error = `Memory store is unreadable: ${target.memoryDir}`;
          res.remediation = formatAclRemediation(target.memoryDir, report);
          results.push(res);
          continue;
        }

        if (mStatus === "missing") {
          res.schemaStatus = "missing";
          if (res.errorKind === "lockfile") res.status = "skipped";
          results.push(res);
          continue;
        }

        const permReport = inspectPerms(target.memoryDir);
        if (!permReport.ok) {
          hasIssues = true;
          res.status = "failed";
          res.schemaStatus = "unreadable";
          res.errorKind = isAclIssueReport(permReport) ? "acl" : "permission";
          res.error = permReport.issues.map((i) => i.message).join(" ");
          res.remediation = formatAclRemediation(target.memoryDir, permReport);
          results.push(res);
          continue;
        }

        const schema = readStoreSchemaVersionReadOnly(target.memoryDir);
        res.schemaVersionBefore = schema.version;
        res.schemaVersionAfter = schema.version;
        if (schema.status === "missing") {
          res.schemaStatus = "missing";
        } else if (schema.status === "unreadable") {
          hasIssues = true;
          res.schemaStatus = "unreadable";
          res.status = "failed";
          res.errorKind = "schema";
          res.error = schema.error;
        } else if (schema.version !== null && schema.version < LATEST_SCHEMA_VERSION) {
          hasIssues = true;
          res.schemaStatus = "outdated";
          if (res.status === "up to date") res.status = "skipped";
          res.remediation = res.remediation ?? `Run 'memory upgrade' to migrate schema v${schema.version} -> v${LATEST_SCHEMA_VERSION}`;
        } else {
          res.schemaStatus = "up to date";
        }

        results.push(res);
      }

      overrides.onResults?.(results);
      formatTargetSummary(results);

      if (hasIssues) {
        if (cliOutdated) {
          console.log(`\n💡 Update available: v${currentVersion} ➔ v${latestVersion}`);
        } else {
          console.log(`\n💡 Project lockfile, store schema, or permission updates/fixes are needed.`);
        }
        console.log(`   Run 'memory upgrade' or '${pm === "bun" ? "bun add -g" : "npm install -g"} musememory@latest' to update.`);
        return failOnUpdate ? 1 : 0;
      }

      console.log(`\n✓ musememory is up to date (v${currentVersion}).`);
      return 0;
    }

    // ── Upgrade / --dry-run mode ─────────────────────────────────────────────
    let globalPackageError: string | undefined;
    let globalPackageUpgraded = false;
    let cliVersionAfter = currentVersion;

    const shouldUpgradeGlobalPkg =
      !dryRun &&
      !isReexec &&
      (force || !latestVersion || compareVersions(currentVersion, latestVersion) < 0);

    if (shouldUpgradeGlobalPkg) {
      try {
        if (overrides.runGlobalUpgrade) {
          overrides.runGlobalUpgrade(pm, latestVersion || undefined, dryRun);
        } else {
          executePackageUpgrade(pm, dryRun, { targetVersion: latestVersion || undefined, homeDir });
        }
        globalPackageUpgraded = true;
        if (latestVersion) cliVersionAfter = latestVersion;
      } catch (err: unknown) {
        globalPackageError = err instanceof Error ? err.message : String(err);
      }
    } else if (!dryRun && !isReexec) {
      healLocalBinSymlinks(homeDir);
    }

    // Re-exec the newly installed binary for the store/lockfile phase so
    // migrations run with the new release code, guarded against recursion.
    if (globalPackageUpgraded && !isReexec) {
      const resolveBin = overrides.resolveReexecBinary ?? ((p) => resolveInstalledMuseBinary(p, env));
      const newBin = resolveBin(pm);
      if (newBin) {
        const reexecArgs = buildReexecArgs(flags);
        const reexecEnv: Record<string, string | undefined> = {
          ...env,
          [UPGRADE_REEXEC_ENV]: "1",
          [UPGRADE_PREV_VERSION_ENV]: cliVersionBefore,
          [UPGRADE_TARGET_VERSION_ENV]: latestVersion ?? "",
        };
        const spawner = overrides.spawnReexec ?? defaultSpawnReexec;
        const child = spawner(newBin, reexecArgs, reexecEnv);
        if (!child.error && child.status !== null) {
          return child.status;
        }
        console.warn(
          `[Upgrade] Warning: could not re-exec newly installed binary '${newBin}' (${child.error?.message ?? "unknown error"}); continuing in-process.`,
        );
      } else {
        console.warn(
          `[Upgrade] Warning: could not locate newly installed musememory binary for re-exec; continuing in-process.`,
        );
      }
    }

    const results: UpgradeTargetResult[] = [];
    const actionsTaken: string[] = [];

    if (globalPackageError) {
      actionsTaken.push(`Global package upgrade failed: ${globalPackageError}`);
    } else if (globalPackageUpgraded || (isReexec && cliVersionBefore !== cliVersionAfter)) {
      actionsTaken.push(`Upgraded global CLI package: v${cliVersionBefore} -> v${cliVersionAfter}`);
    } else if (dryRun && latestVersion && compareVersions(currentVersion, latestVersion) < 0) {
      actionsTaken.push(`[dry-run] Would upgrade global CLI package: v${currentVersion} -> v${latestVersion}`);
    }

    const steps: UpgradeStep[] = [];

    for (const target of targets) {
      steps.push({
        level: 3,
        title: `Upgrade [${target.scope}] ${target.name}`,
        action: async () => {
          const result: UpgradeTargetResult = {
            scope: target.scope,
            name: target.name,
            path: target.path,
            memoryDir: target.memoryDir,
            registered: target.registered,
            cliVersionBefore,
            cliVersionAfter,
            schemaVersionBefore: null,
            schemaVersionAfter: null,
            schemaStatus: "n/a",
            lockfileStatus: "not present",
            status: "up to date",
            actionsTaken: [],
          };
          results.push(result);

          let targetFailed = false;
          let targetChanged = globalPackageUpgraded || (isReexec && cliVersionBefore !== cliVersionAfter);

          if (target.scope === "global" && globalPackageError) {
            targetFailed = true;
            result.errorKind = "package";
            result.error = globalPackageError;
            result.remediation = `Run '${pm === "bun" ? "bun add -g" : pm === "pnpm" ? "pnpm add -g" : pm === "yarn" ? "yarn global add" : "npm install -g"} musememory@latest'`;
          }

          // 1. Refresh owning Bun lockfile (deduplicated per workspace root).
          const lockOutcome = getWorkspaceLockOutcome(target.path, target.scope);
          result.lockfileStatus = lockOutcome.status;
          result.lockfilePath = lockOutcome.lockfilePath;
          result.lockfileVersionBefore = lockOutcome.versionBefore;
          result.lockfileVersionAfter = lockOutcome.versionAfter;
          if (lockOutcome.action) result.actionsTaken.push(lockOutcome.action);
          if (lockOutcome.status === "refreshed") targetChanged = true;
          if (lockOutcome.status === "failed") {
            targetFailed = true;
            if (!result.error) {
              result.errorKind = "lockfile";
              result.error = lockOutcome.error;
              result.remediation = lockOutcome.remediation;
            }
          }

          // 2. Check registered/discovered project path existence.
          const pStatus = pathStatus(target.path);
          const mStatus = pathStatus(target.memoryDir);
          if (target.registered && pStatus === "missing" && mStatus === "missing") {
            targetFailed = true;
            result.schemaStatus = "missing";
            result.errorKind = "missing";
            result.error = `Registered project path does not exist: ${target.path}`;
            result.remediation = `Verify the path or remove it with 'memory projects remove ${shellQuote(target.name)}'`;
            result.status = "failed";
            return;
          }

          // 3. Do not create .memory in project targets that don't have one yet.
          if (mStatus === "missing" && !target.createStoreIfMissing) {
            result.schemaStatus = "missing";
            if (!result.remediation) {
              result.remediation = `Run 'memory init ${shellQuote(target.path)}' to initialize this store.`;
            }
            result.status = targetFailed
              ? "failed"
              : targetChanged && !dryRun
                ? "upgraded"
                : "skipped";
            return;
          }

          // 4. Inspect permissions / POSIX ACLs before any write or Vibeguard read.
          if (mStatus === "unreadable") {
            const report = inspectPerms(target.memoryDir);
            targetFailed = true;
            result.schemaStatus = "unreadable";
            result.errorKind = isAclIssueReport(report) ? "acl" : "permission";
            result.error = `Cannot access memory store at ${target.memoryDir} (permission denied).`;
            result.remediation = formatAclRemediation(target.memoryDir, report);
            result.status = "failed";
            return;
          }

          if (mStatus === "exists") {
            let permReport = inspectPerms(target.memoryDir);
            if (!permReport.ok) {
              const aclIssue = isAclIssueReport(permReport);
              const authorized =
                aclIssue &&
                (overrides.canRepairAclPath
                  ? overrides.canRepairAclPath(target.memoryDir)
                  : canRepairPath(target.memoryDir));

              if (dryRun) {
                const remediation = formatAclRemediation(target.memoryDir, permReport);
                if (authorized) {
                  result.schemaStatus = "skipped";
                  result.actionsTaken.push(
                    `[dry-run] Would repair POSIX ACL mask on ${target.memoryDir} (no chmod/chown)`,
                  );
                  result.remediation = remediation;
                  result.status = targetFailed ? "failed" : "skipped";
                } else {
                  targetFailed = true;
                  result.schemaStatus = "unreadable";
                  result.errorKind = aclIssue ? "acl" : "permission";
                  result.error = permReport.issues.map((i) => i.message).join(" ");
                  result.remediation = remediation;
                  result.status = "failed";
                }
                return;
              }

              if (aclIssue && authorized) {
                const repairRes = runAclRepair(target.memoryDir);
                for (const cmd of repairRes.commandsRun) {
                  result.actionsTaken.push(`Repaired POSIX ACL mask: ${cmd}`);
                  targetChanged = true;
                }
                permReport = inspectPerms(target.memoryDir);
              }

              if (!permReport.ok) {
                targetFailed = true;
                result.schemaStatus = "unreadable";
                result.errorKind = isAclIssueReport(permReport) ? "acl" : "permission";
                result.error = permReport.issues.map((i) => i.message).join(" ");
                result.remediation = formatAclRemediation(target.memoryDir, permReport);
                result.status = "failed";
                return;
              }
            }

            // 5. Vibeguard credential check on readable CURRENT.md / USER.md.
            const leaked: string[] = [];
            try {
              const currentPath = join(target.memoryDir, "CURRENT.md");
              if (existsSync(currentPath)) {
                const secrets = scanSecrets(readFileSync(currentPath, "utf-8"));
                if (secrets.length > 0) leaked.push(`CURRENT.md (${secrets.length} secret[s])`);
              }
              const uPath = userFilePath(target.memoryDir);
              if (existsSync(uPath)) {
                const secrets = scanSecrets(readFileSync(uPath, "utf-8"));
                if (secrets.length > 0) leaked.push(`USER.md (${secrets.length} secret[s])`);
              }
            } catch (err) {
              if (isPermissionError(err)) {
                const diag = diagnosePermissionError(err, target.memoryDir);
                targetFailed = true;
                result.errorKind = diag?.issues.some((i) => i.kind === "acl_mask") ? "acl" : "permission";
                result.error = diag?.message ?? (err instanceof Error ? err.message : String(err));
                result.status = "failed";
                return;
              }
            }
            if (leaked.length > 0) {
              targetFailed = true;
              result.errorKind = "secrets";
              result.error = `Vibeguard audit detected unmasked secrets: ${leaked.join(", ")}`;
              result.remediation = `Run 'memory scan-secrets ${shellQuote(target.memoryDir)}' and remove/redact secrets before retrying.`;
              result.status = "failed";
              return;
            }
          }

          // 6. Store alignment & schema migration.
          const repairInfo = await repairInstallation({
            workspaceRoot: target.path,
            memoryDir: target.memoryDir,
            global: target.scope === "global",
            dryRun,
            skipAgentConnect: true,
            createIfMissing: target.createStoreIfMissing,
            autoRepairAcl: false,
            inspectPermissions: inspectPerms,
            repairAcl: runAclRepair,
          });
          result.schemaVersionBefore = repairInfo.schemaVersionBefore ?? null;
          result.schemaVersionAfter = repairInfo.schemaVersionAfter ?? null;
          result.schemaStatus = repairInfo.schemaStatus ?? "n/a";
          result.actionsTaken.push(...repairInfo.actionsTaken);

          if (!repairInfo.repaired) {
            targetFailed = true;
            if (!result.error) {
              result.errorKind = repairInfo.errorKind ?? "other";
              result.error = (repairInfo.errors ?? ["Storage repair failed."]).join("; ");
              result.remediation = repairInfo.remediation;
            }
          } else if (
            repairInfo.schemaStatus === "migrated" ||
            (!dryRun && repairInfo.actionsTaken.length > 0)
          ) {
            targetChanged = true;
          }

          if (targetFailed) {
            result.status = "failed";
          } else if (dryRun) {
            result.status = result.actionsTaken.length > 0 ? "skipped" : "up to date";
          } else if (targetChanged) {
            result.status = "upgraded";
          } else {
            result.status = "up to date";
          }
        },
      });
    }

    // 7. Agent platform auto-wiring (once per invocation).
    if (!overrides.skipAgentConnect) {
      steps.push({
        level: 4,
        title: "Agent Platforms & Skills Auto-Wiring",
        action: async () => {
          if (overrides.connectAgents) {
            const count = overrides.connectAgents(dryRun);
            if (count > 0) {
              actionsTaken.push(
                dryRun
                  ? `[dry-run] Would auto-wire ${count} detected agent platform(s)`
                  : `Auto-wired ${count} detected agent platform(s)`,
              );
            }
            return;
          }
          const reports = connectAgent("all", undefined, { dryRun, force: false });
          const connected = reports.filter((r) => r.updated || r.installed).length;
          if (connected > 0) {
            actionsTaken.push(
              dryRun
                ? `[dry-run] Would auto-wire ${connected} detected agent platform(s)`
                : `Auto-wired ${connected} detected agent platform(s)`,
            );
          }
        },
      });
    }

    const loaderResult = await playGamifiedLoader(steps, {
      title: dryRun ? "UPGRADE DRY-RUN MATRIX" : "SYSTEM LEVEL-UP & UPGRADE MATRIX",
    });

    for (const r of results) {
      for (const act of r.actionsTaken) {
        actionsTaken.push(`[${r.scope}:${r.name}] ${act}`);
      }
    }

    overrides.onResults?.(results);
    formatTargetSummary(results);

    const failedTargets = results.filter((r) => r.status === "failed");
    const hasFailure = Boolean(globalPackageError) || failedTargets.length > 0 || !loaderResult.success;

    if (actionsTaken.length > 0) {
      console.log(`\n🔧 Actions:`);
      for (const act of actionsTaken) {
        console.log(`  • ${act}`);
      }
    }

    if (hasFailure) {
      console.error(`\n❌ [UPGRADE FAILED] ${failedTargets.length} target(s) failed${globalPackageError ? " (global package update also failed)" : ""}.`);
      for (const f of loaderResult.failedSteps) {
        console.error(`  ✗ ${f.step.title}: ${f.error?.message || f.error}`);
      }
      return 1;
    }

    console.log(`\n🏆 [LEVEL-UP COMPLETE] musememory is up to date across all checked targets.`);
    return 0;
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error(`\n❌ [UPGRADE FAILED] ${errorMsg}`);
    return 1;
  }
}

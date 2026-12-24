/**
 * POSIX ACL-aware permission helpers.
 *
 * #512 tightened every memory store to `0700` directories and `0600` files.
 * On POSIX, `chmod` and a restrictive `mode` at creation both rewrite the
 * access ACL *mask*, which is the upper bound for every named-user and
 * named-group entry. A shared store configured with `setfacl -m u:openbot:rwx`
 * therefore kept its named entry but ended up with `mask::---`, and ordinary
 * `chmod(dir, 0o700)` / `mkdirSync(..., { mode: 0o700 })` calls silently made
 * the store unusable for the intended peer.
 *
 * The helpers here keep the private default for an unshared store while:
 *  - skipping `chmod` when a path already has an extended access ACL;
 *  - creating new entries with an ACL-compatible mode when the parent has a
 *    default ACL, so inherited named-user grants remain effective;
 *  - inspecting masks/tree permissions for `doctor` and MCP error messages.
 */
import {
  accessSync,
  appendFileSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  statSync,
  writeFileSync,
  type WriteFileOptions,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { userInfo } from "node:os";

export type AclScope = "access" | "default";
export type AclEntryKind = "user" | "group" | "mask" | "other";

export interface AclEntry {
  scope: AclScope;
  kind: AclEntryKind;
  /** Numeric uid/gid for named entries, empty for base/mask/other entries. */
  qualifier: string;
  perms: string;
  raw: string;
}

export interface AclInspection {
  path: string;
  /** False only when the platform has no `getfacl` executable or it cannot run. */
  available: boolean;
  ownerUid?: number;
  groupGid?: number;
  entries: AclEntry[];
  error?: string;
}

export interface AclTreeInspection {
  available: boolean;
  inspections: Map<string, AclInspection>;
  stderr?: string;
}

export interface AclMaskMismatch {
  path: string;
  scope: AclScope;
  actualMask: string;
  requiredMask: string;
  maskedEntries: Array<{
    entry: AclEntry;
    effective: string;
  }>;
}

export interface PermissionIssue {
  path: string;
  kind: "acl_mask" | "missing_access" | "unreadable" | "permission_error";
  message: string;
  fix: string;
  scope?: AclScope;
}

export interface MemoryPermissionsReport {
  ok: boolean;
  inspected: boolean;
  path: string;
  currentUser: string;
  issues: PermissionIssue[];
  safeFix?: string;
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const ACL_DIR_CREATE_MODE = 0o777;
const ACL_FILE_CREATE_MODE = 0o666;

let getfaclUsable = process.platform !== "win32";

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function permSet(perms: string): Set<string> {
  const out = new Set<string>();
  for (const c of perms) if (c === "r" || c === "w" || c === "x") out.add(c);
  return out;
}

function permsFromSet(set: Set<string>): string {
  return ["r", "w", "x"].map((c) => (set.has(c) ? c : "-")).join("");
}

function unionPerms(permsList: string[]): string {
  const union = new Set<string>();
  for (const perms of permsList) {
    for (const c of permSet(perms)) union.add(c);
  }
  return permsFromSet(union);
}

function intersectPerms(a: string, b: string): string {
  const left = permSet(a);
  const right = permSet(b);
  return ["r", "w", "x"].map((c) => (left.has(c) && right.has(c) ? c : "-")).join("");
}

function isPermSubset(perms: string, mask: string): boolean {
  const p = permSet(perms);
  const m = permSet(mask);
  for (const c of p) if (!m.has(c)) return false;
  return true;
}

/** Regular files never need execute for a store read/write; keep their mask rw. */
function desiredPermsForPath(path: string, perms: string): string {
  try {
    if (!statSync(path).isDirectory()) return perms.replace(/x/g, "-");
  } catch {}
  return perms;
}

function hasPerms(actual: string, required: string): boolean {
  const a = permSet(actual);
  for (const c of permSet(required)) if (!a.has(c)) return false;
  return true;
}

interface GetfaclRun {
  available: boolean;
  stdout: string;
  stderr: string;
  status: number | null;
}

function runGetfacl(args: string[]): GetfaclRun {
  if (!getfaclUsable) {
    return { available: false, stdout: "", stderr: "getfacl unavailable", status: null };
  }
  try {
    const res = spawnSync("getfacl", args, {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    if (res.error) {
      const code = (res.error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "EACCES") {
        getfaclUsable = false;
        return { available: false, stdout: "", stderr: res.error.message, status: null };
      }
      return { available: false, stdout: res.stdout ?? "", stderr: res.error.message, status: res.status };
    }
    return {
      available: true,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      status: res.status,
    };
  } catch (err) {
    return {
      available: false,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      status: null,
    };
  }
}

function parseAclOutput(
  stdout: string,
  fallbackPath: string,
  stderr?: string,
): Map<string, AclInspection> {
  const result = new Map<string, AclInspection>();
  let current: AclInspection | null = null;
  const ensureCurrent = (): AclInspection => {
    if (!current) {
      current = { path: fallbackPath, available: true, entries: [] };
      result.set(current.path, current);
    }
    return current;
  };

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const fileMatch = /^#\s*file:\s*(.+)$/.exec(line);
    if (fileMatch) {
      current = { path: fileMatch[1], available: true, entries: [] };
      result.set(current.path, current);
      continue;
    }
    const ownerMatch = /^#\s*owner:\s*(\d+)$/.exec(line);
    if (ownerMatch) {
      ensureCurrent().ownerUid = Number(ownerMatch[1]);
      continue;
    }
    const groupMatch = /^#\s*group:\s*(\d+)$/.exec(line);
    if (groupMatch) {
      ensureCurrent().groupGid = Number(groupMatch[1]);
      continue;
    }
    if (line.startsWith("#")) continue;

    const entryMatch = /^(default:)?(user|group|mask|other):([^:]*):([rwx-]{3})/.exec(line);
    if (!entryMatch) continue;
    const target = ensureCurrent();
    target.entries.push({
      scope: entryMatch[1] ? "default" : "access",
      kind: entryMatch[2] as AclEntryKind,
      qualifier: entryMatch[3] ?? "",
      perms: entryMatch[4],
      raw: line,
    });
  }

  if (stderr) {
    for (const inspection of result.values()) {
      if (inspection.entries.length === 0) inspection.error = stderr.trim();
    }
  }
  return result;
}

/** Inspect the POSIX access/default ACL of one path. Returns available:false when unsupported. */
export function inspectAcl(path: string): AclInspection {
  const target = resolve(path);
  const run = runGetfacl(["-p", "-n", "--", target]);
  if (!run.available) {
    return { path: target, available: false, entries: [], error: run.stderr };
  }
  const parsed = parseAclOutput(run.stdout, target, run.stderr);
  const inspection = parsed.get(target) ?? parsed.values().next().value ??
    { path: target, available: true, entries: [] };
  if (run.status !== 0 && !inspection.error) {
    inspection.error = run.stderr.trim() || `getfacl exited with status ${run.status}`;
  }
  return inspection;
}

/** Inspect a tree in one `getfacl -R` invocation. */
export function inspectAclTree(rootPath: string): AclTreeInspection {
  const target = resolve(rootPath);
  const run = runGetfacl(["-R", "-p", "-n", "--", target]);
  if (!run.available) return { available: false, inspections: new Map() };
  const parsed = parseAclOutput(run.stdout, target, run.stderr);
  if (run.status !== 0 && parsed.size > 0) {
    const root = parsed.get(target);
    if (root && !root.error && run.stderr.trim()) root.error = run.stderr.trim();
  }
  return { available: true, inspections: parsed, stderr: run.stderr || undefined };
}

function isNamedEntry(entry: AclEntry): boolean {
  return (entry.kind === "user" || entry.kind === "group") && entry.qualifier.length > 0;
}

/** True when the path has a POSIX extended access ACL (named entries and/or a mask). */
export function hasExtendedAccessAcl(inspection: AclInspection): boolean {
  return (
    inspection.available &&
    inspection.entries.some(
      (entry) => entry.scope === "access" && (entry.kind === "mask" || isNamedEntry(entry)),
    )
  );
}

/** True when the path carries a default ACL that new children will inherit. */
export function hasDefaultAcl(inspection: AclInspection): boolean {
  return inspection.available && inspection.entries.some((entry) => entry.scope === "default");
}

function accessMaskEntry(inspection: AclInspection, scope: AclScope): AclEntry | undefined {
  return inspection.entries.find((entry) => entry.scope === scope && entry.kind === "mask");
}

/** Entries limited by the ACL mask: owner group (`group::`), named users and named groups. */
function maskedEntries(scope: AclScope, inspection: AclInspection): AclEntry[] {
  return inspection.entries.filter(
    (entry) =>
      entry.scope === scope &&
      ((entry.kind === "group") || (entry.kind === "user" && entry.qualifier.length > 0)),
  );
}

export function aclMaskMismatches(inspection: AclInspection): AclMaskMismatch[] {
  const mismatches: AclMaskMismatch[] = [];
  if (!inspection.available) return mismatches;

  for (const scope of ["access", "default"] as const) {
    const mask = accessMaskEntry(inspection, scope);
    if (!mask) continue;
    const masked = maskedEntries(scope, inspection);
    const desired = masked.map((entry) => desiredPermsForPath(inspection.path, entry.perms));
    const broken = masked.filter((entry, i) => !isPermSubset(desired[i]!, mask.perms));
    if (broken.length === 0) continue;

    mismatches.push({
      path: inspection.path,
      scope,
      actualMask: mask.perms,
      requiredMask: unionPerms(desired),
      maskedEntries: broken.map((entry) => ({
        entry,
        effective: intersectPerms(entry.perms, mask.perms),
      })),
    });
  }
  return mismatches;
}

function describeEntry(entry: AclEntry): string {
  if (entry.kind === "user") return entry.qualifier ? `user:${entry.qualifier}` : "user::";
  if (entry.kind === "group") return entry.qualifier ? `group:${entry.qualifier}` : "group::";
  return `${entry.kind}::`;
}

function maskFixCommand(path: string, scope: AclScope, requiredMask: string): string {
  const scopeFlag = scope === "default" ? "-d " : "";
  return `setfacl ${scopeFlag}-m m::${requiredMask} ${shellQuote(path)}`;
}

/**
 * Create a directory path (recursively), preserving POSIX ACLs.
 *
 * Existing paths are tightened to 0700 only when they have no extended access
 * ACL. New paths under a parent with a default ACL are created with a neutral
 * mode so the inherited ACL entries and mask stay effective; otherwise they are
 * created privately at 0700 as #512 requires.
 */
function pathExistsOrThrow(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw err;
  }
}

export function ensurePrivateDirSync(dirPath: string): void {
  const target = resolve(dirPath);
  if (pathExistsOrThrow(target)) {
    enforcePrivateModeSync(target, DIR_MODE);
    return;
  }

  const missing: string[] = [];
  let current = target;
  while (!pathExistsOrThrow(current)) {
    missing.unshift(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  for (const segment of missing) {
    const parent = dirname(segment);
    const parentAcl = inspectAcl(parent);
    const inheritedDefault = hasDefaultAcl(parentAcl);
    const mode = inheritedDefault ? ACL_DIR_CREATE_MODE : DIR_MODE;
    try {
      mkdirSync(segment, { mode });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EEXIST") continue;
      throw err;
    }
  }

  if (pathExistsOrThrow(target)) enforcePrivateModeSync(target, DIR_MODE);
}

/** Mode to pass to `writeFileSync`/`mkdirSync` when creating a new path. */
export function privateCreateMode(
  targetPath: string,
  kind: "dir" | "file",
  privateMode: number = kind === "dir" ? DIR_MODE : FILE_MODE,
): number {
  const parentAcl = inspectAcl(dirname(resolve(targetPath)));
  if (hasDefaultAcl(parentAcl)) {
    return kind === "dir" ? ACL_DIR_CREATE_MODE : ACL_FILE_CREATE_MODE;
  }
  return privateMode;
}

/**
 * Tighten a path to its private mode, unless it carries an extended access ACL.
 *
 * `chmod` maps the group mode bits onto the ACL mask, so running it on an ACL
 * path destroys every named-user/group grant. Deliberate ACLs are left intact;
 * a plain path keeps the #512 private mode.
 */
export function enforcePrivateModeSync(path: string, mode: number): boolean {
  if (!existsSync(path)) return false;
  try {
    if ((statSync(path).mode & 0o777) === (mode & 0o777)) return false;
  } catch {
    return false;
  }
  const inspection = inspectAcl(path);
  if (hasExtendedAccessAcl(inspection) || hasDefaultAcl(inspection)) return false;
  try {
    chmodSync(path, mode);
    return true;
  } catch {
    // Best effort: a read-only or foreign-owned mount keeps the mode it has.
    return false;
  }
}

/** Write a file privately while preserving ACLs on creation and later updates. */
export function writePrivateFileSync(
  path: string,
  data: string | Uint8Array,
  options: { encoding?: BufferEncoding; mode?: number; flag?: string } = {},
): void {
  const target = resolve(path);
  const mode = options.mode ?? FILE_MODE;
  const existing = pathExistsOrThrow(target);
  const createMode = existing ? undefined : privateCreateMode(target, "file", mode);
  const writeOptions: WriteFileOptions = {
    encoding: options.encoding ?? "utf8",
    ...(createMode !== undefined ? { mode: createMode } : {}),
    ...(options.flag ? { flag: options.flag } : {}),
  };
  writeFileSync(target, data as string, writeOptions);
  enforcePrivateModeSync(target, mode);
}

/**
 * Create any missing files atomically (`wx`) with ACL-compatible modes.
 *
 * SQLite opens its database with a hard-coded `0644`, which clamps an inherited
 * default ACL mask to `r--` on a shared store. Pre-creating the main database
 * and its `-wal`/`-shm` sidecars here gives them the default ACL mask (`rw-`)
 * before SQLite opens them, without overwriting a sidecar another process
 * already created. Existing files are left untouched.
 */
export function ensurePrivateFilesSync(paths: string[], data = ""): void {
  const missing: string[] = [];
  for (const path of paths) {
    const target = resolve(path);
    if (!pathExistsOrThrow(target)) missing.push(target);
  }
  if (missing.length === 0) return;

  const createModes = new Map<string, number>();
  for (const target of missing) {
    const dir = dirname(target);
    let mode = createModes.get(dir);
    if (mode === undefined) {
      mode = hasDefaultAcl(inspectAcl(dir)) ? ACL_FILE_CREATE_MODE : FILE_MODE;
      createModes.set(dir, mode);
    }
    try {
      writeFileSync(target, data, { encoding: "utf8", mode, flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EEXIST") continue;
      throw err;
    }
    enforcePrivateModeSync(target, FILE_MODE);
  }
}

/** Append to a file privately: inherit ACLs on creation, never chmod an ACL path. */
export function appendPrivateFileSync(
  path: string,
  data: string | Uint8Array,
  options: { encoding?: BufferEncoding; mode?: number; flag?: string } = {},
): void {
  const target = resolve(path);
  const mode = options.mode ?? FILE_MODE;
  const existing = pathExistsOrThrow(target);
  const createMode = existing ? undefined : privateCreateMode(target, "file", mode);
  appendFileSync(target, data as string, {
    encoding: options.encoding ?? "utf8",
    ...(createMode !== undefined ? { mode: createMode } : {}),
    ...(options.flag ? { flag: options.flag } : {}),
  });
  enforcePrivateModeSync(target, mode);
}

interface Identity {
  uid: number | null;
  gids: number[];
  username: string;
}

function currentIdentity(): Identity {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const primaryGid = typeof process.getgid === "function" ? process.getgid() : null;
  const groups =
    typeof process.getgroups === "function"
      ? process.getgroups()
      : primaryGid !== null
        ? [primaryGid]
        : [];
  if (primaryGid !== null && !groups.includes(primaryGid)) groups.push(primaryGid);
  let username = uid !== null ? String(uid) : "unknown";
  try {
    const info = userInfo();
    if (info.username) username = info.username;
  } catch {}
  return { uid, gids: groups, username };
}

/** Effective POSIX permissions for a uid/gid set, accounting for named entries and the mask. */
export function effectivePermissions(
  inspection: AclInspection,
  uid: number | null,
  gids: number[],
): string {
  if (!inspection.available) return "---";
  const base = (kind: AclEntryKind, qualifier = "", scope: AclScope = "access") =>
    inspection.entries.find(
      (entry) =>
        entry.scope === scope &&
        entry.kind === kind &&
        entry.qualifier === qualifier,
    )?.perms;
  const mask = accessMaskEntry(inspection, "access")?.perms ?? "rwx";

  if (uid !== null && inspection.ownerUid !== undefined && uid === inspection.ownerUid) {
    return base("user", "") ?? "---";
  }

  if (uid !== null) {
    const namedUser = base("user", String(uid));
    if (namedUser) return intersectPerms(namedUser, mask);
  }

  const groupPerms: string[] = [];
  if (inspection.groupGid !== undefined && gids.includes(inspection.groupGid)) {
    const owningGroup = base("group", "");
    if (owningGroup) groupPerms.push(owningGroup);
  }
  for (const entry of inspection.entries) {
    if (
      entry.scope === "access" &&
      entry.kind === "group" &&
      entry.qualifier.length > 0 &&
      gids.includes(Number(entry.qualifier))
    ) {
      groupPerms.push(entry.perms);
    }
  }
  if (groupPerms.length > 0) {
    return intersectPerms(unionPerms(groupPerms), mask);
  }

  return base("other", "") ?? "---";
}

function describeDirEntry(entry: AclEntry): string {
  if (entry.kind === "mask") return "mask::";
  return describeEntry(entry);
}

function missingAccessFix(path: string, username: string, owner: boolean): string {
  if (owner) {
    return `setfacl -m u::rwx,m::rwx ${shellQuote(path)}`;
  }
  return `setfacl -m u:${username}:rwx,m::rwx ${shellQuote(path)}`;
}

/**
 * Inspect a store tree for ACL mask mismatches and inaccessible store dirs.
 *
 * Works from the active process identity: when the owner runs this it still
 * reports broken named-user masks other consumers will hit; when the peer runs
 * it additionally reports the paths that peer cannot access.
 */
export function inspectMemoryPermissions(memoryDir: string): MemoryPermissionsReport {
  const target = resolve(memoryDir);
  const identity = currentIdentity();
  const issues: PermissionIssue[] = [];
  const dedupe = new Set<string>();
  const addIssue = (issue: PermissionIssue) => {
    const key = `${issue.kind}:${issue.path}:${issue.scope ?? ""}:${issue.message}`;
    if (dedupe.has(key)) return;
    dedupe.add(key);
    issues.push(issue);
  };

  if (!existsSync(target)) {
    return {
      ok: true,
      inspected: false,
      path: target,
      currentUser: identity.username,
      issues: [],
    };
  }

  const tree = inspectAclTree(target);
  if (tree.available) {
    for (const inspection of tree.inspections.values()) {
      for (const mismatch of aclMaskMismatches(inspection)) {
        const broken = mismatch.maskedEntries
          .map(({ entry, effective }) => `${describeDirEntry(entry)}:${entry.perms} (effective ${effective})`)
          .join(", ");
        const scopeLabel = mismatch.scope === "default" ? "default ACL mask" : "ACL mask";
        addIssue({
          path: mismatch.path,
          kind: "acl_mask",
          scope: mismatch.scope,
          message:
            `POSIX ${scopeLabel} on ${shellQuote(mismatch.path)} is ${mismatch.actualMask}, ` +
            `which masks ${broken}; expected at least ${mismatch.requiredMask}.`,
          fix: maskFixCommand(mismatch.path, mismatch.scope, mismatch.requiredMask),
        });
      }
      if (inspection.error && inspection.entries.length === 0) {
        addIssue({
          path: inspection.path,
          kind: "unreadable",
          message: `Cannot inspect POSIX ACL on ${shellQuote(inspection.path)}: ${inspection.error}`,
          fix: `ls -ld ${shellQuote(inspection.path)} && getfacl -p ${shellQuote(inspection.path)}`,
        });
      }
    }
  }

  // Check the directories the store needs immediately, even when getfacl is
  // unavailable or `-R` cannot descend (the common mask::--- case).
  const requiredDirs = [target, resolve(target, "memories")];
  const checked = new Set<string>();
  for (const dir of requiredDirs) {
    if (checked.has(dir) || !existsSync(dir)) continue;
    checked.add(dir);
    const inspection = tree.inspections.get(dir) ?? inspectAcl(dir);
    if (!inspection.available) continue;
    const effective = effectivePermissions(inspection, identity.uid, identity.gids);
    if (!hasPerms(effective, "rwx")) {
      const owner =
        identity.uid !== null &&
        inspection.ownerUid !== undefined &&
        identity.uid === inspection.ownerUid;
      addIssue({
        path: dir,
        kind: "missing_access",
        message:
          `Current user '${identity.username}' has effective POSIX permissions '${effective}' on ` +
          `${shellQuote(dir)} (requires 'rwx' to read and write the memory store).`,
        fix: missingAccessFix(dir, identity.username, owner),
      });
    }
  }

  if (tree.available && tree.stderr) {
    for (const line of tree.stderr.split(/\r?\n/)) {
      const match = /^getfacl:\s*(.+?):\s*(Permission denied|Operation not permitted)/i.exec(line.trim());
      if (!match) continue;
      const badPath = match[1];
      addIssue({
        path: badPath,
        kind: "unreadable",
        message: `Cannot traverse ${shellQuote(badPath)} (${match[2]}); POSIX ACL or mode blocks this process.`,
        fix: `setfacl -m m::rwx ${shellQuote(badPath)}`,
      });
    }
  }

  if (!tree.available) {
    // No getfacl available: still test OS-level accessibility for this user.
    try {
      accessSync(target, constants.R_OK | constants.W_OK | constants.X_OK);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EACCES" || code === "EPERM") {
        addIssue({
          path: target,
          kind: "missing_access",
          message: `Cannot access ${shellQuote(target)} (${code}); current user '${identity.username}' needs rwx.`,
          fix: `setfacl -m u:${identity.username}:rwx,m::rwx ${shellQuote(target)}`,
        });
      }
    }
  }

  const fixes = Array.from(new Set(issues.map((issue) => issue.fix)));
  return {
    ok: issues.length === 0,
    inspected: tree.available,
    path: target,
    currentUser: identity.username,
    issues,
    ...(fixes.length > 0 ? { safeFix: fixes.join("\n") } : {}),
  };
}

export function isPermissionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; errno?: unknown; message?: unknown };
  if (record.code === "EACCES" || record.code === "EPERM") return true;
  if (typeof record.message === "string") {
    return /\bEACCES\b|\bEPERM\b|permission denied/i.test(record.message);
  }
  return false;
}

function errorPath(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const p = (err as { path?: unknown }).path;
    if (typeof p === "string" && p.length > 0) return p;
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string") {
      const quoted = /['"`]([^'"`]+)['"`]/.exec(msg);
      if (quoted) return quoted[1];
      const abs = /(\/[^\s:'"]+)/.exec(msg);
      if (abs) return abs[1];
    }
  }
  return fallback;
}

export interface PermissionFailureDiagnosis {
  failedPath: string;
  rawMessage: string;
  issues: PermissionIssue[];
  message: string;
}

function buildMaskIssues(inspection: AclInspection): PermissionIssue[] {
  const issues: PermissionIssue[] = [];
  for (const mismatch of aclMaskMismatches(inspection)) {
    const broken = mismatch.maskedEntries
      .map(({ entry, effective }) => `${describeEntry(entry)}:${entry.perms} (effective ${effective})`)
      .join(", ");
    const scopeLabel = mismatch.scope === "default" ? "default ACL mask" : "ACL mask";
    issues.push({
      path: mismatch.path,
      kind: "acl_mask",
      scope: mismatch.scope,
      message:
        `POSIX ${scopeLabel} on ${shellQuote(mismatch.path)} is ${mismatch.actualMask}, ` +
        `which masks ${broken}; expected at least ${mismatch.requiredMask}.`,
      fix: maskFixCommand(mismatch.path, mismatch.scope, mismatch.requiredMask),
    });
  }
  return issues;
}

function renderPermissionDiagnosis(
  failedPath: string,
  rawMessage: string,
  issues: PermissionIssue[],
  memoryDir: string,
): string {
  const identity = currentIdentity();
  const lines: string[] = [];
  lines.push(`Permission denied accessing the musememory store: ${rawMessage}`);
  lines.push(`Failing path: ${failedPath}`);
  if (issues.length > 0) {
    lines.push("Detected:");
    for (const issue of issues) lines.push(`  - ${issue.message}`);
    lines.push("Safe fix (run as the store owner, outside the MCP server; no chmod):");
    for (const fix of Array.from(new Set(issues.map((issue) => issue.fix)))) {
      lines.push(`  ${fix}`);
    }
  } else {
    lines.push(
      `No POSIX ACL mask mismatch was found. Grant '${identity.username}' access to the store with a POSIX ACL ` +
        `instead of chmod (chmod rewrites ACL masks):`,
    );
    lines.push(
      `  setfacl -R -m u:${identity.username}:rwX -m m::rwX ${shellQuote(resolve(memoryDir))}`,
    );
    lines.push(
      `  find ${shellQuote(resolve(memoryDir))} -type d -exec setfacl -d -m u:${identity.username}:rwX -m m::rwX {} +`,
    );
  }
  lines.push(
    "Important: do not run 'chmod 0700' or 'chmod 0600' on a shared store — chmod rewrites the POSIX ACL mask " +
      "and hides named-user grants. Verify with: getfacl -p " +
      shellQuote(issues[0]?.path ?? resolve(memoryDir)),
  );
  return lines.join("\n");
}

/**
 * Structured diagnosis for a permission failure. Returns null when `err` is
 * not an EACCES/EPERM-class error. `doctor` uses this to surface the exact
 * failing path and repair command, while MCP turns it into its tool error.
 */
export function diagnosePermissionError(
  err: unknown,
  memoryDir: string,
): PermissionFailureDiagnosis | null {
  if (!isPermissionError(err)) return null;
  const failedPath = resolve(errorPath(err, resolve(memoryDir)));
  const rawMessage = err instanceof Error ? err.message : String(err);
  let report: MemoryPermissionsReport | null = null;
  try {
    report = inspectMemoryPermissions(memoryDir);
  } catch {}

  const issues = [...(report?.issues ?? [])];
  // If the failing path is outside the inspected tree (e.g. a per-request dir),
  // inspect the failing path and its parent for a mask mismatch as well.
  if (!issues.some((issue) => failedPath.startsWith(resolve(issue.path)))) {
    for (const candidate of [failedPath, dirname(failedPath)]) {
      try {
        const single = inspectAcl(candidate);
        if (single.available) issues.push(...buildMaskIssues(single));
      } catch {}
      if (issues.length > 0) break;
    }
  }
  if (issues.length === 0) {
    // Even without a visible ACL mismatch, the error names a path the current
    // user cannot use; make that explicit instead of returning nothing.
    const identity = currentIdentity();
    const fix = `setfacl -R -m u:${identity.username}:rwX -m m::rwX ${shellQuote(resolve(memoryDir))}`;
    issues.push({
      path: failedPath,
      kind: "permission_error",
      message: `Cannot access ${shellQuote(failedPath)} (${rawMessage}).`,
      fix,
    });
  }
  return {
    failedPath,
    rawMessage,
    issues,
    message: renderPermissionDiagnosis(failedPath, rawMessage, issues, memoryDir),
  };
}

/**
 * Turn a permission failure into an actionable message with the exact path and
 * a safe ACL repair. Returns null for errors that are not permission failures.
 */
export function formatMemoryAccessError(err: unknown, memoryDir: string): string | null {
  return diagnosePermissionError(err, memoryDir)?.message ?? null;
}

export interface AclRepairResult {
  repaired: boolean;
  commandsRun: string[];
  failed: Array<{ path: string; command: string; error: string }>;
  unauthorizedPaths: string[];
  skippedReason?: string;
}

/**
 * True when the current process is allowed to modify POSIX ACLs on `targetPath`
 * (either root or the owner of the path).
 */
export function canRepairAcl(targetPath: string, inspection?: AclInspection): boolean {
  if (process.platform === "win32" || typeof process.getuid !== "function") return false;
  const uid = process.getuid();
  if (uid === 0) return true;
  let ownerUid = inspection?.ownerUid;
  if (ownerUid === undefined) {
    try {
      ownerUid = statSync(targetPath).uid;
    } catch {
      return false;
    }
  }
  return uid === ownerUid;
}

/** True when a permissions report contains POSIX ACL mask / shared-access issues. */
export function isAclIssueReport(report: MemoryPermissionsReport): boolean {
  return report.issues.some((issue) => issue.kind === "acl_mask");
}

/**
 * Format exact host-side `getfacl`/`setfacl` remediation for a store report,
 * explicitly forbidding `chmod`/`chown` on shared stores.
 */
export function formatAclRemediation(memoryDir: string, report: MemoryPermissionsReport): string {
  const target = resolve(memoryDir);
  const lines: string[] = [];
  lines.push(`Inspect ACLs: getfacl -p -n ${shellQuote(target)}`);
  const fixes = Array.from(new Set(report.issues.map((issue) => issue.fix).filter(Boolean)));
  for (const fix of fixes) {
    lines.push(`Run as store owner/admin: ${fix}`);
  }
  const hasMaskIssue = report.issues.some((issue) => issue.kind === "acl_mask");
  const hasDefaultFix = fixes.some((f) => f.includes("setfacl -d"));
  if (hasMaskIssue && !hasDefaultFix) {
    lines.push(
      `Restore default ACL mask on directories: find ${shellQuote(target)} -type d -exec setfacl -d -m m::rwx {} +`,
    );
  }
  if (!hasMaskIssue && fixes.length === 0) {
    lines.push(
      `Grant access for '${report.currentUser}': setfacl -R -m u:${report.currentUser}:rwX -m m::rwX ${shellQuote(target)}`,
    );
    lines.push(
      `Set default ACL on directories: find ${shellQuote(target)} -type d -exec setfacl -d -m u:${report.currentUser}:rwX -m m::rwX {} +`,
    );
  }
  lines.push(
    "Do NOT run 'chmod 0700', 'chmod 0600', or 'chown' on a shared store — chmod rewrites the POSIX ACL mask and hides named-user grants.",
  );
  return lines.join("\n");
}

/**
 * Safely repair POSIX ACL mask mismatches on paths owned by the current user
 * (or root) using `setfacl`. Never calls `chmod` or `chown`, and never touches
 * paths owned by another user.
 */
export function repairAclMasksSync(memoryDir: string): AclRepairResult {
  const target = resolve(memoryDir);
  const commandsRun: string[] = [];
  const failed: Array<{ path: string; command: string; error: string }> = [];
  const unauthorizedPaths: string[] = [];

  if (process.platform === "win32") {
    return {
      repaired: false,
      commandsRun,
      failed,
      unauthorizedPaths,
      skippedReason: "POSIX ACL repair is not supported on Windows.",
    };
  }

  const tree = inspectAclTree(target);
  if (!tree.available) {
    return {
      repaired: false,
      commandsRun,
      failed,
      unauthorizedPaths,
      skippedReason: "getfacl is not available on this host.",
    };
  }

  const pendingFixes: Array<{ path: string; args: string[]; command: string; inspection: AclInspection }> = [];
  for (const inspection of tree.inspections.values()) {
    for (const mismatch of aclMaskMismatches(inspection)) {
      const args = mismatch.scope === "default"
        ? ["-d", "-m", `m::${mismatch.requiredMask}`, "--", mismatch.path]
        : ["-m", `m::${mismatch.requiredMask}`, "--", mismatch.path];
      pendingFixes.push({
        path: mismatch.path,
        args,
        command: `setfacl ${mismatch.scope === "default" ? "-d " : ""}-m m::${mismatch.requiredMask} ${shellQuote(mismatch.path)}`,
        inspection,
      });
    }
  }

  if (pendingFixes.length === 0) {
    return {
      repaired: false,
      commandsRun,
      failed,
      unauthorizedPaths,
      skippedReason: "No repairable POSIX ACL mask mismatches found.",
    };
  }

  for (const fix of pendingFixes) {
    if (!canRepairAcl(fix.path, fix.inspection)) {
      if (!unauthorizedPaths.includes(fix.path)) unauthorizedPaths.push(fix.path);
      continue;
    }
    const res = spawnSync("setfacl", fix.args, { encoding: "utf8" });
    if (res.error) {
      failed.push({
        path: fix.path,
        command: fix.command,
        error: res.error.message,
      });
      continue;
    }
    if (res.status !== 0) {
      failed.push({
        path: fix.path,
        command: fix.command,
        error: (res.stderr || `setfacl exited with status ${res.status}`).trim(),
      });
      continue;
    }
    commandsRun.push(fix.command);
  }

  return {
    repaired: commandsRun.length > 0 && failed.length === 0 && unauthorizedPaths.length === 0,
    commandsRun,
    failed,
    unauthorizedPaths,
    ...(unauthorizedPaths.length > 0
      ? { skippedReason: `Current process lacks ownership/authority to modify ACLs on ${unauthorizedPaths.length} path(s).` }
      : {}),
  };
}

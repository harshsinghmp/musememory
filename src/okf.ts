import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import * as yaml from "js-yaml";
import type { MemoryEntry, MemoryStatus, MemoryType } from "./types.ts";
import { get, isTombstoned, list, nowIso, save, extractEntryText, type Store } from "./store.ts";
import { makeId } from "./store/propose.ts";
import { slugifyId } from "./store/mirror.ts";
import { validateEntry } from "./schema.ts";
import { redactSecrets, scanSecrets } from "./secrets.ts";
import { isWithinRoot, resolveWithin } from "./paths.ts";
import { recordAuditEvent } from "./audit.ts";
import { normalizeMemoryStatus, normalizeMemoryType } from "./migrator/types.ts";
import { formatMetricsSummary, readMetricLines, summarizeMetrics } from "./observability/metrics.ts";
import { collectLoops } from "./governor.ts";
import { applyExpiryPolicy } from "./retention/expiry_policy.ts";
import { workspaceRootFor } from "./root.ts";

export const OKF_VERSION = "0.2";
export const OKF_ENTRY_MARKER = "<!-- okf-entry -->";
export const OKF_AUTO_STACK_THRESHOLD = 50;

export const MAX_OKF_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_OKF_BUNDLE_BYTES = 64 * 1024 * 1024;
export const MAX_OKF_FILES = 10_000;
export const MAX_OKF_DEPTH = 32;

export type OkfSplitMode = "auto" | "file" | "type";

export interface OkfExportOptions {
  split?: OkfSplitMode;
  project?: string;
}

export interface OkfExportResult {
  version: string;
  outDir: string;
  split: OkfSplitMode;
  exported: number;
  stackedTypes: string[];
  filesWritten: number;
  includedDailySummaries: number;
  includedSessions: number;
  includedMetricsOverview: boolean;
}

export interface OkfImportLimits {
  maxFileBytes?: number;
  maxBundleBytes?: number;
  maxFiles?: number;
  maxDepth?: number;
}

export interface OkfImportOptions {
  dryRun?: boolean;
  overwrite?: boolean;
  project?: string;
  limits?: OkfImportLimits;
}

export interface OkfImportResult {
  would_import: number;
  imported: number;
  skipped: number;
  failed: number;
  dry_run: boolean;
  errors: string[];
  bundle_stats: {
    files_scanned: number;
    total_bytes: number;
    max_depth: number;
  };
}

const TOP_LEVEL_OKF_KEYS = new Set([
  "id",
  "title",
  "type",
  "status",
  "project",
  "tags",
  "created_at",
  "updated_at",
  "source",
]);

/** Explicit allowlist matching `schema.json` MemoryEntry properties (`additionalProperties: false`). */
const ALLOWED_MEMORY_FIELDS = new Set<string>([
  "id",
  "title",
  "content",
  "project",
  "status",
  "type",
  "draft",
  "salience",
  "created_at",
  "updated_at",
  "asserted_at",
  "valid_from",
  "valid_to",
  "valid_to_exact",
  "src_ts",
  "corrected_at",
  "correction_reason",
  "ended_at",
  "reverted_at",
  "mem_path",
  "triples",
  "last_accessed_at",
  "access_count",
  "idempotency_key",
  "content_hash",
  "trust",
  "score_retain",
  "decay_score",
  "confidence",
  "source_ids",
  "due_at",
  "expires_at",
  "expired_at",
  "expired_by",
  "pinned",
  "decay_model",
  "contains_instructions",
  "provenance",
  "reinforcement",
  "source",
  "tags",
  "supersedes",
  "superseded_by",
  "supersedes_id",
  "conflicts_with_id",
  "disputed_by",
  "verification",
  "last_confirmed_at",
  "related_memory_ids",
  "linked_memory_ids",
  "session_id",
  "test_command",
  "graph",
  "fingerprint",
  "stale_embedder",
  "temporal_mode",
  "quality",
  "utility",
  "evidence",
  "conflict_ids",
  "canonical_id",
  "negative",
  "scope",
  "archive_reason",
  "archived_at",
  "promotion",
  "anchors",
  "adr",
]);

const VALID_TYPES = new Set<MemoryType>([
  "session",
  "decision",
  "fix",
  "failure",
  "architecture",
  "operation",
  "constraint",
  "preference",
  "discovery",
  "negative",
  "adr",
]);

const VALID_STATUSES = new Set<MemoryStatus>([
  "candidate",
  "active",
  "confirmed",
  "superseded",
  "stale",
  "disputed",
  "rejected",
  "conflicted",
  "cold",
  "dormant",
  "archived",
  "expired",
]);

/**
 * Bijective escaping for `<!-- okf-entry -->` markers inside OKF Markdown bodies.
 *
 * Every `<!--` + k backslashes (`k >= 0`) followed by `\s*okf-entry\s*-->` becomes
 * `<!--` + `k+1` backslashes. Unescaping removes one backslash when `k >= 1`.
 * The escaped output can never contain an unescaped `<!-- okf-entry -->` marker,
 * and `unescapeOkfBody(escapeOkfBody(s)) === s` for every UTF-16 string `s`.
 */
export function escapeOkfBody(content: string): string {
  return content.replace(/<!--(\\*)(?=\s*okf-entry\s*-->)/gi, "<!--\\$1");
}

/** Inverse of `escapeOkfBody`. */
export function unescapeOkfBody(escaped: string): string {
  return escaped.replace(/<!--\\(\\*)(?=\s*okf-entry\s*-->)/gi, "<!--$1");
}

function safePathSegment(raw: string, fallback = "item"): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return cleaned;
}

export function serializeOkfEntry(entry: MemoryEntry): string {
  const xMuse: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry)) {
    if (v === undefined) continue;
    if (k === "content") continue;
    if (TOP_LEVEL_OKF_KEYS.has(k)) continue;
    xMuse[k] = v;
  }
  if (entry.type === undefined) {
    xMuse._type_omitted = true;
  }

  const frontmatter: Record<string, unknown> = {
    okf_version: OKF_VERSION,
    id: entry.id,
    title: entry.title,
    type: entry.type ?? "discovery",
    status: entry.status,
    project: entry.project,
    tags: entry.tags ?? [],
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    source: entry.source,
  };
  if (Object.keys(xMuse).length > 0) {
    frontmatter.x_muse = xMuse;
  }

  const yamlText = yaml.dump(frontmatter, {
    lineWidth: -1,
    noRefs: true,
    skipInvalid: true,
  });
  return `---\n${yamlText}---\n${escapeOkfBody(entry.content)}`;
}

interface ParsedFrontmatterChunk {
  frontmatter: Record<string, unknown>;
  body: string;
}

function splitFrontmatterChunk(chunk: string): ParsedFrontmatterChunk {
  let startLen = 0;
  if (chunk.startsWith("---\n")) startLen = 4;
  else if (chunk.startsWith("---\r\n")) startLen = 5;
  else throw new Error("Missing YAML frontmatter opening '---'");

  const rest = chunk.slice(startLen);
  const closeMatch = rest.match(/\r?\n---(?:\r?\n|$)/);
  if (!closeMatch || closeMatch.index === undefined) {
    throw new Error("Missing YAML frontmatter closing '---'");
  }

  const yamlText = rest.slice(0, closeMatch.index);
  const rawBody = rest.slice(closeMatch.index + closeMatch[0].length);
  const parsed = yaml.load(yamlText, { schema: yaml.JSON_SCHEMA });
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Frontmatter must be a YAML mapping");
  }

  return {
    frontmatter: parsed as Record<string, unknown>,
    body: unescapeOkfBody(rawBody),
  };
}

/**
 * Parses a single-entry or stacked OKF v0.2 Markdown file into raw chunks.
 */
export function parseOkfMarkdown(raw: string): ParsedFrontmatterChunk[] {
  if (raw.startsWith(`${OKF_ENTRY_MARKER}\n`)) {
    const stripped = raw.slice(OKF_ENTRY_MARKER.length + 1);
    const chunks = stripped.split(`\n${OKF_ENTRY_MARKER}\n`);
    return chunks.map((chunk) => splitFrontmatterChunk(chunk));
  }
  return [splitFrontmatterChunk(raw)];
}

function copySafeSubdirMarkdown(
  srcDir: string,
  destDir: string,
  destRoot: string,
): number {
  if (!existsSync(srcDir)) return 0;
  let lst;
  try {
    lst = lstatSync(srcDir);
  } catch {
    return 0;
  }
  if (!lst.isDirectory() || lst.isSymbolicLink()) return 0;

  let count = 0;
  mkdirSync(destDir, { recursive: true });
  for (const name of readdirSync(srcDir).sort()) {
    if (name.includes("\0") || name === "." || name === "..") continue;
    const srcFile = join(srcDir, name);
    const fl = lstatSync(srcFile);
    if (!fl.isFile() || fl.isSymbolicLink()) continue;
    if (!name.endsWith(".md") && !name.endsWith(".json") && !name.endsWith(".jsonl")) continue;
    const target = resolveWithin(destDir, name);
    if (!isWithinRoot(destRoot, target)) continue;
    const content = redactSecrets(readFileSync(srcFile, "utf8"));
    writeFileSync(target, content, "utf8");
    count++;
  }
  return count;
}

/**
 * Exports a musememory store into an Open Knowledge Format (OKF v0.2) directory bundle.
 */
export function exportOkfBundle(
  store: Store,
  outDir: string,
  options: OkfExportOptions = {},
): OkfExportResult {
  const split: OkfSplitMode = options.split ?? "auto";
  if (split !== "auto" && split !== "file" && split !== "type") {
    throw new Error(`Invalid OKF --split mode "${split}". Expected auto, file, or type.`);
  }

  const bundleRoot = resolve(outDir);
  mkdirSync(bundleRoot, { recursive: true });
  const memoriesDir = resolveWithin(bundleRoot, "memories");
  mkdirSync(memoriesDir, { recursive: true });

  const entries = list(store, options.project ? { project: options.project } : undefined)
    .slice()
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id));

  const byType = new Map<string, MemoryEntry[]>();
  for (const entry of entries) {
    const typeKey = safePathSegment(entry.type ?? "discovery", "discovery");
    const bucket = byType.get(typeKey) ?? [];
    bucket.push(entry);
    byType.set(typeKey, bucket);
  }

  const stackedTypes: string[] = [];
  let filesWritten = 0;

  for (const [typeKey, group] of [...byType.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (group.length === 0) continue;
    const useStacked =
      split === "type" || (split === "auto" && group.length > OKF_AUTO_STACK_THRESHOLD);

    if (useStacked) {
      const target = resolveWithin(memoriesDir, `${typeKey}.md`);
      const stacked = group.map((entry) => `${OKF_ENTRY_MARKER}\n${serializeOkfEntry(entry)}`).join("\n");
      writeFileSync(target, stacked, "utf8");
      stackedTypes.push(typeKey);
      filesWritten++;
    } else {
      const typeDir = resolveWithin(memoriesDir, typeKey);
      mkdirSync(typeDir, { recursive: true });
      const usedSlugs = new Set<string>();
      for (const entry of group) {
        const base = safePathSegment(entry.title || entry.id, slugifyId(entry.id));
        let slug = base;
        if (usedSlugs.has(slug)) {
          slug = `${base}--${slugifyId(entry.id)}`;
        }
        let counter = 2;
        while (usedSlugs.has(slug)) {
          slug = `${base}--${slugifyId(entry.id)}-${counter++}`;
        }
        usedSlugs.add(slug);
        const filePath = resolveWithin(typeDir, `${slug}.md`);
        writeFileSync(filePath, serializeOkfEntry(entry), "utf8");
        filesWritten++;
      }
    }
  }

  // Optional auxiliary bundle sections: daily-summaries/, sessions/, metrics/overview.md
  let includedDailySummaries = 0;
  if (store.memoryDir) {
    includedDailySummaries += copySafeSubdirMarkdown(
      join(store.memoryDir, "daily-summaries"),
      resolveWithin(bundleRoot, "daily-summaries"),
      bundleRoot,
    );
  }
  if (includedDailySummaries === 0 && entries.length > 0) {
    const byDate = new Map<string, MemoryEntry[]>();
    for (const entry of entries) {
      const day = String(entry.created_at || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const listForDay = byDate.get(day) ?? [];
      listForDay.push(entry);
      byDate.set(day, listForDay);
    }
    if (byDate.size > 0) {
      const dailyDir = resolveWithin(bundleRoot, "daily-summaries");
      mkdirSync(dailyDir, { recursive: true });
      const dates = [...byDate.keys()].sort().slice(-31);
      const wsRoot = store.memoryDir ? workspaceRootFor(store.memoryDir) : process.cwd();
      const loops = store.memoryDir ? collectLoops(store, wsRoot, store.memoryDir) : null;
      const expiryPreview = applyExpiryPolicy(store, undefined, { dryRun: true, project: options.project });
      for (const date of dates) {
        const dayEntries = byDate.get(date)!;
        const lines: string[] = [
          `# Daily Summary (${date})`,
          "",
          `Captures: ${dayEntries.length}`,
          "",
          ...dayEntries.map(
            (e) => `- [${e.id}] (${e.project}/${e.type ?? "discovery"}/${e.status}) ${redactSecrets(e.title)}`,
          ),
        ];
        if (expiryPreview.expired.length > 0) {
          lines.push("", `Expiry Dry-Run Candidates: ${expiryPreview.expired.length}`);
        }
        if (loops && loops.total > 0) {
          lines.push("", `Open Loops: ${loops.total}`);
        }
        writeFileSync(resolveWithin(dailyDir, `${date}.md`), lines.join("\n") + "\n", "utf8");
        includedDailySummaries++;
        filesWritten++;
      }
    }
  }

  let includedSessions = 0;
  if (store.memoryDir) {
    includedSessions += copySafeSubdirMarkdown(
      join(store.memoryDir, "sessions"),
      resolveWithin(bundleRoot, "sessions"),
      bundleRoot,
    );
  }
  const bySession = new Map<string, MemoryEntry[]>();
  for (const entry of entries) {
    if (!entry.session_id) continue;
    const bucket = bySession.get(entry.session_id) ?? [];
    bucket.push(entry);
    bySession.set(entry.session_id, bucket);
  }
  if (bySession.size > 0) {
    const sessionsDir = resolveWithin(bundleRoot, "sessions");
    mkdirSync(sessionsDir, { recursive: true });
    for (const [sessionId, bucket] of [...bySession.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const ordered = bucket
        .slice()
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id));
      const lines: string[] = [
        `# Session ${redactSecrets(sessionId)}`,
        "",
        `Entries: ${ordered.length}`,
        "",
        ...ordered.map(
          (e) => `- [${e.created_at}] ${e.id} (${e.type ?? "discovery"}) ${redactSecrets(e.title)}`,
        ),
      ];
      writeFileSync(
        resolveWithin(sessionsDir, `${safePathSegment(sessionId, "session")}.md`),
        lines.join("\n") + "\n",
        "utf8",
      );
      includedSessions++;
      filesWritten++;
    }
  }

  let includedMetricsOverview = false;
  if (store.memoryDir) {
    const metricLines = readMetricLines(store.memoryDir);
    if (metricLines && metricLines.length > 0) {
      const summary = summarizeMetrics(metricLines);
      const metricsDir = resolveWithin(bundleRoot, "metrics");
      mkdirSync(metricsDir, { recursive: true });
      const overview = `# Metrics Overview\n\n${redactSecrets(formatMetricsSummary(summary))}\n`;
      writeFileSync(resolveWithin(metricsDir, "overview.md"), overview, "utf8");
      includedMetricsOverview = true;
      filesWritten++;
    }
  }

  return {
    version: OKF_VERSION,
    outDir: bundleRoot,
    split,
    exported: entries.length,
    stackedTypes,
    filesWritten,
    includedDailySummaries,
    includedSessions,
    includedMetricsOverview,
  };
}

interface ScannedOkfFile {
  relPath: string;
  absPath: string;
  size: number;
}

function collectBoundedMemoriesFiles(
  bundleDir: string,
  limits: Required<OkfImportLimits>,
): { files: ScannedOkfFile[]; totalBytes: number; maxDepth: number; filesScanned: number } {
  if (!bundleDir || bundleDir.includes("\0")) {
    throw new Error("Invalid OKF bundle path");
  }
  const bundleRoot = resolve(bundleDir);
  if (!existsSync(bundleRoot)) {
    throw new Error(`OKF bundle directory does not exist: ${bundleDir}`);
  }
  const bundleStat = statSync(bundleRoot);
  if (!bundleStat.isDirectory()) {
    throw new Error(`OKF bundle path is not a directory: ${bundleDir}`);
  }

  const bundleReal = realpathSync(bundleRoot);
  const memoriesPath = resolveWithin(bundleRoot, "memories");
  if (!existsSync(memoriesPath)) {
    throw new Error(`OKF bundle missing memories/ directory: ${memoriesPath}`);
  }

  const memLstat = lstatSync(memoriesPath);
  if (memLstat.isSymbolicLink()) {
    const memTarget = realpathSync(memoriesPath);
    if (!isWithinRoot(bundleReal, memTarget)) {
      throw new Error(`Security Violation: memories/ symlink escapes bundle root "${bundleDir}"`);
    }
  }
  const memoriesReal = realpathSync(memoriesPath);
  if (!statSync(memoriesReal).isDirectory()) {
    throw new Error(`OKF memories/ path is not a directory: ${memoriesPath}`);
  }

  const collected: ScannedOkfFile[] = [];
  const visitedDirs = new Set<string>([memoriesReal]);
  let filesScanned = 0;
  let totalBytes = 0;
  let maxDepth = 0;

  const walk = (dir: string, depth: number) => {
    if (depth > limits.maxDepth) {
      throw new Error(`OKF import aborted: directory depth (${depth}) exceeds limit (${limits.maxDepth})`);
    }
    if (depth > maxDepth) maxDepth = depth;

    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of entries) {
      if (dirent.name.includes("\0") || dirent.name === "." || dirent.name === "..") {
        throw new Error(`Security Violation: invalid path segment "${dirent.name}"`);
      }
      const childPath = join(dir, dirent.name);
      const rel = relative(memoriesReal, childPath);
      resolveWithin(memoriesReal, rel);

      const lst = lstatSync(childPath);
      let targetPath = childPath;
      let targetStat = lst;

      if (lst.isSymbolicLink()) {
        let resolvedLink: string;
        try {
          resolvedLink = realpathSync(childPath);
        } catch {
          throw new Error(`Security Violation: broken symlink "${rel}" in OKF bundle`);
        }
        if (!isWithinRoot(memoriesReal, resolvedLink)) {
          throw new Error(`Security Violation: path traversal symlink "${rel}" escapes memories/`);
        }
        targetPath = resolvedLink;
        targetStat = statSync(resolvedLink);
      }

      if (targetStat.isDirectory()) {
        const nextDepth = depth + 1;
        if (nextDepth > limits.maxDepth) {
          throw new Error(`OKF import aborted: directory depth (${nextDepth}) exceeds limit (${limits.maxDepth})`);
        }
        const realDir = realpathSync(targetPath);
        if (visitedDirs.has(realDir)) continue;
        visitedDirs.add(realDir);
        walk(targetPath, nextDepth);
      } else if (targetStat.isFile()) {
        filesScanned++;
        if (filesScanned > limits.maxFiles) {
          throw new Error(`OKF import aborted: file count (${filesScanned}) exceeds limit (${limits.maxFiles})`);
        }
        if (targetStat.size > limits.maxFileBytes) {
          throw new Error(
            `OKF import aborted: file "${rel}" (${targetStat.size} bytes) exceeds ${limits.maxFileBytes} byte limit`,
          );
        }
        totalBytes += targetStat.size;
        if (totalBytes > limits.maxBundleBytes) {
          throw new Error(
            `OKF import aborted: bundle size (${totalBytes} bytes) exceeds ${limits.maxBundleBytes} byte limit`,
          );
        }
        if (dirent.name.toLowerCase().endsWith(".md")) {
          collected.push({ relPath: rel, absPath: targetPath, size: targetStat.size });
        }
      }
    }
  };

  walk(memoriesReal, 0);
  return { files: collected, totalBytes, maxDepth, filesScanned };
}

function buildEntryFromChunk(
  chunk: ParsedFrontmatterChunk,
  relPath: string,
  defaultProject?: string,
): MemoryEntry {
  const fm = chunk.frontmatter;
  const xMuseRaw = fm.x_muse;
  const xMuse =
    xMuseRaw && typeof xMuseRaw === "object" && !Array.isArray(xMuseRaw)
      ? (xMuseRaw as Record<string, unknown>)
      : {};

  const assembled: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(xMuse)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (ALLOWED_MEMORY_FIELDS.has(k) && v !== undefined) {
      assembled[k] = v;
    }
  }

  const now = nowIso();
  const relParts = relPath.split(/[\\/]/).filter(Boolean);
  const dirTypeHint =
    relParts.length >= 2 ? relParts[0] : basename(relPath, ".md");

  const rawTitle = fm.title !== undefined ? String(fm.title) : basename(relPath, ".md");
  const title = rawTitle.slice(0, 140);
  const content = chunk.body;

  const rawType = fm.type !== undefined ? String(fm.type) : undefined;
  let resolvedType: MemoryType | undefined;
  if (xMuse._type_omitted === true) {
    resolvedType = undefined;
  } else if (rawType && VALID_TYPES.has(rawType as MemoryType)) {
    resolvedType = rawType as MemoryType;
  } else if (rawType) {
    resolvedType = normalizeMemoryType(rawType);
  } else {
    resolvedType = normalizeMemoryType(dirTypeHint);
  }

  const rawStatus = fm.status !== undefined ? String(fm.status) : undefined;
  const resolvedStatus: MemoryStatus = rawStatus
    ? VALID_STATUSES.has(rawStatus as MemoryStatus)
      ? (rawStatus as MemoryStatus)
      : normalizeMemoryStatus(rawStatus)
    : "candidate";

  const rawId = fm.id !== undefined ? String(fm.id) : makeId(title || "okf");
  const createdAt = fm.created_at !== undefined ? String(fm.created_at) : now;
  const updatedAt = fm.updated_at !== undefined ? String(fm.updated_at) : createdAt;
  const project =
    fm.project !== undefined ? String(fm.project) : defaultProject || "default";
  const source = fm.source !== undefined ? String(fm.source) : "okf";
  const tags = Array.isArray(fm.tags) ? fm.tags.map(String) : [];

  assembled.id = rawId;
  assembled.title = title;
  assembled.content = content;
  assembled.project = project;
  assembled.status = resolvedStatus;
  if (resolvedType !== undefined) {
    assembled.type = resolvedType;
  } else {
    delete assembled.type;
  }
  assembled.created_at = createdAt;
  assembled.updated_at = updatedAt;
  assembled.source = source;
  assembled.tags = tags;

  return assembled as unknown as MemoryEntry;
}

/**
 * Imports entries from an OKF v0.2 bundle's `memories/` subtree with strict
 * size/count/depth/traversal bounds and Vibeguard secret scanning.
 */
export function importOkfBundle(
  store: Store,
  bundleDir: string,
  options: OkfImportOptions = {},
): OkfImportResult {
  const dryRun = Boolean(options.dryRun);
  const limits: Required<OkfImportLimits> = {
    maxFileBytes: options.limits?.maxFileBytes ?? MAX_OKF_FILE_BYTES,
    maxBundleBytes: options.limits?.maxBundleBytes ?? MAX_OKF_BUNDLE_BYTES,
    maxFiles: options.limits?.maxFiles ?? MAX_OKF_FILES,
    maxDepth: options.limits?.maxDepth ?? MAX_OKF_DEPTH,
  };

  const scanned = collectBoundedMemoriesFiles(bundleDir, limits);
  const errors: string[] = [];
  let wouldImport = 0;
  let imported = 0;
  let skipped = 0;
  let failed = 0;

  const entriesToPersist: MemoryEntry[] = [];

  for (const file of scanned.files) {
    let raw: string;
    try {
      raw = readFileSync(file.absPath, "utf8");
    } catch (err: unknown) {
      failed++;
      errors.push(`${file.relPath}: failed to read (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }

    let chunks: ParsedFrontmatterChunk[];
    try {
      chunks = parseOkfMarkdown(raw);
    } catch (err: unknown) {
      failed++;
      errors.push(`${file.relPath}: invalid OKF markdown (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      let entry: MemoryEntry;
      try {
        entry = buildEntryFromChunk(chunk, file.relPath, options.project);
      } catch (err: unknown) {
        failed++;
        errors.push(`${file.relPath}#${i + 1}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }

      const validRes = validateEntry(entry);
      if (!validRes.valid) {
        failed++;
        errors.push(`${file.relPath}#${i + 1} (${entry.id}): schema invalid: ${validRes.errors.join(", ")}`);
        continue;
      }

      const secrets = scanSecrets(extractEntryText(entry));
      if (secrets.length > 0) {
        failed++;
        errors.push(`${file.relPath}#${i + 1} (${entry.id}): secret detected by Vibeguard (${secrets.join(", ")})`);
        continue;
      }

      if (isTombstoned(store, entry.id)) {
        failed++;
        errors.push(`${file.relPath}#${i + 1} (${entry.id}): entry is tombstoned/deleted`);
        continue;
      }

      const existing = get(store, entry.id);
      if (existing && !options.overwrite) {
        skipped++;
        continue;
      }

      wouldImport++;
      if (!dryRun) {
        entriesToPersist.push(entry);
      }
    }
  }

  if (!dryRun) {
    for (const entry of entriesToPersist) {
      try {
        save(store, entry);
        imported++;
      } catch (err: unknown) {
        failed++;
        wouldImport = Math.max(0, wouldImport - 1);
        errors.push(`Failed to persist ${entry.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (imported > 0 && store.memoryDir) {
      recordAuditEvent(store.memoryDir, {
        operation: "import",
        entry_id: "okf_bundle",
        details: {
          format: "okf_v0.2",
          imported_count: imported,
          skipped_count: skipped,
          failed_count: failed,
        },
      });
    }
  }

  return {
    would_import: wouldImport,
    imported,
    skipped,
    failed,
    dry_run: dryRun,
    errors,
    bundle_stats: {
      files_scanned: scanned.filesScanned,
      total_bytes: scanned.totalBytes,
      max_depth: scanned.maxDepth,
    },
  };
}

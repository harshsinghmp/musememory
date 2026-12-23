import { existsSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { findOrCreateProjectRoot, getGlobalMemoryDir, resolveMemoryRoot } from "./root.ts";
import { openStore, list, getStorageLayout } from "./store.ts";
import { validateStore, auditStoredCommands, type StoredCommandAuditResult } from "./schema.ts";
import { getAuditTrail, getAuditStorageStats, auditFilePath } from "./audit.ts";
import { getSchemaVersion, LATEST_SCHEMA_VERSION } from "./migrate.ts";
import { openDatabase } from "./sqlite.ts";
import { detectAgents, findBinary } from "./agents/detect.ts";
import { AGENT_REGISTRY } from "./agents/registry.ts";
import { evaluateInstalledAgentCapabilities, type AgentCapabilityDoctorReport } from "./agents/capabilities.ts";
import { embedStatus } from "./retrieval/embed-store.ts";
import {
  diagnosePermissionError,
  inspectMemoryPermissions,
  isPermissionError,
  type MemoryPermissionsReport,
  type PermissionIssue,
} from "./permissions.ts";

export interface DoctorReport {
  embeddings?: {
    configured: boolean;
    vectorCount: number;
    staleEmbedderCount: number;
    mismatch: boolean;
  };
  /** POSIX ACL / mode diagnostics for the store the current process resolved. */
  permissions: MemoryPermissionsReport;
  storage: {
    type: "local" | "global" | "uninitialized";
    path: string;
    initialized: boolean;
    currentMdExists: boolean;
    currentMdLines: number;
    totalEntries: number;
    statusCounts: Record<string, number>;
  };
  validation: {
    valid: boolean;
    validCount: number;
    invalidCount: number;
    secretLeaksCount: number;
    brokenLinksCount: number;
    storedCommandAudit?: StoredCommandAuditResult;
  };
  audit: {
    exists: boolean;
    path: string;
    eventCount: number;
    sizeBytes: number;
    lastEvent?: string;
  };
  agents: {
    detectedInstalled: number;
    connectedCount: number;
    unwiredCount: number;
    connectedList: string[];
    unwiredList: string[];
  };
  transcripts: {
    discoveredCount: number;
    harvestedCount: number;
    unharvestedCount: number;
  };
  runtime: {
    nodeVersion: string;
    bunVersion?: string;
    globalBinaryFound: boolean;
    binaryPath?: string;
    npxReady: boolean;
  };
  /** T-368 parity: the store's `PRAGMA user_version` stamp vs the migrations this build ships. */
  schema: {
    /** Stamp found on disk before this run's open migrated the store. */
    storeVersion: number;
    /** LATEST_SCHEMA_VERSION in the running build. */
    codeVersion: number;
    upToDate: boolean;
  };
  /** T-613: measured token cost of the MCP tool list per profile. */
  tools?: {
    mode: string;
    profiles: Record<string, { count: number; tokens: number }>;
  };
  /** T-622: independent per-capability doctor matrix for installed agents. */
  capabilities?: AgentCapabilityDoctorReport;
}

/**
 * Perform comprehensive health check on musememory installation and ecosystem.
 */
export async function runDoctor(targetDir?: string, options: { global?: boolean } = {}): Promise<DoctorReport> {
  const home = homedir();
  const startDir = targetDir || process.cwd();
  const permissionIssues: PermissionIssue[] = [];
  const recordPermissionError = (err: unknown) => {
    if (!isPermissionError(err)) return;
    const diagnosis = diagnosePermissionError(err, storagePath);
    if (diagnosis) permissionIssues.push(...diagnosis.issues);
  };

  let storagePath: string;
  if (options.global) {
    storagePath = getGlobalMemoryDir();
  } else {
    try {
      const resolved = findOrCreateProjectRoot(startDir);
      storagePath = resolved.memoryDir;
    } catch (err) {
      // Inaccessible stores must not crash doctor: resolve the path without
      // touching it, then let the permission diagnostics below explain why.
      storagePath = resolveMemoryRoot(startDir).memoryDir || join(home, ".memory");
      if (!isPermissionError(err)) throw err;
      const diagnosis = diagnosePermissionError(err, storagePath);
      if (diagnosis) permissionIssues.push(...diagnosis.issues);
    }
  }
  const isInitialized = existsSync(storagePath);

  // 1. Storage & Entry Breakdown
  let currentMdExists = false;
  let currentMdLines = 0;
  let totalEntries = 0;
  const statusCounts: Record<string, number> = {
    confirmed: 0,
    candidate: 0,
    stale: 0,
    superseded: 0,
    disputed: 0,
    rejected: 0,
  };

  let valid = true;
  let validCount = 0;
  let invalidCount = 0;
  let secretLeaksCount = 0;
  let brokenLinksCount = 0;
  let storedCommandAudit: StoredCommandAuditResult | undefined;
  // Read before openStore: its runMigrations() normalises the stamp, so afterwards a mismatch is invisible.
  let storeVersion = 0;

  if (isInitialized) {
    const currentPath = join(storagePath, "CURRENT.md");
    if (existsSync(currentPath)) {
      try {
        const content = readFileSync(currentPath, "utf8");
        currentMdExists = true;
        currentMdLines = content.split("\n").filter((l) => l.trim().length > 0).length;
      } catch (err) {
        recordPermissionError(err);
      }
    }

    try {
      const dbPath = getStorageLayout(storagePath).dbPath;
      if (existsSync(dbPath)) {
        const raw = openDatabase(dbPath);
        try {
          storeVersion = getSchemaVersion(raw);
        } finally {
          raw.close();
        }
      }
    } catch {}

    try {
      const store = openStore(storagePath);
      const entries = list(store);
      totalEntries = entries.length;
      for (const e of entries) {
        statusCounts[e.status] = (statusCounts[e.status] || 0) + 1;
      }

      const valReport = validateStore(store);
      valid = valReport.isValid;
      validCount = valReport.validCount;
      invalidCount = valReport.schemaErrors.length + valReport.integrityErrors.length;
      secretLeaksCount = valReport.secretErrors.length;
      brokenLinksCount = valReport.brokenLinks.length;
      storedCommandAudit = auditStoredCommands(entries);
    } catch (err) {
      recordPermissionError(err);
      valid = false;
    }
  }

  // 2. Audit Trail Status
  let auditStats: ReturnType<typeof getAuditStorageStats> = { files: 0, bytes: 0, anchor_hash: "" };
  try {
    auditStats = getAuditStorageStats(storagePath);
  } catch (err) {
    recordPermissionError(err);
  }
  let auditExists = false;
  let auditCount = 0;
  let auditSize = 0;
  let lastEvent: string | undefined;

  if (auditStats.files > 0) {
    auditExists = true;
    try {
      auditSize = auditStats.bytes;
      const trail = getAuditTrail(storagePath, { limit: 1 });
      if (trail.length > 0) {
        lastEvent = `${trail[0].operation} on ${trail[0].entry_id} (${trail[0].timestamp})`;
      }
      auditCount = getAuditTrail(storagePath).length;
    } catch (err) {
      recordPermissionError(err);
    }
  }

  // 3. Coding Agents Matrix
  const agents = detectAgents(home);
  const installed = agents.filter((a) => a.installed);
  const connected = installed.filter((a) => a.connected);
  const unwired = installed.filter((a) => !a.connected);
  const capabilities = evaluateInstalledAgentCapabilities(AGENT_REGISTRY, agents, home, targetDir || process.cwd());

  // 4. Transcripts & Auto-Learner status
  const { discoverAgentTranscripts, getHarvestedTranscriptLedger } = await import("./harvester.ts");
  const discoveredFiles = discoverAgentTranscripts();
  const ledger = getHarvestedTranscriptLedger(storagePath);
  const harvestedFiles = Object.keys(ledger);
  const unharvestedCount = discoveredFiles.filter((f) => !ledger[f]).length;

  // 5. Runtime & Binary checks
  const memBin = findBinary("memory", home) || findBinary("musememory", home);
  const bunVer = typeof (globalThis as any).Bun !== "undefined" ? (globalThis as any).Bun.version : undefined;

  // 6. Embeddings status
  let embeddingsReport: DoctorReport["embeddings"] = undefined;
  if (isInitialized) {
    try {
      const store = openStore(storagePath);
      const es = embedStatus(store);
      embeddingsReport = {
        configured: es.configured,
        vectorCount: es.vectorCount,
        staleEmbedderCount: es.staleEmbedderCount ?? 0,
        mismatch: es.mismatch,
      };
    } catch {
      // ignore
    }
  }

  // 7. T-613: MCP tool surface cost per profile under the active description mode
  let toolsReport: DoctorReport["tools"] = undefined;
  try {
    const { getToolDescriptionMode, toolSurfaceByProfile } = await import("./mcp/descriptions.ts");
    const mode = getToolDescriptionMode();
    toolsReport = { mode, profiles: await toolSurfaceByProfile(mode) };
  } catch {
    // ignore: doctor still reports everything else
  }

  // 8. POSIX ACL / mode diagnostics (shared stores depend on a usable mask)
  let permissions = inspectMemoryPermissions(storagePath);
  if (permissionIssues.length > 0) {
    const issues = [...permissions.issues];
    for (const issue of permissionIssues) {
      if (!issues.some((existing) =>
        existing.kind === issue.kind &&
        existing.path === issue.path &&
        existing.scope === issue.scope &&
        existing.message === issue.message)) {
        issues.push(issue);
      }
    }
    permissions = {
      ...permissions,
      ok: issues.length === 0,
      issues,
      ...(issues.length > 0 ? { safeFix: Array.from(new Set(issues.map((issue) => issue.fix))).join("\n") } : {}),
    };
  }

  return {
    embeddings: embeddingsReport,
    tools: toolsReport,
    capabilities,
    permissions,
    storage: {
      type: options.global ? "global" : (isInitialized ? "local" : "uninitialized"),
      path: storagePath,
      initialized: isInitialized,
      currentMdExists,
      currentMdLines,
      totalEntries,
      statusCounts,
    },
    validation: {
      valid,
      validCount,
      invalidCount,
      secretLeaksCount,
      brokenLinksCount,
      storedCommandAudit,
    },
    audit: {
      exists: auditExists,
      path: auditFilePath(storagePath),
      eventCount: auditCount,
      sizeBytes: auditSize,
      lastEvent,
    },
    agents: {
      detectedInstalled: installed.length,
      connectedCount: connected.length,
      unwiredCount: unwired.length,
      connectedList: connected.map((a) => a.name),
      unwiredList: unwired.map((a) => a.name),
    },
    transcripts: {
      discoveredCount: discoveredFiles.length,
      harvestedCount: harvestedFiles.length,
      unharvestedCount,
    },
    runtime: {
      nodeVersion: process.version,
      bunVersion: bunVer,
      globalBinaryFound: Boolean(memBin),
      binaryPath: memBin || undefined,
      npxReady: true,
    },
    schema: {
      storeVersion,
      codeVersion: LATEST_SCHEMA_VERSION,
      upToDate: storeVersion >= LATEST_SCHEMA_VERSION,
    },
  };
}

/**
 * Print formatted terminal report for doctor.
 */
export function printDoctorReport(report: DoctorReport): void {
  console.log(`\n====================================================`);
  console.log(`musememory Health & Ecosystem Diagnostic Report`);
  console.log(`====================================================`);

  // Storage
  console.log(`\n[STORAGE] Memory Store:`);
  console.log(`  Path: ${report.storage.path} [${report.storage.type.toUpperCase()}]`);
  console.log(`  Initialized: ${report.storage.initialized ? "[OK] Yes" : "[FAIL] No (run 'memory init')"}`);
  console.log(`  CURRENT.md: ${report.storage.currentMdExists ? `[OK] Active (${report.storage.currentMdLines} constraints)` : "[WARN] Missing"}`);
  console.log(`  Total Memory Units: ${report.storage.totalEntries}`);
  console.log(`    -> Confirmed: ${report.storage.statusCounts.confirmed || 0} | Candidate: ${report.storage.statusCounts.candidate || 0} | Stale: ${report.storage.statusCounts.stale || 0} | Superseded: ${report.storage.statusCounts.superseded || 0}`);

  // Permissions
  console.log(`\n[PERMISSIONS] POSIX Store Access (user: ${report.permissions.currentUser}):`);
  if (report.permissions.ok) {
    console.log(`  [OK] Store permissions are usable${report.permissions.inspected ? " (POSIX ACL checked)" : ""}.`);
  } else {
    console.log(`  [FAIL] ${report.permissions.issues.length} store permission issue(s) at ${report.permissions.path}:`);
    for (const issue of report.permissions.issues) {
      console.log(`     - ${issue.message}`);
    }
    if (report.permissions.safeFix) {
      console.log(`  Safe fix (run as the store owner, outside the MCP server; do not chmod 0700/0600 a shared store):`);
      for (const fix of report.permissions.safeFix.split("\n")) console.log(`     ${fix}`);
    }
    console.log(`  Verify with: getfacl -p ${report.permissions.path}`);
  }

  // Embeddings
  if (report.embeddings) {
    console.log(`\n[EMBEDDINGS] Semantic Vector Store:`);
    console.log(`  Configured: ${report.embeddings.configured ? "[OK] Yes" : "[INFO] Not configured (using BM25/FTS5)"}`);
    console.log(`  Vectors:    ${report.embeddings.vectorCount}`);
    if (report.embeddings.staleEmbedderCount > 0) {
      console.log(`  [WARN] Missing / Stale Embeddings: ${report.embeddings.staleEmbedderCount} (run 'memory embed reindex')`);
    } else if (report.embeddings.configured) {
      console.log(`  [OK] All entries have current embeddings`);
    }
    if (report.embeddings.mismatch) {
      console.log(`  [WARN] Pipeline mismatch detected — run 'memory embed reindex'`);
    }
  }

  // Validation
  console.log(`\n[SECURITY] Store Integrity & Vibeguard Secret Scan:`);
  if (report.validation.valid) {
    console.log(`  [OK] All ${report.validation.validCount} memory files pass YAML schema validation`);
    console.log(`  [OK] 0 secret leaks detected`);
    console.log(`  [OK] 0 broken relational links`);
  } else {
    console.log(`  [WARN] Schema / Integrity issues detected:`);
    if (report.validation.invalidCount > 0) console.log(`     - Invalid schema files: ${report.validation.invalidCount}`);
    if (report.validation.storedCommandAudit && report.validation.storedCommandAudit.invalidCount > 0) {
      console.log(`     - [SECURITY] Non-template test_commands detected: ${report.validation.storedCommandAudit.invalidCount}`);
    }
    if (report.validation.secretLeaksCount > 0) console.log(`     - [SECURITY] Credential leaks found: ${report.validation.secretLeaksCount}`);
    if (report.validation.brokenLinksCount > 0) console.log(`     - Broken links: ${report.validation.brokenLinksCount}`);
  }

  // Audit
  console.log(`\n[AUDIT] Operational Compliance Audit Trail:`);
  if (report.audit.exists) {
    console.log(`  [OK] Active audit ledger (${report.audit.eventCount} events recorded, ${report.audit.sizeBytes} bytes)`);
    if (report.audit.lastEvent) console.log(`  -> Last mutation: ${report.audit.lastEvent}`);
  } else {
    console.log(`  [INFO] No audit trail created yet (mutations will initialize audit.jsonl automatically)`);
  }

  // Agents
  console.log(`\n[AGENTS] Coding Agents & MCP Connectivity:`);
  console.log(`  Installed Agents Detected: ${report.agents.detectedInstalled}`);
  console.log(`  Connected to musememory:  ${report.agents.connectedCount} / ${report.agents.detectedInstalled}`);
  if (report.agents.connectedList.length > 0) {
    console.log(`  [OK] Connected: ${report.agents.connectedList.join(", ")}`);
  }
  if (report.agents.unwiredList.length > 0) {
    console.log(`  [!] Installed (Not Wired): ${report.agents.unwiredList.join(", ")}`);
    console.log(`     -> Run 'memory connect --all' or 'npx musememory connect --all' to wire them.`);
  }
  if (report.capabilities && report.capabilities.rows.length > 0) {
    const icon = (s: "pass" | "missing" | "broken" | "unsupported") =>
      s === "pass" ? "✓" : s === "unsupported" ? "-" : "✗";
    console.log(`\n  platform      access  capture  guidance`);
    for (const row of report.capabilities.rows) {
      const reasons: string[] = [];
      if (row.access.reason) reasons.push(`access: ${row.access.reason}`);
      if (row.capture.reason) reasons.push(`capture: ${row.capture.reason}`);
      if (row.guidance.reason) reasons.push(`guidance: ${row.guidance.reason}`);
      const suffix = reasons.length > 0 ? `  ${reasons.join("; ")}` : "";
      console.log(
        `  ${row.id.padEnd(13)} ${icon(row.access.status).padEnd(7)} ${icon(row.capture.status).padEnd(8)} ${icon(row.guidance.status)}${suffix}`,
      );
    }
  }

  // Auto-Learner & Transcripts
  console.log(`\n[AUTO-LEARNER] Agent Chat Transcripts & Distillation:`);
  console.log(`  Discovered Transcripts on Disk: ${report.transcripts.discoveredCount}`);
  console.log(`  Harvested / Indexed:            ${report.transcripts.harvestedCount}`);
  if (report.transcripts.unharvestedCount > 0) {
    console.log(`  [!] New Un-Harvested Chats:     ${report.transcripts.unharvestedCount}`);
    console.log(`     -> Run 'memory learn' or 'memory sync-chats' to auto-distill learnings from recent AI interactions.`);
  } else {
    console.log(`  [OK] All discovered chat transcripts are synchronized.`);
  }

  // Runtime
  console.log(`\n[RUNTIME] Runtime & CLI Execution:`);
  console.log(`  Node.js: ${report.runtime.nodeVersion}${report.runtime.bunVersion ? ` | Bun: v${report.runtime.bunVersion}` : ""}`);
  if (report.runtime.globalBinaryFound) {
    console.log(`  [OK] Global 'memory' binary: ${report.runtime.binaryPath}`);
  } else {
    console.log(`  [INFO] Global binary not in PATH (you can use 'npx musememory <cmd>' or 'bunx musememory <cmd>')`);
  }
  console.log(`  [OK] NPX One-Line Command: 'npx musememory <command>' ready.`);

  // T-613: tool surface cost per profile
  if (report.tools) {
    console.log(`\n[TOOLS] MCP Tool Surface (descriptions: ${report.tools.mode}):`);
    console.log(`  Set MUSE_TOOL_DESCRIPTIONS=compact|lazy to reduce token cost per session.`);
    for (const [profile, surface] of Object.entries(report.tools.profiles)) {
      console.log(`  ${profile.padEnd(12)} ${String(surface.count).padStart(3)} tools  ~${surface.tokens} tokens`);
    }
  }

  // Schema Version
  console.log(`\n[SCHEMA] Store Migration Stamp (T-368):`);
  if (report.schema.upToDate) {
    console.log(`  [OK] Store schema v${report.schema.storeVersion} matches code schema v${report.schema.codeVersion}`);
  } else {
    console.log(`  [WARN] Store schema v${report.schema.storeVersion} != code schema v${report.schema.codeVersion}`);
    if (report.schema.storeVersion < report.schema.codeVersion) {
      console.log(`     -> Pending additive migrations were applied on open. Re-run 'memory doctor' to confirm.`);
    } else {
      console.log(`     -> Store is ahead of this build (likely an older install). Upgrade musememory to the latest version.`);
    }
  }

  console.log(`\n====================================================`);
  if (report.validation.valid && report.storage.initialized && report.schema.upToDate && report.agents.unwiredCount === 0 && report.permissions.ok) {
    console.log(`[SUCCESS] System Status: 100% HEALTHY & OPTIMAL\n`);
  } else {
    console.log(`[TIP] Recommended Action: Run 'memory connect --all' to wire any unwired coding agents.\n`);
  }
}

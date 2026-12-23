/**
 * T-623: reviewable knowledge context packs.
 *
 * External exports (chat logs, other agents' memories) arrive strictly as
 * `proposed` statements, never auto-approved and never visible in packs until
 * a human explicitly marks them `internal` (agent-visible) or `sensitive`
 * (kept local, never exported).
 *
 * Limit (documented explicitly): `readKnowledgePack` is a filter for honest
 * clients, NOT a security boundary against a process with direct store access.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store.ts";
import { recordAuditEvent } from "../audit.ts";
import { redactSecrets, scanSecrets } from "../secrets.ts";
import { sanitizeMemoryContextContent, wrapMemoryContext } from "../security/fencing.ts";

export type KnowledgeStatus = "proposed" | "approved" | "rejected";
export type KnowledgeSensitivity = "internal" | "sensitive";

export const KNOWLEDGE_PACK_LIMIT_NOTE =
  "Access filter for honest clients only — not a security boundary against direct store access.";

export interface KnowledgeStatementRow {
  id: number;
  memory_id: string;
  project: string;
  source_platform: string;
  ingestion_method: string;
  source_hash: string;
  statement: string;
  masked_excerpt: string;
  status: KnowledgeStatus;
  sensitivity: KnowledgeSensitivity | null;
  version: number;
  created_at: string;
  reviewed_at: string | null;
  updated_at: string;
}

export interface KnowledgeImportSummary {
  proposed: number;
  skippedDuplicate: number;
  skippedCredential: number;
  statementIds: number[];
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function collectExportCandidates(sourcePath: string): string[] {
  if (!existsSync(sourcePath)) throw new Error(`import path not found: ${sourcePath}`);
  const st = statSync(sourcePath);
  if (st.isFile()) return [sourcePath];
  const files: string[] = [];
  for (const name of readdirSync(sourcePath).sort()) {
    const full = join(sourcePath, name);
    try {
      if (statSync(full).isFile() && /\.(md|txt|json|jsonl)$/i.test(name)) {
        files.push(full);
      }
    } catch {}
  }
  return files;
}

function extractStatementsFromText(raw: string, extPath: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (extPath.endsWith(".json")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) =>
            typeof item === "string"
              ? item
              : typeof (item as Record<string, unknown>)?.text === "string"
                ? String((item as Record<string, unknown>).text)
                : typeof (item as Record<string, unknown>)?.content === "string"
                  ? String((item as Record<string, unknown>).content)
                  : JSON.stringify(item),
          )
          .map((s) => s.trim())
          .filter((s) => s.length >= 4);
      }
    } catch {}
  }
  if (extPath.endsWith(".jsonl")) {
    const out: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      try {
        const obj = JSON.parse(t) as Record<string, unknown>;
        const txt = typeof obj.text === "string" ? obj.text : typeof obj.content === "string" ? obj.content : "";
        if (txt.trim().length >= 4) out.push(txt.trim());
      } catch {
        if (t.length >= 4) out.push(t);
      }
    }
    return out;
  }
  return trimmed
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 4);
}

/**
 * Import statements from a file or directory as `proposed` rows. Idempotent
 * on `(memory_id, source_hash)`. Skips anything that looks like a credential.
 * Never auto-approves.
 */
export function importKnowledgeExport(
  store: Store,
  input: {
    sourcePath: string;
    project: string;
    platform?: string;
    method?: string;
    memoryId?: string;
    now?: Date;
  },
): KnowledgeImportSummary {
  if (!store.db) throw new Error("SQLite store unavailable");
  const files = collectExportCandidates(input.sourcePath);
  const platform = input.platform?.trim() || "external-export";
  const method = input.method?.trim() || "file-import";
  const nowIso = (input.now ?? new Date()).toISOString();

  let proposed = 0;
  let skippedDuplicate = 0;
  let skippedCredential = 0;
  const statementIds: number[] = [];

  for (const file of files) {
    const raw = readFileSync(file, "utf8");
    const items = extractStatementsFromText(raw, file);
    for (const stmt of items) {
      if (scanSecrets(stmt).length > 0) {
        skippedCredential++;
        continue;
      }
      const sourceHash = sha256(stmt);
      const memoryId = input.memoryId ?? `ext:${platform}`;
      const existing = store.db
        .query<{ id: number }>(
          `SELECT id FROM knowledge_statements WHERE memory_id = ? AND source_hash = ?`,
        )
        .get([memoryId, sourceHash]);
      if (existing) {
        skippedDuplicate++;
        continue;
      }
      const masked = redactSecrets(stmt).slice(0, 160);
      store.db.run(
        `INSERT INTO knowledge_statements
           (memory_id, project, source_platform, ingestion_method, source_hash, statement, masked_excerpt, status, sensitivity, version, created_at, reviewed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'proposed', NULL, 1, ?, NULL, ?)`,
        [memoryId, input.project, platform, method, sourceHash, stmt, masked, nowIso, nowIso],
      );
      const row = store.db
        .query<{ id: number }>(
          `SELECT id FROM knowledge_statements WHERE memory_id = ? AND source_hash = ?`,
        )
        .get([memoryId, sourceHash]);
      if (row) statementIds.push(row.id);
      proposed++;
    }
  }

  return { proposed, skippedDuplicate, skippedCredential, statementIds };
}

export function listKnowledgeStatements(
  store: Store,
  filter: { project?: string; status?: KnowledgeStatus } = {},
): KnowledgeStatementRow[] {
  if (!store.db) return [];
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.project) {
    clauses.push("project = ?");
    params.push(filter.project);
  }
  if (filter.status) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  return store.db
    .query<KnowledgeStatementRow>(`SELECT * FROM knowledge_statements ${where} ORDER BY id ASC`)
    .all(params);
}

/** Human review action: approve as `internal` or `sensitive`, or reject. */
export function reviewKnowledgeStatement(
  store: Store,
  id: number,
  action: { decision: "approve"; sensitivity: KnowledgeSensitivity } | { decision: "reject" },
  now: Date = new Date(),
): KnowledgeStatementRow {
  if (!store.db) throw new Error("SQLite store unavailable");
  const existing = store.db
    .query<KnowledgeStatementRow>(`SELECT * FROM knowledge_statements WHERE id = ?`)
    .get([id]);
  if (!existing) throw new Error(`knowledge statement not found: ${id}`);
  const nowIso = now.toISOString();
  if (action.decision === "approve") {
    store.db.run(
      `UPDATE knowledge_statements SET status = 'approved', sensitivity = ?, reviewed_at = ?, updated_at = ? WHERE id = ?`,
      [action.sensitivity, nowIso, nowIso, id],
    );
  } else {
    store.db.run(
      `UPDATE knowledge_statements SET status = 'rejected', sensitivity = NULL, reviewed_at = ?, updated_at = ? WHERE id = ?`,
      [nowIso, nowIso, id],
    );
  }
  return store.db
    .query<KnowledgeStatementRow>(`SELECT * FROM knowledge_statements WHERE id = ?`)
    .get([id])!;
}

/**
 * Edit a statement's text, bump `version`, and write a strictly content-free
 * audit row (never stores statement content or excerpts in `audit.jsonl`).
 */
export function editKnowledgeStatement(
  store: Store,
  id: number,
  newText: string,
  actor = "human",
  now: Date = new Date(),
): KnowledgeStatementRow {
  if (!store.db) throw new Error("SQLite store unavailable");
  const trimmed = newText.trim();
  if (!trimmed) throw new Error("edited statement cannot be empty");
  if (scanSecrets(trimmed).length > 0) {
    throw new Error("edited statement appears to contain a credential");
  }
  const existing = store.db
    .query<KnowledgeStatementRow>(`SELECT * FROM knowledge_statements WHERE id = ?`)
    .get([id]);
  if (!existing) throw new Error(`knowledge statement not found: ${id}`);
  const nextVersion = existing.version + 1;
  const nowIso = now.toISOString();
  const masked = redactSecrets(trimmed).slice(0, 160);
  store.db.run(
    `UPDATE knowledge_statements SET statement = ?, masked_excerpt = ?, version = ?, updated_at = ? WHERE id = ?`,
    [trimmed, masked, nextVersion, nowIso, id],
  );
  recordAuditEvent(store.memoryDir ?? store.dir, {
    operation: "knowledge_edit",
    entry_id: `knowledge:${id}`,
    project: existing.project,
    actor,
    details: { version: nextVersion, previous_version: existing.version },
  });
  return store.db
    .query<KnowledgeStatementRow>(`SELECT * FROM knowledge_statements WHERE id = ?`)
    .get([id])!;
}

export interface KnowledgeAccessRequest {
  client: string;
  project: string;
  allowedSensitivity: KnowledgeSensitivity[];
}

/**
 * The ONE access function for knowledge statements. A denied read returns the
 * exact same empty array as a store with no matching rows (non-disclosure).
 *
 * Limit: honest-client filter only, not a security boundary.
 */
export function readKnowledgePack(
  store: Store,
  req: KnowledgeAccessRequest,
): KnowledgeStatementRow[] {
  if (!store.db) return [];
  const client = (req.client ?? "").trim();
  const project = (req.project ?? "").trim();
  const allowed = Array.isArray(req.allowedSensitivity)
    ? req.allowedSensitivity.filter((s) => s === "internal" || s === "sensitive")
    : [];
  if (!client || !project || allowed.length === 0) return [];
  // Sensitive entries are never exported into context packs even if requested
  // unless strictly permitted — actually T-623 explicitly states:
  // "sensitive never in a pack" and "approve (internal, agent-visible) or keep (sensitive, not exported)".
  if (!allowed.includes("internal")) return [];
  return store.db
    .query<KnowledgeStatementRow>(
      `SELECT * FROM knowledge_statements
        WHERE project = ? AND status = 'approved' AND sensitivity = 'internal'
        ORDER BY id ASC`,
    )
    .all([project]);
}

/**
 * Export approved `internal` statements wrapped in an inert
 * `<muse-memory data-not-instructions="true">` envelope so embedded prompt
 * injections cannot break out of data framing.
 */
export function exportKnowledgeContextPack(
  store: Store,
  req: KnowledgeAccessRequest,
): string {
  const rows = readKnowledgePack(store, req);
  if (rows.length === 0) return "";
  const lines: string[] = [
    `<!-- ${KNOWLEDGE_PACK_LIMIT_NOTE} -->`,
    `# Knowledge Context Pack (${sanitizeMemoryContextContent(req.project)})`,
    "",
  ];
  for (const row of rows) {
    const safeSource = sanitizeMemoryContextContent(row.source_platform);
    const safeDate = row.created_at.slice(0, 10);
    const safeFact = sanitizeMemoryContextContent(row.statement);
    lines.push(`- [fact | source: ${safeSource} | date: ${safeDate} | v${row.version}] ${safeFact}`);
  }
  return wrapMemoryContext(lines.join("\n"));
}

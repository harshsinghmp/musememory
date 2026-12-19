/**
 * T-602 + T-607: content-addressed originals store.
 *
 * Compression used to be one-way: once text was shortened, the removed part
 * was gone and the only way back was to re-run the command that produced it.
 * This store keeps the original text so a shortened view can carry a
 * recovery handle (T-601 / T-603). It is a recovery buffer, not a second
 * memory system:
 *
 *   - addressed by content hash only — there is no ranking surface here;
 *   - every entry expires on a fixed clock (default 7 days) that is renewed
 *     when the entry is reused, and the whole store stays under a disk cap;
 *   - cleanup runs at most hourly on command invocation — no daemon (ADR-001);
 *   - every write and forget is recorded in the audit ledger;
 *   - T-607: every put goes through Vibeguard first and fails closed. An
 *     output that looks like it holds a secret is not stored at all, and the
 *     caller gets `stored: false` so it can say "no copy kept" instead of
 *     naming a handle.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Store } from "../store.ts";
import { recordAuditEvent } from "../audit.ts";
import { hasSecret, scanSecrets } from "../secrets.ts";
import { getSettings } from "../settings/index.ts";
import type { ContractLevel } from "./contract.ts";

/** SQLite stores small originals inline; larger ones spill to a file. */
const SPILL_THRESHOLD_BYTES = 256 * 1024;
/** Nothing stored or renewed within this window is evicted by the quota sweep. */
const RECENT_PROTECTION_MS = 60 * 60 * 1000;
/** Cleanup cadence: at most once per hour, on command invocation. */
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const HANDLE_HEX_LEN = 16;
const DEFAULT_RETENTION_DAYS = 7;
const DEFAULT_MAX_MB = 500;

export interface OriginalRow {
  handle: string;
  content_hash: string;
  bytes: number;
  created_at: string;
  expires_at: string;
  renewed_at: string;
  project: string | null;
  source: string;
  shown: string | null;
  secret: number;
  contract_level: number;
  contract: string | null;
  note: string | null;
  content: string | null;
  content_path: string | null;
}

export interface PutOriginalInput {
  text: string;
  /** Producer name, e.g. "memory_compress", "recall", "handoff". */
  source: string;
  project?: string;
  /** The shortened view, if any. Never stored when it fails the secret scan. */
  shown?: string;
  contractLevel?: ContractLevel;
  contract?: unknown;
  note?: string;
  now?: Date;
}

export interface PutOriginalResult {
  handle: string | null;
  stored: boolean;
  reason?: "secret" | "unavailable";
  bytes: number;
}

export interface OriginalsSettings {
  retentionDays: number;
  maxMb: number;
}

function memoryDirOf(store: Store): string {
  return store.memoryDir ?? store.dir;
}

export function originalsDir(store: Store): string {
  return join(memoryDirOf(store), "originals");
}

export function originalsSettings(store: Store): OriginalsSettings {
  let context: { originalsRetentionDays?: number; originalsMaxMb?: number } | undefined;
  try {
    context = getSettings(memoryDirOf(store)).context;
  } catch {
    context = undefined;
  }
  const retentionDays =
    context?.originalsRetentionDays && context.originalsRetentionDays > 0
      ? context.originalsRetentionDays
      : DEFAULT_RETENTION_DAYS;
  const maxMb =
    context?.originalsMaxMb && context.originalsMaxMb > 0
      ? context.originalsMaxMb
      : DEFAULT_MAX_MB;
  return { retentionDays, maxMb };
}

/** First 16 hex chars of SHA-256. Same text always yields the same handle. */
export function handleFor(text: string): string {
  return contentHashFor(text).slice(0, HANDLE_HEX_LEN);
}

/** Full SHA-256 hex digest of the stored text. */
export function contentHashFor(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 24 * 60 * 60 * 1000).toISOString();
}

function rowFromDb(store: Store, handle: string): OriginalRow | null {
  if (!store.db) return null;
  try {
    const row = store.db
      .query<OriginalRow>(`SELECT * FROM context_originals WHERE handle = ?`)
      .get([handle]);
    return row ?? null;
  } catch {
    return null;
  }
}

function filePathFor(store: Store, handle: string): string {
  return join(originalsDir(store), `${handle}.txt`);
}

function ensureOriginalsDir(store: Store): string {
  const dir = originalsDir(store);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {}
  return dir;
}

function safeHandle(handle: unknown): string | null {
  if (typeof handle !== "string") return null;
  return /^[0-9a-f]{16}$/.test(handle) ? handle : null;
}

/**
 * Load the full text of an original. Returns null when the handle is unknown,
 * expired, or its spilled file has gone missing.
 */
export function readOriginalText(store: Store, handle: string): string | null {
  const safe = safeHandle(handle);
  if (!safe) return null;
  const row = rowFromDb(store, safe);
  if (!row) return null;
  if (row.content_path) {
    try {
      return readFileSync(row.content_path, "utf8");
    } catch {
      return null;
    }
  }
  return row.content ?? null;
}

/**
 * T-602: put an original. Idempotent by content hash: the same text returns
 * the same handle and renews its expiry. Fails closed on secrets (T-607).
 */
export function putOriginal(store: Store, input: PutOriginalInput): PutOriginalResult {
  const text = typeof input.text === "string" ? input.text : "";
  const bytes = Buffer.byteLength(text, "utf8");
  if (!store.db) return { handle: null, stored: false, reason: "unavailable", bytes };

  // T-607: Vibeguard runs before anything is written. A hit means no row, no
  // file, and no handle in the caller's note.
  const hits = scanSecrets(text);
  if (hits.length > 0) {
    return { handle: null, stored: false, reason: "secret", bytes };
  }

  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const handle = handleFor(text);
  const { retentionDays } = originalsSettings(store);
  const expiresAt = addDays(nowIso, retentionDays);

  // A view that recombines fragments into a secret is never stored either.
  // The original itself is clean, so keep it; just drop the unsafe view.
  let shown = input.shown ?? null;
  if (shown !== null && hasSecret(shown)) shown = null;

  const existing = rowFromDb(store, handle);
  if (existing) {
    try {
      store.db.run(
        `UPDATE context_originals
            SET renewed_at = ?, expires_at = ?,
                shown = COALESCE(?, shown),
                note = COALESCE(?, note),
                contract = COALESCE(?, contract),
                contract_level = MAX(contract_level, ?)
          WHERE handle = ?`,
        [
          nowIso,
          expiresAt,
          shown,
          input.note ?? null,
          input.contract ? JSON.stringify(input.contract) : null,
          input.contractLevel ?? 1,
          handle,
        ],
      );
    } catch {}
    recordPutAudit(store, handle, input, bytes, existing.content_path !== null);
    maybeSweep(store, now);
    return { handle, stored: true, bytes };
  }

  let content: string | null = text;
  let contentPath: string | null = null;
  if (bytes > SPILL_THRESHOLD_BYTES) {
    const dir = ensureOriginalsDir(store);
    contentPath = join(dir, `${handle}.txt`);
    writeFileSync(contentPath, text, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(contentPath, 0o600);
    } catch {}
    content = null;
  }

  try {
    store.db.run(
      `INSERT INTO context_originals
         (handle, content_hash, bytes, created_at, expires_at, renewed_at,
          project, source, shown, secret, contract_level, contract, note, content, content_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        handle,
        contentHashFor(text),
        bytes,
        nowIso,
        expiresAt,
        nowIso,
        input.project ?? null,
        input.source,
        shown,
        0,
        input.contractLevel ?? 1,
        input.contract ? JSON.stringify(input.contract) : null,
        input.note ?? null,
        content,
        contentPath,
      ],
    );
  } catch (err) {
    if (contentPath) {
      try {
        unlinkSync(contentPath);
      } catch {}
    }
    throw err;
  }

  recordPutAudit(store, handle, input, bytes, contentPath !== null);
  maybeSweep(store, now);
  return { handle, stored: true, bytes };
}

function recordPutAudit(
  store: Store,
  handle: string,
  input: PutOriginalInput,
  bytes: number,
  spilled: boolean,
): void {
  try {
    recordAuditEvent(memoryDirOf(store), {
      operation: "context_original_put",
      entry_id: handle,
      project: input.project,
      actor: "originals",
      details: {
        source: input.source,
        bytes,
        contractLevel: input.contractLevel ?? 1,
        spilled,
      },
    });
  } catch {}
}

/**
 * Read a stored original, renewing its expiry on reuse. An expired row is
 * treated as absent and removed.
 */
export function getOriginal(
  store: Store,
  handle: string,
  options: { renew?: boolean; now?: Date } = {},
): OriginalRow | null {
  const safe = safeHandle(handle);
  if (!safe || !store.db) return null;
  const row = rowFromDb(store, safe);
  if (!row) return null;

  const now = options.now ?? new Date();
  if (Date.parse(row.expires_at) <= now.getTime()) {
    removeRow(store, row);
    return null;
  }

  if (options.renew !== false) {
    const { retentionDays } = originalsSettings(store);
    const nowIso = now.toISOString();
    const expiresAt = addDays(nowIso, retentionDays);
    try {
      store.db.run(
        `UPDATE context_originals SET renewed_at = ?, expires_at = ? WHERE handle = ?`,
        [nowIso, expiresAt, safe],
      );
      row.renewed_at = nowIso;
      row.expires_at = expiresAt;
    } catch {}
  }

  return row;
}

function removeRow(store: Store, row: OriginalRow): void {
  if (store.db) {
    try {
      store.db.run(`DELETE FROM context_originals WHERE handle = ?`, [row.handle]);
    } catch {}
  }
  if (row.content_path) {
    try {
      unlinkSync(row.content_path);
    } catch {}
  } else {
    // Spilled file whose row was edited to drop the path: still clean up.
    const candidate = filePathFor(store, row.handle);
    if (existsSync(candidate)) {
      try {
        unlinkSync(candidate);
      } catch {}
    }
  }
}

/** Delete one original, its spilled file and its expiry. Returns whether it existed. */
export function forgetOriginal(store: Store, handle: string): boolean {
  const safe = safeHandle(handle);
  if (!safe || !store.db) return false;
  const row = rowFromDb(store, safe);
  if (!row) return false;
  removeRow(store, row);
  try {
    recordAuditEvent(memoryDirOf(store), {
      operation: "context_original_forget",
      entry_id: safe,
      project: row.project ?? undefined,
      actor: "originals",
      details: { bytes: row.bytes, source: row.source },
    });
  } catch {}
  return true;
}

/** Alias kept for callers that name the single-row delete `forgetOne`. */
export function forgetOne(store: Store, handle: string): boolean {
  return forgetOriginal(store, handle);
}

export function listOriginals(store: Store): OriginalRow[] {
  if (!store.db) return [];
  try {
    return store.db
      .query<OriginalRow>(`SELECT * FROM context_originals ORDER BY created_at DESC`)
      .all();
  } catch {
    return [];
  }
}

export interface OriginalsStats {
  count: number;
  bytes: number;
  oldest: string | null;
  newest: string | null;
}

export function originalStats(store: Store): OriginalsStats {
  if (!store.db) return { count: 0, bytes: 0, oldest: null, newest: null };
  try {
    const row = store.db
      .query<{ count: number; bytes: number | null; oldest: string | null; newest: string | null }>(
        `SELECT count(*) AS count, sum(bytes) AS bytes,
                min(created_at) AS oldest, max(created_at) AS newest
           FROM context_originals`,
      )
      .get();
    return {
      count: row?.count ?? 0,
      bytes: row?.bytes ?? 0,
      oldest: row?.oldest ?? null,
      newest: row?.newest ?? null,
    };
  } catch {
    return { count: 0, bytes: 0, oldest: null, newest: null };
  }
}

export interface SweepResult {
  expired: number;
  evicted: number;
  bytesAfter: number;
}

/**
 * Remove expired entries, then enforce the disk cap by deleting the entries
 * closest to expiry first. Entries stored or renewed within the last hour are
 * protected from quota eviction so active work is never deleted under a caller.
 */
export function sweepOriginals(store: Store, now: Date = new Date()): SweepResult {
  if (!store.db) return { expired: 0, evicted: 0, bytesAfter: 0 };
  const rows = listOriginals(store);
  let expired = 0;
  let remaining: OriginalRow[] = [];

  for (const row of rows) {
    if (Date.parse(row.expires_at) <= now.getTime()) {
      removeRow(store, row);
      expired++;
    } else {
      remaining.push(row);
    }
  }

  const { maxMb } = originalsSettings(store);
  const capBytes = maxMb * 1024 * 1024;
  let total = remaining.reduce((sum, r) => sum + r.bytes, 0);
  let evicted = 0;

  if (total > capBytes) {
    const cutoff = now.getTime() - RECENT_PROTECTION_MS;
    const evictable = remaining
      .filter((r) => Date.parse(r.renewed_at) < cutoff)
      .sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));
    for (const row of evictable) {
      if (total <= capBytes) break;
      removeRow(store, row);
      total -= row.bytes;
      evicted++;
    }
  }

  return { expired, evicted, bytesAfter: total };
}

/**
 * Hourly self-throttled cleanup. The marker file lives beside the originals;
 * if it cannot be read or written the sweep is simply skipped this call.
 */
export function maybeSweep(store: Store, now: Date = new Date()): SweepResult | null {
  if (!store.db) return null;
  try {
    const dir = originalsDir(store);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const marker = join(dir, ".last-sweep");
    if (existsSync(marker)) {
      const age = now.getTime() - statSync(marker).mtimeMs;
      if (age >= 0 && age < CLEANUP_INTERVAL_MS) return null;
    }
    const result = sweepOriginals(store, now);
    writeFileSync(marker, now.toISOString(), "utf8");
    return result;
  } catch {
    return null;
  }
}

/**
 * Why a handle did not resolve, written for a reader who is about to guess.
 * Deliberately names every plausible cause and the one action that recovers.
 */
export function missingHandleMessage(store: Store, handle: string): string {
  const { retentionDays } = originalsSettings(store);
  return [
    `nothing is stored under handle "${handle}" on this machine.`,
    `Stored outputs are kept ${retentionDays} days, then deleted; \`memory forget\` deletes them early.`,
    `Run the command again to see its output.`,
  ].join("\n");
}

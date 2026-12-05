import { chmodSync, existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import type { AuditEntry, AuditOperation, MerkleCheckpoint, MerkleProof } from "./types.ts";
import { appendJsonlWithFsync } from "./lock.ts";

export const GENESIS_HASH = "0".repeat(64);

/** Default active-segment ceiling (5 MiB) before rollover. */
const AUDIT_MAX_BYTES = 5 * 1024 * 1024;
/** Default number of archived segments retained alongside the active file. */
const AUDIT_MAX_SEGMENTS = 5;

export function auditFilePath(memoryDir: string): string {
  return join(memoryDir, "audit.jsonl");
}

function auditArchiveDir(memoryDir: string): string {
  return join(memoryDir, "audit-archive");
}

function auditAnchorFilePath(memoryDir: string): string {
  return join(memoryDir, "audit-anchor.json");
}

function auditMaxBytes(): number {
  const configured = Number(process.env.MUSE_AUDIT_MAX_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : AUDIT_MAX_BYTES;
}

function auditMaxSegments(): number {
  const configured = Number(process.env.MUSE_AUDIT_MAX_SEGMENTS);
  return Number.isFinite(configured) && configured >= 0 ? configured : AUDIT_MAX_SEGMENTS;
}

/** Archived segments, oldest first. */
export function listAuditArchives(memoryDir: string): string[] {
  const dir = auditArchiveDir(memoryDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .map((name) => join(dir, name));
}

/** Every ledger segment in chain order: archives oldest-first, then the active file. */
function listAuditSegments(memoryDir: string): string[] {
  const segments = listAuditArchives(memoryDir);
  const active = auditFilePath(memoryDir);
  if (existsSync(active)) segments.push(active);
  return segments;
}

export interface AuditStorageStats {
  files: number;
  bytes: number;
  anchor_hash: string;
}

export function getAuditStorageStats(memoryDir: string): AuditStorageStats {
  const segments = listAuditSegments(memoryDir);
  let bytes = 0;
  for (const path of segments) {
    try {
      bytes += statSync(path).size;
    } catch {}
  }
  return { files: segments.length, bytes, anchor_hash: readAuditAnchor(memoryDir) };
}

/** Hash (and sequence) of the last entry removed by pruning; the retained window starts from it. */
export function readAuditAnchor(memoryDir: string): string {
  const path = auditAnchorFilePath(memoryDir);
  if (!existsSync(path)) return GENESIS_HASH;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { anchor_hash?: unknown };
    return typeof parsed.anchor_hash === "string" && parsed.anchor_hash ? parsed.anchor_hash : GENESIS_HASH;
  } catch {
    return GENESIS_HASH;
  }
}

function readAuditAnchorSeq(memoryDir: string): number {
  const path = auditAnchorFilePath(memoryDir);
  if (!existsSync(path)) return 0;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { anchor_seq?: unknown };
    return typeof parsed.anchor_seq === "number" && Number.isFinite(parsed.anchor_seq) ? parsed.anchor_seq : 0;
  } catch {
    return 0;
  }
}

function writeAuditAnchor(memoryDir: string, anchorHash: string, anchorSeq?: number): void {
  mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
  const path = auditAnchorFilePath(memoryDir);
  const tmp = `${path}.${process.pid}.tmp`;
  const payload: { anchor_hash: string; anchor_seq?: number } = { anchor_hash: anchorHash };
  if (typeof anchorSeq === "number" && Number.isFinite(anchorSeq)) {
    payload.anchor_seq = anchorSeq;
  }
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, path);
}

function lastEntryInFile(path: string): AuditEntry | null {
  try {
    const lines = readFileSync(path, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(lines[i]) as AuditEntry;
        if (parsed && typeof parsed === "object") return parsed;
      } catch {}
    }
  } catch {}
  return null;
}

function lastHashInFile(path: string): string | null {
  try {
    const lines = readFileSync(path, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(lines[i]) as AuditEntry;
        if (parsed.hash && typeof parsed.hash === "string") return parsed.hash;
      } catch {}
    }
  } catch {}
  return null;
}

function archiveAuditSegment(memoryDir: string, oldest: string): void {
  const last = lastEntryInFile(oldest);
  const anchor = last?.hash && typeof last.hash === "string" ? last.hash : lastHashInFile(oldest);
  if (anchor) {
    const seq = typeof last?.seq === "number" ? last.seq : undefined;
    writeAuditAnchor(memoryDir, anchor, seq);
  }
  rmSync(oldest, { force: true });
}

function pruneAuditArchives(memoryDir: string): string[] {
  const removed: string[] = [];
  const archives = listAuditArchives(memoryDir);
  const max = auditMaxSegments();
  while (archives.length > max) {
    const oldest = archives.shift()!;
    archiveAuditSegment(memoryDir, oldest);
    removed.push(oldest);
  }
  return removed;
}

/**
 * Rolls the active ledger over when it reaches the size ceiling. Archived
 * segments keep the hash chain intact: pruning records the last removed hash as
 * the verification anchor, so the retained window still proves continuity.
 */
export function rotateAuditIfNeeded(memoryDir: string): boolean {
  const active = auditFilePath(memoryDir);
  if (!existsSync(active)) return false;
  if (statSync(active).size < auditMaxBytes()) return false;
  const dir = auditArchiveDir(memoryDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let counter = listAuditArchives(memoryDir).length;
  let target: string;
  do {
    target = join(dir, `audit-${Date.now()}-${String(counter).padStart(4, "0")}.jsonl`);
    counter++;
  } while (existsSync(target));
  try {
    renameSync(active, target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  pruneAuditArchives(memoryDir);
  return true;
}

/** Removes archived segments beyond the retention maximum; returns removed paths. */
export function pruneAuditLedger(memoryDir: string, options: { maxSegments?: number } = {}): string[] {
  if (options.maxSegments === undefined) return pruneAuditArchives(memoryDir);
  const removed: string[] = [];
  const archives = listAuditArchives(memoryDir);
  while (archives.length > options.maxSegments) {
    const oldest = archives.shift()!;
    archiveAuditSegment(memoryDir, oldest);
    removed.push(oldest);
  }
  return removed;
}

function auditSaltsFilePath(memoryDir: string): string {
  return join(memoryDir, "audit_salts.json");
}

function checkpointsFilePath(memoryDir: string): string {
  return join(memoryDir, "checkpoints.jsonl");
}

/**
 * T-102: Retrieves or generates a per-day cryptographic salt.
 * Persisted in .memory/audit_salts.json for tamper-evident verification.
 */
export function getDailySalt(memoryDir: string, dateStr?: string): string {
  const dateKey = dateStr || new Date().toISOString().slice(0, 10);
  const saltsPath = auditSaltsFilePath(memoryDir);

  let salts: Record<string, string> = {};
  if (existsSync(saltsPath)) {
    try {
      salts = JSON.parse(readFileSync(saltsPath, "utf8"));
    } catch {}
  }

  if (salts[dateKey]) {
    return salts[dateKey];
  }

  if (!existsSync(memoryDir)) {
    mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
  }

  const newSalt = randomBytes(16).toString("hex");
  salts[dateKey] = newSalt;
  try {
    writeFileSync(saltsPath, JSON.stringify(salts, null, 2), { encoding: "utf8", mode: 0o600 });
    // #512: the salt file is what makes an audit hash unguessable; a
    // pre-existing copy keeps whatever mode it was created with.
    chmodSync(saltsPath, 0o600);
  } catch {}

  return newSalt;
}

/**
 * T-102: Computes a deterministic SHA-256 hash for an audit entry incorporating
 * the prior entry's hash, entry fields, and the daily salt.
 */
function computeAuditEntryHash(
  entry: {
    prev_hash: string;
    timestamp: string;
    operation: string;
    entry_id: string;
    project?: string;
    actor?: string;
    reason?: string;
    details?: Record<string, any>;
    salt_date: string;
  },
  salt: string,
): string {
  const canonicalDetails = entry.details
    ? JSON.stringify(entry.details, Object.keys(entry.details).sort())
    : "";
  const payload = [
    entry.prev_hash,
    entry.timestamp,
    entry.operation,
    entry.entry_id,
    entry.project || "",
    entry.actor || "",
    entry.reason || "",
    canonicalDetails,
    entry.salt_date,
    salt,
  ].join("|");
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/**
 * Reads the cryptographic hash of the most recent audit entry. The active
 * segment wins; after a rollover the newest archive is read; otherwise the
 * retained-window anchor is the chain head.
 */
function getLastAuditHash(memoryDir: string): string {
  const active = auditFilePath(memoryDir);
  const fromActive = existsSync(active) ? lastHashInFile(active) : null;
  if (fromActive) return fromActive;

  const archives = listAuditArchives(memoryDir);
  for (let i = archives.length - 1; i >= 0; i--) {
    const fromArchive = lastHashInFile(archives[i]);
    if (fromArchive) return fromArchive;
  }

  return readAuditAnchor(memoryDir);
}

function getNextAuditSeq(memoryDir: string): number {
  const active = auditFilePath(memoryDir);
  const activeLast = existsSync(active) ? lastEntryInFile(active) : null;
  if (activeLast && typeof activeLast.seq === "number" && Number.isFinite(activeLast.seq)) {
    return activeLast.seq + 1;
  }
  const archives = listAuditArchives(memoryDir);
  for (let i = archives.length - 1; i >= 0; i--) {
    const archLast = lastEntryInFile(archives[i]);
    if (archLast && typeof archLast.seq === "number" && Number.isFinite(archLast.seq)) {
      // Count any lines in segments after archives[i] that lacked explicit seq
      let trailing = 0;
      for (let j = i + 1; j < archives.length; j++) {
        try {
          trailing += readFileSync(archives[j], "utf8").split("\n").filter((l) => l.trim()).length;
        } catch {}
      }
      if (existsSync(active)) {
        try {
          trailing += readFileSync(active, "utf8").split("\n").filter((l) => l.trim()).length;
        } catch {}
      }
      return archLast.seq + trailing + 1;
    }
  }
  const baseSeq = readAuditAnchorSeq(memoryDir);
  let total = 0;
  for (const seg of listAuditSegments(memoryDir)) {
    try {
      total += readFileSync(seg, "utf8").split("\n").filter((l) => l.trim()).length;
    } catch {}
  }
  return baseSeq + total + 1;
}

/**
 * Appends a structured audit event to the append-only audit ledger (.memory/audit.jsonl).
 * T-044: Guarantees fsync crash durability on every event line written.
 * T-102: Implements tamper-evident cryptographic hash chaining with per-day salt.
 */
export function recordAuditEvent(
  memoryDir: string,
  event: {
    operation: AuditOperation;
    entry_id: string;
    project?: string;
    actor?: string;
    reason?: string;
    details?: Record<string, any>;
  },
): AuditEntry {
  const auditPath = auditFilePath(memoryDir);
  if (!existsSync(memoryDir)) {
    mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
  }

  rotateAuditIfNeeded(memoryDir);

  const timestamp = new Date().toISOString();
  const saltDate = timestamp.slice(0, 10);
  const salt = getDailySalt(memoryDir, saltDate);
  const prevHash = getLastAuditHash(memoryDir);
  const seq = getNextAuditSeq(memoryDir);

  const partialEntry = {
    prev_hash: prevHash,
    timestamp,
    operation: event.operation,
    entry_id: event.entry_id,
    project: event.project,
    actor: event.actor ?? "agent",
    reason: event.reason,
    details: event.details,
    salt_date: saltDate,
  };

  const hash = computeAuditEntryHash(partialEntry, salt);

  const entry: AuditEntry = {
    seq,
    ...partialEntry,
    hash,
  };

  appendJsonlWithFsync(auditPath, JSON.stringify(entry));
  // #512: `appendJsonlWithFsync` opens with "a", so a new segment is created
  // 0666 & ~umask and an existing one keeps its mode. Tighten both.
  try {
    chmodSync(auditPath, 0o600);
  } catch {}
  return entry;
}

export interface AuditQueryOptions {
  operation?: string;
  entryId?: string;
  limit?: number;
}

/**
 * Reads the audit trail across every retained segment in reverse chronological
 * order (active first, then archives newest-first).
 */
export function getAuditTrail(memoryDir: string, options: AuditQueryOptions = {}): AuditEntry[] {
  const segments = listAuditSegments(memoryDir);
  if (segments.length === 0) return [];

  const linesBySegment = segments.map((path) => {
    try {
      return readFileSync(path, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    } catch {
      return [] as string[];
    }
  });

  const entries: AuditEntry[] = [];

  for (let segment = linesBySegment.length - 1; segment >= 0; segment--) {
    const lines = linesBySegment[segment];
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(lines[i]) as AuditEntry;
        if (options.operation && parsed.operation !== options.operation) {
          continue;
        }
        if (options.entryId && parsed.entry_id !== options.entryId) {
          continue;
        }
        entries.push(parsed);
        if (options.limit && entries.length >= options.limit) {
          return entries;
        }
      } catch {
        // Ignore corrupt lines
      }
    }
  }

  return entries;
}

export interface AuditChainVerificationResult {
  valid: boolean;
  totalEntries: number;
  verifiedEntries: number;
  error?: string;
  corruptedIndex?: number;
  corruptedEntryId?: string;
}

/**
 * T-102: Verifies the integrity of the audit ledger line-by-line against hash chaining and per-day salts.
 */
export function verifyAuditChain(memoryDir: string): AuditChainVerificationResult {
  const segments = listAuditSegments(memoryDir);
  if (segments.length === 0) {
    return { valid: true, totalEntries: 0, verifiedEntries: 0 };
  }

  const linesBySegment = segments.map((path) => {
    try {
      return readFileSync(path, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    } catch {
      return [] as string[];
    }
  });
  const totalEntries = linesBySegment.reduce((sum, lines) => sum + lines.length, 0);
  let expectedPrevHash = readAuditAnchor(memoryDir);
  let verified = 0;
  let index = 0;

  for (const lines of linesBySegment) {
    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as AuditEntry;

        // Gracefully handle legacy pre-hash-chaining entries
        if (!entry.hash) {
          expectedPrevHash = GENESIS_HASH;
          index++;
          continue;
        }

        if (entry.prev_hash !== expectedPrevHash) {
          return {
            valid: false,
            totalEntries,
            verifiedEntries: verified,
            corruptedIndex: index,
            corruptedEntryId: entry.entry_id,
            error: `Hash chain broken at index ${index}: expected prev_hash "${expectedPrevHash}" but found "${entry.prev_hash}"`,
          };
        }

        const saltDate = entry.salt_date || (entry.timestamp ? entry.timestamp.slice(0, 10) : "");
        const salt = getDailySalt(memoryDir, saltDate);
        const recomputedHash = computeAuditEntryHash(
          {
            prev_hash: entry.prev_hash,
            timestamp: entry.timestamp,
            operation: entry.operation,
            entry_id: entry.entry_id,
            project: entry.project,
            actor: entry.actor,
            reason: entry.reason,
            details: entry.details,
            salt_date: saltDate,
          },
          salt,
        );

        if (recomputedHash !== entry.hash) {
          return {
            valid: false,
            totalEntries,
            verifiedEntries: verified,
            corruptedIndex: index,
            corruptedEntryId: entry.entry_id,
            error: `Tampered entry hash at index ${index}: stored "${entry.hash}" does not match recomputed "${recomputedHash}"`,
          };
        }

        expectedPrevHash = entry.hash;
        verified++;
        index++;
      } catch (err: any) {
        return {
          valid: false,
          totalEntries,
          verifiedEntries: verified,
          corruptedIndex: index,
          error: `Corrupt JSON line at index ${index}: ${err.message || String(err)}`,
        };
      }
    }
  }

  return {
    valid: true,
    totalEntries,
    verifiedEntries: verified,
  };
}

/**
 * T-102: Computes a Merkle root over an array of leaf hashes using pairwise SHA-256 combining.
 */
export function computeMerkleRoot(leaves: string[]): string {
  if (leaves.length === 0) {
    return createHash("sha256").update("empty_merkle_tree", "utf8").digest("hex");
  }
  if (leaves.length === 1) {
    return leaves[0];
  }

  let currentLayer = [...leaves];
  while (currentLayer.length > 1) {
    const nextLayer: string[] = [];
    for (let i = 0; i < currentLayer.length; i += 2) {
      const left = currentLayer[i];
      const right = i + 1 < currentLayer.length ? currentLayer[i + 1] : left;
      const combined = createHash("sha256").update(left + right, "utf8").digest("hex");
      nextLayer.push(combined);
    }
    currentLayer = nextLayer;
  }

  return currentLayer[0];
}

/**
 * T-102: Generates a Merkle inclusion proof for the leaf at the given index.
 */
export function generateMerkleProof(leaves: string[], index: number): MerkleProof {
  if (index < 0 || index >= leaves.length) {
    throw new Error(`Invalid leaf index ${index} for tree with ${leaves.length} leaves`);
  }

  const siblings: string[] = [];
  let currentLayer = [...leaves];
  let currentIndex = index;

  while (currentLayer.length > 1) {
    const isRightNode = currentIndex % 2 === 1;
    const siblingIndex = isRightNode ? currentIndex - 1 : currentIndex + 1;

    if (siblingIndex < currentLayer.length) {
      siblings.push(currentLayer[siblingIndex]);
    } else {
      // If odd element at end, it pairs with itself
      siblings.push(currentLayer[currentIndex]);
    }

    const nextLayer: string[] = [];
    for (let i = 0; i < currentLayer.length; i += 2) {
      const left = currentLayer[i];
      const right = i + 1 < currentLayer.length ? currentLayer[i + 1] : left;
      nextLayer.push(createHash("sha256").update(left + right, "utf8").digest("hex"));
    }

    currentLayer = nextLayer;
    currentIndex = Math.floor(currentIndex / 2);
  }

  return {
    leaf: leaves[index],
    index,
    siblings,
    root: currentLayer[0],
  };
}

/**
 * T-102: Verifies a Merkle inclusion proof against a root hash.
 */
export function verifyMerkleProof(proof: MerkleProof): boolean {
  let current = proof.leaf;
  let index = proof.index;

  for (const sibling of proof.siblings) {
    const isRightNode = index % 2 === 1;
    const combined = isRightNode ? sibling + current : current + sibling;
    current = createHash("sha256").update(combined, "utf8").digest("hex");
    index = Math.floor(index / 2);
  }

  return current === proof.root;
}

/**
 * T-102: Creates a session Merkle checkpoint summarizing audit state for a session.
 */
export function createSessionMerkleCheckpoint(
  memoryDir: string,
  sessionId: string,
): MerkleCheckpoint {
  const allEvents = getAuditTrail(memoryDir);
  const sessionEvents = allEvents.filter(
    (e) => e.details?.session_id === sessionId || e.entry_id === sessionId,
  );

  const leaves = sessionEvents.map(
    (e) => e.hash || createHash("sha256").update(JSON.stringify(e), "utf8").digest("hex"),
  );
  const merkleRoot = computeMerkleRoot(leaves);
  const now = new Date().toISOString();
  const saltDate = now.slice(0, 10);
  const dailySalt = getDailySalt(memoryDir, saltDate);

  const checkpoint: MerkleCheckpoint = {
    checkpoint_id: `chk_${Date.now()}_${sessionId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    session_id: sessionId,
    timestamp: now,
    merkle_root: merkleRoot,
    leaf_count: leaves.length,
    leaves,
    daily_salt: dailySalt,
  };

  const chkPath = checkpointsFilePath(memoryDir);
  if (!existsSync(memoryDir)) {
    mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
  }
  appendJsonlWithFsync(chkPath, JSON.stringify(checkpoint));
  try {
    chmodSync(chkPath, 0o600);
  } catch {}

  recordAuditEvent(memoryDir, {
    operation: "merkle_checkpoint",
    entry_id: checkpoint.checkpoint_id,
    details: {
      session_id: sessionId,
      merkle_root: checkpoint.merkle_root,
      leaf_count: checkpoint.leaf_count,
    },
  });

  return checkpoint;
}

export interface EntryAuditReceipt {
  audit_seq: number;
  merkle_proof?: MerkleProof;
}

/**
 * T-507: Resolves the latest audit sequence number and optional Merkle inclusion
 * proof (from `.memory/checkpoints.jsonl`) for a set of memory IDs.
 */
export function getAuditReceipts(
  memoryDir: string,
  entryIds: string[],
): Map<string, EntryAuditReceipt> {
  const result = new Map<string, EntryAuditReceipt>();
  if (!memoryDir || entryIds.length === 0) return result;
  const targetIds = new Set(entryIds);

  const latestByEntry = new Map<string, { seq: number; hash?: string }>();
  let runningSeq = readAuditAnchorSeq(memoryDir);
  for (const seg of listAuditSegments(memoryDir)) {
    let lines: string[];
    try {
      lines = readFileSync(seg, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    } catch {
      continue;
    }
    for (const line of lines) {
      runningSeq += 1;
      try {
        const parsed = JSON.parse(line) as AuditEntry;
        const seq = typeof parsed.seq === "number" && Number.isFinite(parsed.seq) ? parsed.seq : runningSeq;
        if (seq > runningSeq) runningSeq = seq;
        if (parsed.entry_id && targetIds.has(parsed.entry_id)) {
          latestByEntry.set(parsed.entry_id, { seq, hash: parsed.hash });
        }
      } catch {
        // Ignore corrupt line
      }
    }
  }

  if (latestByEntry.size === 0) return result;

  // Build hash -> proof lookup from checkpoints.jsonl (newest checkpoint wins)
  const proofByHash = new Map<string, MerkleProof>();
  const chkPath = checkpointsFilePath(memoryDir);
  if (existsSync(chkPath)) {
    const neededHashes = new Set<string>();
    for (const info of latestByEntry.values()) {
      if (info.hash) neededHashes.add(info.hash);
    }
    if (neededHashes.size > 0) {
      try {
        const chkLines = readFileSync(chkPath, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
        for (let i = chkLines.length - 1; i >= 0; i--) {
          try {
            const cp = JSON.parse(chkLines[i]) as MerkleCheckpoint;
            if (!Array.isArray(cp.leaves) || cp.leaves.length === 0) continue;
            for (let idx = 0; idx < cp.leaves.length; idx++) {
              const leaf = cp.leaves[idx]!;
              if (neededHashes.has(leaf) && !proofByHash.has(leaf)) {
                proofByHash.set(leaf, generateMerkleProof(cp.leaves, idx));
              }
            }
          } catch {}
        }
      } catch {}
    }
  }

  for (const [id, info] of latestByEntry.entries()) {
    const proof = info.hash ? proofByHash.get(info.hash) : undefined;
    result.set(id, {
      audit_seq: info.seq,
      ...(proof ? { merkle_proof: proof } : {}),
    });
  }
  return result;
}

/**
 * T-102: Verifies that a MerkleCheckpoint correctly matches the provided session audit events.
 */
export function verifySessionMerkleCheckpoint(
  checkpoint: MerkleCheckpoint,
  events: AuditEntry[],
): boolean {
  const computedLeaves = events.map(
    (e) => e.hash || createHash("sha256").update(JSON.stringify(e), "utf8").digest("hex"),
  );
  if (computedLeaves.length !== checkpoint.leaf_count) {
    return false;
  }
  const root = computeMerkleRoot(computedLeaves);
  return root === checkpoint.merkle_root;
}

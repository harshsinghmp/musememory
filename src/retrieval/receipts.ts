import type { MerkleProof } from "../types.ts";
import type { ScoredEntry } from "./contracts.ts";
import { getAuditReceipts, type EntryAuditReceipt } from "../audit.ts";
import { computeContentDigest } from "../util/digest.ts";

export interface HitReceipt {
  content_hash: string;
  audit_seq: number | null;
  merkle_proof?: MerkleProof;
}

/**
 * Resolves verifiable receipts (`content_hash`, `audit_seq`, optional `merkle_proof`)
 * for a list of scored hits without modifying scoring or cache behaviour.
 */
export function buildHitReceipts(
  hits: ScoredEntry[],
  memoryDir?: string,
): Map<string, EntryAuditReceipt> {
  if (!memoryDir || hits.length === 0) return new Map();
  const ids = hits
    .map((h) => h.entry.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (ids.length === 0) return new Map();
  return getAuditReceipts(memoryDir, ids);
}

export function resolveHitReceipt(
  hit: ScoredEntry,
  auditReceipts: Map<string, EntryAuditReceipt>,
): HitReceipt {
  const contentHash =
    typeof hit.entry.content_hash === "string" && hit.entry.content_hash.length > 0
      ? hit.entry.content_hash
      : computeContentDigest(hit.entry.content ?? "");
  const audit = auditReceipts.get(hit.entry.id);
  return {
    content_hash: contentHash,
    audit_seq: audit ? audit.audit_seq : null,
    ...(audit?.merkle_proof ? { merkle_proof: audit.merkle_proof } : {}),
  };
}

/**
 * Serializes a list of scored retrieval hits additively with `content_hash`,
 * `audit_seq`, and optional `merkle_proof` while preserving all existing fields.
 */
export function serializeScoredHitsWithReceipts(
  hits: ScoredEntry[],
  memoryDir?: string,
): Array<Record<string, unknown>> {
  const auditReceipts = buildHitReceipts(hits, memoryDir);
  return hits.map((r) => {
    const receipt = resolveHitReceipt(r, auditReceipts);
    return {
      ...r.entry,
      score: r.score,
      content_hash: receipt.content_hash,
      audit_seq: receipt.audit_seq,
      ...(receipt.merkle_proof ? { merkle_proof: receipt.merkle_proof } : {}),
      ...(r.expired ? { expired: true, expired_label: r.expired_label ?? "[EXPIRED]" } : {}),
    };
  });
}

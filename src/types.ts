export type MemoryType =
  | "session"
  | "decision"
  | "fix"
  | "failure"
  | "architecture"
  | "operation"
  | "constraint"
  | "preference"
  | "discovery"
  | "negative"
  | "adr";

export type AdrStatus = "proposed" | "accepted" | "superseded" | "rejected";

export interface AdrOption {
  title: string;
  pros?: string[];
  cons?: string[];
  rejected_reason?: string;
}

export interface AdrDetails {
  adr_number: number;
  status: AdrStatus;
  decision: string;
  drivers?: string[];
  consequences?: {
    positive?: string[];
    negative?: string[];
    neutral?: string[];
  };
  options_considered?: AdrOption[];
  supersedes?: string;
  superseded_by?: string;
}

export interface NegativeMemoryDetails {
  failed_approach: string;
  failure_reason: string;
  alternative_recommended?: string;
  reproduction_command?: string;
  evidence_snippet?: string;
  severity?: "low" | "medium" | "high" | "critical";
  /** T-621: Optional structured command/condition opting this negative lesson into pre-run guard denial. */
  when?: string;
}

export interface ObservationEntry {
  id: string;
  timestamp: string;
  source: "tool" | "test" | "build" | "review" | "pr" | "transcript" | "file_edit" | "manual";
  project: string;
  raw: string;
  summary?: string;
  metadata?: Record<string, any>;
  processed: boolean;
  extracted_candidate_id?: string;
}

export type MemoryStatus =
  | "candidate"
  | "active"
  | "confirmed"
  | "superseded"
  | "stale"
  | "disputed"
  | "rejected"
  | "conflicted"
  | "cold"
  | "dormant"
  | "archived"
  | "expired";

export type MemoryScope = "local" | "project" | "global";

export interface PromotionRecord {
  promoted_at: string;
  from_scope: MemoryScope;
  to_scope: MemoryScope;
  policy: string;
  successful_uses: number;
  total_uses: number;
  regressions: number;
  confidence: string;
  generalized_from?: string;
}

export type CodeAnchorKind =
  | "repository"
  | "file"
  | "directory"
  | "module"
  | "symbol"
  | "qualified_symbol"
  | "route"
  | "test"
  | "commit"
  | "pr";

export type AnchorStatus = "valid" | "drifted" | "orphaned";

export interface CodeAnchor {
  id: string;
  kind: CodeAnchorKind;
  file_path: string;
  base_path?: string;
  symbol_name?: string;
  qualified_name?: string;
  structural_hash?: string;
  signature?: string;
  status?: AnchorStatus;
  provider_metadata?: Record<string, any>;
  created_at?: string;
  verified_at?: string;
}

export type TemporalMode = "current" | "historical" | "timeless";

export type MemoryQuality = "LOW" | "MEDIUM" | "HIGH" | "VERIFIED" | "CONFLICTED" | "STALE";

export interface SemanticFactTriple {
  entity: string;
  relation: string;
  target: string;
  scope?: string;
}

/**
 * T-099: Fact provenance record tracking triple origin and evidence.
 * #504: assertions are append-only and windowed — `valid_to === undefined` (NULL in SQLite)
 * means the assertion is still the current belief for its triple.
 */
export interface FactProvenanceRecord {
  id: string;
  memory_id: string;
  entity: string;
  relation: string;
  target: string;
  scope?: string;
  source?: string;
  session_id?: string;
  confidence?: number;
  data?: string;
  created_at: string;
  valid_from?: string;
  valid_to?: string;
}

export interface EvidenceItem {
  id: string;
  type: "raw" | "fetch" | "search" | "infer" | "code" | "test" | "git" | "doc" | "human" | "code_intelligence" | "observed" | "reproducible";
  source?: string;
  timestamp: string;
  excerpt?: string;
  confidence?: number;
}

export interface MemoryUtility {
  retrieval_count: number;
  application_count: number;
  successful_applications: number;
  failed_applications: number;
  regressions: number;
  contradictions: number;
  last_applied_at?: string;
  reuse_success_rate?: number;
  /** T-127: Ratio of applications to retrievals (usage_rate = application_count / retrieval_count). */
  usage_rate?: number;
  /** T-127: Return-on-investment score reflecting value delivered per retrieval turn. */
  roi_score?: number;
  /** T-313: Active un-decayed corroborated strikes (0-3). */
  regression_strikes?: number;
  /** T-313: ISO timestamp of latest attributed failure. */
  last_regression_at?: string;
  /** T-313: Session ID of latest regression to deduplicate retry loops. */
  last_regression_session?: string;
  /** T-313: Count of clean runs since last strike. */
  clean_runs_since_regression?: number;
}

export type VerificationLevel =
  | "unverified"
  | "observed"
  | "reproducible"
  | "user-confirmed"
  | "authoritative"
  | "independently-verified";

export interface Verification {
  level: VerificationLevel;
  method?: string;
  verified_by?: string;
  verified_at?: string;
  test_command?: string;
  test_result?: string;
}

export interface GraphMetadata {
  provider: string;
  graph_revision?: string;
  node_ids?: string[];
  symbol_names?: string[];
  affected_paths?: string[];
  impact_query?: string;
  graph_verified_at?: string;
}

/**
 * #515: Per-write provenance. Records the channel a memory arrived through and
 * the agent that wrote it, so an entry can be traced back to the write that
 * produced it instead of looking like anonymous knowledge.
 */
export interface MemoryProvenance {
  /** Write channel: "mcp", "cli", "sync", "harvest", ... */
  channel?: string;
  /** Agent or sender identifier responsible for the write. */
  agent?: string;
  /** Hash of the causing prompt, when the caller has one. Never invented. */
  prompt_hash?: string;
  /** ISO timestamp of the write itself (stamped by propose). */
  captured_at?: string;
}

export interface MemoryEntry {
  id: string;
  title: string;
  content: string;
  project: string;
  status: MemoryStatus;
  created_at: string;
  updated_at: string;
  /** T-128: Draft flag marking preliminary memory, kept isolated from confident answers. */
  draft?: boolean;
  /** Valid-time (event time) start; decay uses this when set (bi-temporal). */
  /** T-429: belief time — when the system recorded this assertion. */
  asserted_at?: string;
  valid_from?: string;
  /** Valid-time end, set when an entry leaves active knowledge (stale/rejected/superseded). */
  valid_to?: string;
  /** T-082: Explicit flag indicating whether valid_to is a known exact historical cessation boundary. */
  valid_to_exact?: boolean;
  /** T-090: Original ISO 8601 timestamp of underlying source document or evidence. Memory freshness cannot exceed this timestamp. */
  src_ts?: string;
  /** T-084: Five-verb lifecycle audit stamps */
  corrected_at?: string;
  correction_reason?: string;
  ended_at?: string;
  reverted_at?: string;
  /** Reinforcement counter: +1 on confirm, -1 on stale/reject/supersede. */
  reinforcement?: number;
  source?: string;
  tags?: string[];
  type?: MemoryType;
  salience?: number;
  supersedes?: string | string[] | null;
  superseded_by?: string | string[] | null;
  /** T-100: First-class lineage foreign key pointing to superseded memory ID. */
  supersedes_id?: string | null;
  /** T-100: First-class lineage foreign key pointing to conflicting memory ID. */
  conflicts_with_id?: string | null;
  disputed_by?: string[];
  verification?: Verification;
  last_confirmed_at?: string | null;
  related_memory_ids?: string[];
  /** T-095: Write-time graph edges seeded during capture linking to recent or related memories. */
  linked_memory_ids?: string[];
  session_id?: string;
  /** Executable verification command for the Verification Oracle (memory verify). */
  test_command?: string;
  /** Follow-up deadline; boosts scoring when due soon or overdue (SOW-104). */
  due_at?: string;
  /** Expiry timestamp; expired entries are excluded from default context retrieval (SOW-104). */
  expires_at?: string;
  graph?: GraphMetadata;
  /** Deterministic SHA-256 content fingerprint for deduplication. */
  fingerprint?: string;
  /** Temporal mode: current (active state), historical (past state before migration), timeless (immutable rule). */
  temporal_mode?: TemporalMode;
  /** Categorical quality tier: LOW, MEDIUM, HIGH, VERIFIED, CONFLICTED, STALE. */
  quality?: MemoryQuality;
  /** Utility tracking metrics: application outcomes, regressions, success rate. */
  utility?: MemoryUtility;
  /** Supporting evidence entries backing this memory. */
  evidence?: EvidenceItem[];
  /** Mutually conflicting memory IDs flagged by the Contradiction Engine. */
  conflict_ids?: string[];
  /** Canonical memory ID if this entry was consolidated into another. */
  canonical_id?: string;
  /** First-class negative lesson details (DO_NOT_USE / FAILED_APPROACH / BUG_PRONE_PATTERN). */
  negative?: NegativeMemoryDetails;
  /** Memory scope: local (workspace), project (repo), global (cross-project). */
  scope?: MemoryScope;
  /** Reason for moving entry to cold/dormant/archived. */
  archive_reason?: string;
  /** ISO timestamp when entry was transitioned to cold/dormant/archived. */
  archived_at?: string;
  /** Provenance record of promotion from local/project to project/global. */
  promotion?: PromotionRecord;
  /** First-class code anchors linking this memory to files, symbols, and routes. */
  anchors?: CodeAnchor[];
  /** First-class Architecture Decision Record (ADR) metadata. */
  adr?: AdrDetails;
  /** Semantic dotted-path addressing (e.g. "auth.session.jwt-expiry") alongside UUID id. */
  mem_path?: string;
  /** ISO timestamp of the most recent recall via queryContext / get_context. */
  last_accessed_at?: string | null;
  /** Number of times this memory was accessed via recall / get_context. */
  access_count?: number;
  /** T-038: Unique idempotency key to prevent duplicate writes during retries. */
  idempotency_key?: string;
  /** T-040: Normalized (whitespace/case folded) content hash for fast SQLite deduplication. */
  content_hash?: string;
  /** T-075: Ingest provenance trust tier (trusted = user/direct, candidate = agent/inference, untrusted = web/external). */
  trust?: TrustTier;
  /** T-087: Semantic (entity, relation, target, scope) fact triples for scoped invalidation. */
  triples?: SemanticFactTriple[];
  /** T-104: Retention score computed at admission (must be >= 0.30 to pass write gate). */
  score_retain?: number;
  /** T-391: Validated citation source IDs referencing live sources in sources.json. */
  source_ids?: string[];
  /** T-139: True if entry failed or was missed during embedding reindex/build. */
  stale_embedder?: boolean;
  /** T-074: Materialized decay retention score (1.0 = fully fresh, 0.0 = fully decayed) based on importance-gated half-life. */
  decay_score?: number;
  /** T-076: Bayesian confidence score computed from independent corroboration C(n) = 1 - 0.7^n. */
  confidence?: number;
  /** T-078 & T-080: Pin status exempting memory from expiration policies. */
  pinned?: boolean;
  /** T-079: Timestamp when the memory was expired. */
  expired_at?: string;
  /** T-079: Rule name that caused the memory expiration (e.g. 'ttl_fix_90d', 'governor_sweep'). */
  expired_by?: string;
  /** T-081: Optional decay model override ('exponential' or 'weibull'). */
  decay_model?: "exponential" | "weibull";
  /**
   * #515: True when the write carries instruction-, role- or policy-bearing
   * content (OWASP LLM01 memory persistence, Agentic ASI06). Set by `propose`
   * from the classifier unless the caller states it explicitly.
   */
  contains_instructions?: boolean;
  /** #515: Per-write provenance (channel, agent, prompt hash, capture time). */
  provenance?: MemoryProvenance;
  /** T-620: Preserved original body byte count after evidence compaction. */
  original_bytes?: number;
  /** T-620: ISO timestamp when bulky body content was compacted. */
  compacted_at?: string;
  /** T-621: Optional explicit pre-run command guard trigger pattern. */
  when?: string;
}

export type TrustTier = "trusted" | "candidate" | "untrusted" | "T1" | "T2" | "T3" | "T4";

export type OutboxStatus = "pending" | "processing" | "sent" | "held" | "failed";

export interface OutboxEntry {
  id: string;
  entry_id: string;
  operation: string;
  payload: string;
  status: OutboxStatus;
  idempotency_key?: string | null;
  auto_replay: boolean;
  attempts: number;
  last_attempt_at?: string | null;
  locked_at?: string | null;
  error?: string | null;
  created_at: string;
  updated_at: string;
}

export const STATUS_PENALTY: Record<MemoryStatus, number> = {
  candidate: -0.6,
  active: 0,
  confirmed: 0.4,
  superseded: -1.0,
  stale: -0.3,
  disputed: -0.5,
  rejected: -1.0,
  conflicted: -0.8,
  cold: -0.2,
  dormant: -0.5,
  archived: -0.9,
  expired: -1.0,
};

export const VERIFICATION_BONUS: Record<VerificationLevel, number> = {
  "independently-verified": 0.15,
  authoritative: 0.12,
  "user-confirmed": 0.1,
  reproducible: 0.08,
  observed: 0.05,
  unverified: 0,
};

export const DEFAULT_STALE_DAYS = 90;
export const DEFAULT_CONTEXT_LIMIT = 5;
export const MAX_TITLE_LENGTH = 120;
export const MAX_TAGS = 8;
/**
 * Draft entries carry a "[DRAFT] " marker plus a longer working title, so
 * they are allowed more room than a confirmed title. The limit used to be
 * the bare literal 140 in src/store.ts, which meant the declared
 * MAX_TITLE_LENGTH and the enforced limit disagreed depending on the path.
 */
export const MAX_DRAFT_TITLE_LENGTH = 140;

// Decay/staleness policy intentionally lives in ./retention.ts, which is the single
// source of truth for half-life curves, verification multipliers, and thresholds.
// Do not redeclare a StalenessPolicy type or policy table here — importing from
// retention.ts into types.ts would invert the dependency direction.

export type AuditOperation =
  | "propose"
  | "confirm"
  | "supersede"
  | "mark_stale"
  | "reject"
  | "delete"
  | "link"
  | "import"
  | "transcript_import"
  | "verify"
  | "verify_refused"
  | "restore"
  | "read"
  | "overlay_merge"
  | "overlay_drop"
  | "overlay_set"
  | "enclave_put"
  | "enclave_read"
  | "enclave_rotate"
  | "enclave_prune"
  | "attest_keygen"
  | "attest_sign"
  | "conflict_detected"
  | "conflict_detected_dry_run"
  | "conflict_resolved"
  | "application_outcome"
  | "observation"
  | "negative_capture"
  | "promote"
  | "archive"
  | "rehydrate"
  | "anchor_created"
  | "anchor_verified"
  | "anchor_drifted"
  | "anchor_reconciled"
  | "adr_recorded"
  | "adr_superseded"
  | "drift_detected"
  | "optimize"
  | "memory_branch"
  | "memory_checkout"
  | "memory_blame"
  | "expire"
  | "lifecycle_change"
  | "lifecycle_end"
  | "lifecycle_correct"
  | "lifecycle_revert"
  | "lifecycle_forget"
  | "merkle_checkpoint"
  | "checkpoint"
  | "stage_pending_promotion"
  | "cancel_pending_promotion"
  | "flush_pending_promotions"
  | "regression_strike"
  | "strike_decay"
  | "test_feedback"
  | "dispute_triggered"
  | "policy_apply"
  | "context_original_put"
  | "context_original_forget"
  | "evidence_compact"
  | "preflight_override"
  | "knowledge_edit";

export interface AuditEntry {
  seq?: number;
  timestamp: string;
  operation: AuditOperation;
  entry_id: string;
  project?: string;
  actor?: string;
  reason?: string;
  details?: Record<string, any>;
  /** T-102: SHA-256 hash of the immediately preceding audit entry in the chain. */
  prev_hash?: string;
  /** T-102: Cryptographic SHA-256 hash of this entry with per-day salt. */
  hash?: string;
  /** T-102: Date partition for the per-day salt (YYYY-MM-DD). */
  salt_date?: string;
}

/** T-102: Session-scoped Merkle tree checkpoint. */
export interface MerkleCheckpoint {
  checkpoint_id: string;
  session_id: string;
  timestamp: string;
  merkle_root: string;
  leaf_count: number;
  leaves: string[];
  daily_salt: string;
}

/** T-102: Merkle inclusion proof for verifiable audit logs. */
export interface MerkleProof {
  leaf: string;
  index: number;
  siblings: string[];
  root: string;
}

export interface SearchOptions {
  limit?: number;
  project?: string;
  includeSuperseded?: boolean;
  /**
   * T-405: include memories flagged `conflicted` by the contradiction engine.
   * Default: excluded from every prompt-serving read path (recall, ranked
   * context, fused muse context, FTS store queries), because a conflicted
   * memory is a known potential falsehood. Audit surfaces (conflicts
   * listings, status-scoped queries) are unaffected.
   */
  includeConflicted?: boolean;
  type?: MemoryType | string;
  /** Multi-type filter (SOW-106 agent contracts). */
  types?: string[];
  /** Entry must carry at least one of these tags (SOW-106 agent contracts). */
  tags?: string[];
  status?: MemoryStatus | string;
  verified?: boolean;
  tokenBudget?: number;
  includeArchived?: boolean;
  autoRehydrate?: boolean;
  /** T-075: Include memories with untrusted provenance (filtered by default). */
  includeUntrusted?: boolean;
  /** T-021: Optional workspace root for memoized runtime file verification. */
  workspaceRoot?: string;
  /** T-089: Minimum provenance veracity class or weight threshold (user: 1.0, agent: 0.7, external: 0.5, system: 0.3). */
  minVeracity?: VeracityClass | number;
  /**
   * T-610: focus-aware passage selection keep fraction (0 < keep < 1).
   * Omitted when selection is off; the default when set is applied by callers
   * that want a focused view.
   */
  keep?: number;
  /** T-610: extra focus text (tool call reason / arguments) appended to the query for passage selection. */
  focus?: string;
}

export type VeracityClass = "user" | "agent" | "external" | "system";

export type SourceType = "primary" | "secondary" | "documentation" | "rfc" | "repo" | "article" | string;

export interface SourceEntry {
  id: string;
  url: string;
  title: string;
  source_type: SourceType;
  excerpt?: string;
  author?: string;
  retrieved_at: string;
  metadata?: Record<string, any>;
}

export type ClaimConfidence = "RAW" | "FETCH" | "SEARCH" | "INFER";

export interface ClaimEntry {
  id: string;
  claim: string;
  confidence_tag: ClaimConfidence;
  source_ids?: string[];
  memory_ids?: string[];
  notes?: string;
  created_at: string;
  verified?: boolean;
}

export interface PromptTemplate {
  name: string;
  title: string;
  description: string;
  template: string;
  variables?: string[];
  tags?: string[];
}

export type CriticVerdict = "pass" | "fail" | "regressed" | "plateaued";

export interface IterationEntry {
  iteration_index: number;
  critic_verdict: CriticVerdict;
  largest_fix_identified: string;
  test_results: string;
  diff_hash?: string;
  timestamp: string;
  metadata?: Record<string, any>;
}



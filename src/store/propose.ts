import {
  MAX_DRAFT_TITLE_LENGTH,
  MAX_TAGS,
  MAX_TITLE_LENGTH,
} from "../types.ts";
import type {
  MemoryEntry,
  MemoryType,
  Verification,
  GraphMetadata,
  TrustTier,
  CodeAnchor,
  MemoryProvenance,
  TemporalMode,
  MemoryQuality,
  MemoryUtility,
  EvidenceItem,
} from "../types.ts";
import { normalizeIdArray } from "../util/ids.ts";
import { scanSecrets } from "../secrets.ts";
import { recordAuditEvent } from "../audit.ts";
import { syncConstraints } from "../current.ts";
import { extractHarvestUnits } from "../harvest.ts";
import { stripInjectedContextBlocks } from "../security/strip.ts";
import { classifyInstructionContent } from "../security/instruction_classifier.ts";
import { autoStampGraphMetadata } from "../graph.ts";
import { loadSources } from "../provenance.ts";
import { getMemoryByIdempotencyKey, getMemoryByContentHash } from "../sqlite.ts";
import { ensureDraftTitle } from "../drafts.ts";
import {
  computeFingerprint,
  computeContentHash,
  inferTemporalMode,
  determineQuality,
  ensureUtility,
  findDuplicates,
  consolidateIntoCanonical,
  detectConflict,
  flagConflict,
  calculateRetentionScore,
  type SemanticFactTriple,
} from "../quality/index.ts";
import {
  computeDecayScore,
  computeDefaultExpiresAt,
  loadExpiryPolicyYaml,
  evaluateExpiryPolicy,
} from "../retention.ts";
import type { Store } from "../store.ts";
import { storeKernel } from "./kernel.ts";
import { slugifyId } from "./mirror.ts";

/**
 * #506: the write path — `propose` (the ~487-line capture flow), its id generator,
 * the trust-tier classifier, the conflict error and `harvestMemories`. Moved
 * verbatim out of `store.ts` behind the facade; the only edit is the one
 * `storeKernel()` line in `propose` that pulls `get`/`save`/`isTombstoned`/
 * `nowIso`/`extractEntryText` from the facade instead of importing them.
 */

export class IdempotencyConflictError extends Error {
  constructor(
    public readonly idempotencyKey: string,
    public readonly existingEntryId: string,
    message?: string,
  ) {
    super(
      message ||
        `Idempotency conflict: key '${idempotencyKey}' already used with divergent content for memory '${existingEntryId}'`,
    );
    this.name = "IdempotencyConflictError";
  }
}

/**
 * T-075: Derives provenance trust tier from source or explicit parameter.
 * - trusted: user, human, manual, direct, owner, admin, principal
 * - untrusted: web, external, third-party, unknown, scrape, url, crawler
 * - candidate: agent, transcript, inference, distillation, session, assistant
 */
export function deriveTrustTier(source?: string, explicitTrust?: TrustTier): TrustTier {
  if (explicitTrust) return explicitTrust;
  if (!source) return "candidate";
  const s = source.toLowerCase().trim();
  if (["t1", "trusted", "user", "human", "manual", "direct", "owner", "admin", "principal"].includes(s)) {
    return "trusted";
  }
  if (["t4", "untrusted", "web", "external", "third-party", "unknown", "scrape", "url", "crawler"].includes(s)) {
    return "untrusted";
  }
  return "candidate";
}

let lastGeneratedTs = 0;
let generatedSeq = 0;

export function makeId(slug: string): string {
  const clean = slugifyId(slug);
  const now = Date.now();
  if (now <= lastGeneratedTs) {
    generatedSeq++;
  } else {
    lastGeneratedTs = now;
    generatedSeq = 0;
  }
  const idTimestamp = generatedSeq === 0 ? String(now) : `${now}${String(generatedSeq).padStart(3, "0")}`;
  return `m_${idTimestamp}_${clean}`;
}

/** Create a new entry. Defaults: status candidate, type discovery, verification unverified. */
export function propose(
  store: Store,
  opts: {
    content: string;
    project: string;
    title?: string;
    /** Deterministic id override (content-hash idempotent re-ingest). Must match ^m_[0-9]+_[a-z0-9_-]+$. */
    id?: string;
    tags?: string[];
    source?: string;
    type?: MemoryType;
    confirmed?: boolean;
    verification?: Verification;
    salience?: number;
    /** T-506: Caller-supplied confidence score (0.0-1.0) for policy evaluation and persistence. */
    confidence?: number;
    validFrom?: string;
    validTo?: string;
    validToExact?: boolean;
    valid_from?: string;
    valid_to?: string;
    valid_to_exact?: boolean;
    /** T-429: belief time; when omitted the memory has no separate belief clock. */
    assertedAt?: string;
    asserted_at?: string;
    /** T-090: Original timestamp of underlying evidence or source document. */
    src_ts?: string;
    srcTs?: string;
    dueAt?: string;
    expiresAt?: string | null;
    due_at?: string;
    expires_at?: string | null;
    createdAt?: string;
    created_at?: string;
    updatedAt?: string;
    updated_at?: string;
    /** T-078 & T-080: Pin status exempting memory from expiration policies. */
    pinned?: boolean;
    /** T-078: Enable automatic per-type default expiration calculation even when type is default. */
    autoExpire?: boolean;
    test_command?: string;
    graph?: GraphMetadata;
    fingerprint?: string;
    temporal_mode?: TemporalMode;
    quality?: MemoryQuality;
    utility?: MemoryUtility;
    reinforcement?: number;
    evidence?: EvidenceItem[];
    conflict_ids?: string[];
    dedup?: boolean;
    checkConflict?: boolean;
    /**
     * T-320: Run contradiction detection without flagging the pair.
     * The detection is audit-logged but neither memory is moved to
     * `conflicted`, so no health penalty and no sync removal occur.
     */
    conflictDryRun?: boolean;
    /** R23: Semantic dotted-path addressing (e.g. "auth.session.jwt-expiry"). */
    mem_path?: string;
    /** T-038: Unique idempotency key to prevent duplicate writes during retries. */
    idempotency_key?: string;
    /** T-040: Normalized content hash for fast SQLite deduplication. */
    content_hash?: string;
    /** T-075: Provenance trust tier override. */
    trust?: TrustTier;
    /** T-104: Skip retention gate for internal migrations or tests. */
    skipRetentionGate?: boolean;
    /** T-391: Citation source IDs referencing sources in sources.json. */
    source_ids?: string[];
    /** T-095: Explicit write-time linked memory IDs. */
    linked_memory_ids?: string[];
    linkedMemoryIds?: string[];
    /** T-095: Whether to auto-seed write-time linked memory IDs if omitted (default: true). */
    autoLink?: boolean;
    session_id?: string;
    /** T-096: Prior memory ID(s) superseded by this proposal (supersede-not-delete). */
    supersedes?: string | string[];
    /** T-100: Lineage foreign key for superseded memory ID. */
    supersedes_id?: string | null;
    /** T-100: Lineage foreign key for conflicting memory ID. */
    conflicts_with_id?: string | null;
    /** T-087 & T-099: Semantic fact triples for scoped invalidation and fact_provenance. */
    triples?: SemanticFactTriple[];
    /** T-128: Draft flag marking preliminary memory, kept isolated from confident answers. */
    draft?: boolean;
    /** First-class code anchors linking memory to files and symbols. */
    anchors?: CodeAnchor[];
    /**
     * #515: Instruction-bearing flag. When omitted, `propose` classifies
     * title+content and forces `candidate` unless the caller confirmed the
     * write. An explicit value wins — a caller that has justification can
     * overrule the classifier.
     */
    contains_instructions?: boolean;
    /** #515: Per-write provenance. `captured_at` is stamped here; channel/agent come from the caller. */
    provenance?: MemoryProvenance;
  },
): MemoryEntry {
  const { get, save, isTombstoned, nowIso, extractEntryText } = storeKernel();
  if (!opts.content || !opts.content.trim()) {
    throw new Error("Cannot propose memory entry with empty content");
  }
  if (!opts.project || !opts.project.trim()) {
    throw new Error("Cannot propose memory entry with empty project");
  }

  // T-110: Strip <memory-context> and injected context blocks before capture
  const cleanContent = stripInjectedContextBlocks(opts.content);
  if (!cleanContent || !cleanContent.trim()) {
    throw new Error("Cannot propose memory entry consisting entirely of injected context blocks or empty content");
  }

  // T-038 & T-039: Idempotency key handling (retry -> 0 writes; divergent retry -> named conflict)
  if (opts.idempotency_key && store.db) {
    const existing = getMemoryByIdempotencyKey(store.db, opts.idempotency_key);
    if (existing) {
      const incomingHash = opts.content_hash ?? computeContentHash(cleanContent);
      const existingHash = existing.content_hash || computeContentHash(existing.content);
      if (existingHash === incomingHash) {
        return existing;
      } else {
        throw new IdempotencyConflictError(opts.idempotency_key, existing.id);
      }
    }
  }

  const isDraft = Boolean(opts.draft || (opts.title && opts.title.startsWith("[DRAFT]")));
  const rawTitle = opts.title ?? cleanContent.slice(0, MAX_TITLE_LENGTH);
  const title = isDraft
    ? ensureDraftTitle(rawTitle).slice(0, MAX_DRAFT_TITLE_LENGTH)
    : rawTitle.slice(0, MAX_TITLE_LENGTH);
  const content_hash = opts.content_hash ?? computeContentHash(cleanContent);

  // T-104: Retention admission gate
  const retention = calculateRetentionScore(cleanContent, {
    title,
    tags: opts.tags,
    salience: opts.salience,
    type: opts.type,
    confirmed: opts.confirmed,
  });
  if (!opts.skipRetentionGate && !retention.passed) {
    throw new Error(`Retention gate rejected write (score ${retention.score.toFixed(2)} < 0.30): ${retention.reason}`);
  }

  // T-391: Citation grounding validation against live registry
  if (opts.source_ids && opts.source_ids.length > 0) {
    const existingSources = store.memoryDir ? loadSources(store.memoryDir) : [];
    const existingIds = new Set(existingSources.map((s) => s.id));
    for (const srcId of opts.source_ids) {
      if (!existingIds.has(srcId)) {
        throw new Error(`Grounding failure: unknown source_id "${srcId}" in memory citation`);
      }
    }
  }

  // Deduplication check: consolidate into canonical memory if exact duplicate exists (T-040)
  if (opts.dedup) {
    if (store.db) {
      const dupe = getMemoryByContentHash(store.db, content_hash, opts.project);
      if (dupe) {
        return consolidateIntoCanonical(store, dupe.id, {
          source: opts.source,
          evidence: opts.evidence?.[0],
        });
      }
    }
    const dupes = findDuplicates(store, { title, content: cleanContent, project: opts.project });
    if (dupes.exact) {
      return consolidateIntoCanonical(store, dupes.exact.id, {
        source: opts.source,
        evidence: opts.evidence?.[0],
      });
    }
  }

  const secrets = scanSecrets(
    extractEntryText({
      title,
      content: cleanContent,
      tags: opts.tags,
      verification: opts.verification,
    }),
  );
  if (secrets.length > 0) {
    throw new Error(`Probable secret detected: ${secrets.join(", ")}`);
  }

  const now = nowIso();
  const createdAt = opts.createdAt ?? opts.created_at ?? now;
  const updatedAt = opts.updatedAt ?? opts.updated_at ?? now;
  const fingerprint = opts.fingerprint ?? computeFingerprint(title, cleanContent);
  const temporal_mode = opts.temporal_mode ?? inferTemporalMode(title, cleanContent, opts.type);
  const trust = deriveTrustTier(opts.source, opts.trust);

  // T-090: src_ts evidence-age stamping (derive from explicit option or evidence items)
  let src_ts = opts.src_ts ?? opts.srcTs;
  if (!src_ts && opts.evidence && opts.evidence.length > 0) {
    for (const ev of opts.evidence) {
      const evTs = (ev as any).timestamp || (ev as any).ts || (ev as any).created_at || (ev as any).date;
      if (evTs) {
        src_ts = evTs;
        break;
      }
    }
  }

  // T-078 & T-080: Expiry & Pinning Policy evaluation (first-match-wins)
  // Explicit overrides (string) win; explicit null opts out; pinned/timeless exempt.
  let pinned = opts.pinned;
  let expires_at: string | undefined;

  if (opts.expiresAt !== undefined || opts.expires_at !== undefined) {
    const rawExpiry = opts.expiresAt ?? opts.expires_at;
    expires_at = rawExpiry === null ? undefined : rawExpiry;
  } else {
    // T-080: Check for declarative expiry.yaml in store.memoryDir
    if (!pinned && store.memoryDir) {
      const customPolicy = loadExpiryPolicyYaml(store.memoryDir);
      if (customPolicy) {
        const candidateEntry: any = {
          title,
          content: cleanContent,
          project: opts.project,
          type: opts.type ?? "discovery",
          tags: opts.tags ?? [],
          trust,
          temporal_mode,
          created_at: createdAt,
          pinned,
          source: opts.source ?? "manual",
          provenance: opts.provenance,
          confidence: opts.confidence,
        };
        const match = evaluateExpiryPolicy(candidateEntry, customPolicy, Date.now());
        if (match) {
          if (match.pinned) pinned = true;
          if (match.expires_at) expires_at = match.expires_at;
        }
      }
    }

    if (!pinned && temporal_mode !== "timeless" && expires_at === undefined && (opts.type !== undefined || opts.autoExpire === true)) {
      expires_at = computeDefaultExpiresAt(opts.type ?? "discovery", createdAt);
    }
  }

  // T-095: linked_memory_ids write-time associative edges seeded during capture
  let linked_memory_ids: string[] = [];
  if (Array.isArray(opts.linked_memory_ids) || Array.isArray(opts.linkedMemoryIds)) {
    const rawIds = (opts.linked_memory_ids ?? opts.linkedMemoryIds ?? []).map(String).filter(Boolean);
    linked_memory_ids = Array.from(new Set(rawIds)).slice(0, 10);
  } else if (opts.autoLink !== false) {
    if (store.db) {
      try {
        const recentRows = store.db.query<{ id: string; title: string; tags: string; session_id: string | null }>(`
          SELECT id, title, COALESCE(json_extract(data, '$.tags'), '') as tags, session_id
          FROM memories
          WHERE project = ? AND status NOT IN ('superseded', 'expired', 'rejected') AND (deleted_at IS NULL)
          ORDER BY updated_at DESC
          LIMIT 10
        `).all([opts.project]);

        const scoredCandidates: { id: string; score: number }[] = [];
        const incomingTags = new Set((opts.tags ?? []).map((t) => t.toLowerCase()));
        const incomingTitleWords = new Set(
          (title + " " + cleanContent).toLowerCase().split(/[^a-z0-9_-]+/).filter((w) => w.length >= 3)
        );

        for (const row of recentRows) {
          if (opts.id && row.id === opts.id) continue;
          let score = 0.5; // base temporal recency score
          if (opts.session_id && row.session_id === opts.session_id) {
            score += 1.0; // strong boost for same session
          }
          try {
            const rowTags: string[] = JSON.parse(row.tags || "[]");
            for (const rt of rowTags) {
              if (incomingTags.has(rt.toLowerCase())) score += 0.8;
            }
          } catch {}
          const rowTitleWords = row.title.toLowerCase().split(/[^a-z0-9_-]+/).filter((w) => w.length >= 3);
          for (const rw of rowTitleWords) {
            if (incomingTitleWords.has(rw)) score += 0.3;
          }
          scoredCandidates.push({ id: row.id, score });
        }

        scoredCandidates.sort((a, b) => b.score - a.score);
        linked_memory_ids = scoredCandidates.slice(0, 5).map((c) => c.id);
      } catch {}
    }
  }

  // #515: OWASP LLM01 lists memory persistence as an injection path, and Agentic
  // ASI06 is the same failure one hop away. An instruction-bearing write is
  // therefore privileged content, not a fact. The classifier runs only when the
  // caller left the flag undefined; an explicit value is preserved, so a caller
  // with justification can overrule it. `confirmed: true` is the approval step and
  // is never downgraded — only the silent default is.
  const classification =
    opts.contains_instructions === undefined ? classifyInstructionContent(`${title}\n${cleanContent}`) : null;
  const containsInstructions = opts.contains_instructions ?? classification?.containsInstructions;
  const instructionBearing = containsInstructions === true;

  // #515: Per-write provenance. `captured_at` is stamped here so every write has
  // one; channel/agent/prompt_hash belong to the caller and are never invented.
  const provenance: MemoryProvenance = {
    ...opts.provenance,
    captured_at: opts.provenance?.captured_at ?? now,
  };

  const entry: MemoryEntry = {
    id: opts.id ?? makeId(opts.title ?? cleanContent.slice(0, 60)),
    title,
    content: cleanContent,
    project: opts.project,
    status: instructionBearing && !opts.confirmed ? "candidate" : opts.confirmed ? "confirmed" : "candidate",
    type: opts.type ?? "discovery",
    ...(isDraft ? { draft: true } : {}),
    created_at: createdAt,
    updated_at: updatedAt,
    source: opts.source ?? "manual",
    tags: opts.tags?.slice(0, MAX_TAGS) ?? [],
    salience: typeof opts.salience === "number" ? opts.salience : undefined,
    confidence: typeof opts.confidence === "number" ? opts.confidence : undefined,
    valid_from: opts.validFrom ?? opts.valid_from,
    valid_to: opts.validTo ?? opts.valid_to,
    asserted_at: opts.assertedAt ?? opts.asserted_at,
    valid_to_exact:
      opts.validToExact !== undefined
        ? opts.validToExact
        : opts.valid_to_exact !== undefined
        ? opts.valid_to_exact
        : opts.validTo || opts.valid_to
        ? true
        : undefined,
    src_ts,
    linked_memory_ids: linked_memory_ids.length > 0 ? linked_memory_ids : undefined,
    due_at: opts.dueAt ?? opts.due_at,
    expires_at,
    pinned,
    test_command: opts.test_command,
    verification: opts.verification ?? (opts.confirmed ? { level: "user-confirmed", verified_at: now } : { level: "unverified" }),
    graph: opts.graph ?? (store.memoryDir ? autoStampGraphMetadata(`${opts.title ?? ""} ${opts.content}`, store.memoryDir) : undefined),
    fingerprint,
    temporal_mode,
    evidence: opts.evidence,
    conflict_ids: opts.conflict_ids,
    supersedes_id:
      opts.supersedes_id ??
      (typeof opts.supersedes === "string" ? opts.supersedes : Array.isArray(opts.supersedes) ? (opts.supersedes[0] ?? null) : null),
    conflicts_with_id:
      opts.conflicts_with_id ??
      (Array.isArray(opts.conflict_ids) ? (opts.conflict_ids[0] ?? null) : null),
    triples: opts.triples,
    session_id: opts.session_id,
    mem_path: opts.mem_path,
    idempotency_key: opts.idempotency_key,
    content_hash,
    trust,
    score_retain: retention.score,
    source_ids: opts.source_ids,
    anchors: opts.anchors,
    reinforcement: typeof opts.reinforcement === "number" ? opts.reinforcement : undefined,
    utility: opts.utility,
    decay_score:
      typeof (opts as any).decay_score === "number"
        ? (opts as any).decay_score
        : computeDecayScore({
            type: opts.type ?? "discovery",
            created_at: now,
            updated_at: now,
            valid_from: opts.validFrom ?? opts.valid_from,
            src_ts,
            verification: opts.verification ?? (opts.confirmed ? { level: "user-confirmed", verified_at: now } : { level: "unverified" }),
            reinforcement: opts.confirmed ? 1 : 0,
            access_count: 0,
            salience: typeof opts.salience === "number" ? opts.salience : undefined,
            temporal_mode,
          }),
    contains_instructions: containsInstructions,
    provenance,
  };

  entry.quality = opts.quality ?? determineQuality(entry);
  entry.utility = opts.utility ?? ensureUtility(entry);

  // Resurrection guard: an explicit id colliding with a tombstoned row must go
  // through memory_restore, not silently clear the marker via INSERT OR REPLACE.
  if (opts.id && isTombstoned(store, entry.id)) {
    throw new Error(`Entry ${entry.id} is deleted — use memory_restore to bring it back, not propose`);
  }

  if (opts.confirmed) entry.last_confirmed_at = now;
  save(store, entry);

  // T-096: supersede-not-delete handling during proposal
  if (opts.supersedes) {
    const rawSuperseded = Array.isArray(opts.supersedes) ? opts.supersedes : [opts.supersedes];
    const validSupersededIds: string[] = [];
    for (const oldId of rawSuperseded) {
      if (!oldId || oldId === entry.id) continue;
      const oldEntry = get(store, oldId);
      if (oldEntry) {
        validSupersededIds.push(oldId);
        // Mark status, update cessation bounds, and save (NEVER delete)
        oldEntry.status = "superseded";
        oldEntry.valid_to = nowIso();
        oldEntry.valid_to_exact = true;
        const prevSup = normalizeIdArray(oldEntry.superseded_by);
        if (!prevSup.includes(entry.id)) {
          oldEntry.superseded_by = [...prevSup, entry.id];
        }
        oldEntry.updated_at = nowIso();
        save(store, oldEntry);
        if (store.memoryDir) {
          recordAuditEvent(store.memoryDir, {
            operation: "supersede",
            entry_id: oldEntry.id,
            project: oldEntry.project,
            details: { superseded_by: entry.id },
          });
        }
      }
    }
    if (validSupersededIds.length > 0) {
      entry.supersedes = Array.isArray(opts.supersedes) ? validSupersededIds : validSupersededIds[0];
      entry.supersedes_id = validSupersededIds[0];
      save(store, entry);
    }
  }

  // Optional automated contradiction detection
  if (opts.checkConflict) {
    // T-320: dry-run detection reports the contradiction without flagging the
    // pair. Flagging flips BOTH memories to `conflicted`, which costs 25
    // health points each and removes both from every future sync broadcast.
    const conflictDryRun = opts.conflictDryRun === true;
    const conflict = detectConflict(
      store,
      {
        title: entry.title,
        content: entry.content,
        project: entry.project,
        type: entry.type,
        id: entry.id,
      },
      { dryRun: conflictDryRun },
    );
    if (conflict.conflicted && conflict.conflictingEntry) {
      if (conflictDryRun) {
        if (store.memoryDir) {
          recordAuditEvent(store.memoryDir, {
            operation: "conflict_detected_dry_run",
            entry_id: entry.id,
            project: entry.project,
            details: {
              would_conflict_with: conflict.conflictingEntry.id,
              reason: conflict.reason || "Contradiction detected",
              confidence: conflict.confidence,
            },
          });
        }
        return entry;
      }
      const flagged = flagConflict(
        store,
        conflict.conflictingEntry.id,
        entry.id,
        conflict.reason || "Contradiction detected",
      );
      return flagged.incoming;
    }
  }

  if (entry.type === "constraint" && store.memoryDir) {
    try {
      syncConstraints(store.memoryDir, store);
    } catch {}
  }
  if (store.memoryDir) {
    recordAuditEvent(store.memoryDir, {
      operation: "propose",
      entry_id: entry.id,
      project: entry.project,
      actor: opts.source ?? "agent",
      details: { title: entry.title, type: entry.type, status: entry.status },
    });
  }
  return entry;
}

/**
 * Distill text into structured harvest units and propose each as a memory entry.
 * Units that fail to propose (e.g. probable secret) are skipped; survivors returned.
 */
export function harvestMemories(
  store: Store,
  params: { text: string; project: string; confirmed?: boolean },
): MemoryEntry[] {
  const units = extractHarvestUnits(params.text);
  const created: MemoryEntry[] = [];
  for (const u of units) {
    try {
      created.push(
        propose(store, {
          content: u.content,
          project: params.project,
          title: u.title,
          tags: u.tags,
          type: u.type,
          confirmed: params.confirmed === true,
          salience: u.salience,
        }),
      );
    } catch {
      // skip units that cannot be proposed
    }
  }
  return created;
}

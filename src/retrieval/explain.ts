/**
 * T-615: Explain mode with per-signal score breakdown.
 *
 * Pure leaf module: formats and constructs deterministic explanations from the
 * scorer's own factor output (`computeFactors`), `deriveWhyRetrieved`, and
 * verifiable hit receipts — never a parallel scorer and never changing weights
 * or rankings.
 */
import { STATUS_PENALTY, VERIFICATION_BONUS, type MemoryEntry } from "../types.ts";
import type { RuntimeVerificationVerdict } from "../graph.ts";
import type { HitReceipt } from "./receipts.ts";
import type { RetrievalSourceChannel, ScoreFactors } from "./scoring.ts";

/**
 * Deterministic, frozen order of every numeric factor computed by
 * `computeFactors`. The first 23 are the additive terms summed into
 * `totalScore`; the last 2 (`accessBoost`, `recentAccessBoost`) are computed
 * only for `effectiveScore` and are always marked `applicable: false` here so
 * every factor appears exactly once while the contribution sum still reproduces
 * `totalScore`.
 */
export const EXPLAIN_SIGNAL_ORDER = [
  "baseApplicability",
  "exactSymbolMatch",
  "graphOverlap",
  "pathMatch",
  "bm25Match",
  "blastRadius",
  "statusPenalty",
  "verificationBonus",
  "salienceBonus",
  "reinforcementBonus",
  "dueBonus",
  "utilityBonus",
  "negativeWarningBonus",
  "timelessBoost",
  "recencyDecay",
  "trustAdjustment",
  "veracityBonus",
  "frequencyScore",
  "zeroMatchPenalty",
  "semanticMatch",
  "intentBias",
  "roiAdjustment",
  "sourceBonus",
  "accessBoost",
  "recentAccessBoost",
] as const;

export type ExplainSignalName = (typeof EXPLAIN_SIGNAL_ORDER)[number];

export interface SignalBreakdownItem {
  /** Exact factor name from ScoreFactors (or fusion/index signal in non-additive modes). */
  factor: string;
  /** Weight applied to `raw` to compute `contribution` (null when not applicable). */
  weight: number | null;
  /** Raw signal score before weighting (null when not applicable). */
  raw: number | null;
  /** Numeric contribution toward the reported score (0 when not applicable). */
  contribution: number;
  /** False when the signal does not apply to this entry/query (not zero-scored evidence). */
  applicable: boolean;
  /** Deterministic human-readable evidence or reason why inapplicable. */
  evidence: string;
}

export interface ScoreAdjustment {
  name: string;
  contribution: number;
  evidence: string;
}

export interface ExplainSnippet {
  truncated: boolean;
  original_chars: number;
  displayed_chars: number;
  method?: string;
}

export interface ExplainProvenance {
  available: boolean;
  source: string | null;
  channel: string | null;
  agent: string | null;
  has_evidence: boolean;
  evidence_count: number;
  audit_seq: number | null;
  content_hash: string;
  has_merkle_proof: boolean;
  note?: string;
}

export interface HitExplainDerived {
  base_relevance_score?: number;
  reinforcement_multiplier?: number;
  decay_factor?: number;
  decay_score?: number;
  effective_score?: number;
  veracity_class?: string;
  veracity_weight?: number;
  intent_multiplier?: number;
  roi_multiplier?: number;
  usage_rate?: number;
  roi_score?: number;
  source_channels?: RetrievalSourceChannel[];
}

export interface HitExplain {
  scorer: "additive" | "normalized" | "hybrid_fusion" | "tree_index" | "pageindex";
  score: number;
  signals_total: number;
  adjustments_total: number;
  signals: SignalBreakdownItem[];
  adjustments: ScoreAdjustment[];
  why_retrieved: string[];
  snippet: ExplainSnippet;
  provenance: ExplainProvenance;
  status_known: boolean;
  effective_status: string;
  verification_known: boolean;
  verification_level: string;
  derived?: HitExplainDerived;
}

/** Evidence captured directly during a single `computeFactors` pass. */
export interface AdditiveExplainMeta {
  queryTokens: string[];
  matchedTokens: string[];
  hasEntrySymbols: boolean;
  matchedSymbols: string[];
  matchedSymbolSource?: "target" | "query";
  hasGraphSymbols: boolean;
  matchedGraphSymbols: string[];
  hasPaths: boolean;
  hasActiveFile: boolean;
  hasPathToken: boolean;
  matchedPaths: string[];
  hasFtsSet: boolean;
  ftsMatched: boolean;
  hasBlastRadiusSet: boolean;
  blastRadiusMatched: boolean;
  effectiveStatus: string;
  statusRestoredByAsOf: boolean;
  now: number;
  isNegative: boolean;
  isTimelessOrConstraint: boolean;
  effectiveRecencyDays: number;
  cappedBySrcTs: boolean;
  recencyWeight: number;
  rawRecencyDecay: number;
  timeAsked: boolean;
  hasAffectedPaths: boolean;
  runtimeVerdict?: RuntimeVerificationVerdict;
  effectiveCount: number;
  hasSemanticScore: boolean;
  rawSemantic: number;
  effectiveIntent?: string;
  hasSourceChannels: boolean;
  sourceChannels: RetrievalSourceChannel[];
  hasBaselineRelevance: boolean;
}

function sumNumbers(values: number[]): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}

function buildInitialProvenance(entry: MemoryEntry, receipt?: HitReceipt): ExplainProvenance {
  const source = typeof entry.source === "string" && entry.source.trim().length > 0 ? entry.source : null;
  const channel =
    typeof entry.provenance?.channel === "string" && entry.provenance.channel.trim().length > 0
      ? entry.provenance.channel
      : null;
  const agent =
    typeof entry.provenance?.agent === "string" && entry.provenance.agent.trim().length > 0
      ? entry.provenance.agent
      : null;
  const evidenceCount = Array.isArray(entry.evidence) ? entry.evidence.length : 0;
  const hasEvidence = evidenceCount > 0;
  const auditSeq = receipt ? receipt.audit_seq : null;
  const contentHash =
    receipt?.content_hash ?? (typeof entry.content_hash === "string" ? entry.content_hash : "");
  const hasMerkleProof = Boolean(receipt?.merkle_proof);
  const available = Boolean(source || channel || agent || hasEvidence || auditSeq !== null);

  return {
    available,
    source,
    channel,
    agent,
    has_evidence: hasEvidence,
    evidence_count: evidenceCount,
    audit_seq: auditSeq,
    content_hash: contentHash,
    has_merkle_proof: hasMerkleProof,
    ...(available
      ? {}
      : { note: "no provenance recorded (unknown provenance is not inferred as positive match)" }),
  };
}

function buildInitialSnippet(entry: MemoryEntry): ExplainSnippet {
  const chars = typeof entry.content === "string" ? entry.content.length : 0;
  return {
    truncated: false,
    original_chars: chars,
    displayed_chars: chars,
  };
}

function statusMeta(entry: MemoryEntry, effectiveStatus: string): {
  statusKnown: boolean;
  verificationKnown: boolean;
  verificationLevel: string;
} {
  const statusKnown =
    typeof effectiveStatus === "string" &&
    Object.prototype.hasOwnProperty.call(STATUS_PENALTY, effectiveStatus);
  const rawLevel = entry.verification?.level;
  const verificationKnown =
    typeof rawLevel === "string" && Object.prototype.hasOwnProperty.call(VERIFICATION_BONUS, rawLevel);
  return {
    statusKnown,
    verificationKnown,
    verificationLevel: typeof rawLevel === "string" && rawLevel.length > 0 ? rawLevel : "unknown",
  };
}

function naSignal(factor: string, evidence: string): SignalBreakdownItem {
  return {
    factor,
    weight: null,
    raw: null,
    contribution: 0,
    applicable: false,
    evidence,
  };
}

/**
 * Builds the full, deterministic per-factor explanation for a hit scored by
 * `computeFactors` (and optionally adjusted by `conditionalRerank` or
 * `prefer_observations`).
 */
export function buildAdditiveExplain(params: {
  entry: MemoryEntry;
  factors: ScoreFactors;
  meta: AdditiveExplainMeta;
  whyRetrieved: string[];
  score: number;
  adjustments?: ScoreAdjustment[];
}): HitExplain {
  const { entry, factors, meta, whyRetrieved, score } = params;
  const { statusKnown, verificationKnown, verificationLevel } = statusMeta(entry, meta.effectiveStatus);
  const rawLevel = entry.verification?.level;

  const hasExplicitSource = typeof entry.source === "string" && entry.source.trim().length > 0;
  const hasExplicitTrust = typeof entry.trust === "string" && entry.trust.trim().length > 0;
  const hasVeracityHint =
    hasExplicitSource ||
    hasExplicitTrust ||
    rawLevel === "user-confirmed" ||
    rawLevel === "authoritative";

  const hasValidDueAt = Boolean(entry.due_at && !Number.isNaN(Date.parse(entry.due_at)));
  const dueDays = hasValidDueAt ? (Date.parse(entry.due_at!) - meta.now) / 86_400_000 : 0;

  const hasUtilityApps = Boolean(entry.utility && entry.utility.application_count >= 1);
  const hasRoiAdjustment = Boolean(entry.utility) && (factors.roiMultiplier ?? 1.0) !== 1.0;

  const signals: SignalBreakdownItem[] = [
    // 1. baseApplicability
    meta.queryTokens.length > 0
      ? {
          factor: "baseApplicability",
          weight: 1,
          raw: factors.baseApplicability,
          contribution: factors.baseApplicability,
          applicable: true,
          evidence:
            meta.matchedTokens.length > 0
              ? `matched: ${meta.matchedTokens.join(", ")}`
              : "no query tokens matched",
        }
      : naSignal("baseApplicability", "not applicable (empty query)"),

    // 2. exactSymbolMatch
    meta.hasEntrySymbols && (meta.queryTokens.length > 0 || meta.matchedSymbolSource === "target")
      ? {
          factor: "exactSymbolMatch",
          weight: 1,
          raw: factors.exactSymbolMatch,
          contribution: factors.exactSymbolMatch,
          applicable: true,
          evidence:
            meta.matchedSymbols.length > 0
              ? `matched ${meta.matchedSymbolSource ?? "query"} symbol: ${meta.matchedSymbols.join(", ")}`
              : "no code symbol matched",
        }
      : naSignal(
          "exactSymbolMatch",
          meta.hasEntrySymbols
            ? "not applicable (no query tokens or target symbol)"
            : "not applicable (no symbols indexed on entry)",
        ),

    // 3. graphOverlap
    meta.hasGraphSymbols && meta.queryTokens.length > 0
      ? {
          factor: "graphOverlap",
          weight: 1,
          raw: factors.graphOverlap,
          contribution: factors.graphOverlap,
          applicable: true,
          evidence:
            meta.matchedGraphSymbols.length > 0
              ? `matched graph symbols: ${meta.matchedGraphSymbols.join(", ")}`
              : "no graph symbols matched query",
        }
      : naSignal(
          "graphOverlap",
          meta.hasGraphSymbols
            ? "not applicable (empty query)"
            : "not applicable (no code anchor)",
        ),

    // 4. pathMatch
    meta.hasPaths && (meta.hasActiveFile || meta.hasPathToken)
      ? {
          factor: "pathMatch",
          weight: 1,
          raw: factors.pathMatch,
          contribution: factors.pathMatch,
          applicable: true,
          evidence:
            meta.matchedPaths.length > 0
              ? `matched path: ${meta.matchedPaths.join(", ")}`
              : "no affected path matched",
        }
      : naSignal(
          "pathMatch",
          meta.hasPaths
            ? "not applicable (no file path in query or active file context)"
            : "not applicable (no affected path or evidence source)",
        ),

    // 5. bm25Match
    meta.hasFtsSet
      ? {
          factor: "bm25Match",
          weight: 1,
          raw: factors.bm25Match,
          contribution: factors.bm25Match,
          applicable: true,
          evidence: meta.ftsMatched ? "matched FTS5 index" : "not in FTS5 hit set",
        }
      : naSignal("bm25Match", "not applicable (no FTS5 candidate set supplied)"),

    // 6. blastRadius
    meta.hasBlastRadiusSet && meta.hasPaths
      ? {
          factor: "blastRadius",
          weight: 1,
          raw: factors.blastRadius,
          contribution: factors.blastRadius,
          applicable: true,
          evidence: meta.blastRadiusMatched ? "path in blast radius" : "path outside blast radius",
        }
      : naSignal(
          "blastRadius",
          meta.hasBlastRadiusSet
            ? "not applicable (no affected path on entry)"
            : "not applicable (no blast radius context)",
        ),

    // 7. statusPenalty
    statusKnown
      ? {
          factor: "statusPenalty",
          weight: 1,
          raw: factors.statusPenalty,
          contribution: factors.statusPenalty,
          applicable: true,
          evidence: meta.statusRestoredByAsOf
            ? `status=${meta.effectiveStatus} (restored from expired at as_of)`
            : `status=${meta.effectiveStatus}`,
        }
      : naSignal(
          "statusPenalty",
          `not applicable (unknown status '${String(meta.effectiveStatus)}'; not inferred as positive match)`,
        ),

    // 8. verificationBonus
    verificationKnown
      ? {
          factor: "verificationBonus",
          weight: 1,
          raw: factors.verificationBonus,
          contribution: factors.verificationBonus,
          applicable: true,
          evidence: `level=${rawLevel}`,
        }
      : naSignal(
          "verificationBonus",
          rawLevel === undefined
            ? "not applicable (no verification level recorded; not inferred as positive match)"
            : `not applicable (unknown verification level '${String(rawLevel)}'; not inferred as positive match)`,
        ),

    // 9. salienceBonus
    typeof entry.salience === "number"
      ? {
          factor: "salienceBonus",
          weight: 0.1,
          raw: Math.max(0, Math.min(1, entry.salience)),
          contribution: factors.salienceBonus,
          applicable: true,
          evidence: `salience=${Math.max(0, Math.min(1, entry.salience)).toFixed(2)}`,
        }
      : naSignal("salienceBonus", "not applicable (no salience recorded)"),

    // 10. reinforcementBonus
    typeof entry.reinforcement === "number"
      ? {
          factor: "reinforcementBonus",
          weight: 0.05,
          raw: Math.sign(entry.reinforcement) * Math.min(Math.abs(entry.reinforcement), 5),
          contribution: factors.reinforcementBonus,
          applicable: true,
          evidence: `reinforcement=${entry.reinforcement}`,
        }
      : naSignal("reinforcementBonus", "not applicable (no reinforcement recorded)"),

    // 11. dueBonus
    hasValidDueAt
      ? {
          factor: "dueBonus",
          weight: 1,
          raw: factors.dueBonus,
          contribution: factors.dueBonus,
          applicable: true,
          evidence:
            dueDays < 0
              ? `overdue (${entry.due_at})`
              : dueDays <= 7
                ? `due within 7 days (${entry.due_at})`
                : `due in ${Math.ceil(dueDays)} days (${entry.due_at})`,
        }
      : naSignal("dueBonus", "not applicable (no valid due_at)"),

    // 12. utilityBonus
    hasUtilityApps
      ? {
          factor: "utilityBonus",
          weight: 1,
          raw: factors.utilityBonus,
          contribution: factors.utilityBonus,
          applicable: true,
          evidence: `applications=${entry.utility!.application_count} reuse_success_rate=${(entry.utility!.reuse_success_rate ?? 1.0).toFixed(2)}`,
        }
      : naSignal("utilityBonus", "not applicable (no recorded applications)"),

    // 13. negativeWarningBonus
    meta.isNegative
      ? {
          factor: "negativeWarningBonus",
          weight: 1,
          raw: factors.negativeWarningBonus,
          contribution: factors.negativeWarningBonus,
          applicable: true,
          evidence:
            factors.negativeWarningBonus > 0
              ? "negative/anti-pattern matched query"
              : "negative/anti-pattern without query match",
        }
      : naSignal("negativeWarningBonus", "not applicable (not a negative memory)"),

    // 14. timelessBoost
    meta.isTimelessOrConstraint
      ? {
          factor: "timelessBoost",
          weight: 1,
          raw: factors.timelessBoost,
          contribution: factors.timelessBoost,
          applicable: true,
          evidence: entry.type === "constraint" ? "type=constraint" : "temporal_mode=timeless",
        }
      : naSignal("timelessBoost", "not applicable (not timeless or constraint)"),

    // 15. recencyDecay
    !meta.isTimelessOrConstraint
      ? {
          factor: "recencyDecay",
          weight: meta.recencyWeight,
          raw: meta.rawRecencyDecay,
          contribution: factors.recencyDecay,
          applicable: true,
          evidence: `age=${Math.floor(meta.effectiveRecencyDays)}d (${Math.min(Math.floor(meta.effectiveRecencyDays / 30), 6)}x30d bucket)${meta.cappedBySrcTs ? ", capped by src_ts" : ""}${meta.recencyWeight < 1 ? ", tie-breaker only (query asks nothing about time)" : meta.timeAsked ? ", time query (full recency weight)" : ""}`,
        }
      : naSignal("recencyDecay", "not applicable (timeless or constraint)"),

    // 16. trustAdjustment
    meta.hasAffectedPaths
      ? {
          factor: "trustAdjustment",
          weight: 1,
          raw: factors.trustAdjustment,
          contribution: factors.trustAdjustment,
          applicable: true,
          evidence: `runtime file verdict=${meta.runtimeVerdict?.verdict ?? "UNKNOWN"}`,
        }
      : naSignal("trustAdjustment", "not applicable (no affected_paths)"),

    // 17. veracityBonus
    hasVeracityHint
      ? {
          factor: "veracityBonus",
          weight: 1,
          raw: factors.veracityBonus,
          contribution: factors.veracityBonus,
          applicable: true,
          evidence: `class=${factors.veracityClass} (weight=${factors.veracityWeight})`,
        }
      : naSignal(
          "veracityBonus",
          "not applicable (no source/trust/veracity recorded; default agent weight 0.7 not inferred as positive match)",
        ),

    // 18. frequencyScore
    meta.effectiveCount > 0
      ? {
          factor: "frequencyScore",
          weight: 1,
          raw: factors.frequencyScore ?? 0,
          contribution: factors.frequencyScore ?? 0,
          applicable: true,
          evidence: `effective_count=${meta.effectiveCount}`,
        }
      : naSignal("frequencyScore", "not applicable (no accesses or successful applications)"),

    // 19. zeroMatchPenalty
    factors.baseApplicability === 0 && factors.graphOverlap === 0
      ? {
          factor: "zeroMatchPenalty",
          weight: 1,
          raw: factors.zeroMatchPenalty,
          contribution: factors.zeroMatchPenalty,
          applicable: true,
          evidence: "no lexical or graph match",
        }
      : naSignal("zeroMatchPenalty", "not applicable (matched lexical or graph terms)"),

    // 20. semanticMatch
    meta.hasSemanticScore
      ? {
          factor: "semanticMatch",
          weight: 0.5,
          raw: factors.semanticMatch,
          contribution: 0.5 * factors.semanticMatch,
          applicable: true,
          evidence:
            meta.rawSemantic >= 0.3
              ? `cosine=${meta.rawSemantic.toFixed(3)}`
              : `below threshold 0.30 (raw=${meta.rawSemantic.toFixed(3)})`,
        }
      : naSignal("semanticMatch", "not applicable (no semantic embedding score supplied)"),

    // 21. intentBias
    meta.effectiveIntent
      ? {
          factor: "intentBias",
          weight: 1,
          raw: factors.intentBias ?? 0,
          contribution: factors.intentBias ?? 0,
          applicable: true,
          evidence: `intent=${meta.effectiveIntent} multiplier=${factors.intentMultiplier ?? 1}`,
        }
      : naSignal("intentBias", "not applicable (no task intent supplied)"),

    // 22. roiAdjustment
    hasRoiAdjustment
      ? {
          factor: "roiAdjustment",
          weight: 1,
          raw: factors.roiAdjustment ?? 0,
          contribution: factors.roiAdjustment ?? 0,
          applicable: true,
          evidence: `roi_multiplier=${factors.roiMultiplier}${factors.roiScore !== undefined ? ` roi_score=${factors.roiScore.toFixed(2)}` : ""}`,
        }
      : naSignal("roiAdjustment", "not applicable (no ROI telemetry adjustment)"),

    // 23. sourceBonus
    meta.hasSourceChannels
      ? {
          factor: "sourceBonus",
          weight: 1,
          raw: factors.sourceBonus ?? 0,
          contribution: factors.sourceBonus ?? 0,
          applicable: true,
          evidence: `channels=${meta.sourceChannels.join(", ")}${meta.hasBaselineRelevance ? "" : " (gated: no baseline relevance)"}`,
        }
      : naSignal("sourceBonus", "not applicable (no source channel tags)"),

    // 24. accessBoost (computed for effectiveScore only, excluded from totalScore)
    naSignal(
      "accessBoost",
      `not applicable to totalScore (used in effectiveScore only; value=${factors.accessBoost.toFixed(4)})`,
    ),

    // 25. recentAccessBoost (computed for effectiveScore only, excluded from totalScore)
    naSignal(
      "recentAccessBoost",
      `not applicable to totalScore (used in effectiveScore only; value=${factors.recentAccessBoost.toFixed(4)})`,
    ),
  ];

  const adjustments = params.adjustments ? [...params.adjustments] : [];
  const signalsTotal = sumNumbers(signals.map((s) => s.contribution));
  const adjustmentsTotal = sumNumbers(adjustments.map((a) => a.contribution));

  return {
    scorer: "additive",
    score,
    signals_total: signalsTotal,
    adjustments_total: adjustmentsTotal,
    signals,
    adjustments,
    why_retrieved: [...whyRetrieved].sort(),
    snippet: buildInitialSnippet(entry),
    provenance: buildInitialProvenance(entry),
    status_known: statusKnown,
    effective_status: meta.effectiveStatus,
    verification_known: verificationKnown,
    verification_level: verificationLevel,
    derived: {
      base_relevance_score: factors.baseRelevanceScore,
      reinforcement_multiplier: factors.reinforcementMultiplier,
      decay_factor: factors.decayFactor,
      decay_score: factors.decayScore,
      effective_score: factors.effectiveScore,
      veracity_class: factors.veracityClass,
      veracity_weight: factors.veracityWeight,
      intent_multiplier: factors.intentMultiplier,
      roi_multiplier: factors.roiMultiplier,
      usage_rate: factors.usageRate,
      roi_score: factors.roiScore,
      source_channels: meta.sourceChannels.length > 0 ? [...meta.sourceChannels].sort() : undefined,
    },
  };
}

/**
 * Builds an honest signal breakdown for `hybridSearch` fusion modes (`linear`,
 * `soft_or`, `rrf`) without inventing `computeFactors` scores it did not run.
 */
export function buildFusionExplain(params: {
  entry: MemoryEntry;
  fusion: "linear" | "soft_or" | "rrf";
  score: number;
  cosine: number;
  bm25: number;
  maxBm25: number;
  rrf?: { k: number; cosineRank: number; bm25Rank: number; semanticWeight: number; lexicalWeight: number };
}): HitExplain {
  const { entry, fusion, score, cosine, bm25, maxBm25, rrf } = params;
  const { statusKnown, verificationKnown, verificationLevel } = statusMeta(entry, entry.status);
  let signals: SignalBreakdownItem[];
  const adjustments: ScoreAdjustment[] = [];

  if (fusion === "rrf" && rrf) {
    const semContrib = rrf.semanticWeight * (1 / (rrf.k + rrf.cosineRank));
    const lexContrib = rrf.lexicalWeight * (1 / (rrf.k + rrf.bm25Rank));
    signals = [
      {
        factor: "rrf_semantic",
        weight: rrf.semanticWeight,
        raw: 1 / (rrf.k + rrf.cosineRank),
        contribution: semContrib,
        applicable: true,
        evidence: `rank=${rrf.cosineRank} k=${rrf.k} cosine=${cosine.toFixed(3)}`,
      },
      {
        factor: "rrf_lexical",
        weight: rrf.lexicalWeight,
        raw: 1 / (rrf.k + rrf.bm25Rank),
        contribution: lexContrib,
        applicable: true,
        evidence: `rank=${rrf.bm25Rank} k=${rrf.k} bm25=${bm25.toFixed(3)}`,
      },
    ];
    const roundingDelta = score - (semContrib + lexContrib);
    if (Math.abs(roundingDelta) > 1e-12) {
      adjustments.push({
        name: "rrf_rounding",
        contribution: roundingDelta,
        evidence: "toFixed(6) rounding in calculateRrfItemScore",
      });
    }
  } else if (fusion === "soft_or") {
    const pv = Math.max(0, Math.min(1, cosine));
    const plRaw = maxBm25 > 0 ? bm25 / maxBm25 : 0;
    const pl = Math.max(0, Math.min(1, plRaw));
    // Exact decomposition of 1 - (1 - pv)(1 - pl) = pv + (1 - pv) * pl.
    signals = [
      {
        factor: "semantic_pv",
        weight: 1,
        raw: pv,
        contribution: pv,
        applicable: true,
        evidence: `clamped cosine=${pv.toFixed(3)}`,
      },
      {
        factor: "lexical_pl_residual",
        weight: 1 - pv,
        raw: pl,
        contribution: (1 - pv) * pl,
        applicable: true,
        evidence: `soft-OR residual (1 - pv) * pl, bm25_norm=${pl.toFixed(3)}`,
      },
    ];
  } else {
    const bm25Norm = bm25 / maxBm25;
    signals = [
      {
        factor: "cosine",
        weight: 0.5,
        raw: cosine,
        contribution: 0.5 * cosine,
        applicable: true,
        evidence: `trigram cosine=${cosine.toFixed(3)}`,
      },
      {
        factor: "bm25_norm",
        weight: 0.5,
        raw: bm25Norm,
        contribution: 0.5 * bm25Norm,
        applicable: true,
        evidence: `bm25=${bm25.toFixed(3)} / max=${maxBm25.toFixed(3)}`,
      },
    ];
  }

  const signalsTotal = sumNumbers(signals.map((s) => s.contribution));
  const adjustmentsTotal = sumNumbers(adjustments.map((a) => a.contribution));

  return {
    scorer: "hybrid_fusion",
    score,
    signals_total: signalsTotal,
    adjustments_total: adjustmentsTotal,
    signals,
    adjustments,
    why_retrieved: [
      `fusion:${fusion}`,
      ...(cosine > 0 ? ["cosine_similarity"] : []),
      ...(bm25 > 0 ? ["bm25_match"] : []),
    ].sort(),
    snippet: buildInitialSnippet(entry),
    provenance: buildInitialProvenance(entry),
    status_known: statusKnown,
    effective_status: entry.status,
    verification_known: verificationKnown,
    verification_level: verificationLevel,
  };
}

/**
 * Builds an honest single-signal explanation for index-native modes (`tree_index`,
 * `pageindex`) that do not execute `computeFactors`.
 */
export function buildIndexExplain(params: {
  scorer: "tree_index" | "pageindex";
  entry: MemoryEntry;
  score: number;
  evidence: string;
}): HitExplain {
  const { scorer, entry, score, evidence } = params;
  const { statusKnown, verificationKnown, verificationLevel } = statusMeta(entry, entry.status);
  const factor = scorer === "tree_index" ? "treeIndexScore" : "pageIndexScore";
  const signals: SignalBreakdownItem[] = [
    {
      factor,
      weight: 1,
      raw: score,
      contribution: score,
      applicable: true,
      evidence,
    },
  ];
  return {
    scorer,
    score,
    signals_total: score,
    adjustments_total: 0,
    signals,
    adjustments: [],
    why_retrieved: [scorer],
    snippet: buildInitialSnippet(entry),
    provenance: buildInitialProvenance(entry),
    status_known: statusKnown,
    effective_status: entry.status,
    verification_known: verificationKnown,
    verification_level: verificationLevel,
  };
}

/**
 * Attaches final receipt/provenance availability and snippet truncation state
 * (e.g. after focus selection or shared-budget selection) without mutating the
 * input explain object or changing any score.
 */
export function finalizeHitExplain(
  explain: HitExplain,
  params: {
    entry: MemoryEntry;
    originalContent: string;
    displayedContent: string;
    receipt?: HitReceipt;
    truncationMethod?: string;
  },
): HitExplain {
  const { entry, originalContent, displayedContent, receipt, truncationMethod } = params;
  const truncated = displayedContent !== originalContent;
  return {
    ...explain,
    snippet: {
      truncated,
      original_chars: originalContent.length,
      displayed_chars: displayedContent.length,
      ...(truncated && truncationMethod ? { method: truncationMethod } : {}),
    },
    provenance: buildInitialProvenance(entry, receipt),
  };
}

function formatSigned(n: number): string {
  return n >= 0 ? `+${n.toFixed(3)}` : n.toFixed(3);
}

/** Renders a hit explanation deterministically for CLI output. */
export function formatHitExplain(explain: HitExplain, rank?: number): string {
  const lines: string[] = [];
  const headerPrefix = rank !== undefined ? `  #${rank} ` : "  ";
  lines.push(
    `${headerPrefix}explain (${explain.scorer}, signals=${explain.signals_total.toFixed(3)}, adjustments=${formatSigned(explain.adjustments_total)}, score=${explain.score.toFixed(3)}):`,
  );
  for (const s of explain.signals) {
    const name = s.factor.padEnd(21);
    if (!s.applicable) {
      lines.push(`    ${name} n/a                      ${formatSigned(s.contribution)}  ${s.evidence}`);
    } else {
      const w = s.weight === null ? "n/a" : `w=${s.weight.toFixed(2)}`;
      const r = s.raw === null ? "n/a" : `s=${s.raw.toFixed(3)}`;
      lines.push(`    ${name} ${w.padEnd(7)} ${r.padEnd(10)} ${formatSigned(s.contribution)}  ${s.evidence}`);
    }
  }
  for (const adj of explain.adjustments) {
    const name = adj.name.padEnd(21);
    lines.push(`    ${name} adj                      ${formatSigned(adj.contribution)}  ${adj.evidence}`);
  }
  const snippetDesc = explain.snippet.truncated
    ? `truncated (${explain.snippet.displayed_chars} of ${explain.snippet.original_chars} chars${explain.snippet.method ? `, ${explain.snippet.method}` : ""})`
    : `full (${explain.snippet.displayed_chars} chars)`;
  lines.push(`    snippet: ${snippetDesc}`);
  const provParts: string[] = [];
  if (explain.provenance.source) provParts.push(`source=${explain.provenance.source}`);
  if (explain.provenance.channel) provParts.push(`channel=${explain.provenance.channel}`);
  if (explain.provenance.agent) provParts.push(`agent=${explain.provenance.agent}`);
  if (explain.provenance.has_evidence) provParts.push(`evidence=${explain.provenance.evidence_count}`);
  if (explain.provenance.audit_seq !== null) provParts.push(`audit_seq=${explain.provenance.audit_seq}`);
  if (explain.provenance.has_merkle_proof) provParts.push("merkle_proof=yes");
  lines.push(
    explain.provenance.available
      ? `    provenance: available (${provParts.join(", ")})`
      : `    provenance: unavailable (${explain.provenance.note ?? "no provenance recorded"})`,
  );
  if (!explain.status_known) {
    lines.push(`    status: unknown ('${explain.effective_status}'; not inferred as positive match)`);
  }
  if (!explain.verification_known) {
    lines.push(`    verification: unknown ('${explain.verification_level}'; not inferred as positive match)`);
  }
  if (explain.why_retrieved.length > 0) {
    lines.push(`    why_retrieved: ${explain.why_retrieved.join(", ")}`);
  }
  return lines.join("\n");
}

/**
 * Issue #506 (refactor half): the ONE multi-factor scorer (T-308) and the
 * lexical substrate only it consumes — tokenizer, per-entry token/symbol/path
 * caches, applicability, symbol specificity — moved verbatim out of
 * `src/retrieval.ts`.
 *
 * The lexical substrate lives here because every scoring path needs it and this
 * module is a leaf: `src/retrieval.ts` imports `tokenize`/`STOPWORDS` from here
 * for query analysis, which keeps the edge one-way (this file imports nothing
 * from the facade). `src/retrieval.ts` re-exports the whole public surface, so
 * names, signatures, defaults and factor order are unchanged.
 */
import type { MemoryEntry, VeracityClass } from "../types.ts";
import { STATUS_PENALTY, VERIFICATION_BONUS } from "../types.ts";
import { verifyRuntimeFiles, type RuntimeVerificationVerdict } from "../graph.ts";
import { computeDecayScore } from "../retention.ts";
import { computeRoiScoreMultiplier } from "../quality/telemetry.ts";
import { getVeracityWeight, isExpired, resolveVeracityClass, VERACITY_RANK_WEIGHTS } from "./validity.ts";
import { computeIntentMultiplier, detectQueryIntent, type TaskIntent } from "./intent_bias.ts";
import { computeEffectiveScore, computeReinforcementMultiplier } from "./effective_score.ts";
import type { ScoredEntry } from "./contracts.ts";
import { buildAdditiveExplain, type AdditiveExplainMeta, type ScoreAdjustment } from "./explain.ts";
import { normalizeApplicableSignals } from "./normalized_scoring.ts";
import { NON_TIME_RECENCY_WEIGHT, isTimeQuery } from "./time_query.ts";
export {
  KNOWN_HASH_LANGUAGE_TOKENS,
  isKnownHashLanguageToken,
  sanitizeSearchQuery,
  type SanitizeQueryOptions,
} from "./query_sanitize.ts";

/** Stopwords filtered out during tokenization */
export const STOPWORDS = new Set([
  "a", "about", "above", "after", "again", "against", "all", "am", "an", "and",
  "any", "are", "aren't", "as", "at", "be", "because", "been", "before", "being",
  "below", "between", "both", "but", "by", "can't", "cannot", "could", "couldn't",
  "did", "didn't", "do", "does", "doesn't", "doing", "don't", "down", "during",
  "each", "few", "for", "from", "further", "had", "hadn't", "has", "hasn't",
  "have", "haven't", "having", "he", "he'd", "he'll", "he's", "her", "here",
  "here's", "hers", "herself", "him", "himself", "his", "how", "how's", "i",
  "i'd", "i'll", "i'm", "i've", "if", "in", "into", "is", "isn't", "it", "it's",
  "its", "itself", "let's", "me", "more", "most", "mustn't", "my", "myself",
  "no", "nor", "not", "of", "off", "on", "once", "only", "or", "other", "ought",
  "our", "ours", "ourselves", "out", "over", "own", "same", "shan't", "she",
  "she'd", "she'll", "she's", "should", "shouldn't", "so", "some", "such",
  "than", "that", "that's", "the", "their", "theirs", "them", "themselves",
  "then", "there", "there's", "these", "they", "they'd", "they'll", "they're",
  "they've", "this", "those", "through", "to", "too", "under", "until", "up",
  "very", "was", "wasn't", "we", "we'd", "we'll", "we're", "we've", "were",
  "weren't", "what", "what's", "when", "when's", "where", "where's", "which",
  "while", "who", "who's", "whom", "why", "why's", "with", "won't", "would",
  "wouldn't", "you", "you'd", "you'll", "you're", "you've", "your", "yours",
  "yourself", "yourselves",
]);

/**
 * T-061: Compound-token expansion.
 * Splits camelCase (getUserProfile -> get, user, profile, getuserprofile),
 * snake_case (auth_token -> auth, token, auth_token), and kebab-case.
 * Returns unique array containing both the decomposed sub-tokens and the normalized full token.
 */
export function splitCompoundToken(token: string): string[] {
  if (!token || typeof token !== "string") return [];
  const results = new Set<string>();

  const lowerFull = token.toLowerCase();
  results.add(lowerFull);

  const stripped = lowerFull.replace(/[_\-.]+/g, "");
  if (stripped.length > 0) {
    results.add(stripped);
  }

  // Split on camelCase/PascalCase boundaries and delimiter boundaries
  const parts = token
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_\-.]+/);

  for (const p of parts) {
    const clean = p.toLowerCase().trim();
    if (clean.length > 0) {
      results.add(clean);
    }
  }

  return [...results];
}

/**
 * Unicode-aware lowercase word/number tokens with compound token expansion (T-061, T-311).
 * `\p{L}\p{N}` keeps ASCII behavior identical while giving CJK, Cyrillic and
 * accented words whole tokens. Compound tokens (camelCase, PascalCase) are expanded into sub-tokens.
 */
export function tokenize(text: string): string[] {
  if (!text || typeof text !== "string") return [];
  const rawMatches = text.match(/(?:^|(?<=[^\p{L}\p{N}]))[cf]#(?=$|[^\p{L}\p{N}])|[\p{L}\p{N}]+/giu);
  if (!rawMatches) return [];

  const tokens: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawMatches) {
    // Expand camelCase / PascalCase compound words (e.g., getUserProfile -> getuserprofile, get, user, profile)
    if (/[a-z\p{Ll}][A-Z\p{Lu}]|[A-Z\p{Lu}]{2,}[a-z\p{Ll}]/u.test(raw)) {
      const expanded = splitCompoundToken(raw);
      for (const t of expanded) {
        if (!seen.has(t)) {
          seen.add(t);
          tokens.push(t);
        }
      }
    } else {
      const lower = raw.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        tokens.push(lower);
      }
    }
  }

  return tokens;
}

/**
 * T-310: Matches a query token against text using Unicode-aware word boundaries.
 * Prevents substring false positives such as "race" matching "trace" or "port" matching "report".
 */
export function matchesWordBoundary(text: string, term: string): boolean {
  if (!text || !term) return false;
  const trimmedTerm = term.trim();
  if (!trimmedTerm) return false;
  const escaped = trimmedTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}([^\\p{L}\\p{N}_]|$)`, "iu");
  return regex.test(text);
}

export function daysSince(iso: string, now: number): number {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 0;
  return Math.max(0, (now - t) / 86_400_000);
}

/** T-022: Memoized token, symbol, and path sets per memory entry to avoid redundant re-tokenization. */
const entryTokenSetCache = new WeakMap<MemoryEntry, Set<string>>();
const entrySymbolsCache = new WeakMap<MemoryEntry, Set<string>>();
const entryPathsCache = new WeakMap<MemoryEntry, Set<string>>();

/**
 * Returns or precomputes the set of lowercase lexical tokens for a memory entry.
 */
export function getEntryTokenSet(entry: MemoryEntry): Set<string> {
  let set = entryTokenSetCache.get(entry);
  if (!set) {
    const graphSymbols = (entry.graph?.symbol_names ?? []).join(" ");
    const haystack = tokenize(
      `${entry.content} ${entry.title} ${entry.project} ${(entry.tags ?? []).join(" ")} ${graphSymbols}`,
    );
    set = new Set(haystack);
    entryTokenSetCache.set(entry, set);
  }
  return set;
}

/** Invalidates cached precomputed token and structural sets for an entry. */
export function invalidateEntryTokenSet(entry: MemoryEntry): void {
  entryTokenSetCache.delete(entry);
  entrySymbolsCache.delete(entry);
  entryPathsCache.delete(entry);
}

export function applicability(
  entry: MemoryEntry,
  queryTokens: string[],
  cachedSet?: Set<string>,
): number {
  if (queryTokens.length === 0) return 0;
  const hay = cachedSet || getEntryTokenSet(entry);
  const overlap = queryTokens.filter((t) => hay.has(t)).length;
  return overlap / Math.max(1, queryTokens.length);
}

/**
 * Due-date urgency bonus (SOW-104): overdue +0.35, due within 7 days +0.25.
 * Entries without a parseable due_at score no bonus.
 */
export function dueDateBonus(entry: MemoryEntry, now: number): number {
  if (!entry.due_at) return 0;
  const t = Date.parse(entry.due_at);
  if (Number.isNaN(t)) return 0;
  const days = (t - now) / 86_400_000;
  if (days < 0) return 0.35;
  if (days <= 7) return 0.25;
  return 0;
}

/**
 * AST Graph symbol overlap bonus (SOW-107): awards up to +0.2 bonus when query references
 * symbols that match the memory's indexed graph symbols.
 */
export function graphSymbolOverlapBonus(entry: MemoryEntry, queryTokens: string[]): number {
  const symbols = entry.graph?.symbol_names;
  if (!symbols || symbols.length === 0 || queryTokens.length === 0) return 0;
  const symSet = new Set(symbols.map((s) => s.toLowerCase()));
  const matches = queryTokens.filter((t) => symSet.has(t.toLowerCase())).length;
  if (matches === 0) return 0;
  return Math.min(0.2, (matches / queryTokens.length) * 0.2);
}

/** Inputs the single scorer accepts. Code-context signals are only supplied by muse_context. */
export type RetrievalSourceChannel = "hot" | "fts" | "vector" | "tree" | "distilled";

export interface ScoreContext {
  now: number;
  workspaceRoot?: string;
  /** Precomputed semantic cosine in [-1, 1] (R21 embedder), already looked up by entry id. */
  semanticScore?: number;
  activeFilePath?: string;
  targetSymbol?: string;
  ftsMatchIds?: Set<string>;
  blastRadiusFiles?: Set<string>;
  /** T-021: Memoized cache of verified entry verdicts across candidate ranking. */
  fileVerificationCache?: Map<string, RuntimeVerificationVerdict>;
  /** T-021: Memoized cache of individual file existence checks. */
  filePathCache?: Map<string, boolean>;
  /** T-118: Caller or detected task intent for query-intent bias. */
  taskIntent?: TaskIntent;
  /** T-118: Infer intent heuristically from query if not provided (default false). */
  inferIntent?: boolean;
  /** T-314: Source channels from which candidate memories were surfaced. */
  sourceChannels?: Map<string, Set<RetrievalSourceChannel>>;
  /** T-504: Historical evaluation timestamp when reconstructing beliefs via `--as-of`. */
  asOf?: number;
}

/** Every factor the unified scorer computes. One scorer, one factor set, one ordering (T-308). */
export interface ScoreFactors {
  /** Lexical applicability: matched query tokens / query tokens. */
  baseApplicability: number;
  exactSymbolMatch: number;
  graphOverlap: number;
  pathMatch: number;
  bm25Match: number;
  blastRadius: number;
  statusPenalty: number;
  verificationBonus: number;
  salienceBonus: number;
  reinforcementBonus: number;
  dueBonus: number;
  utilityBonus: number;
  negativeWarningBonus: number;
  timelessBoost: number;
  recencyDecay: number;
  trustAdjustment: number;
  /** T-089: Numerical provenance veracity rank weight (user 1.0, agent 0.7, external 0.5, system 0.3). */
  veracityWeight: number;
  /** T-089: Resolved provenance veracity category. */
  veracityClass: VeracityClass;
  /** T-089: Additive rank bonus/discount computed from veracity weight. */
  veracityBonus: number;
  accessBoost: number;
  recentAccessBoost: number;
  zeroMatchPenalty: number;
  semanticMatch: number;
  /** T-118: Query-intent bias multiplier applied to candidate matching signals. */
  intentMultiplier?: number;
  /** T-118: Additive score bonus from query-intent bias multiplier. */
  intentBias?: number;
  /** T-119: Base relevance score before multiplicative reinforcement and decay. */
  baseRelevanceScore?: number;
  /** T-119: Utility and confirmation reinforcement multiplier in [0.2, 2.0]. */
  reinforcementMultiplier?: number;
  /** T-119: Bi-temporal retention decay factor in (0.0, 1.0]. */
  decayFactor?: number;
  /** T-119: Unified closed-form composite score: base × reinforcement × decay. */
  effectiveScore?: number;
  /** T-127: Additive score bonus or penalty derived from recall-to-usage ROI telemetry. */
  roiAdjustment?: number;
  /** T-127: Multiplier derived from recall-to-usage telemetry. */
  roiMultiplier?: number;
  /** T-127: Measured usage rate (applications / retrievals). */
  usageRate?: number;
  /** T-127: Return-on-investment score [0.0 - 1.0]. */
  roiScore?: number;
  /** T-314: Source channels from which this memory was surfaced. */
  source_channels?: RetrievalSourceChannel[];
  /** T-314: Additive score bonus from candidate origin source channels. */
  sourceBonus?: number;
  /** T-315: Logarithmic frequency score [0.0 - 0.30]. */
  frequencyScore?: number;
  totalScore: number;
  decayScore?: number;
}

/** Symbol-like identifiers an entry declares: AST symbols, single-word tags, backticked code. */
function entrySymbols(entry: MemoryEntry): Set<string> {
  let symbols = entrySymbolsCache.get(entry);
  if (symbols) return symbols;
  symbols = new Set<string>();
  for (const s of entry.graph?.symbol_names ?? []) symbols.add(s.toLowerCase());
  for (const tag of entry.tags ?? []) {
    if (tag.length > 3 && !tag.includes("-") && !tag.includes(" ")) symbols.add(tag.toLowerCase());
  }
  for (const m of `${entry.title} ${entry.content}`.toLowerCase().match(/`([a-z0-9_$]+)`/g) ?? []) {
    symbols.add(m.replace(/`/g, ""));
  }
  entrySymbolsCache.set(entry, symbols);
  return symbols;
}

/** Files an entry touches: AST affected paths plus evidence sources. */
function entryPaths(entry: MemoryEntry): Set<string> {
  let paths = entryPathsCache.get(entry);
  if (paths) return paths;
  paths = new Set<string>();
  for (const p of entry.graph?.affected_paths ?? []) paths.add(p.toLowerCase());
  for (const ev of entry.evidence ?? []) if (ev.source) paths.add(ev.source.toLowerCase());
  entryPathsCache.set(entry, paths);
  return paths;
}

/**
 * Common generic programming verbs and high-frequency terms with near-zero identifier specificity.
 * When matching query tokens against entry symbols, these must not award full symbol match points.
 */
export const GENERIC_COMMON_SYMBOLS = new Set([
  "get", "set", "run", "do", "use", "make", "add", "call", "new", "all",
  "init", "data", "test", "item", "val", "key", "list", "check", "put", "let",
  "has", "is", "log", "req", "res", "out", "err", "msg", "type", "name",
]);

/**
 * T-309: Calculate IDF-weighted specificity score for a symbol match.
 * Prevents generic verbs (`get`, `set`) in tags/backticks from hijacking ranking over lexically-relevant memories.
 */
export function calculateSymbolSpecificity(symbol: string): number {
  if (!symbol || typeof symbol !== "string") return 0;
  const s = symbol.toLowerCase().trim();
  if (STOPWORDS.has(s)) return 0;
  if (GENERIC_COMMON_SYMBOLS.has(s) || s.length <= 2) return 0.05;
  if (s.length <= 3) return 0.15;
  // Compound identifiers (e.g. SessionManager, getUserProfile, auth_token, jwt.verify) have highest specificity
  if (/[_.]|[a-z][A-Z]/.test(symbol)) return 1.0;
  if (s.length >= 8) return 0.85;
  if (s.length >= 5) return 0.60;
  return 0.35;
}

/**
 * The single multi-factor scorer behind every retrieval path (T-308).
 * get_context scores through it via scoreEntry, muse_context through
 * calculateMultiFactorScore — same store, same factors, same order.
 *
 * score = applicability + exactSymbol + graphOverlap + pathMatch + bm25 + blastRadius
 *       + statusPenalty + verificationBonus + salience + reinforcement + dueDate
 *       + utility + negativeWarning + timeless + recencyDecay + trust + access
 *       + recentAccess + zeroMatchPenalty + 0.5 * cosine
 *
 * Bi-temporal: recency decays from valid_from (event time) when set, else updated_at.
 */
function computeFactorsWithMeta(
  entry: MemoryEntry,
  queryTokens: string[],
  ctx: ScoreContext,
  collectMeta: boolean,
  hasSemanticScore?: boolean,
): { factors: ScoreFactors; meta?: AdditiveExplainMeta } {
  const now = ctx.now;
  const lowerTokens = queryTokens.map((t) => t.toLowerCase());

  const hay = collectMeta ? getEntryTokenSet(entry) : undefined;
  const baseApplicability = applicability(entry, queryTokens, hay);
  const matchedTokens = collectMeta
    ? Array.from(new Set(queryTokens.filter((t) => hay!.has(t)))).sort()
    : [];
  const symbols = entrySymbols(entry);
  const pathList = [...entryPaths(entry)];

  // T-309: IDF-weighted symbol matching instead of flat binary 1.0
  let exactSymbolMatch = 0;
  const matchedSymbolsSet = collectMeta ? new Set<string>() : undefined;
  let matchedSymbolSource: "target" | "query" | undefined;
  if (ctx.targetSymbol && symbols.has(ctx.targetSymbol.toLowerCase())) {
    exactSymbolMatch = 1.0;
    if (collectMeta) {
      matchedSymbolsSet!.add(ctx.targetSymbol.toLowerCase());
      matchedSymbolSource = "target";
    }
  } else {
    for (let i = 0; i < lowerTokens.length; i++) {
      const lt = lowerTokens[i];
      if (symbols.has(lt)) {
        const rawToken = queryTokens[i] || lt;
        const spec = Math.max(
          calculateSymbolSpecificity(rawToken),
          calculateSymbolSpecificity(lt)
        );
        if (collectMeta) {
          matchedSymbolsSet!.add(lt);
          matchedSymbolSource = "query";
        }
        if (spec > exactSymbolMatch) exactSymbolMatch = spec;
      }
    }
  }

  let pathMatch = 0;
  const matchedPathsSet = collectMeta ? new Set<string>() : undefined;
  let hasPathToken = false;
  if (ctx.activeFilePath) {
    const active = ctx.activeFilePath.toLowerCase();
    const hit = pathList.find((p) => active.includes(p) || p.includes(active));
    if (hit) {
      pathMatch = 0.4;
      if (collectMeta) matchedPathsSet!.add(hit);
    }
  }
  for (const token of lowerTokens) {
    if (token.includes("/") || /\.(ts|js|py)$/.test(token)) {
      hasPathToken = true;
      if (pathMatch === 0) {
        const hit = pathList.find((p) => p.includes(token));
        if (hit) {
          pathMatch = 0.4;
          if (collectMeta) matchedPathsSet!.add(hit);
          if (!collectMeta) break;
        }
      } else if (!collectMeta) {
        break;
      }
    }
  }

  const graphOverlap = graphSymbolOverlapBonus(entry, queryTokens);
  const graphSymbols = entry.graph?.symbol_names ?? [];
  const matchedGraphSymbols =
    collectMeta && graphSymbols.length > 0 && queryTokens.length > 0
      ? (() => {
          const symSet = new Set(graphSymbols.map((s) => s.toLowerCase()));
          return Array.from(new Set(queryTokens.filter((t) => symSet.has(t.toLowerCase())).map((t) => t.toLowerCase()))).sort();
        })()
      : [];
  const bm25Match = ctx.ftsMatchIds?.has(entry.id) ? 0.3 : 0;
  const blastRadius =
    ctx.blastRadiusFiles && ctx.blastRadiusFiles.size > 0 && pathList.some((p) => ctx.blastRadiusFiles!.has(p))
      ? 0.25
      : 0;

  const statusRestoredByAsOf =
    ctx.asOf !== undefined && entry.status === "expired" && !isExpired(entry, ctx.asOf);
  const effectiveStatus = statusRestoredByAsOf
    ? entry.verification?.level && entry.verification.level !== "unverified"
      ? "confirmed"
      : "active"
    : entry.status;
  const statusPenalty = STATUS_PENALTY[effectiveStatus] ?? 0;
  const verificationBonus = VERIFICATION_BONUS[entry.verification?.level ?? "unverified"] ?? 0;
  const salienceBonus = entry.salience !== undefined ? Math.max(0, Math.min(1, entry.salience)) * 0.1 : 0;
  const reinforcement = entry.reinforcement ?? 0;
  const reinforcementBonus = Math.sign(reinforcement) * 0.05 * Math.min(Math.abs(reinforcement), 5);
  const dueBonus = dueDateBonus(entry, now);

  let utilityBonus = 0;
  if (entry.utility && entry.utility.application_count >= 1) {
    const successRate = entry.utility.reuse_success_rate ?? 1.0;
    if (successRate >= 0.75) utilityBonus = 0.25;
    else if (successRate < 0.4) utilityBonus = -0.25;
  }

  const isNegative = Boolean(entry.type === "negative" || entry.tags?.includes("anti-pattern") || entry.negative);
  const negativeWarningBonus =
    isNegative && (baseApplicability > 0 || exactSymbolMatch > 0 || pathMatch > 0) ? 0.3 : 0;
  const isTimelessOrConstraint = entry.temporal_mode === "timeless" || entry.type === "constraint";
  const timelessBoost = isTimelessOrConstraint ? 0.2 : 0;

  // T-090: src_ts evidence-age stamping (memory freshness cannot exceed evidence freshness)
  const baseRecencyDays = daysSince(entry.valid_from ?? entry.updated_at, now);
  const srcRecencyDays = entry.src_ts ? daysSince(entry.src_ts, now) : 0;
  const effectiveRecencyDays = entry.src_ts ? Math.max(baseRecencyDays, srcRecencyDays) : baseRecencyDays;
  const cappedBySrcTs = Boolean(entry.src_ts && srcRecencyDays > baseRecencyDays);

  // T-618: recency gets full weight only when the query asks about time (or
  // when browsing with an empty query); otherwise it retains 10% weight so
  // newer weaker matches cannot outrank stronger older content.
  const timeAsked = queryTokens.length > 0 && isTimeQuery(queryTokens);
  const recencyWeight = queryTokens.length === 0 || timeAsked ? 1.0 : NON_TIME_RECENCY_WEIGHT;
  const rawRecencyDecay =
    !isTimelessOrConstraint
      ? -0.05 * Math.min(Math.floor(effectiveRecencyDays / 30), 6)
      : 0;
  const recencyDecay =
    rawRecencyDecay === 0 ? 0 : Number((rawRecencyDecay * recencyWeight).toFixed(4));

  // Runtime trust verdict bonus/penalty (SOW-201, T-021 memoized)
  let trustAdjustment = 0;
  let runtimeVerdict: RuntimeVerificationVerdict | undefined;
  const hasAffectedPaths = Boolean(entry.graph?.affected_paths && entry.graph.affected_paths.length > 0);
  if (hasAffectedPaths) {
    let verdict: RuntimeVerificationVerdict;
    const cacheKey = ctx.fileVerificationCache ? `${ctx.workspaceRoot || ""}:${entry.id}` : undefined;
    if (cacheKey && ctx.fileVerificationCache?.has(cacheKey)) {
      verdict = ctx.fileVerificationCache.get(cacheKey)!;
    } else {
      verdict = verifyRuntimeFiles(entry, ctx.workspaceRoot, ctx.filePathCache);
      if (cacheKey && ctx.fileVerificationCache) {
        ctx.fileVerificationCache.set(cacheKey, verdict);
      }
    }
    runtimeVerdict = verdict;
    if (verdict.verdict === "STRONG") trustAdjustment = 0.15;
    else if (verdict.verdict === "STALE") trustAdjustment = -0.4;
  }

  const accessBoost = Math.min(0.2, (entry.access_count ?? 0) * 0.02);
  const recentAccessBoost = entry.last_accessed_at && daysSince(entry.last_accessed_at, now) <= 7 ? 0.1 : 0;

  // T-315: Logarithmic frequency axis
  const effectiveCount = (entry.access_count ?? 0) + 2 * (entry.utility?.successful_applications ?? 0);
  let frequencyScore = 0;
  if (effectiveCount > 0) {
    const rawFreq = 0.25 * (Math.log(1 + effectiveCount) / Math.log(1 + 50));
    let baseFreq = Math.min(0.25, Number(rawFreq.toFixed(4)));

    // Recency modulation
    if (entry.last_accessed_at) {
      const days = daysSince(entry.last_accessed_at, now);
      if (days <= 7) {
        baseFreq = Math.min(0.30, Number((baseFreq + 0.05).toFixed(4)));
      } else if (days > 60) {
        baseFreq = Number((baseFreq * 0.7).toFixed(4));
      }
    }
    frequencyScore = baseFreq;
  }

  // T-089: Veracity rank weighting (user 1.0, agent 0.7, external 0.5, system 0.3)
  const veracityClass = resolveVeracityClass(entry);
  const veracityWeight = VERACITY_RANK_WEIGHTS[veracityClass];
  const veracityBonus = Number(((veracityWeight - 0.7) * 0.5).toFixed(4));

  // A query whose tokens match nothing — including a degenerate query that tokenizes
  // to nothing at all — is not evidence of relevance (SOW-202, T-311).
  const zeroMatchPenalty = baseApplicability === 0 && graphOverlap === 0 ? -0.35 : 0;

  // T-071 & T-116: semantic threshold gate before fusion — zero out sub-threshold noise
  const rawSemantic = ctx.semanticScore ?? 0;
  const semanticMatch = rawSemantic >= 0.30 ? rawSemantic : 0;

  // T-118: Query-intent bias multiplier
  const effectiveIntent =
    ctx.taskIntent ??
    (ctx.inferIntent && queryTokens.length > 0 ? detectQueryIntent(queryTokens.join(" ")) : undefined);
  const intentMultiplier = effectiveIntent ? computeIntentMultiplier(effectiveIntent, entry) : 1.0;
  const matchingSignal = Math.max(0, baseApplicability + exactSymbolMatch + bm25Match + 0.5 * semanticMatch);
  const intentBias = intentMultiplier > 1.0 ? Number(((intentMultiplier - 1.0) * matchingSignal).toFixed(4)) : 0;

  // T-127: Recall-usage telemetry join & ROI score
  const { multiplier: roiMultiplier } = computeRoiScoreMultiplier(entry);
  const roiAdjustment = roiMultiplier !== 1.0 ? Number(((roiMultiplier - 1.0) * matchingSignal).toFixed(4)) : 0;

  // T-314: Source-tagged recall channels & HOT.md bonus
  const entryChannels = ctx.sourceChannels?.get(entry.id);
  const sourceChannelList: RetrievalSourceChannel[] = entryChannels ? Array.from(entryChannels) : [];
  let rawSourceBonus = 0;
  if (entryChannels && entryChannels.size > 0) {
    if (entryChannels.has("hot")) rawSourceBonus += 0.20;
    if (entryChannels.has("fts")) rawSourceBonus += 0.15;
    if (entryChannels.has("vector")) rawSourceBonus += 0.15;
    if (entryChannels.has("tree")) rawSourceBonus += 0.10;
    if (entryChannels.has("distilled")) rawSourceBonus += 0.08;
  }

  // T-314 Relevance Gate: only apply source bonus if candidate has baseline matching signals
  const hasRelevance = baseApplicability > 0 || bm25Match > 0 || exactSymbolMatch > 0 || semanticMatch > 0;
  const sourceBonus = hasRelevance ? Math.min(0.25, rawSourceBonus) : 0;

  const totalScore =
    baseApplicability +
    exactSymbolMatch +
    graphOverlap +
    pathMatch +
    bm25Match +
    blastRadius +
    statusPenalty +
    verificationBonus +
    salienceBonus +
    reinforcementBonus +
    dueBonus +
    utilityBonus +
    negativeWarningBonus +
    timelessBoost +
    recencyDecay +
    trustAdjustment +
    veracityBonus +
    frequencyScore +
    zeroMatchPenalty +
    0.5 * semanticMatch +
    intentBias +
    roiAdjustment +
    sourceBonus;

  const decayScore = typeof entry.decay_score === "number" ? entry.decay_score : computeDecayScore(entry, now);

  // T-119: Base relevance score before multiplicative reinforcement and decay
  const baseRelevanceScore = Math.max(
    0,
    baseApplicability +
      exactSymbolMatch +
      graphOverlap +
      pathMatch +
      bm25Match +
      blastRadius +
      statusPenalty +
      verificationBonus +
      salienceBonus +
      dueBonus +
      negativeWarningBonus +
      timelessBoost +
      trustAdjustment +
      veracityBonus +
      accessBoost +
      recentAccessBoost +
      zeroMatchPenalty +
      0.5 * semanticMatch +
      intentBias +
      roiAdjustment,
  );
  const reinforcementMultiplier = computeReinforcementMultiplier(entry);
  const decayFactor = typeof decayScore === "number" ? decayScore : 1.0;
  const effectiveScore = computeEffectiveScore(baseRelevanceScore, reinforcementMultiplier, decayFactor);

  const factors: ScoreFactors = {
    baseApplicability,
    exactSymbolMatch,
    graphOverlap,
    pathMatch,
    bm25Match,
    blastRadius,
    statusPenalty,
    verificationBonus,
    salienceBonus,
    reinforcementBonus,
    dueBonus,
    utilityBonus,
    negativeWarningBonus,
    timelessBoost,
    recencyDecay,
    trustAdjustment,
    veracityWeight,
    veracityClass,
    veracityBonus,
    accessBoost,
    recentAccessBoost,
    zeroMatchPenalty,
    semanticMatch,
    intentMultiplier,
    intentBias,
    roiAdjustment,
    roiMultiplier,
    usageRate: entry.utility?.usage_rate,
    roiScore: entry.utility?.roi_score,
    baseRelevanceScore,
    reinforcementMultiplier,
    decayFactor,
    effectiveScore,
    source_channels: sourceChannelList,
    sourceBonus,
    frequencyScore,
    totalScore,
    decayScore,
  };

  if (!collectMeta) return { factors };

  return {
    factors,
    meta: {
      queryTokens,
      matchedTokens,
      hasEntrySymbols: symbols.size > 0,
      matchedSymbols: matchedSymbolsSet ? Array.from(matchedSymbolsSet).sort() : [],
      matchedSymbolSource,
      hasGraphSymbols: graphSymbols.length > 0,
      matchedGraphSymbols,
      hasPaths: pathList.length > 0,
      hasActiveFile: Boolean(ctx.activeFilePath),
      hasPathToken,
      matchedPaths: matchedPathsSet ? Array.from(matchedPathsSet).sort() : [],
      hasFtsSet: ctx.ftsMatchIds !== undefined,
      ftsMatched: Boolean(ctx.ftsMatchIds?.has(entry.id)),
      hasBlastRadiusSet: Boolean(ctx.blastRadiusFiles && ctx.blastRadiusFiles.size > 0),
      blastRadiusMatched: blastRadius > 0,
      effectiveStatus,
      statusRestoredByAsOf,
      now,
      isNegative,
      isTimelessOrConstraint,
      effectiveRecencyDays,
      cappedBySrcTs,
      recencyWeight,
      rawRecencyDecay,
      timeAsked,
      hasAffectedPaths,
      runtimeVerdict,
      effectiveCount,
      hasSemanticScore: hasSemanticScore ?? ctx.semanticScore !== undefined,
      rawSemantic,
      effectiveIntent,
      hasSourceChannels: sourceChannelList.length > 0,
      sourceChannels: sourceChannelList,
      hasBaselineRelevance: hasRelevance,
    },
  };
}

export function computeFactors(
  entry: MemoryEntry,
  queryTokens: string[],
  ctx: ScoreContext,
): ScoreFactors {
  return computeFactorsWithMeta(entry, queryTokens, ctx, false).factors;
}

/**
 * Total score for a single entry — the get_context entry point into computeFactors.
 * Signature is unchanged; only the shared factor set behind it is (T-308).
 */
export function scoreEntry(
  entry: MemoryEntry,
  queryTokens: string[],
  now: number = Date.now(),
  workspaceRoot?: string,
  semanticScore: number = 0,
): number {
  return computeFactors(entry, queryTokens, { now, workspaceRoot, semanticScore }).totalScore;
}

/**
 * T-126: Derives deterministic reason tokens from contributing factors and memory attributes.
 */
export function deriveWhyRetrieved(factors: ScoreFactors, entry: MemoryEntry): string[] {
  const reasons: string[] = [];
  if (factors.exactSymbolMatch > 0) reasons.push("exact_symbol_match");
  if (factors.bm25Match > 0) reasons.push("bm25_fts_hit");
  if (factors.semanticMatch > 0) reasons.push("semantic_vector_match");
  if (factors.graphOverlap > 0) reasons.push("graph_symbol_overlap");
  if (factors.pathMatch > 0) reasons.push("path_proximity");
  if (factors.blastRadius > 0) reasons.push("blast_radius_impact");
  if (factors.verificationBonus > 0 || (entry.verification?.level && entry.verification.level !== "unverified")) {
    reasons.push("verified_memory");
  }
  if (factors.salienceBonus > 0) reasons.push("high_salience");
  if (factors.reinforcementBonus > 0) reasons.push("reinforcement_bonus");
  if (factors.dueBonus > 0) reasons.push("due_date_urgency");
  if (factors.utilityBonus > 0) reasons.push("utility_reward");
  if (
    factors.negativeWarningBonus > 0 ||
    entry.type === "negative" ||
    entry.tags?.includes("anti-pattern") ||
    entry.negative
  ) {
    reasons.push("negative_pattern_warning");
  }
  if (entry.type === "constraint") reasons.push("active_constraint");
  if (entry.temporal_mode === "timeless") reasons.push("timeless_rule");
  if (factors.recentAccessBoost > 0) reasons.push("recent_access");
  if (factors.baseApplicability > 0) reasons.push("lexical_overlap");

  // T-118: Intent bias boost
  if ((factors.intentBias && factors.intentBias > 0) || (factors.intentMultiplier && factors.intentMultiplier > 1.0)) {
    reasons.push("intent_bias_boost");
  }

  // T-119: Effective score multiplier reasons
  if (factors.reinforcementMultiplier && factors.reinforcementMultiplier > 1.0) {
    reasons.push("reinforcement_multiplier_boost");
  }
  if (factors.decayFactor !== undefined && factors.decayFactor < 0.5) {
    reasons.push("decay_discounted");
  }

  // T-089: Veracity reasons
  if (factors.veracityClass === "user" || (factors.veracityWeight !== undefined && factors.veracityWeight >= 1.0)) {
    reasons.push("user_veracity_boost");
  } else if (factors.veracityWeight !== undefined && factors.veracityWeight < 0.7) {
    reasons.push("discounted_veracity");
  }

  // T-127: ROI feedback reasons
  if (factors.roiMultiplier && factors.roiMultiplier > 1.0) {
    reasons.push("roi_high_value_boost");
  } else if (factors.roiMultiplier && factors.roiMultiplier < 1.0) {
    reasons.push("roi_dead_weight_penalty");
  }

  // T-314: Source channel tokens
  if (factors.source_channels && factors.source_channels.length > 0 && (factors.sourceBonus ?? 0) > 0) {
    for (const channel of factors.source_channels) {
      reasons.push(`source:${channel}`);
    }
  }

  // T-315: Frequency tokens
  if (factors.frequencyScore && factors.frequencyScore > 0.15) {
    reasons.push("freq:high");
  } else if (factors.frequencyScore && factors.frequencyScore > 0.08) {
    reasons.push("freq:moderate");
  }

  return reasons.sort();
}

/**
 * T-115: Checks whether top candidate scores lack discrimination (tightly clustered spread <= threshold).
 */
export function isLowDiscrimination(scores: number[], threshold: number = 0.04): boolean {
  if (!scores || scores.length < 2) return false;
  const topScore = scores[0];
  const compareIdx = Math.min(2, scores.length - 1);
  return Math.abs(topScore - scores[compareIdx]) <= threshold;
}

/**
 * T-115: Conditional secondary reranking for candidates when primary scores are tightly clustered.
 * Uses verification level, trust tier, recency, historical access, and provenance veracity to break ties deterministically.
 */
export function conditionalRerank<T extends { entry: MemoryEntry; score: number }>(candidates: T[]): T[] {
  if (!candidates || candidates.length < 2) return candidates;
  const scores = candidates.map((c) => c.score);
  if (!isLowDiscrimination(scores)) return candidates;

  const vBonus = (e: MemoryEntry) =>
    e.verification?.level === "authoritative" ||
    e.verification?.level === "user-confirmed" ||
    e.verification?.level === "independently-verified"
      ? 0.05
      : e.verification?.level && e.verification.level !== "unverified"
      ? 0.03
      : 0;
  const tBonus = (e: MemoryEntry) => (e.trust === "trusted" ? 0.02 : e.trust === "untrusted" ? -0.05 : 0);
  const recencyBonus = (e: MemoryEntry) => {
    const ts = Date.parse(e.updated_at || e.created_at || "");
    return Number.isNaN(ts) ? 0 : Math.min(0.01, (ts / 2e12) * 0.01);
  };
  const accessBonus = (e: MemoryEntry) => Math.min(0.005, (e.access_count ?? 0) * 0.001);
  // T-089: Veracity tie-breaker bonus (user +0.015, agent 0, external -0.01, system -0.02)
  const veracityBonus = (e: MemoryEntry) => {
    const w = getVeracityWeight(e);
    return (w - 0.7) * 0.05;
  };

  return candidates
    .map((c) => {
      const adj =
        vBonus(c.entry) +
        tBonus(c.entry) +
        recencyBonus(c.entry) +
        accessBonus(c.entry) +
        veracityBonus(c.entry);
      return {
        ...c,
        score: Number((c.score + adj).toFixed(5)),
      };
    })
    .sort((a, b) => b.score - a.score);
}

/** Sort by score desc, tiebreak updated_at desc then created_at desc, and apply conditional rerank. */
export function sortCandidates(
  candidates: MemoryEntry[],
  queryTokens: string[],
  now: number,
  semanticScores?: Map<string, number>,
  workspaceRoot?: string,
  asOf?: number,
  explain?: boolean,
  normalizedScoring?: boolean,
): ScoredEntry[] {
  const fileVerificationCache = new Map<string, RuntimeVerificationVerdict>();
  const filePathCache = new Map<string, boolean>();
  const collectExplain = explain === true;
  const useNormalized = normalizedScoring === true;
  const collectMeta = collectExplain || useNormalized;

  type PendingCandidate = ScoredEntry & {
    _explainState?: {
      factors: ScoreFactors;
      meta: AdditiveExplainMeta;
      whyRetrieved: string[];
      baseScore: number;
      normalizedSignals?: ReturnType<typeof normalizeApplicableSignals>["signals"];
    };
  };

  const scored: PendingCandidate[] = candidates
    .map((entry) => {
      const hasSemanticScore = semanticScores !== undefined && semanticScores.has(entry.id);
      const { factors, meta } = computeFactorsWithMeta(
        entry,
        queryTokens,
        {
          now,
          workspaceRoot,
          semanticScore: semanticScores?.get(entry.id) ?? 0,
          fileVerificationCache,
          filePathCache,
          asOf,
        },
        collectMeta,
        hasSemanticScore,
      );
      const whyRetrieved = deriveWhyRetrieved(factors, entry);
      if (useNormalized && meta) {
        const additive = buildAdditiveExplain({
          entry,
          factors,
          meta,
          whyRetrieved,
          score: factors.totalScore,
        });
        const norm = normalizeApplicableSignals(additive.signals);
        return {
          entry,
          score: norm.score,
          why_retrieved: whyRetrieved,
          ...(collectExplain
            ? {
                _explainState: {
                  factors,
                  meta,
                  whyRetrieved,
                  baseScore: norm.score,
                  normalizedSignals: norm.signals,
                },
              }
            : {}),
        };
      }
      if (collectExplain && meta) {
        return {
          entry,
          score: factors.totalScore,
          why_retrieved: whyRetrieved,
          _explainState: { factors, meta, whyRetrieved, baseScore: factors.totalScore },
        };
      }
      return {
        entry,
        score: factors.totalScore,
        why_retrieved: whyRetrieved,
      };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const bU = Date.parse(b.entry.updated_at);
      const aU = Date.parse(a.entry.updated_at);
      const u = (Number.isNaN(bU) ? 0 : bU) - (Number.isNaN(aU) ? 0 : aU);
      if (u !== 0) return u;
      const bC = Date.parse(b.entry.created_at);
      const aC = Date.parse(a.entry.created_at);
      return (Number.isNaN(bC) ? 0 : bC) - (Number.isNaN(aC) ? 0 : aC);
    });

  const reranked = conditionalRerank(scored).map((item) =>
    useNormalized ? { ...item, score: Math.max(0, Math.min(1, item.score)) } : item,
  );
  if (!collectExplain) return reranked;

  return reranked.map((item) => {
    const state = item._explainState;
    if (!state) return item;
    const { _explainState: _, ...rest } = item;
    const delta = item.score - state.baseScore;
    const adjustments: ScoreAdjustment[] =
      Math.abs(delta) > 1e-12
        ? [
            {
              name: "conditional_rerank",
              contribution: delta,
              evidence: "low-discrimination tie-break rerank (verification, trust, recency, access, veracity)",
            },
          ]
        : [];
    const baseExplain = buildAdditiveExplain({
      entry: item.entry,
      factors: state.factors,
      meta: state.meta,
      whyRetrieved: state.whyRetrieved,
      score: item.score,
      adjustments,
    });
    if (useNormalized && state.normalizedSignals) {
      const signalsTotal = state.normalizedSignals.reduce((s, x) => s + x.contribution, 0);
      return {
        ...rest,
        explain: {
          ...baseExplain,
          scorer: "normalized" as const,
          score: item.score,
          signals: state.normalizedSignals,
          signals_total: signalsTotal,
          adjustments,
          adjustments_total: delta,
        },
      };
    }
    return {
      ...rest,
      explain: baseExplain,
    };
  });
}

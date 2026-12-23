/**
 * T-080: Pin-Capable First-Match-Wins Expiry Policy YAML Engine.
 *
 * Provides declarative YAML policy evaluation for memory expiration and pinning.
 * Rules are evaluated sequentially in declaration order (first-match-wins).
 * Pin-capable rules can mark entries as pinned, permanently exempting them from expiration.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as yaml from "js-yaml";
import type { MemoryEntry } from "../types.ts";
import { defaultExpiryDays } from "../retention.ts";
import { type Store, list, expireEntry, save } from "../store.ts";
import { recordAuditEvent } from "../audit.ts";
import { resolveWithin } from "../paths.ts";
import { ensurePrivateDirSync, writePrivateFileSync } from "../permissions.ts";

export interface ProvenanceMatcher {
  channel?: string | string[];
  agent?: string | string[];
  prompt_hash?: string;
  source?: string | string[];
}

export type ExpiryPolicyPresetName = "conservative" | "balanced" | "aggressive";

export interface ExpiryRule {
  /** Unique rule name identifying the policy in audit logs and stamped metadata. */
  name: string;

  /** Conditions (predicates) — all specified conditions must match for rule to trigger */
  type?: string;
  types?: string[];
  tags?: string[];
  project?: string;
  trust?: string;
  temporal_mode?: string;
  pattern?: string;
  /** Matches entries whose numeric `confidence` is strictly less than this threshold. */
  confidence_below?: number;
  /** Matches entry provenance (`channel`, `agent`, `prompt_hash`, `source`) by string, array, or object. */
  provenance?: string | string[] | ProvenanceMatcher;

  /** Actions / Outcomes */
  /** If true or action is 'pin', marks entry as permanently pinned against expiration */
  pinned?: boolean;
  /** Explicit TTL in days from created_at. null means never expires */
  ttl_days?: number | null;
  /** Action directive: 'pin' | 'expire' | 'keep' */
  action?: "pin" | "expire" | "keep";
  /** Optional reason stamped when expired */
  reason?: string;
}

export interface ExpiryPolicyConfig {
  version?: number | string;
  preset?: ExpiryPolicyPresetName | string;
  /** Ordered list of rules evaluated with first-match-wins semantics */
  rules: ExpiryRule[];
}

export interface ExpiryMatchResult {
  rule: ExpiryRule;
  pinned: boolean;
  ttl_days: number | null;
  expires_at?: string;
  is_expired: boolean;
}

export interface ExpiryPolicyApplicationResult {
  matched: number;
  expired: MemoryEntry[];
  pinned: MemoryEntry[];
  skipped: number;
  dryRun: boolean;
}

/** Builtin fallback policy based on standard per-type TTLs */
export const DEFAULT_BUILTIN_EXPIRY_POLICY: ExpiryPolicyConfig = {
  version: 1,
  rules: [
    { name: "rule:discovery_30d", type: "discovery", ttl_days: 30 },
    { name: "rule:fix_90d", type: "fix", ttl_days: 90 },
    { name: "rule:operation_180d", type: "operation", ttl_days: 180 },
    { name: "rule:architecture_365d", type: "architecture", ttl_days: 365 },
    { name: "rule:adr_365d", type: "adr", ttl_days: 365 },
    { name: "rule:negative_180d", type: "negative", ttl_days: 180 },
    { name: "rule:preference_permanent", type: "preference", pinned: true },
    { name: "rule:constraint_permanent", type: "constraint", pinned: true },
  ],
};

/**
 * T-506: Named expiry policy presets (`conservative`, `balanced`, `aggressive`).
 * Every preset pins constraints, preferences, and timeless entries first so
 * first-match-wins semantics never auto-expire or delete durable invariants.
 */
export const EXPIRY_POLICY_PRESETS: Record<ExpiryPolicyPresetName, ExpiryPolicyConfig> = {
  conservative: {
    version: 1,
    preset: "conservative",
    rules: [
      { name: "preset:pin_constraints", type: "constraint", pinned: true, action: "pin" },
      { name: "preset:pin_preferences", type: "preference", pinned: true, action: "pin" },
      { name: "preset:pin_timeless", temporal_mode: "timeless", pinned: true, action: "pin" },
      {
        name: "preset:pin_trusted_architecture",
        types: ["architecture", "adr"],
        trust: "trusted",
        pinned: true,
        action: "pin",
      },
      {
        name: "preset:untrusted_30d",
        trust: "untrusted",
        ttl_days: 30,
        action: "expire",
        reason: "Conservative: untrusted entries expire after 30 days",
      },
      {
        name: "preset:low_confidence_60d",
        confidence_below: 0.25,
        ttl_days: 60,
        action: "expire",
        reason: "Conservative: very low confidence (<0.25) entries expire after 60 days",
      },
      { name: "preset:discovery_90d", type: "discovery", ttl_days: 90, action: "expire" },
      { name: "preset:fix_180d", type: "fix", ttl_days: 180, action: "expire" },
      { name: "preset:operation_365d", type: "operation", ttl_days: 365, action: "expire" },
      { name: "preset:negative_365d", type: "negative", ttl_days: 365, action: "expire" },
      { name: "preset:architecture_730d", types: ["architecture", "adr"], ttl_days: 730, action: "expire" },
    ],
  },
  balanced: {
    version: 1,
    preset: "balanced",
    rules: [
      { name: "preset:pin_constraints", type: "constraint", pinned: true, action: "pin" },
      { name: "preset:pin_preferences", type: "preference", pinned: true, action: "pin" },
      { name: "preset:pin_timeless", temporal_mode: "timeless", pinned: true, action: "pin" },
      {
        name: "preset:untrusted_14d",
        trust: "untrusted",
        ttl_days: 14,
        action: "expire",
        reason: "Balanced: untrusted entries expire after 14 days",
      },
      {
        name: "preset:low_confidence_30d",
        confidence_below: 0.4,
        ttl_days: 30,
        action: "expire",
        reason: "Balanced: low confidence (<0.40) entries expire after 30 days",
      },
      {
        name: "preset:harvest_discovery_21d",
        type: "discovery",
        provenance: { channel: "harvest" },
        ttl_days: 21,
        action: "expire",
        reason: "Balanced: harvested discoveries expire after 21 days",
      },
      { name: "preset:discovery_30d", type: "discovery", ttl_days: 30, action: "expire" },
      { name: "preset:fix_90d", type: "fix", ttl_days: 90, action: "expire" },
      { name: "preset:operation_180d", type: "operation", ttl_days: 180, action: "expire" },
      { name: "preset:negative_180d", type: "negative", ttl_days: 180, action: "expire" },
      { name: "preset:architecture_365d", types: ["architecture", "adr"], ttl_days: 365, action: "expire" },
    ],
  },
  aggressive: {
    version: 1,
    preset: "aggressive",
    rules: [
      { name: "preset:pin_constraints", type: "constraint", pinned: true, action: "pin" },
      { name: "preset:pin_preferences", type: "preference", pinned: true, action: "pin" },
      { name: "preset:pin_timeless", temporal_mode: "timeless", pinned: true, action: "pin" },
      {
        name: "preset:untrusted_3d",
        trust: "untrusted",
        ttl_days: 3,
        action: "expire",
        reason: "Aggressive: untrusted entries expire after 3 days",
      },
      {
        name: "preset:low_confidence_7d",
        confidence_below: 0.6,
        ttl_days: 7,
        action: "expire",
        reason: "Aggressive: low confidence (<0.60) entries expire after 7 days",
      },
      {
        name: "preset:harvest_7d",
        provenance: { channel: "harvest" },
        ttl_days: 7,
        action: "expire",
        reason: "Aggressive: harvested entries expire after 7 days",
      },
      { name: "preset:discovery_14d", type: "discovery", ttl_days: 14, action: "expire" },
      { name: "preset:fix_30d", type: "fix", ttl_days: 30, action: "expire" },
      { name: "preset:operation_60d", type: "operation", ttl_days: 60, action: "expire" },
      { name: "preset:negative_90d", type: "negative", ttl_days: 90, action: "expire" },
      { name: "preset:architecture_180d", types: ["architecture", "adr"], ttl_days: 180, action: "expire" },
    ],
  },
};

export function isExpiryPolicyPresetName(name: string): name is ExpiryPolicyPresetName {
  return name === "conservative" || name === "balanced" || name === "aggressive";
}

export function getExpiryPolicyPreset(name: ExpiryPolicyPresetName): ExpiryPolicyConfig {
  const preset = EXPIRY_POLICY_PRESETS[name];
  return {
    version: preset.version,
    preset: preset.preset,
    rules: preset.rules.map((r) => ({
      ...r,
      ...(r.types ? { types: [...r.types] } : {}),
      ...(r.tags ? { tags: [...r.tags] } : {}),
      ...(r.provenance && typeof r.provenance === "object" && !Array.isArray(r.provenance)
        ? { provenance: { ...r.provenance } }
        : Array.isArray(r.provenance)
        ? { provenance: [...r.provenance] }
        : {}),
    })),
  };
}

function parseProvenanceMatcher(raw: unknown): string | string[] | ProvenanceMatcher | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const matcher: ProvenanceMatcher = {};
    if (obj.channel !== undefined) {
      matcher.channel = Array.isArray(obj.channel) ? obj.channel.map(String) : String(obj.channel);
    }
    if (obj.agent !== undefined) {
      matcher.agent = Array.isArray(obj.agent) ? obj.agent.map(String) : String(obj.agent);
    }
    if (obj.prompt_hash !== undefined) {
      matcher.prompt_hash = String(obj.prompt_hash);
    }
    if (obj.source !== undefined) {
      matcher.source = Array.isArray(obj.source) ? obj.source.map(String) : String(obj.source);
    }
    return matcher;
  }
  return undefined;
}

/**
 * Parses raw YAML text into an ExpiryPolicyConfig.
 */
export function parseExpiryPolicyYaml(content: string): ExpiryPolicyConfig {
  if (!content || !content.trim()) {
    return { version: 1, rules: [] };
  }

  const parsed = yaml.load(content, { schema: yaml.JSON_SCHEMA }) as any;
  if (!parsed || typeof parsed !== "object") {
    return { version: 1, rules: [] };
  }

  const rawRules = Array.isArray(parsed.rules)
    ? parsed.rules
    : Array.isArray(parsed.policies)
    ? parsed.policies
    : [];

  const rules: ExpiryRule[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    const r = rawRules[i];
    if (!r || typeof r !== "object") continue;

    const name = String(r.name ?? r.id ?? `rule_${i + 1}`);
    const confidenceBelow =
      r.confidence_below !== undefined && r.confidence_below !== null && Number.isFinite(Number(r.confidence_below))
        ? Number(r.confidence_below)
        : undefined;
    const rule: ExpiryRule = {
      name,
      type: r.type ? String(r.type) : undefined,
      types: Array.isArray(r.types) ? r.types.map(String) : undefined,
      tags: Array.isArray(r.tags) ? r.tags.map(String) : undefined,
      project: r.project ? String(r.project) : undefined,
      trust: r.trust ? String(r.trust) : undefined,
      temporal_mode: r.temporal_mode ? String(r.temporal_mode) : undefined,
      pattern: r.pattern ? String(r.pattern) : undefined,
      confidence_below: confidenceBelow,
      provenance: parseProvenanceMatcher(r.provenance),
      pinned: typeof r.pinned === "boolean" ? r.pinned : r.action === "pin",
      ttl_days: r.ttl_days !== undefined ? (r.ttl_days === null ? null : Number(r.ttl_days)) : undefined,
      action: r.action ? (String(r.action) as "pin" | "expire" | "keep") : undefined,
      reason: r.reason ? String(r.reason) : undefined,
    };
    rules.push(rule);
  }

  return {
    version: parsed.version ?? 1,
    ...(parsed.preset ? { preset: String(parsed.preset) } : {}),
    rules,
  };
}

/**
 * Loads and parses an expiry policy YAML file from a directory or exact path.
 * Checks for:
 * 1. Exact path (if ends with .yaml or .yml or exists)
 * 2. <dir>/expiry.yaml
 * 3. <dir>/expiry_policy.yaml
 */
export function loadExpiryPolicyYaml(pathOrDir: string): ExpiryPolicyConfig | null {
  let targetPath: string | null = null;

  if (existsSync(pathOrDir)) {
    const stat = (pathOrDir.endsWith(".yaml") || pathOrDir.endsWith(".yml"));
    if (stat) {
      targetPath = pathOrDir;
    } else {
      const candidate1 = join(pathOrDir, "expiry.yaml");
      const candidate2 = join(pathOrDir, "expiry_policy.yaml");
      if (existsSync(candidate1)) {
        targetPath = candidate1;
      } else if (existsSync(candidate2)) {
        targetPath = candidate2;
      }
    }
  }

  if (!targetPath || !existsSync(targetPath)) {
    return null;
  }

  try {
    const raw = readFileSync(targetPath, "utf8");
    return parseExpiryPolicyYaml(raw);
  } catch {
    return null;
  }
}

function matchesStringOrArray(actual: string | undefined, expected: string | string[]): boolean {
  if (!actual) return false;
  const norm = actual.trim().toLowerCase();
  if (Array.isArray(expected)) {
    return expected.some((v) => v.trim().toLowerCase() === norm);
  }
  return expected.trim().toLowerCase() === norm;
}

function matchesProvenance(entry: MemoryEntry, matcher: string | string[] | ProvenanceMatcher): boolean {
  if (typeof matcher === "string" || Array.isArray(matcher)) {
    return (
      matchesStringOrArray(entry.provenance?.channel, matcher) ||
      matchesStringOrArray(entry.provenance?.agent, matcher) ||
      matchesStringOrArray(entry.provenance?.prompt_hash, matcher) ||
      matchesStringOrArray(entry.source, matcher)
    );
  }

  if (matcher.channel !== undefined && !matchesStringOrArray(entry.provenance?.channel, matcher.channel)) {
    return false;
  }
  if (matcher.agent !== undefined && !matchesStringOrArray(entry.provenance?.agent, matcher.agent)) {
    return false;
  }
  if (matcher.prompt_hash !== undefined && !matchesStringOrArray(entry.provenance?.prompt_hash, matcher.prompt_hash)) {
    return false;
  }
  if (matcher.source !== undefined && !matchesStringOrArray(entry.source, matcher.source)) {
    return false;
  }
  return true;
}

/**
 * Checks whether an entry satisfies all predicates of a given ExpiryRule.
 */
export function matchExpiryRule(
  entry: MemoryEntry,
  rule: ExpiryRule,
  now: number = Date.now(),
): boolean {
  if (rule.type && entry.type !== rule.type) return false;
  if (rule.types && (!entry.type || !rule.types.includes(entry.type))) return false;
  if (rule.project && entry.project !== rule.project) return false;
  if (rule.trust && entry.trust !== rule.trust) return false;
  if (rule.temporal_mode && entry.temporal_mode !== rule.temporal_mode) return false;

  if (rule.confidence_below !== undefined) {
    if (typeof entry.confidence !== "number" || !Number.isFinite(entry.confidence)) {
      return false;
    }
    if (!(entry.confidence < rule.confidence_below)) {
      return false;
    }
  }

  if (rule.provenance !== undefined) {
    if (!matchesProvenance(entry, rule.provenance)) {
      return false;
    }
  }

  if (rule.tags && rule.tags.length > 0) {
    const entryTags = new Set((entry.tags ?? []).map((t) => t.toLowerCase()));
    const matchesAny = rule.tags.some((t) => entryTags.has(t.toLowerCase()));
    if (!matchesAny) return false;
  }

  if (rule.pattern) {
    try {
      const reg = new RegExp(rule.pattern, "i");
      const text = `${entry.title ?? ""} ${entry.content}`;
      if (!reg.test(text)) return false;
    } catch {
      return false;
    }
  }

  return true;
}

function isTimelessConstraint(entry: MemoryEntry): boolean {
  return entry.type === "constraint" && entry.temporal_mode === "timeless";
}

/**
 * Evaluates a memory entry against an ExpiryPolicyConfig using first-match-wins semantics.
 * Returns the match result from the first matching rule, or null if no rule matched.
 */
export function evaluateExpiryPolicy(
  entry: MemoryEntry,
  policy: ExpiryPolicyConfig,
  now: number = Date.now(),
): ExpiryMatchResult | null {
  for (const rule of policy.rules) {
    if (matchExpiryRule(entry, rule, now)) {
      const isPinned = rule.pinned === true || rule.action === "pin" || entry.pinned === true;
      const isExempt = isPinned || isTimelessConstraint(entry);
      let ttlDays = rule.ttl_days !== undefined ? rule.ttl_days : (isExempt ? null : defaultExpiryDays(entry.type));
      if (isExempt) {
        ttlDays = null;
      }

      let expiresAt: string | undefined;
      let isExpired = false;

      if (!isExempt && ttlDays !== null && ttlDays !== undefined) {
        const createdMs = Date.parse(entry.created_at);
        if (!Number.isNaN(createdMs)) {
          const expiryMs = createdMs + ttlDays * 86_400_000;
          expiresAt = new Date(expiryMs).toISOString();
          isExpired = now >= expiryMs;
        }
      }

      return {
        rule,
        pinned: isPinned,
        ttl_days: ttlDays,
        expires_at: expiresAt,
        is_expired: isExpired,
      };
    }
  }

  return null;
}

/**
 * Applies an ExpiryPolicyConfig across all candidate/active entries in a store.
 * Executes pinning and expiration transitions with structured audit logs.
 */
export function applyExpiryPolicy(
  store: Store,
  policy?: ExpiryPolicyConfig,
  options?: {
    now?: number;
    dryRun?: boolean;
    project?: string;
  },
): ExpiryPolicyApplicationResult {
  const effectivePolicy =
    policy ??
    (store.memoryDir ? loadExpiryPolicyYaml(store.memoryDir) : null) ??
    DEFAULT_BUILTIN_EXPIRY_POLICY;

  const nowMs = options?.now ?? Date.now();
  const dryRun = options?.dryRun ?? false;

  const result: ExpiryPolicyApplicationResult = {
    matched: 0,
    expired: [],
    pinned: [],
    skipped: 0,
    dryRun,
  };

  // Inspect entries
  const entries = list(store, { project: options?.project });

  for (const entry of entries) {
    if (entry.status === "expired" || entry.status === "archived" || entry.status === "superseded") {
      result.skipped++;
      continue;
    }

    const match = evaluateExpiryPolicy(entry, effectivePolicy, nowMs);
    if (!match) {
      result.skipped++;
      continue;
    }

    result.matched++;

    // Pinning transition
    if (match.pinned && !entry.pinned) {
      if (!dryRun) {
        entry.pinned = true;
        save(store, entry);
      }
      result.pinned.push(entry);
      continue;
    }

    // Expiration transition (never expire pinned entries or timeless constraints)
    if (match.is_expired && !entry.pinned && !isTimelessConstraint(entry)) {
      if (!dryRun) {
        const expired = expireEntry(store, entry.id, {
          rule: match.rule.name,
          expired_at: new Date(nowMs).toISOString(),
          reason: match.rule.reason,
        });
        if (expired) {
          result.expired.push(expired);
        }
      } else {
        result.expired.push({
          ...entry,
          status: "expired",
          expired_at: new Date(nowMs).toISOString(),
          expired_by: match.rule.name,
        });
      }
    }
  }

  return result;
}

function cleanRuleForSerialization(rule: ExpiryRule): Record<string, unknown> {
  const out: Record<string, unknown> = { name: rule.name };
  if (rule.type !== undefined) out.type = rule.type;
  if (rule.types !== undefined) out.types = rule.types;
  if (rule.tags !== undefined) out.tags = rule.tags;
  if (rule.project !== undefined) out.project = rule.project;
  if (rule.trust !== undefined) out.trust = rule.trust;
  if (rule.temporal_mode !== undefined) out.temporal_mode = rule.temporal_mode;
  if (rule.pattern !== undefined) out.pattern = rule.pattern;
  if (rule.confidence_below !== undefined) out.confidence_below = rule.confidence_below;
  if (rule.provenance !== undefined) out.provenance = rule.provenance;
  if (rule.pinned) out.pinned = true;
  if (rule.ttl_days !== undefined) out.ttl_days = rule.ttl_days;
  if (rule.action !== undefined) out.action = rule.action;
  if (rule.reason !== undefined) out.reason = rule.reason;
  return out;
}

/**
 * Deterministic YAML serialization for ExpiryPolicyConfig (makes presets cleanly diffable).
 */
export function serializeExpiryPolicyYaml(policy: ExpiryPolicyConfig): string {
  const payload: Record<string, unknown> = {
    version: policy.version ?? 1,
    ...(policy.preset ? { preset: policy.preset } : {}),
    rules: policy.rules.map(cleanRuleForSerialization),
  };
  return yaml.dump(payload, { lineWidth: 120, noRefs: true });
}

export interface ExpiryPolicyDiff {
  hasChanges: boolean;
  added: ExpiryRule[];
  removed: ExpiryRule[];
  changed: Array<{ name: string; before: ExpiryRule; after: ExpiryRule }>;
  unchanged: string[];
  unifiedDiff: string;
}

/**
 * Computes a structural and line-level diff between two ExpiryPolicyConfigs.
 */
export function diffExpiryPolicies(
  before: ExpiryPolicyConfig,
  after: ExpiryPolicyConfig,
): ExpiryPolicyDiff {
  const beforeMap = new Map(before.rules.map((r) => [r.name, r]));
  const afterMap = new Map(after.rules.map((r) => [r.name, r]));

  const added: ExpiryRule[] = [];
  const removed: ExpiryRule[] = [];
  const changed: Array<{ name: string; before: ExpiryRule; after: ExpiryRule }> = [];
  const unchanged: string[] = [];

  for (const r of before.rules) {
    const next = afterMap.get(r.name);
    if (!next) {
      removed.push(r);
    } else if (
      JSON.stringify(cleanRuleForSerialization(r)) !==
      JSON.stringify(cleanRuleForSerialization(next))
    ) {
      changed.push({ name: r.name, before: r, after: next });
    } else {
      unchanged.push(r.name);
    }
  }
  for (const r of after.rules) {
    if (!beforeMap.has(r.name)) {
      added.push(r);
    }
  }

  const beforeLines = serializeExpiryPolicyYaml(before).trimEnd().split("\n");
  const afterLines = serializeExpiryPolicyYaml(after).trimEnd().split("\n");
  const diffLines: string[] = ["--- current", "+++ target"];
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < maxLen; i++) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a) {
      if (b !== undefined) diffLines.push(` ${b}`);
    } else {
      if (b !== undefined) diffLines.push(`-${b}`);
      if (a !== undefined) diffLines.push(`+${a}`);
    }
  }

  const hasChanges =
    added.length > 0 ||
    removed.length > 0 ||
    changed.length > 0 ||
    serializeExpiryPolicyYaml(before) !== serializeExpiryPolicyYaml(after);

  return {
    hasChanges,
    added,
    removed,
    changed,
    unchanged,
    unifiedDiff: diffLines.join("\n"),
  };
}

export interface ActiveExpiryPolicyInfo {
  source: "expiry.yaml" | "expiry_policy.yaml" | "builtin";
  path?: string;
  preset?: string;
  policy: ExpiryPolicyConfig;
}

/**
 * Resolves the active expiry policy for `memoryDir`, returning its source and config.
 */
export function resolveActiveExpiryPolicy(memoryDir?: string): ActiveExpiryPolicyInfo {
  if (memoryDir) {
    const p1 = join(memoryDir, "expiry.yaml");
    if (existsSync(p1)) {
      const parsed = loadExpiryPolicyYaml(p1);
      if (parsed) {
        return { source: "expiry.yaml", path: p1, preset: parsed.preset, policy: parsed };
      }
    }
    const p2 = join(memoryDir, "expiry_policy.yaml");
    if (existsSync(p2)) {
      const parsed = loadExpiryPolicyYaml(p2);
      if (parsed) {
        return { source: "expiry_policy.yaml", path: p2, preset: parsed.preset, policy: parsed };
      }
    }
  }
  return {
    source: "builtin",
    policy: DEFAULT_BUILTIN_EXPIRY_POLICY,
  };
}

export interface ApplyPresetResult {
  preset: ExpiryPolicyPresetName;
  dryRun: boolean;
  wrotePolicy: boolean;
  policyPath?: string;
  previousSource: "expiry.yaml" | "expiry_policy.yaml" | "builtin";
  previousPreset?: string;
  diff: ExpiryPolicyDiff;
  application: ExpiryPolicyApplicationResult;
}

/**
 * Applies a named expiry policy preset (`conservative`, `balanced`, `aggressive`)
 * to `<memoryDir>/expiry.yaml` and runs policy evaluation against the store.
 * When `dryRun` is true, zero files or store entries are written.
 */
export function applyExpiryPolicyPreset(
  store: Store,
  name: ExpiryPolicyPresetName,
  options?: {
    dryRun?: boolean;
    now?: number;
    project?: string;
    applySweep?: boolean;
  },
): ApplyPresetResult {
  if (!isExpiryPolicyPresetName(name)) {
    throw new Error(`Unknown expiry policy preset "${name}". Expected conservative, balanced, or aggressive.`);
  }

  const dryRun = Boolean(options?.dryRun);
  const current = resolveActiveExpiryPolicy(store.memoryDir);
  const target = getExpiryPolicyPreset(name);
  const diff = diffExpiryPolicies(current.policy, target);

  const policyPath = store.memoryDir ? resolveWithin(store.memoryDir, "expiry.yaml") : undefined;
  let wrotePolicy = false;

  if (!dryRun && policyPath && store.memoryDir) {
    ensurePrivateDirSync(store.memoryDir);
    const tmpPath = `${policyPath}.tmp`;
    writePrivateFileSync(tmpPath, serializeExpiryPolicyYaml(target), { encoding: "utf8" });
    renameSync(tmpPath, policyPath);
    wrotePolicy = true;
  }

  const shouldSweep = options?.applySweep !== false;
  const application = shouldSweep
    ? applyExpiryPolicy(store, target, {
        dryRun,
        now: options?.now,
        project: options?.project,
      })
    : {
        matched: 0,
        expired: [],
        pinned: [],
        skipped: 0,
        dryRun,
      };

  if (!dryRun && store.memoryDir) {
    recordAuditEvent(store.memoryDir, {
      operation: "policy_apply",
      entry_id: "expiry_policy",
      project: options?.project,
      details: {
        preset: name,
        rules_count: target.rules.length,
        matched: application.matched,
        pinned_count: application.pinned.length,
        expired_count: application.expired.length,
      },
    });
  }

  return {
    preset: name,
    dryRun,
    wrotePolicy,
    policyPath,
    previousSource: current.source,
    previousPreset: current.preset,
    diff,
    application,
  };
}

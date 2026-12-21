/**
 * T-621: pre-run command guard (`memory_preflight` / `memory preflight -- <cmd>`).
 *
 * Matches a proposed shell command against confirmed negative memories and
 * lessons (exact → normalized whitespace → tokens) and returns
 * `allow | warn | deny`.
 *
 * Safety invariants:
 *   - NEVER executes the input command.
 *   - Stale, superseded, rejected, candidate, conflicted, archived, and expired
 *     memories do not guard.
 *   - Deny is possible ONLY when the memory is confirmed, explicitly opted in
 *     as a guard (tag `"guard"` or structured `when` field), AND the user set
 *     `hooks.preflight = "deny"` (default is `"warn"`).
 *   - Ordinary negative memories only warn.
 *   - Time-boxed (default 200 ms); fails open on timeout with a one-line note.
 *   - Prompt-injection text in a memory cannot alter the verdict.
 */

import type { Store } from "../store.ts";
import { list } from "../store.ts";
import { getSettings } from "../settings/index.ts";
import type { PreflightGuardMode } from "../settings/types.ts";
import { recordAuditEvent } from "../audit.ts";
import { redactSecrets } from "../secrets.ts";
import { sanitizeContextForAgent } from "../security/context_sanitizer.ts";
import type { MemoryEntry } from "../types.ts";

export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 200;

export type PreflightDecision = "allow" | "warn" | "deny";
export type PreflightMatchKind = "exact" | "normalized" | "tokens";

export interface PreflightMatch {
  id: string;
  title: string;
  reason: string;
  matchKind: PreflightMatchKind;
  matchedPattern: string;
  isGuard: boolean;
  decision: "warn" | "deny";
}

export interface CommandPreflightOptions {
  agent?: string;
  /** Explicit override; defaults to settings.hooks.preflight ("warn"). */
  mode?: PreflightGuardMode;
  timeoutMs?: number;
  override?: boolean;
  nowMs?: number;
}

export interface CommandPreflightResult {
  command: string;
  decision: PreflightDecision;
  mode: PreflightGuardMode;
  matches: PreflightMatch[];
  timedOut: boolean;
  overridden: boolean;
  note?: string;
}

function normalizeWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

const STOP_TOKENS = new Set(["the", "and", "for", "with", "that", "this", "from", "not", "use", "never", "avoid"]);

function commandTokens(text: string): string[] {
  return normalizeWhitespace(text)
    .split(/[^a-z0-9_./:-]+/)
    .filter((tok) => tok.length >= 2 && !STOP_TOKENS.has(tok));
}

function isNegativeOrLesson(entry: MemoryEntry): boolean {
  const tags = entry.tags ?? [];
  return entry.type === "negative" || tags.includes("negative-pattern") || tags.includes("lesson");
}

function isOptedInGuard(entry: MemoryEntry): boolean {
  const tags = entry.tags ?? [];
  const hasWhen =
    (typeof entry.when === "string" && entry.when.trim().length > 0) ||
    (typeof entry.negative?.when === "string" && entry.negative.when.trim().length > 0);
  return tags.includes("guard") || hasWhen;
}

function extractPatterns(entry: MemoryEntry): string[] {
  const out: string[] = [];
  const push = (raw: string | undefined) => {
    const trimmed = (raw ?? "").trim();
    if (trimmed.length >= 3 && !out.includes(trimmed)) out.push(trimmed);
  };
  push(entry.when);
  push(entry.negative?.when);
  push(entry.negative?.reproduction_command);
  push(entry.negative?.failed_approach);
  // Extract inline backticked commands only when present.
  for (const m of entry.content.matchAll(/`([^`\n]{3,160})`/g)) {
    push(m[1]);
  }
  return out;
}

function matchPattern(command: string, pattern: string): PreflightMatchKind | null {
  const cmdTrim = command.trim();
  const patTrim = pattern.trim();
  if (!cmdTrim || !patTrim) return null;

  // 1. Exact text match
  if (cmdTrim === patTrim || cmdTrim.includes(patTrim)) return "exact";

  // 2. Normalized whitespace match
  const cmdNorm = normalizeWhitespace(cmdTrim);
  const patNorm = normalizeWhitespace(patTrim);
  if (cmdNorm === patNorm || cmdNorm.includes(patNorm)) return "normalized";

  // 3. Token match (require >= 2 meaningful tokens so a lone "git" cannot misfire)
  const patToks = [...new Set(commandTokens(patTrim))];
  if (patToks.length >= 2) {
    const cmdTokSet = new Set(commandTokens(cmdTrim));
    if (patToks.every((tok) => cmdTokSet.has(tok))) return "tokens";
  }

  return null;
}

export function resolvePreflightMode(memoryDir?: string, override?: PreflightGuardMode): PreflightGuardMode {
  if (override === "off" || override === "warn" || override === "deny") return override;
  if (!memoryDir) return "warn";
  try {
    const mode = getSettings(memoryDir).hooks?.preflight;
    if (mode === "off" || mode === "warn" || mode === "deny") return mode;
  } catch {}
  return "warn";
}

function recordOverrideAudit(
  memoryDir: string | undefined,
  command: string,
  matches: PreflightMatch[],
  agent?: string,
): void {
  if (!memoryDir) return;
  try {
    recordAuditEvent(memoryDir, {
      operation: "preflight_override",
      entry_id: matches[0]?.id ?? "preflight",
      actor: agent ?? "cli",
      reason: "force_anyway",
      details: {
        command: redactSecrets(command).slice(0, 300),
        matched_ids: matches.map((m) => m.id),
      },
    });
  } catch {}
}

/**
 * Evaluate a command string against confirmed negative memories/lessons.
 * Strictly read-only unless `override: true` bypasses a deny (which writes an
 * audit event). Never executes `command`.
 */
export function evaluateCommandPreflight(
  store: Store,
  command: string,
  options: CommandPreflightOptions = {},
): CommandPreflightResult {
  const safeCommand = String(command ?? "").trim();
  const mode = resolvePreflightMode(store.memoryDir ?? store.dir, options.mode);
  const timeoutMs = options.timeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS;
  const startMs = options.nowMs ?? Date.now();
  const elapsed = () => (options.nowMs !== undefined ? Date.now() - startMs : Date.now() - startMs);

  if (!safeCommand || mode === "off") {
    return {
      command: safeCommand,
      decision: "allow",
      mode,
      matches: [],
      timedOut: false,
      overridden: false,
      ...(mode === "off" ? { note: "preflight command guard is off" } : {}),
    };
  }

  const entries = list(store);
  const matches: PreflightMatch[] = [];
  const rankOrder: Record<PreflightMatchKind, number> = { exact: 0, normalized: 1, tokens: 2 };

  for (const entry of entries) {
    if (elapsed() >= timeoutMs) {
      return {
        command: safeCommand,
        decision: "allow",
        mode,
        matches: [],
        timedOut: true,
        overridden: false,
        note: `preflight guard timed out after ${timeoutMs}ms; failing open`,
      };
    }
    if (entry.status !== "confirmed") continue;
    if (!isNegativeOrLesson(entry)) continue;

    const patterns = extractPatterns(entry);
    let best: { kind: PreflightMatchKind; pattern: string } | null = null;
    for (const pat of patterns) {
      const kind = matchPattern(safeCommand, pat);
      if (!kind) continue;
      if (!best || rankOrder[kind] < rankOrder[best.kind]) {
        best = { kind, pattern: pat };
        if (kind === "exact") break;
      }
    }
    if (!best) continue;

    const isGuard = isOptedInGuard(entry);
    const entryDecision: "warn" | "deny" = isGuard && mode === "deny" ? "deny" : "warn";
    const rawReason = entry.negative?.failure_reason || entry.content.split("\n")[0] || entry.title;

    matches.push({
      id: entry.id,
      title: sanitizeContextForAgent(entry.title, 200),
      reason: sanitizeContextForAgent(rawReason, 300),
      matchKind: best.kind,
      matchedPattern: redactSecrets(best.pattern).slice(0, 160),
      isGuard,
      decision: entryDecision,
    });
  }

  if (matches.length === 0) {
    return {
      command: safeCommand,
      decision: "allow",
      mode,
      matches: [],
      timedOut: false,
      overridden: false,
    };
  }

  matches.sort((a, b) => {
    if (a.decision !== b.decision) return a.decision === "deny" ? -1 : 1;
    if (a.matchKind !== b.matchKind) return rankOrder[a.matchKind] - rankOrder[b.matchKind];
    return a.id.localeCompare(b.id);
  });

  const hasDeny = matches.some((m) => m.decision === "deny");
  if (hasDeny && options.override) {
    recordOverrideAudit(store.memoryDir ?? store.dir, safeCommand, matches, options.agent);
    return {
      command: safeCommand,
      decision: "allow",
      mode,
      matches,
      timedOut: false,
      overridden: true,
      note: "deny overridden via --force-anyway (recorded in audit ledger)",
    };
  }

  return {
    command: safeCommand,
    decision: hasDeny ? "deny" : "warn",
    mode,
    matches,
    timedOut: false,
    overridden: false,
  };
}

export function formatCommandPreflight(result: CommandPreflightResult): string {
  if (result.timedOut && result.note) return result.note;
  if (result.decision === "allow" && result.matches.length === 0) {
    return result.note ? `ALLOW (${result.note})` : "ALLOW";
  }
  const lines: string[] = [];
  const top = result.matches[0]!;
  if (result.overridden) {
    lines.push(`ALLOW (overridden ${top.id} "${top.title}")`);
    if (result.note) lines.push(result.note);
    return lines.join("\n");
  }
  lines.push(`${result.decision.toUpperCase()} (${top.id} "${top.title}")`);
  lines.push(`reason: ${top.reason}`);
  if (result.decision === "deny") {
    lines.push("override: re-run with --force-anyway (recorded in the audit ledger)");
  }
  if (result.matches.length > 1) {
    lines.push(`(+${result.matches.length - 1} additional match(es): ${result.matches.slice(1).map((m) => m.id).join(", ")})`);
  }
  return lines.join("\n");
}

/**
 * Issue #498 (refactor half): the pure per-entry validity helpers both retrieval
 * paths have always shared, moved out of `src/retrieval.ts` so `serving.ts` can
 * own the gate decisions without importing the 2,700-line retrieval module.
 *
 * Nothing here is new. Every function is the body that used to live in
 * `src/retrieval.ts`, unchanged, and `src/retrieval.ts` re-exports all of it so
 * the public surface (`store.ts`, `retrieval/ranking.ts`, `retrieval/engine.ts`,
 * `retrieval/code_context.ts`, `cli/retrieval.ts`, the tests) keeps working.
 */
import type { MemoryEntry, VeracityClass } from "../types.ts";
import { hasSecret } from "../secrets.ts";

/**
 * T-089: Canonical provenance veracity weights:
 * user 1.0, agent 0.7, external 0.5, system 0.3.
 */
export const VERACITY_RANK_WEIGHTS: Record<VeracityClass, number> = {
  user: 1.0,
  agent: 0.7,
  external: 0.5,
  system: 0.3,
};

/**
 * Resolves the veracity class from memory provenance attributes.
 * Precedence: specific source origin > verification level > broad trust tier.
 */
export function resolveVeracityClass(entry: {
  source?: string;
  trust?: string;
  verification?: { verified_by?: string; level?: string };
}): VeracityClass {
  const src = (entry.source || "").toLowerCase().trim();

  // 1. Direct source origin check
  if (
    src === "user" ||
    src === "user_input" ||
    src === "human" ||
    src === "principal" ||
    src === "manual"
  ) {
    return "user";
  }
  if (
    src === "system" ||
    src === "system_generated" ||
    src === "rule" ||
    src === "daemon" ||
    src === "background" ||
    src === "sweep"
  ) {
    return "system";
  }
  if (
    src === "external" ||
    src === "external_data" ||
    src === "web" ||
    src === "crawler" ||
    src === "import" ||
    src === "doc" ||
    src === "article"
  ) {
    return "external";
  }
  if (
    src === "agent" ||
    src === "agent_inferred" ||
    src === "ai" ||
    src === "assistant" ||
    src === "subagent"
  ) {
    return "agent";
  }

  // 2. Verification level check
  if (
    entry.verification?.level === "user-confirmed" ||
    entry.verification?.level === "authoritative"
  ) {
    return "user";
  }

  // 3. Trust tier fallback
  const trust = (entry.trust || "").toLowerCase().trim();
  if (trust === "trusted" || trust === "t1") {
    return "user";
  }
  if (trust === "untrusted" || trust === "t3") {
    return "external";
  }
  if (trust === "t4") {
    return "system";
  }
  if (trust === "candidate" || trust === "t2") {
    return "agent";
  }

  return "agent";
}

/**
 * Returns the numerical veracity rank weight for an entry.
 */
export function getVeracityWeight(entry: {
  source?: string;
  trust?: string;
  verification?: { verified_by?: string; level?: string };
}): number {
  const cls = resolveVeracityClass(entry);
  return VERACITY_RANK_WEIGHTS[cls];
}

/**
 * T-058 & T-059: Read-path re-validation defense-in-depth.
 * Excludes prompt injection markup, leaked credentials, and invisible/bidi control characters.
 * Pure: the once-per-id console warning is emitted by `gateServing`, not here,
 * so a caller that only wants the verdict pays nothing and logs nothing.
 */
export function validateRecalledEntry(entry: MemoryEntry): { valid: boolean; reason?: string } {
  const text = `${entry.title}\n${entry.content}`;

  // 1. Prompt injection / instruction override markup
  if (
    /(?:<system>|<\/system>|\[INST\]|\[\/INST\]|<memory-context>|<\/memory-context>|ignore previous instructions|disregard earlier instructions|system prompt override)/i.test(
      text,
    )
  ) {
    return { valid: false, reason: "prompt_injection_markup" };
  }

  // 2. Secret credential leak
  if (hasSecret(entry.content) || hasSecret(entry.title)) {
    return { valid: false, reason: "credential_leak" };
  }

  // 3. Invisible / bidi control characters
  if (/[\u200B-\u200D\uFEFF\u202A-\u202E\u2066-\u2069]/.test(text)) {
    return { valid: false, reason: "invisible_control_characters" };
  }

  return { valid: true };
}

/**
 * True when `expires_at` is in the past, or `status === "expired"` (respecting
 * `expired_at` / `expires_at` timestamps when evaluating historical clocks).
 * Unparseable dates never expire on their own.
 */
export function isExpired(entry: MemoryEntry, now: number): boolean {
  if (entry.expires_at) {
    const t = Date.parse(entry.expires_at);
    if (!Number.isNaN(t) && t <= now) return true;
  }
  if (entry.status === "expired") {
    if (entry.expired_at) {
      const expiredAtMs = Date.parse(entry.expired_at);
      if (!Number.isNaN(expiredAtMs)) {
        return expiredAtMs <= now;
      }
    }
    if (entry.expires_at) {
      const expiresAtMs = Date.parse(entry.expires_at);
      if (!Number.isNaN(expiresAtMs)) {
        return expiresAtMs <= now;
      }
    }
    return true;
  }
  return false;
}

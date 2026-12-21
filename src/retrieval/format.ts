/**
 * Issue #506 (refactor half): prompt-context rendering, moved verbatim out of
 * `src/retrieval.ts` — the L1 cache key (including the #437 runtime-file
 * fingerprint), the markdown assembly and the cache write-back.
 *
 * `formatPromptContext` renders what `queryContext` returns, and `queryContext`
 * stays in the facade, so the entry point is reached through
 * `retrievalKernel()` rather than by importing `../retrieval.ts` back (see
 * `./kernel.ts`). The local `queryContext` delegate below is a straight
 * pass-through with the same defaults, so the moved body is unchanged.
 */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store.ts";
import { getSessionHandoff, parseCurrentFile, syncConstraints } from "../governor.ts";
import { listWikiPages } from "../wiki/compiler.ts";
import { getUserProfile } from "../user.ts";
import { formatCoreBlock } from "../core.ts";
import { formatDegradedFaultNotice, mergeDegradedFaults } from "./faults.ts";
import { formatLoosenedBadge } from "./ladder.ts";
import { tokenize } from "./scoring.ts";
import { isExpired } from "./validity.ts";
import { retrievalKernel } from "./kernel.ts";
import { selectFocusedPassages } from "../context/focus.ts";
import type { ContextQueryOptions, FormattedContext } from "./contracts.ts";

/** The facade's query entry point (see `./kernel.ts`). */
const queryContext = (store: Store, query: string = "", options: ContextQueryOptions = {}) =>
  retrievalKernel().queryContext(store, query, options);

/**
 * Cheap fingerprint of the workspace runtime files whose contents are embedded
 * in the formatted markdown: `USER.md` (via `getUserProfile`), `CORE.md` (via
 * `formatCoreBlock`), and `CURRENT.md` (constraints, workstreams, handoff).
 *
 * Issue #437: the L1 cache was keyed on the query and its options only, while
 * the cached markdown carried these files verbatim. Writers such as
 * `memory_set_user_profile` and `memory_core` do not invalidate `store.cache`,
 * so a second `get_context` inside the 30s TTL served the old profile with
 * `fromCache: true, stale: false`.
 *
 * `mtimeMs` + `size` from `statSync` is enough to notice a rewrite and far
 * cheaper than reading the contents; a missing file maps to a constant, so
 * "absent" is just another state in the key.
 */
function runtimeFilesFingerprint(memoryDir?: string): string {
  if (!memoryDir) return "-";
  const parts: string[] = [];
  for (const name of ["USER.md", "CORE.md", "CURRENT.md"]) {
    try {
      const st = statSync(join(memoryDir, name));
      parts.push(`${name}:${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push(`${name}:-`);
    }
  }
  return parts.join("|");
}

/**
 * Formats top-ranked context into a clean Markdown block ready for LLM prompt injection.
 * Integrates active constraints from CURRENT.md if memoryDir is available.
 */
export function formatPromptContext(
  store: Store,
  memoryDir?: string,
  query: string = "",
  options: ContextQueryOptions = {},
): FormattedContext {
  // Cache key must discriminate every option that changes the RESULT, not
  // just the ones that change the shape. `as_of` in particular selects a
  // different snapshot of the store (bi-temporal queries, T-083): omitting it
  // made a "what did we believe in Q1?" query return today's answer from the
  // 30s TTL cache. The include* / types / tags flags have the same problem.
  // Issue #437: the runtime-file fingerprint is part of the key for the same
  // reason — all three files are embedded in the markdown verbatim.
  const buildCacheKey = (filesFingerprint: string) =>
    `ctx:${query}:${options.project || ""}:${options.depth || "L2"}:${options.limit ?? 5}:${options.tokenBudget ?? ""}:${options.type || ""}:${options.status || ""}:${options.verified ? "1" : "0"}:${options.minVeracity ?? ""}:${options.as_of || ""}:${options.includeSuperseded ? "1" : "0"}:${options.includeConflicted ? "1" : "0"}:${options.includeArchived ? "1" : "0"}:${options.includeExpired ? "1" : "0"}:${options.includeUntrusted ? "1" : "0"}:${options.types?.join(",") || ""}:${options.tags?.join(",") || ""}:${options.keep ?? ""}:${options.focus || ""}:${filesFingerprint}`;
  const cacheKey = store.cache ? buildCacheKey(runtimeFilesFingerprint(memoryDir)) : undefined;

  if (cacheKey && store.cache) {
    const cached = store.cache.getContext(cacheKey);
    if (cached) {
      const isDegraded = store.circuit?.isDegraded() ?? false;
      const cachedFault = mergeDegradedFaults(
        cached,
        isDegraded
          ? { degraded: true, degraded_notes: ["circuit_breaker_open: circuit breaker open, served from cached context"] }
          : undefined,
      );
      return {
        ...cached,
        fromCache: true,
        stale: isDegraded || cached.stale || false,
        degraded: cachedFault.degraded ? true : undefined,
        degraded_notes: cachedFault.degraded_notes,
        fault_notes: cachedFault.fault_notes,
        mode: cached.mode,
        no_confident_match: cached.no_confident_match,
        confident_answers: cached.confident_answers,
        draft_answers: cached.draft_answers,
      };
    }
  }

  const result = queryContext(store, query, options);
  const constraints = memoryDir && options.syncConstraints !== false ? syncConstraints(memoryDir, store) : [];
  const userProfile = getUserProfile(memoryDir, { query });
  const coreBlock = formatCoreBlock(memoryDir);

  const parts: string[] = [];

  // T-133: Degraded fault notice rendered at the top of formatted context
  if (result.degraded && result.degraded_notes && result.degraded_notes.length > 0) {
    parts.push(formatDegradedFaultNotice(result.degraded_notes));
  }

  if (userProfile) {
    parts.push("### User Profile & Preferences (USER.md)");
    parts.push(userProfile);
    parts.push("");
  }

  if (coreBlock) {
    parts.push("### Core Memory (CORE.md)");
    parts.push(coreBlock);
    parts.push("");
  }

  if (constraints.length > 0) {
    parts.push("### Active Working Constraints (CURRENT.md)");
    for (const c of constraints) {
      parts.push(`- ${c}`);
    }
    parts.push("");
  }

  const currentData = memoryDir ? parseCurrentFile(memoryDir) : null;
  if (currentData?.workstreams && currentData.workstreams.length > 0) {
    const activeWs = currentData.workstreams.filter((w) => w.status === "IN-PROGRESS" || w.status === "BLOCKED");
    if (activeWs.length > 0) {
      parts.push("### Active Concurrent Agent Workstreams (CURRENT.md)");
      for (const w of activeWs) {
        const scope = w.targetScope ? ` | Target: \`${w.targetScope}\`` : "";
        parts.push(`- Agent \`${w.agent}\` [${w.status}]: ${w.task}${scope} (Active: ${w.lastActive})`);
      }
      parts.push("");
    }
  }

  const handoff = memoryDir ? getSessionHandoff(memoryDir) : null;
  if (handoff && (handoff.status === "IN-PROGRESS" || handoff.task || handoff.lastQuery)) {
    parts.push("### Active In-Flight Context & Session Handoff (CURRENT.md)");
    parts.push(`- **Status**: [${handoff.status}]`);
    if (handoff.agent) parts.push(`- **Previous / Active Agent**: ${handoff.agent}`);
    if (handoff.task) parts.push(`- **Last Active Task**: ${handoff.task}`);
    if (handoff.lastQuery) parts.push(`- **Last Query / Instruction**: "${handoff.lastQuery}"`);
    if (handoff.updatedAt) parts.push(`- **Last Checkpoint**: ${handoff.updatedAt}`);
    if (handoff.progress && handoff.progress.length > 0) {
      parts.push("- **Recent Progress**:");
      for (const pr of handoff.progress) parts.push(`  - ${pr}`);
    }
    if (handoff.discoveries && handoff.discoveries.length > 0) {
      parts.push("- **Learned Discoveries in Previous Session**:");
      for (const disc of handoff.discoveries) parts.push(`  - ${disc}`);
    }
    parts.push("");
  }

  if (memoryDir && existsSync(join(memoryDir, "wiki"))) {
    try {
      const wikiPages = listWikiPages(memoryDir, { detailLevel: "l1", project: options.project });
      if (wikiPages.length > 0) {
        const queryTokens = tokenize(query);
        const relevantWiki = wikiPages
          .filter((p: any) => p.type === "concept" && (!query || tokenize(p.title + " " + (p.summary || "")).some((t: string) => queryTokens.includes(t))))
          .slice(0, 3);
        if (relevantWiki.length > 0) {
          parts.push("### Compiled Knowledge & Concepts (Wiki L1)");
          for (const wp of relevantWiki) {
            const sum = (wp as any).summary;
            parts.push(`- [[${wp.slug}]]: ${wp.title}${sum ? ` — ${sum}` : ""}`);
          }
          parts.push("");
        }
      }
    } catch {}
  }

  if (result.results.length > 0) {
    const depth = options.depth ?? "L2";
    const parsedAsOf = options.as_of !== undefined ? Date.parse(String(options.as_of)) : undefined;
    const expiryClock =
      parsedAsOf !== undefined && Number.isFinite(parsedAsOf) ? parsedAsOf : (options.now ?? Date.now());
    parts.push("### Relevant Memories & Learned Patterns");
    if (query.trim() && result.no_confident_match) {
      parts.push("_No confident prior memories matched this query._");
      parts.push("");
    }
    if (depth === "L1") {
      // One line per memory: id + title only
      for (const r of result.results) {
        const expiredBadge = r.expired || isExpired(r.entry, expiryClock) ? " [EXPIRED]" : "";
        const loosened = r.is_loosened ? formatLoosenedBadge(r) : "";
        parts.push(`- ${r.entry.id} ${r.entry.title}${expiredBadge}${loosened}`);
      }
      parts.push("");
    } else {
      for (const r of result.results) {
        const e = r.entry;
        const typeBadge = e.type ? ` [${e.type.toUpperCase()}]` : "";
        const statusBadge = e.status === "confirmed" ? " (Confirmed)" : "";
        const expiredBadge = r.expired || isExpired(e, expiryClock) ? " [EXPIRED]" : "";
        const loosenedBadge = r.is_loosened ? formatLoosenedBadge(r) : "";
        parts.push(`#### ${e.title}${typeBadge}${statusBadge}${expiredBadge}${loosenedBadge}`);
        // T-610: optional focus-aware passage selection under a declared keep
        // fraction; absent or >= 1 leaves the body byte-identical.
        if (options.keep !== undefined && options.keep < 1 && e.content) {
          const focused = selectFocusedPassages(e.content, options.focus || query, {
            keep: options.keep,
          });
          parts.push(focused.text);
        } else {
          parts.push(e.content);
        }
        if (depth === "L3") {
          // Full raw entry metadata
          const meta: string[] = [`id: ${e.id}`, `status: ${e.status}`, `project: ${e.project}`];
          if (r.ladder_rung !== undefined) meta.push(`ladder_rung: ${r.ladder_rung}`);
          if (r.is_loosened) meta.push(`is_loosened: true`);
          if (r.loosened_reason) meta.push(`loosened_reason: ${r.loosened_reason}`);
          if (e.type) meta.push(`type: ${e.type}`);
          if (e.created_at) meta.push(`created_at: ${e.created_at}`);
          if (e.updated_at) meta.push(`updated_at: ${e.updated_at}`);
          if (e.tags?.length) meta.push(`tags: ${e.tags.join(", ")}`);
          if (e.verification?.level) meta.push(`verification: ${e.verification.level}`);
          if (e.related_memory_ids?.length) meta.push(`related: ${e.related_memory_ids.join(", ")}`);
          if (e.session_id) meta.push(`session: ${e.session_id}`);
          if (e.salience !== undefined) meta.push(`salience: ${e.salience}`);
          parts.push("<raw>");
          for (const m of meta) parts.push(m);
          parts.push("</raw>");
        }
        if (e.tags && e.tags.length > 0) {
          parts.push(`*Tags: ${e.tags.join(", ")}*`);
        }
        parts.push("");
      }
    }
  } else if (query.trim() && result.no_confident_match) {
    parts.push("### Relevant Memories & Learned Patterns");
    parts.push("_No confident prior memories matched this query._");
    parts.push("_Insufficient evidence: no entries matched this query's content (removes zero-content matches only; not a calibrated confidence threshold)._");
    parts.push("");
  }

  if (result.undetermined && result.undetermined.length > 0) {
    parts.push(`### Undetermined Historical Memories (as_of: ${result.as_of})`);
    parts.push("_The following facts had inexact historical boundaries; validity at target time is undetermined:_");
    for (const r of result.undetermined) {
      parts.push(`- ${r.entry.id} ${r.entry.title} (valid_to: ${r.entry.valid_to}, exact: false)`);
    }
    parts.push("");
  }

  if (result.expanded_wikilinks && result.expanded_wikilinks.length > 0) {
    parts.push("### Progressively Expanded Wiki Links & Related Memories");
    for (const exp of result.expanded_wikilinks) {
      if (exp.entry) {
        const typeBadge = exp.entry.type ? ` [${exp.entry.type.toUpperCase()}]` : "";
        if (options.depth === "L1") {
          parts.push(`- **[[${exp.target}]]**: ${exp.entry.id} ${exp.entry.title}${typeBadge} (via ${exp.sourceId}, hop ${exp.hop})`);
        } else {
          parts.push(`#### [[${exp.target}]] — ${exp.entry.title}${typeBadge} (via ${exp.sourceId}, hop ${exp.hop})`);
          parts.push(exp.entry.content);
          parts.push("");
        }
      } else if (exp.wikiPage) {
        const sum = exp.wikiPage.summary ? ` — ${exp.wikiPage.summary}` : "";
        parts.push(`- **[[${exp.wikiPage.slug}]]** (${exp.wikiPage.type}): ${exp.wikiPage.title}${sum} (via ${exp.sourceId}, hop ${exp.hop})`);
      }
    }
    parts.push("");
  }

  parts.push("---");
  parts.push("*Memory Directive: When learning durable facts, bug resolutions, or user preferences, call `memory_capture` immediately.*");

  const formatted: FormattedContext = {
    markdown: parts.join("\n").trim(),
    entries: result.results,
    totalTokensUsed: result.totalTokensUsed ?? 0,
    constraints,
    userProfile,
    fromCache: false,
    stale: result.stale,
    degraded: result.degraded,
    degraded_notes: result.degraded_notes,
    fault_notes: result.fault_notes,
    mode: result.mode,
    no_confident_match: result.no_confident_match,
    confident_answers: result.confident_answers,
    draft_answers: result.draft_answers,
    ladder_rungs_used: result.ladder_rungs_used,
    loosened_matches_count: result.loosened_matches_count,
    loosened_matches: result.loosened_matches,
    as_of: result.as_of,
    undetermined: result.undetermined,
    hidden_count: result.hidden_count,
    deduped_count: result.deduped_count,
    expanded_wikilinks: result.expanded_wikilinks,
    expanded_count: result.expanded_count,
  };

  if (cacheKey && store.cache) {
    // `syncConstraints()` above rewrites CURRENT.md on a cache miss, so the
    // file state this markdown actually reflects is the one *after* the call.
    // Filing the entry under the pre-call fingerprint would miss on every
    // later call and turn the L1 cache into a no-op.
    store.cache.setContext(buildCacheKey(runtimeFilesFingerprint(memoryDir)), formatted);
  }

  return formatted;
}

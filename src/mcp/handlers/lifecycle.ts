/**
 * Memory write-lifecycle MCP tool handlers, extracted verbatim from
 * `src/mcp/dispatch.ts`.
 *
 * Third domain of the dispatch split (#610): the cases that move an entry
 * through its lifecycle — capture, confirm, supersede, link, reject, mark
 * stale, tombstone, restore, consolidate, promote, generalize, archive and
 * rehydrate — were moved here as-is and in their original order.
 *
 * These names share no prefix, so `dispatchToolCall` claims them by an explicit
 * name set (`LIFECYCLE_TOOL_NAMES`) rather than a `startsWith` check.
 *
 * Behaviour is identical, including the `unknown tool <name>` error an
 * unclaimed name still produces. `propose` is the pre-catalog spelling of
 * `memory_capture` and stays a fall-through label on the same body, exactly as
 * it was in the switch.
 *
 * Everything else (the non-lifecycle cases) moved on to its own domain module in
 * the rest of the #610 split; `src/mcp/dispatch.ts` is a router with no cases.
 */
import { basename } from "node:path";
import {
  get,
  save,
  propose,
  confirm,
  supersede,
  link,
  markStale,
  reject,
  deleteEntry,
  restoreEntry,
  replayFromAudit,
} from "../../store.ts";
import {
  setCurrent,
  updateSessionHandoff,
  MAX_CONSTRAINT_CHARS,
  constraintLengthError,
} from "../../governor.ts";
import { stripInjectedContextBlocks } from "../../security/strip.ts";
import { consolidateScenes } from "../../consolidate.ts";
import {
  promoteMemory,
  generalizeContent,
  archiveMemory,
  rehydrateMemory,
  stagePendingPromotion,
} from "../../promotion/index.ts";
import type { MemoryType, TrustTier } from "../../types.ts";
import type { DispatchContext } from "./context.ts";
import { toolResult, toolError, toolErrorFrom, parseRequiredId, type ToolResultLike } from "../tool-result.ts";

/**
 * Every tool name this module claims.
 *
 * A `Set`, not a prefix: these names share no prefix, so the router asks
 * `LIFECYCLE_TOOL_NAMES.has(name)`. Pinned against the catalog by
 * `test/dispatch_lifecycle_split.test.ts`: a tool added to one side and not
 * the other fails there rather than falling through to `unknown tool` at
 * runtime. `propose` is the one entry the catalog does not list — it is the
 * pre-rename alias for `memory_capture` and shares its case body.
 */
export const LIFECYCLE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "memory_capture",
  "memory_confirm",
  "memory_supersede",
  "memory_link",
  "memory_mark_stale",
  "memory_reject",
  "memory_delete",
  "memory_restore",
  "memory_consolidate",
  "memory_promote",
  "memory_generalize",
  "memory_archive",
  "memory_rehydrate",
]);

export async function handleLifecycleTool(
  name: string,
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const { activeStore, activeMemoryDir, activeRoot } = ctx;
  const a = args;

  switch (name) {
  case "memory_capture": {
    const projectName = a.project ? String(a.project) : basename(activeRoot) || "default";
    // #433 follow-up: CURRENT.md refuses an over-length constraint inside
    // setCurrent(), which runs *after* propose() has already written the
    // memory — the tool then reported an error for a capture that succeeded.
    // Measure what setCurrent would measure (post-sanitisation, trimmed) and
    // refuse before the write, so a rejected proposal leaves nothing behind.
    if (a.type === "constraint") {
      const projected = stripInjectedContextBlocks(String(a.content)).trim();
      if (projected.length > MAX_CONSTRAINT_CHARS) {
        return toolError(constraintLengthError(projected.length));
      }
    }
    try {
      const entry = propose(activeStore, {
        content: String(a.content),
        project: projectName,
        title: a.title ? String(a.title) : undefined,
        tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
        type: a.type ? (String(a.type) as MemoryType) : undefined,
        confirmed: a.confirmed === true,
        source: a.source ? String(a.source) : undefined,
        evidence: Array.isArray(a.evidence) ? (a.evidence as any) : undefined,
        verification: typeof a.verification === "object" && a.verification !== null ? (a.verification as any) : undefined,
        dedup: a.dedup === true,
        valid_from: a.valid_from ? String(a.valid_from) : (a.validFrom ? String(a.validFrom) : undefined),
        asserted_at: a.asserted_at ? String(a.asserted_at) : undefined,
        valid_to: a.valid_to ? String(a.valid_to) : (a.validTo ? String(a.validTo) : undefined),
        valid_to_exact: typeof a.valid_to_exact === "boolean" ? a.valid_to_exact : (typeof a.validToExact === "boolean" ? a.validToExact : undefined),
        src_ts: a.src_ts ? String(a.src_ts) : (a.srcTs ? String(a.srcTs) : undefined),
        due_at: a.due_at ? String(a.due_at) : (a.dueAt ? String(a.dueAt) : undefined),
        expires_at: a.expires_at ? String(a.expires_at) : (a.expiresAt ? String(a.expiresAt) : undefined),
        salience: typeof a.salience === "number" ? a.salience : undefined,
        test_command: a.test_command ? String(a.test_command) : undefined,
        trust: a.trust ? (String(a.trust) as TrustTier) : undefined,
        mem_path: a.mem_path ? String(a.mem_path) : undefined,
        idempotency_key: a.idempotency_key ? String(a.idempotency_key) : undefined,
        source_ids: Array.isArray(a.source_ids) ? a.source_ids.map(String) : undefined,
        linked_memory_ids: Array.isArray(a.linked_memory_ids) ? a.linked_memory_ids.map(String) : (Array.isArray(a.linkedMemoryIds) ? a.linkedMemoryIds.map(String) : undefined),
        session_id: a.session_id ? String(a.session_id) : undefined,
        // #515: per-write provenance. The channel is this tool; the agent is
        // whatever the caller identifies as (falls back to its source field).
        provenance: {
          channel: "mcp",
          agent: a.agent ? String(a.agent) : a.source ? String(a.source) : undefined,
        },
      });
      if (a.type === "constraint") {
        // #515: an instruction-bearing write is privileged content. It lands as
        // a candidate awaiting approval and is NOT replayed into CURRENT.md,
        // which every later prompt reads; syncConstraints() already filters to
        // active/confirmed for the same reason.
        const pendingApproval = entry.contains_instructions === true && entry.status === "candidate";
        if (!pendingApproval) {
          // #433: an over-length constraint is refused by the write path.
          // Returning the reason beats a silent omission from CURRENT.md.
          try {
            setCurrent(activeMemoryDir, String(a.content), projectName);
          } catch (err: unknown) {
            return toolErrorFrom(err, activeMemoryDir);
          }
        }
      }
      if (activeMemoryDir) {
        try {
          // T-110: the session handoff is replayed into later prompts
          // too, so the discovery line is sanitised at the sink.
          updateSessionHandoff(activeMemoryDir, {
            discoveries: [stripInjectedContextBlocks(String(a.title || a.content || ""))],
          });
        } catch {}
      }
      return toolResult(entry);
    } catch (err: unknown) {
      return toolErrorFrom(err, activeMemoryDir);
    }
  }
  case "memory_confirm": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    // Absorbed from removed `confirm_fix`: optional status precondition + resolution note.
    if (a.require_status !== undefined) {
      const existing = get(activeStore, parsed.id);
      if (!existing) return toolError(`no entry with id ${parsed.id}`);
      const required = String(a.require_status);
      if (existing.status !== required) {
        return toolError(`entry ${parsed.id} is not ${required}`);
      }
    }
    const entry = confirm(activeStore, parsed.id);
    if (!entry) return toolError(`could not confirm ${parsed.id} (not found or invalid status transition)`);
    if (a.resolution) {
      entry.content = `${entry.content}\n\nResolution: ${String(a.resolution)}`;
      save(activeStore, entry);
    }
    return toolResult(entry);
  }
  case "memory_supersede": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const oldId = parsed.id;
    const rawNewId = a.with ?? a.new_id;
    const parsedNew = parseRequiredId(rawNewId, a.with !== undefined ? "with" : "new_id");
    if (!parsedNew.ok) return toolError("memory_supersede requires 'with' or 'new_id' parameter");
    const newId = parsedNew.id;
    const entry = supersede(activeStore, oldId, newId);
    if (!entry) return toolError(`could not supersede ${oldId} with ${newId} (missing entry or target not confirmed)`);
    return toolResult(entry);
  }
  case "memory_link": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const related = Array.isArray(a.related) ? a.related.map(String) : [];
    const entry = link(activeStore, parsed.id, related);
    if (!entry) return toolError(`could not link ${parsed.id} (missing id or related id)`);
    return toolResult(entry);
  }
  case "memory_mark_stale": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const entry = markStale(activeStore, parsed.id, a.reason ? String(a.reason) : undefined);
    if (!entry) return toolError(`no entry with id ${parsed.id}`);
    return toolResult(entry);
  }
  case "memory_reject": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const entry = reject(activeStore, parsed.id);
    if (!entry) return toolError(`no entry with id ${parsed.id}`);
    return toolResult(entry);
  }
  case "memory_delete": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return toolError("memory_delete requires 'id' parameter");
    const id = parsed.id.trim();
    if (id.includes("*") || id.includes("%") || id.includes("?") || id.includes(",") || id.toLowerCase() === "all") {
      return toolError("memory_delete requires a single point ID; bulk or wildcard patterns are forbidden");
    }
    const entry = get(activeStore, id);
    if (!entry) return toolError(`no entry found with id ${id}`);

    // Only the two DECLARED flags may disable the dry-run default
    // (T-063). `apply` and `force` were previously honoured here as
    // undocumented aliases, which let a client that never saw the schema
    // silently switch a destructive operation out of dry-run mode.
    const isDryRun = a.dry_run !== false && a.confirm !== true;
    if (isDryRun) {
      return toolResult({
        dry_run: true,
        deleted: false,
        id,
        title: entry.title,
        project: entry.project,
        message: `[dry-run] Would tombstone memory '${id}' (${entry.title || entry.project}). Pass confirm: true or dry_run: false to apply.`,
      });
    }

    const reason = a.reason ? String(a.reason) : undefined;
    const ok = deleteEntry(activeStore, id, reason, "mcp_agent");
    if (!ok) return toolError(`failed to tombstone entry ${id}`);
    return toolResult({ success: true, deleted_id: id, tombstoned: true, dry_run: false });
  }
  case "memory_restore": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const id = parsed.id;
    if (a.replay === true) {
      const report = replayFromAudit(activeStore, id, { apply: a.apply === true });
      if (!report.ok || !report.entry) {
        return toolError(`cannot replay ${id}: ${report.reason ?? "unknown reason"}`);
      }
      return toolResult({
        success: true,
        restored_id: id,
        applied: a.apply === true,
        reconstructed: report.reconstructed,
        not_reconstructable: report.missing,
        entry: report.entry,
      });
    }
    const out = restoreEntry(activeStore, id, "mcp_agent");
    if (!out.ok) {
      return toolError(
        out.reason === "not_found"
          ? `no entry found with id ${id} (retry with replay=true to rebuild from the audit ledger)`
          : `cannot restore ${id}: ${out.reason}`,
      );
    }
    return toolResult({ success: true, restored_id: id, entry: out.entry });
  }
  case "memory_consolidate": {
    const report = consolidateScenes(activeStore, {
      project: a.project ? String(a.project) : undefined,
      dryRun: a.dry_run === true,
    });
    return toolResult(report);
  }
  case "memory_promote": {
    if (Boolean(a.stage_pending)) {
      try {
        const pending = stagePendingPromotion(activeStore, String(a.id), {
          forceManual: Boolean(a.force_manual),
          generalizedContent: a.generalized_content ? String(a.generalized_content) : undefined,
          actor: a.agent ? String(a.agent) : undefined,
          sessionId: a.session_id ? String(a.session_id) : undefined,
        });
        return toolResult({ staged: true, pending });
      } catch (err: any) {
        return toolErrorFrom(err, activeMemoryDir);
      }
    }
    const result = promoteMemory(activeStore, String(a.id), {
      forceManual: Boolean(a.force_manual),
      customGeneralizedContent: a.generalized_content ? String(a.generalized_content) : undefined,
      actor: a.agent ? String(a.agent) : undefined,
    });
    return toolResult(result);
  }
  case "memory_generalize": {
    const result = generalizeContent(String(a.content), {
      projectName: a.project ? String(a.project) : undefined,
    });
    return toolResult(result);
  }
  case "memory_archive": {
    const tier = String(a.tier) as "cold" | "dormant" | "archived";
    const result = archiveMemory(activeStore, String(a.id), tier, String(a.reason), a.agent ? String(a.agent) : undefined);
    return toolResult(result);
  }
  case "memory_rehydrate": {
    const score = typeof a.score === "number" ? a.score : 1.0;
    const result = rehydrateMemory(
      activeStore,
      String(a.id),
      score,
      a.reason ? String(a.reason) : undefined,
      a.agent ? String(a.agent) : undefined,
    );
    return toolResult(result);
  }
  default:
    // Same wording the dispatcher produced before the split: an unclaimed
    // lifecycle name is an unknown tool, not a silent success.
    return toolError(`unknown tool ${name}`);
  }
}

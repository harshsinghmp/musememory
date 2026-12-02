/**
 * Tool-call dispatch for the MUSE MCP server.
 *
 * Every `CallTool` request resolves its store and profile in `createServer()`
 * (see `src/mcp.ts`), which then hands the validated arguments and the
 * per-request context to `dispatchToolCall`. The cases below are the single
 * source of truth for tool behaviour; they must stay behaviourally identical
 * to the previously inlined switch.
 *
 * This file is being split by tool domain behind a router. The `muse_*` cases
 * were the first domain to move: they now live in `./handlers/muse.ts` and are
 * claimed by `handleMuseTool` before the switch below, so the switch only sees
 * names no domain has taken. The remaining domains follow the same seam.
 */
import { basename } from "node:path";
import { getGlobalMemoryDir } from "../root.ts";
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
  harvestMemories,
  change,
  end,
  correct,
  revert,
  forget,
} from "../store.ts";
import { formatPromptContext, clampLimit } from "../retrieval.ts";
import {
  setCurrent,
  syncConstraints,
  updateSessionHandoff,
  MAX_CONSTRAINT_CHARS,
  constraintLengthError,
} from "../governor.ts";
import { stripInjectedContextBlocks } from "../security/strip.ts";
import { consolidateScenes } from "../consolidate.ts";
import { traceGraph } from "../trace.ts";
import { collectLoops } from "../loops.ts";
import { distillSkills } from "../distill.ts";
import { verifyEntry } from "../verify.ts";
import { recordSessionStart } from "../sessions.ts";
import { validateStore } from "../schema.ts";
import { getGraphStatus, indexGraph } from "../graph.ts";
import { importTranscript } from "../harvest.ts";
import { exportSnapshot, importSnapshot } from "../snapshot.ts";
import { searchTranscriptWithBookends } from "../transcript.ts";
import { getUserProfile, setUserProfile } from "../user.ts";
import { CORE_TIERS, readCore, setCore, removeCore, type CoreTier } from "../core.ts";
import { getAuditTrail } from "../audit.ts";
import { detectProviders, runMigration } from "../migrator/index.ts";
import { detectAgents } from "../agents/detect.ts";
import { connectAgent } from "../connect.ts";
import { RetrievalEngine, buildTreeIndex, loadTreeIndex, searchTree } from "../retrieval/index.ts";
import { compileWiki, listWikiPages, getWikiPage } from "../wiki/index.ts";
import { loadEntities, findEntity, findRelatedEntities } from "../entities/index.ts";
import { buildPageIndex, searchPageIndex, loadPageIndex, deletePageIndex } from "../pageindex/index.ts";
import { getSettings, setSettings, getProjectSettings, setProjectSettings } from "../settings.ts";
import { addSource, listSources } from "../provenance.ts";
import { recordClaim, listClaims } from "../claims.ts";
import { freezeExecutionSnapshot, listExecutionSnapshots } from "../snapshot.ts";
import {
  recordApplicationOutcome,
  resolveConflict,
  computeMemoryRoi,
  recordRetrievals,
  recordTestFeedback,
} from "../quality/index.ts";
import { runRegressionSentry } from "../cognition/sentry.ts";
import {
  recordObservation,
  recordNegativeLesson,
  distillObservationsToCandidates,
} from "../learning/index.ts";
import { defaultRegistry, enrichMemoryWithCodeIntel } from "../intelligence/index.ts";
import { evaluateContextUsage, generateSessionHandoff, harvestSessionMemories } from "../compaction/index.ts";
import {
  evaluatePromotion,
  promoteMemory,
  appendEvidence,
  generalizeContent,
  archiveMemory,
  rehydrateMemory,
  getLifecycleStats,
  stagePendingPromotion,
  flushPendingPromotions,
} from "../promotion/index.ts";
import {
  createCodeAnchor,
  verifyCodeAnchor,
  attachAnchorToMemory,
  auditMemoryAnchors,
} from "../anchors/index.ts";
import { recordAdr, listAdrs, detectDocumentationCodeDrift } from "../adrs/index.ts";
import { runDistillRouter } from "../cognition/index.ts";
import { resolveProjectName, formatAvailable } from "../health/index.ts";
import { listPrompts, getPrompt, renderPrompt } from "../prompts.ts";
import { rollupTemporal } from "../compounding/temporal.ts";
import { recordIteration, detectIterationStatus } from "../iterations.ts";
import { verifyStrictIntegrity } from "../verify.ts";
import { queryTieredContext, type RetrievalTier, rankAndRetrieveMemories } from "../retrieval/index.ts";
import type { MemoryEntry, MemoryType, TrustTier } from "../types.ts";
import { toolResult, toolResultStructured, toolError, type ToolResultLike } from "./tool-result.ts";
import { handleMuseTool } from "./handlers/muse.ts";
import type { DispatchContext } from "./handlers/context.ts";

export type { ToolResultLike };
export type { DispatchContext };

export async function dispatchToolCall(
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const { name, activeStore, activeMemoryDir, activeRoot, enqueueWrites } = ctx;
  const a = args;

  // Domain router: the `muse_*` cases live in `./handlers/muse.ts`. Every
  // `muse_*` name is claimed there, including the `unknown tool` rejection,
  // so this switch never sees one. Further domains move behind the same seam.
  if (name.startsWith("muse_")) return handleMuseTool(name, a, ctx);

  switch (name) {
    case "memory_read": {
      const entry = get(activeStore, String(a.id));
      if (!entry) return toolError(`no entry with id ${a.id}`);
      // #495: the stored entry is the payload — one object, both channels.
      return toolResultStructured(entry);
    }
    case "get_context": {
      const queryStr = String(a.query ?? "");
      // T-301: every write side-effect is deferred to the async write queue so the
      // response is served from a consistent, unmutated snapshot.
      const deferredWrites: Array<() => void> = [];
      if (queryStr && activeMemoryDir) {
        deferredWrites.push(() => {
          updateSessionHandoff(activeMemoryDir, {
            status: "IN-PROGRESS",
            lastQuery: queryStr,
            agent: a.agent ? String(a.agent) : process.env.AGENT_NAME || "AI Assistant",
            task: a.task ? String(a.task) : queryStr,
          });
        });
      }
      const tierOpt = typeof a.tier === "number" ? (a.tier as RetrievalTier) : undefined;
      const contextLimit = clampLimit(a.limit, 5, 50, 1);
      const formatted = tierOpt !== undefined
        ? queryTieredContext(activeStore, activeMemoryDir, queryStr, {
            limit: contextLimit,
            tokenBudget: typeof a.token_budget === "number" ? a.token_budget : undefined,
            project: a.project ? String(a.project) : undefined,
            includeSuperseded: false,
            type: a.type ? String(a.type) : undefined,
            status: a.status ? String(a.status) : undefined,
            verified: a.verified === true,
            tier: tierOpt,
            // as_of and depth are declared on the tool schema, so they
            // must be honoured on BOTH branches. Dropping them here made
            // get_context(tier=1, as_of=...) return the current state
            // while the untiered path returned the historical one.
            depth: a.depth ? (String(a.depth) as "L1" | "L2" | "L3") : undefined,
            as_of: a.as_of ? String(a.as_of) : undefined,
            minVeracity: a.min_veracity as any,
          })
        : formatPromptContext(activeStore, activeMemoryDir, queryStr, {
            limit: contextLimit,
            tokenBudget: typeof a.token_budget === "number" ? a.token_budget : undefined,
            project: a.project ? String(a.project) : undefined,
            includeSuperseded: false,
            type: a.type ? String(a.type) : undefined,
            status: a.status ? String(a.status) : undefined,
            verified: a.verified === true,
            depth: a.depth ? (String(a.depth) as "L1" | "L2" | "L3") : undefined,
            as_of: a.as_of ? String(a.as_of) : undefined,
            minVeracity: a.min_veracity as any,
          });

      // Record Hebbian co-activation on retrieved memory units (SOW-204)
      if (formatted.entries.length >= 2 && activeMemoryDir) {
        try {
          const { recordCoActivation } = await import("../plasticity.ts");
          const ids = formatted.entries.map((e) => e.entry.id);
          deferredWrites.push(() => recordCoActivation(ids, activeMemoryDir));
        } catch {}
      }

      // T-028: Record retrievals to update utility stats and salience
      if (formatted.entries.length > 0) {
        const ids = formatted.entries.map((e) => e.entry.id);
        deferredWrites.push(() => recordRetrievals(activeStore, ids));
      }

      // Auto-harvest recent agent transcripts (deferred: transcript crawl -> import -> propose -> save)
      if (activeMemoryDir) {
        try {
          const { harvestAllAgentTranscripts } = await import("../harvester.ts");
          deferredWrites.push(() => {
            harvestAllAgentTranscripts(activeStore, { memoryDir: activeMemoryDir, maxFiles: 3 });
          });
        } catch {}
      }

      let finalMarkdown = formatted.markdown;
      if (a.compress === true) {
        const { compressPromptContext } = await import("../compress.ts");
        finalMarkdown = compressPromptContext(finalMarkdown).compressed;
      }

      enqueueWrites(deferredWrites);

      // #495: one object, two channels. `toolResultStructured` serialises this
      // payload into `content[0].text` exactly as `toolResult` did before, and
      // returns the same object as `structuredContent`, so the typed result and
      // the text block can never drift apart.
      return toolResultStructured({
        markdown: finalMarkdown,
        entries: formatted.entries.map((r) => ({ ...r.entry, score: r.score })),
        total_tokens_used: formatted.totalTokensUsed,
        constraints: formatted.constraints,
        user_profile: formatted.userProfile,
        stale: formatted.stale ?? false,
        from_cache: formatted.fromCache ?? false,
        mode: formatted.mode,
        no_confident_match: formatted.no_confident_match,
        as_of: formatted.as_of,
        undetermined: formatted.undetermined?.map((r) => ({ ...r.entry, score: r.score })),
      });
    }
    case "memory_checkpoint": {
      try {
        const handoff = updateSessionHandoff(activeMemoryDir, {
          status: (a.status ? String(a.status).toUpperCase() : "IN-PROGRESS") as any,
          task: a.task ? String(a.task) : undefined,
          agent: a.agent ? String(a.agent) : process.env.AGENT_NAME || "AI Agent",
          progress: Array.isArray(a.progress) ? a.progress.map(String) : undefined,
        });
        return toolResult({ success: true, handoff });
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    }
    case "memory_current":
    case "memory_get_constraints":
    case "memory_set_constraints": {
      const action = a.action || (name === "memory_set_constraints" ? "append" : "get");
      if (action === "append" || a.constraint) {
        const text = String(a.constraint || a.text || "");
        if (!text.trim()) return toolError("Missing constraint text to append");
        const projectName = a.project ? String(a.project) : basename(activeRoot) || "default";
        // #433: the write path now rejects over-length constraints instead of
        // letting the next sync silently delete them — surface it as a tool error.
        let updated: string[];
        try {
          updated = setCurrent(activeMemoryDir, text, projectName);
        } catch (err: unknown) {
          return toolError(err instanceof Error ? err.message : String(err));
        }
        syncConstraints(activeMemoryDir, activeStore);
        return toolResult({ success: true, updated_constraints: updated });
      }
      const constraints = syncConstraints(activeMemoryDir, activeStore);
      return toolResult({ constraints });
    }
    case "memory_recall":
    case "search": {
      if (a.at_time) {
        const res = RetrievalEngine.searchTemporal(activeStore, activeMemoryDir, String(a.query), String(a.at_time), {
          project: a.project ? String(a.project) : undefined,
          limit: clampLimit(a.limit, 10, 100, 1),
          tokenBudget: typeof a.token_budget === "number" ? a.token_budget : undefined,
          includeSuperseded: a.include_superseded === true,
          type: a.type ? String(a.type) : undefined,
          status: a.status ? String(a.status) : undefined,
          verified: a.verified === true,
          minVeracity: a.min_veracity as any,
          // Issue #502: opt-in only — absent means the full-store scan.
          prefilter: a.prefilter === true,
        });
        if (res.results.length > 0) {
          const ids = res.results.map((r) => r.entry.id);
          enqueueWrites([() => recordRetrievals(activeStore, ids)]);
        }
        // #495: the `at_time` branch returns the same object shape minus
        // `withheld`, so it shares the search output schema.
        return toolResultStructured({
          results: res.results.map((r) => ({ ...r.entry, score: r.score })),
          source: res.mode,
          stale: res.stale ?? false,
          from_cache: res.fromCache ?? false,
          total_tokens_used: res.totalTokensUsed,
          explanation: res.explanation,
          mode: res.confidence_mode ?? (res.no_confident_match ? "no_confident_match" : "confident_match"),
          no_confident_match: res.no_confident_match ?? false,
          as_of: res.as_of,
          undetermined: res.undetermined?.map((r) => ({ ...r.entry, score: r.score })),
        });
      }
      const mode = a.hybrid === true ? "hybrid" : a.tree === true ? "tree" : "auto";
      const res = RetrievalEngine.search(activeStore, activeMemoryDir, String(a.query), {
        mode,
        project: a.project ? String(a.project) : undefined,
        limit: clampLimit(a.limit, 10, 100, 1),
        tokenBudget: typeof a.token_budget === "number" ? a.token_budget : undefined,
        includeSuperseded: a.include_superseded === true,
        includeConflicted: a.include_conflicted === true,
        type: a.type ? String(a.type) : undefined,
        status: a.status ? String(a.status) : undefined,
        verified: a.verified === true,
        as_of: a.as_of ? String(a.as_of) : undefined,
        minVeracity: a.min_veracity as any,
        // Issue #502: opt-in only — absent means the full-store scan.
        prefilter: a.prefilter === true,
      });
      // T-028: Record retrievals to update utility stats and salience
      if (res.results.length > 0) {
        const ids = res.results.map((r) => r.entry.id);
        enqueueWrites([() => recordRetrievals(activeStore, ids)]);
      }

      // #495: the full-store branch also reports the memories the trust gates
      // withheld; `withheld` is optional in the output schema for exactly this
      // reason (the `at_time` branch above does not set it).
      return toolResultStructured({
        results: res.results.map((r) => ({ ...r.entry, score: r.score })),
        source: res.mode,
        stale: res.stale ?? false,
        from_cache: res.fromCache ?? false,
        total_tokens_used: res.totalTokensUsed,
        explanation: res.explanation,
        mode: res.confidence_mode ?? (res.no_confident_match ? "no_confident_match" : "confident_match"),
        no_confident_match: res.no_confident_match ?? false,
        as_of: res.as_of,
        undetermined: res.undetermined?.map((r) => ({ ...r.entry, score: r.score })),
        withheld: res.withheld,
      });
    }
    case "propose":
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
              return toolError(err instanceof Error ? err.message : String(err));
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
        return toolError(err instanceof Error ? err.message : String(err));
      }
    }
  case "memory_harvest": {
    const isAll = a.all === true;
    const isAuto = a.auto === true;

    if (isAll || isAuto) {
      const { harvestAllAgentTranscripts } = await import("../harvester.ts");
      const harvestRes = harvestAllAgentTranscripts(activeStore, {
        memoryDir: activeMemoryDir,
        confirmed: a.confirmed === true,
        project: a.project ? String(a.project) : undefined,
      });
      return toolResult(harvestRes);
    }

    if (a.text === undefined || a.text === null || typeof a.text !== "string" || !a.text.trim()) {
      return toolError("memory_harvest requires 'text' parameter (or 'all'/'auto' flag to harvest agent transcripts)");
    }

    const created = harvestMemories(activeStore, {
      text: String(a.text),
      project: String(a.project || "default"),
      confirmed: a.confirmed === true,
    });
    return toolResult({ harvested_count: created.length, entries: created });
  }
  case "memory_import_transcript": {
    const transcript = String(a.transcript);
    const project = a.project ? String(a.project) : undefined;
    const isConfirmed = a.confirmed === true;
    const res = importTranscript(activeStore, transcript, { project, confirmed: isConfirmed });
    return toolResult(res);
  }
  case "memory_confirm": {
    const entry = confirm(activeStore, String(a.id));
    if (!entry) return toolError(`could not confirm ${a.id} (not found or invalid status transition)`);
    return toolResult(entry);
  }
  case "memory_supersede": {
    const oldId = String(a.id);
    const newId = String(a.with ?? a.new_id ?? "");
    if (!newId) return toolError("memory_supersede requires 'with' or 'new_id' parameter");
    const entry = supersede(activeStore, oldId, newId);
    if (!entry) return toolError(`could not supersede ${oldId} with ${newId} (missing entry or target not confirmed)`);
    return toolResult(entry);
  }
  case "memory_lifecycle": {
    const verb = String(a.verb).toLowerCase();
    const id = String(a.id);
    switch (verb) {
      case "change": {
        const replacement = a.replacement ?? a.new_id ?? a.with;
        if (!replacement) return toolError("memory_lifecycle verb='change' requires 'replacement' or 'new_id'");
        const changed = change(activeStore, id, replacement as any, {
          reason: a.reason ? String(a.reason) : undefined,
          valid_from: a.valid_to ? String(a.valid_to) : undefined,
          valid_to_exact: typeof a.valid_to_exact === "boolean" ? a.valid_to_exact : undefined,
        });
        if (!changed) return toolError(`Failed to change memory ${id}: not found or invalid replacement`);
        return toolResult({ success: true, verb: "change", old: changed.old, next: changed.next });
      }
      case "end": {
        const ended = end(activeStore, id, {
          reason: a.reason ? String(a.reason) : undefined,
          valid_to: a.valid_to ? String(a.valid_to) : undefined,
          valid_to_exact: typeof a.valid_to_exact === "boolean" ? a.valid_to_exact : undefined,
        });
        if (!ended) return toolError(`Failed to end memory ${id}: entry not found`);
        return toolResult({ success: true, verb: "end", entry: ended });
      }
      case "correct": {
        const correction = a.correction ?? a.content;
        if (!correction) return toolError("memory_lifecycle verb='correct' requires 'correction' content or payload");
        const corrected = correct(activeStore, id, correction as any, {
          reason: a.reason ? String(a.reason) : undefined,
        });
        if (!corrected) return toolError(`Failed to correct memory ${id}: entry not found`);
        return toolResult({ success: true, verb: "correct", entry: corrected });
      }
      case "revert": {
        const reverted = revert(activeStore, id, {
          reason: a.reason ? String(a.reason) : undefined,
        });
        if (!reverted) return toolError(`Failed to revert memory ${id}: entry not found`);
        return toolResult({ success: true, verb: "revert", entry: reverted });
      }
      case "forget": {
        const ok = forget(activeStore, id, {
          reason: a.reason ? String(a.reason) : undefined,
          hard: a.hard === true,
        });
        if (!ok) return toolError(`Failed to forget memory ${id}: entry not found`);
        return toolResult({ success: true, verb: "forget", id, hard: a.hard === true });
      }
      default:
        return toolError(`Unknown lifecycle verb '${verb}'. Supported verbs: change, end, correct, revert, forget`);
    }
  }
  case "memory_link": {
    const related = Array.isArray(a.related) ? a.related.map(String) : [];
    const entry = link(activeStore, String(a.id), related);
    if (!entry) return toolError(`could not link ${a.id} (missing id or related id)`);
    return toolResult(entry);
  }
  case "memory_mark_stale": {
    const entry = markStale(activeStore, String(a.id), a.reason ? String(a.reason) : undefined);
    if (!entry) return toolError(`no entry with id ${a.id}`);
    return toolResult(entry);
  }
  case "memory_reject": {
    const entry = reject(activeStore, String(a.id));
    if (!entry) return toolError(`no entry with id ${a.id}`);
    return toolResult(entry);
  }
  case "memory_delete": {
    const id = String(a.id ?? "").trim();
    if (!id) return toolError("memory_delete requires 'id' parameter");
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
    const id = String(a.id);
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
  case "memory_audit": {
    const trail = getAuditTrail(activeMemoryDir, {
      operation: a.operation ? String(a.operation) : undefined,
      entryId: a.entry_id ? String(a.entry_id) : undefined,
      limit: clampLimit(a.limit, 50, 500, 1),
    });
    // #495: same object, both channels.
    return toolResultStructured({ total: trail.length, entries: trail });
  }
  case "memory_export": {
    const snapshot = exportSnapshot(activeStore);
    return toolResult(snapshot);
  }
  case "memory_import": {
    const entries = (a.entries ?? []) as MemoryEntry[];
    const res = importSnapshot(activeStore, { entries }, { overwrite: a.overwrite === true });
    return toolResult(res);
  }
  case "confirm_fix": {
    const entry = get(activeStore, String(a.id));
    if (!entry) return toolError(`no entry with id ${a.id}`);
    if (entry.status !== "disputed") return toolError(`entry ${a.id} is not disputed`);
    const updated = confirm(activeStore, entry.id);
    if (!updated) return toolError(`no entry with id ${a.id}`);
    if (a.resolution) {
      updated.content = `${updated.content}\n\nResolution: ${String(a.resolution)}`;
      save(activeStore, updated);
    }
    return toolResult(updated);
  }
  case "record_session": {
    const { entry, sessionId } = recordSessionStart(activeStore, String(a.project), a.note ? String(a.note) : undefined);
    return toolResult({ ...entry, sessionId });
  }
  case "memory_validate": {
    const report = validateStore(activeStore);
    return toolResult(report);
  }
  case "memory_core": {
    const tier = a.tier ? (String(a.tier) as CoreTier) : undefined;
    if (tier && !(CORE_TIERS as readonly string[]).includes(tier)) {
      return toolError(`unknown core tier "${tier}" (expected: ${CORE_TIERS.join("|")})`);
    }
    try {
      if (tier && a.set !== undefined) {
        const tiers = setCore(activeMemoryDir, tier, String(a.set));
        return toolResult({ tier, lines: tiers[tier] });
      }
      if (tier && a.remove === true) {
        const tiers = removeCore(activeMemoryDir, tier);
        return toolResult({ tier, lines: tiers[tier] });
      }
      if (tier) {
        return toolResult({ tier, lines: readCore(activeMemoryDir)[tier] });
      }
      return toolResult(readCore(activeMemoryDir));
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_consolidate": {
    const report = consolidateScenes(activeStore, {
      project: a.project ? String(a.project) : undefined,
      dryRun: a.dry_run === true,
    });
    return toolResult(report);
  }
  case "memory_trace": {
    const node = traceGraph(activeStore, String(a.id), typeof a.depth === "number" ? a.depth : 5);
    if (!node) return toolError(`no entry with id ${a.id}`);
    return toolResult(node);
  }
  case "memory_loops": {
    const report = collectLoops(activeStore, activeRoot, activeMemoryDir);
    return toolResult(report);
  }
  case "memory_distill": {
    try {
      const report = distillSkills(activeStore, activeRoot, {
        minCount: typeof a.min_count === "number" ? a.min_count : undefined,
        dryRun: a.dry_run === true,
      });
      return toolResult(report);
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_distill_route": {
    try {
      const res = runDistillRouter(activeStore, {
        workspaceRoot: activeRoot,
        force: a.force === true,
        dryRun: a.dry_run === true,
      });
      return toolResult(res);
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_verify": {
    const result = await verifyEntry(activeStore, activeRoot, activeMemoryDir, String(a.id), {
      timeout: typeof a.timeout === "number" ? a.timeout : undefined,
    });
    if (!result.ok) return toolError(result.message);
    return toolResult(result);
  }
  case "graph_status": {
    const status = getGraphStatus(activeRoot);
    // #495: `graphRevision`/`symbolCount` stay undefined on the `none` branch,
    // which the validator reads as absent and `JSON.stringify` drops from the
    // text channel — so the two channels still describe the same object.
    return toolResultStructured(status);
  }
  case "graph_index": {
    const index = indexGraph(activeRoot, activeMemoryDir);
    return toolResult(index);
  }
  case "memory_detect_providers": {
    const detected = detectProviders(activeRoot);
    return toolResult(detected);
  }
  case "memory_detect_agents": {
    const agents = detectAgents();
    return toolResult(agents);
  }
  case "memory_connect": {
    try {
      const reports = connectAgent(a.agent ? String(a.agent) : "all", undefined, {
        dryRun: Boolean(a.dry_run),
        force: Boolean(a.force),
      });
      return toolResult(reports);
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_migrate": {
    try {
      const report = await runMigration(activeStore, activeMemoryDir, {
        provider: a.provider ? String(a.provider) : undefined,
        all: Boolean(a.all),
        dryRun: Boolean(a.dry_run),
        overwrite: Boolean(a.overwrite),
        project: a.project ? String(a.project) : undefined,
      });
      return toolResult(report);
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_get_user_profile": {
    const isGlobal = a.global === true;
    const dir = isGlobal ? getGlobalMemoryDir() : activeMemoryDir;
    const query = a.query ? String(a.query) : undefined;
    const profile = getUserProfile(dir, { query });
    return toolResult({ profile: profile ?? "No USER.md profile configured.", exists: Boolean(profile) });
  }
  case "memory_set_user_profile": {
    try {
      const isGlobal = a.global === true;
      const dir = isGlobal ? getGlobalMemoryDir() : activeMemoryDir;
      setUserProfile(dir, String(a.content));
      return toolResult({ success: true, message: `Updated USER.md in ${dir}` });
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_search_transcripts": {
    try {
      const res = searchTranscriptWithBookends(String(a.transcript), String(a.query), {
        windowSize: typeof a.window_size === "number" ? a.window_size : undefined,
        maxMatches: typeof a.max_matches === "number" ? a.max_matches : undefined,
      });
      return toolResult(res);
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_tree_search": {
    let index = loadTreeIndex(activeMemoryDir);
    if (!index) {
      index = buildTreeIndex(activeStore, activeMemoryDir);
    }
    const res = searchTree(index, {
      query: String(a.query),
      project: a.project ? String(a.project) : undefined,
      type: a.type ? (String(a.type) as any) : undefined,
      tokenBudget: typeof a.token_budget === "number" ? a.token_budget : undefined,
      disclosureDepth: a.disclosure_depth ? (String(a.disclosure_depth) as any) : undefined,
      maxNodes: typeof a.max_nodes === "number" ? a.max_nodes : undefined,
    });
    return toolResult(res);
  }
  case "memory_wiki_get": {
    const page = getWikiPage(activeMemoryDir, String(a.slug), a.type ? (String(a.type) as any) : undefined);
    if (!page) return toolError(`Wiki page '${a.slug}' not found.`);
    return toolResult(page);
  }
  case "memory_wiki_search": {
    const pages = listWikiPages(activeMemoryDir, {
      project: a.project ? String(a.project) : undefined,
      type: a.type ? (String(a.type) as any) : undefined,
    });
    return toolResult({ pages, count: pages.length });
  }
  case "memory_wiki_compile": {
    const res = compileWiki(activeStore, activeMemoryDir, {
      project: a.project ? String(a.project) : undefined,
      dryRun: a.dry_run === true,
    });
    return toolResult(res);
  }
  case "memory_entities_get": {
    const ent = findEntity(activeMemoryDir, String(a.id));
    if (!ent) return toolError(`Entity '${a.id}' not found.`);
    if (a.include_related === true) {
      const rel = findRelatedEntities(activeMemoryDir, String(a.id));
      return toolResult({ entity: ent, related: rel });
    }
    return toolResult(ent);
  }
  case "memory_entities_search": {
    let entities = loadEntities(activeMemoryDir);
    if (a.type) entities = entities.filter((e) => e.type === a.type);
    if (a.project) entities = entities.filter((e) => !e.project || e.project === a.project);
    return toolResult({ entities, count: entities.length });
  }
  case "memory_pageindex_index": {
    try {
      const doc = buildPageIndex(String(a.content), {
        project: String(a.project),
        title: a.title ? String(a.title) : undefined,
        maxDepth: typeof a.maxDepth === "number" ? a.maxDepth : undefined,
        dryRun: a.dryRun === true,
        memoryDir: activeMemoryDir,
      });
      return toolResult(doc);
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_pageindex_search": {
    const project = a.project ? String(a.project) : "default";
    const doc = loadPageIndex(activeMemoryDir, project, String(a.indexId));
    if (!doc) return toolError(`PageIndex '${a.indexId}' not found for project '${project}'`);
    const res = searchPageIndex(doc, {
      query: String(a.query),
      maxDepth: typeof a.maxDepth === "number" ? a.maxDepth : undefined,
      maxNodes: typeof a.maxNodes === "number" ? a.maxNodes : undefined,
      tokenBudget: typeof a.tokenBudget === "number" ? a.tokenBudget : undefined,
    });
    return toolResult(res);
  }
  case "memory_pageindex_import": {
    const project = String(a.project);
    const doc = loadPageIndex(activeMemoryDir, project, String(a.indexId));
    if (!doc) return toolError(`PageIndex '${a.indexId}' not found for project '${project}'`);
    const search = searchPageIndex(doc, { query: String(a.query), maxNodes: 5 });
    const imported: MemoryEntry[] = [];
    for (const item of search.results) {
      const entry = propose(activeStore, {
        project,
        title: item.title,
        content: `${item.summary}\n\nPath: ${item.path}`,
        type: a.type ? (String(a.type) as any) : "discovery",
        confirmed: a.confirmed === true,
      });
      imported.push(entry);
    }
    return toolResult({ importedCount: imported.length, entries: imported });
  }
  case "memory_disconnect_pageindex": {
    const res = deletePageIndex(
      activeMemoryDir,
      a.project ? String(a.project) : undefined,
      a.indexId ? String(a.indexId) : undefined,
    );
    return toolResult({ success: true, deletedIndexes: res.deletedCount });
  }
  case "memory_settings_get": {
    // Text-only on purpose (#495): the payload is a user-authored settings.json
    // shallow-merged over the defaults, so a section can be partial and an
    // unknown top-level key survives the merge. A closed schema would reject a
    // real file; an open one would describe nothing. See output-schemas.ts.
    const settings = a.project
      ? getProjectSettings(activeMemoryDir, String(a.project))
      : getSettings(activeMemoryDir);
    return toolResult(settings);
  }
  case "memory_settings_set": {
    try {
      if (a.project) {
        const updated = setProjectSettings(activeMemoryDir, String(a.project), a.settings as any);
        return toolResult(updated);
      } else {
        const updated = setSettings(activeMemoryDir, a.settings as any);
        return toolResult(updated);
      }
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  }
  case "memory_drift": {
    const { scanCodeDrift } = await import("../drift.ts");
    const report = scanCodeDrift({ workspaceRoot: activeRoot, memoryDir: activeMemoryDir });
    return toolResult(report);
  }
  case "memory_compress": {
    const { compressPromptContext } = await import("../compress.ts");
    const text = String(a.text ?? "");
    const level = a.level === "aggressive" ? "aggressive" : "light";
    const result = compressPromptContext(text, { level });
    return toolResult(result);
  }
  case "memory_source_add": {
    const source = addSource(activeMemoryDir, {
      url: String(a.url),
      title: String(a.title),
      source_type: a.source_type ? String(a.source_type) : undefined,
      excerpt: a.excerpt ? String(a.excerpt) : undefined,
      author: a.author ? String(a.author) : undefined,
    });
    return toolResult(source);
  }
  case "memory_source_list": {
    const sources = listSources(activeMemoryDir, {
      query: a.query ? String(a.query) : undefined,
      source_type: a.source_type ? String(a.source_type) : undefined,
    });
    return toolResult(sources);
  }
  case "memory_claim_record": {
    const claim = recordClaim(activeMemoryDir, {
      claim: String(a.claim),
      confidence_tag: a.confidence_tag as any,
      source_ids: Array.isArray(a.source_ids) ? a.source_ids.map(String) : undefined,
      memory_ids: Array.isArray(a.memory_ids) ? a.memory_ids.map(String) : undefined,
      notes: a.notes ? String(a.notes) : undefined,
      verified: a.verified === true,
    });
    return toolResult(claim);
  }
  case "memory_claim_list": {
    const claims = listClaims(activeMemoryDir, {
      confidence_tag: a.confidence_tag ? String(a.confidence_tag) : undefined,
      query: a.query ? String(a.query) : undefined,
      verified: typeof a.verified === "boolean" ? a.verified : undefined,
    });
    return toolResult(claims);
  }
  case "memory_freeze_run": {
    const snapshot = freezeExecutionSnapshot({
      workspaceRoot: activeRoot,
      memoryDir: activeMemoryDir,
      task: String(a.task),
      taskFile: a.task_file ? String(a.task_file) : undefined,
      runId: a.run_id ? String(a.run_id) : undefined,
      store: activeStore,
    });
    return toolResult(snapshot);
  }
  case "memory_freeze_list": {
    const snapshots = listExecutionSnapshots(activeMemoryDir);
    return toolResult(snapshots);
  }
  case "memory_prompt_list": {
    const prompts = listPrompts(activeMemoryDir);
    return toolResult(prompts);
  }
  case "memory_prompt_get": {
    const prompt = getPrompt(activeMemoryDir, String(a.name));
    if (!prompt) return toolError(`Prompt template "${a.name}" not found`);
    return toolResult(prompt);
  }
  case "memory_prompt_run": {
    const rendered = renderPrompt(activeMemoryDir, String(a.name), (a.args as any) ?? {});
    return toolResult({ rendered });
  }
  case "memory_rollup": {
    const res = rollupTemporal(activeStore, {
      memoryDir: activeMemoryDir,
      period: (a.period as any) ?? "week",
      date: a.date ? String(a.date) : undefined,
      project: a.project ? String(a.project) : undefined,
    });
    return toolResult(res);
  }
  case "memory_loop_record": {
    const entry = recordIteration(activeMemoryDir, {
      iteration_index: Number(a.iteration_index) || 1,
      critic_verdict: String(a.critic_verdict) as any,
      largest_fix_identified: String(a.largest_fix_identified),
      test_results: String(a.test_results),
      diff_hash: a.diff_hash ? String(a.diff_hash) : undefined,
    });
    return toolResult(entry);
  }
  case "memory_loop_status": {
    const status = detectIterationStatus(activeMemoryDir);
    return toolResult(status);
  }
  case "memory_verify_strict": {
    const report = verifyStrictIntegrity(activeStore, activeMemoryDir, activeRoot, {
      maxCandidateDays: typeof a.max_candidate_days === "number" ? a.max_candidate_days : undefined,
    });
    return toolResult(report);
  }
  case "memory_feedback": {
    const updated = recordApplicationOutcome(activeStore, {
      memoryId: String(a.memory_id),
      success: Boolean(a.success),
      regression: a.regression === true,
      notes: a.notes ? String(a.notes) : undefined,
      actor: a.agent ? String(a.agent) : "agent",
    });
    return toolResult(updated);
  }
  case "memory_resolve_conflict": {
    const result = resolveConflict(activeStore, {
      winningId: String(a.winning_id),
      losingId: String(a.losing_id),
      strategy: a.strategy as "supersede" | "historical" | "reject" | "keep_both",
      reason: String(a.reason),
      actor: a.agent ? String(a.agent) : "user",
    });
    return toolResult(result);
  }
  case "memory_roi": {
    const report = computeMemoryRoi(activeStore, {
      project: a.project ? String(a.project) : undefined,
    });
    // #495: same object, both channels.
    return toolResultStructured(report);
  }
  case "memory_observe": {
    const obs = recordObservation(activeStore, {
      source: String(a.source) as any,
      project: String(a.project),
      raw: String(a.raw),
      summary: a.summary ? String(a.summary) : undefined,
      metadata: a.metadata ? (a.metadata as Record<string, any>) : undefined,
    });
    return toolResult(obs);
  }
  case "memory_distill_observations": {
    const result = distillObservationsToCandidates(activeStore, String(a.project));
    return toolResult(result);
  }
  case "memory_negative_capture": {
    const entry = recordNegativeLesson(activeStore, {
      project: String(a.project),
      title: String(a.title),
      failed_approach: String(a.failed_approach),
      failure_reason: String(a.failure_reason),
      alternative_recommended: a.alternative_recommended ? String(a.alternative_recommended) : undefined,
      reproduction_command: a.reproduction_command ? String(a.reproduction_command) : undefined,
      severity: a.severity as any,
      tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
      source: a.agent ? String(a.agent) : "agent",
    });
    return toolResult(entry);
  }
  case "memory_code_intel_status": {
    const workspaceDir = a.dir ? String(a.dir) : activeRoot;
    const available = await defaultRegistry.getAvailableProviders(workspaceDir);
    return toolResult({
      workspaceDir,
      availableProviders: available.map((p) => ({
        name: p.name,
        capabilities: p.getCapabilities(),
      })),
    });
  }
  case "memory_code_intel_symbols": {
    const workspaceDir = a.dir ? String(a.dir) : activeRoot;
    const symbols = await defaultRegistry.resolveSymbolsWithFallback(String(a.query), workspaceDir);
    return toolResult({ query: a.query, count: symbols.length, symbols });
  }
  case "memory_code_intel_blast_radius": {
    const workspaceDir = a.dir ? String(a.dir) : activeRoot;
    const blast = await defaultRegistry.getBlastRadiusWithFallback(String(a.target), workspaceDir);
    return toolResult(blast);
  }
  case "memory_enrich": {
    const entry = get(activeStore, String(a.id));
    if (!entry) return toolError(`memory ${a.id} not found`);
    const workspaceDir = a.dir ? String(a.dir) : activeRoot;
    const enriched = await enrichMemoryWithCodeIntel(activeStore, entry, workspaceDir);
    return toolResult(enriched);
  }
  case "memory_ranked_retrieval": {
    const results = await rankAndRetrieveMemories(activeStore, String(a.query), {
      project: a.project ? String(a.project) : undefined,
      tokenBudget: a.token_budget ? Number(a.token_budget) : undefined,
      activeFilePath: a.active_file_path ? String(a.active_file_path) : undefined,
      targetSymbol: a.target_symbol ? String(a.target_symbol) : undefined,
      limit: clampLimit(a.limit, 10, 100, 1),
    });
    return toolResult({
      query: a.query,
      count: results.length,
      results: results.map((r) => ({
        id: r.entry.id,
        title: r.entry.title,
        project: r.entry.project,
        type: r.entry.type,
        status: r.entry.status,
        temporal_mode: r.entry.temporal_mode,
        score: Number(r.score.toFixed(3)),
        factors: r.factors,
        content: r.entry.content,
      })),
    });
  }
  case "memory_compaction_check": {
    const evaluation = evaluateContextUsage(
      Number(a.used_tokens),
      a.max_tokens ? Number(a.max_tokens) : undefined,
    );
    return toolResult(evaluation);
  }
  case "memory_compact_handoff": {
    const result = generateSessionHandoff(
      activeMemoryDir,
      {
        highLevelGoal: String(a.high_level_goal),
        currentArchitecture: String(a.current_architecture),
        completedTasks: Array.isArray(a.completed_tasks) ? a.completed_tasks.map(String) : [],
        openTasks: Array.isArray(a.open_tasks) ? a.open_tasks.map(String) : [],
        nextConcreteTask: String(a.next_concrete_task),
        activeConstraints: Array.isArray(a.active_constraints) ? a.active_constraints.map(String) : undefined,
        decisionsMade: Array.isArray(a.decisions_made) ? a.decisions_made.map(String) : undefined,
      },
      {
        agent: a.agent ? String(a.agent) : undefined,
        sessionId: a.session_id ? String(a.session_id) : undefined,
        project: a.project ? String(a.project) : undefined,
      },
    );
    return toolResult(result);
  }
  case "memory_harvest_turn": {
    const harvested = harvestSessionMemories(
      activeStore,
      String(a.text),
      {
        project: String(a.project),
        actor: a.agent ? String(a.agent) : undefined,
      },
    );
    return toolResult({
      harvestedCount: harvested.length,
      memories: harvested,
    });
  }
  case "memory_evaluate_promotion": {
    const entry = get(activeStore, String(a.id));
    if (!entry) return toolError(`entry '${a.id}' not found`);
    const evaluation = evaluatePromotion(entry, { forceManual: Boolean(a.force_manual) });
    return toolResult(evaluation);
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
        return toolError(err.message || String(err));
      }
    }
    const result = promoteMemory(activeStore, String(a.id), {
      forceManual: Boolean(a.force_manual),
      customGeneralizedContent: a.generalized_content ? String(a.generalized_content) : undefined,
      actor: a.agent ? String(a.agent) : undefined,
    });
    return toolResult(result);
  }
  case "memory_flush_pending": {
    const result = flushPendingPromotions(activeStore, {
      sessionId: a.session_id ? String(a.session_id) : undefined,
      dryRun: Boolean(a.dry_run),
      actor: a.actor ? String(a.actor) : undefined,
    });
    return toolResult(result);
  }
  case "memory_curate": {
    try {
      const result = appendEvidence(
        activeStore,
        String(a.id),
        {
          type: a.type as any,
          source: a.source ? String(a.source) : undefined,
          excerpt: a.excerpt ? String(a.excerpt) : undefined,
          confidence: typeof a.confidence === "number" ? a.confidence : undefined,
        },
        {
          actor: a.source ? String(a.source) : "agent",
          applicationOutcome: a.outcome as any,
          autoEvaluate: a.auto_evaluate !== false,
        },
      );
      return toolResult(result);
    } catch (err: any) {
      return toolError(err.message || String(err));
    }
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
  case "memory_lifecycle_status": {
    let sweepResult = undefined;
    if (Boolean(a.sweep)) {
      const { autoArchiveSweep } = require("../promotion/archival.ts");
      sweepResult = autoArchiveSweep(activeStore);
    }
    const stats = getLifecycleStats(activeStore);
    // #495: `sweep` is absent unless a sweep ran, so the schema keeps it
    // optional rather than inventing a placeholder value here.
    return toolResultStructured({
      stats,
      sweep: sweepResult,
    });
  }
  case "memory_anchor_create": {
    const kind = (a.kind ? String(a.kind) : (a.symbol_name ? "symbol" : "file")) as any;
    const anchor = createCodeAnchor(activeRoot, {
      kind,
      filePath: String(a.file_path),
      basePath: a.base_path ? String(a.base_path) : undefined,
      symbolName: a.symbol_name ? String(a.symbol_name) : undefined,
      qualifiedName: a.qualified_name ? String(a.qualified_name) : undefined,
      providerMetadata: (a.provider_metadata && typeof a.provider_metadata === "object") ? a.provider_metadata as Record<string, any> : undefined,
    });
    // Kage-pattern trust gate: a hallucinated citation (orphaned anchor) is
    // refused with an explicit error so it can never enter storage.
    if (anchor.status === "orphaned") {
      return toolError(
        `Hallucinated citation rejected: ${anchor.file_path}${anchor.symbol_name ? `#${anchor.symbol_name}` : ""} does not exist in the workspace. Verify the file/symbol exists, then retry.`,
      );
    }
    const updatedEntry = attachAnchorToMemory(activeStore, String(a.memory_id), anchor, a.agent ? String(a.agent) : undefined);
    return toolResult({
      anchor,
      entry_id: updatedEntry.id,
      total_anchors: updatedEntry.anchors?.length || 0,
      verification: anchor.status === "drifted" ? "drifted: code body changed since memory was recorded" : "valid",
    });
  }
  case "memory_anchor_verify": {
    const entry = get(activeStore, String(a.memory_id));
    if (!entry) return toolError(`entry '${a.memory_id}' not found`);
    const anchors = entry.anchors || [];
    const results = anchors.map((anc) => verifyCodeAnchor(activeRoot, anc));
    return toolResult({
      entry_id: entry.id,
      anchors_count: anchors.length,
      verification: results,
    });
  }
  case "memory_anchor_audit": {
    // T-321: optional project scope filter.
    // T-406 fan-out: the requested name resolves case-insensitively to the
    // canonical store spelling; an unknown project is a loud tool error
    // naming what IS available — not a silent empty report.
    const requestedProject = a.project ? String(a.project).trim() || undefined : undefined;
    const canonicalProject = resolveProjectName(activeStore, requestedProject);
    if (requestedProject && canonicalProject === undefined) {
      return toolError(
        `no memories for project "${requestedProject}" — available: ${formatAvailable(activeStore)}`,
      );
    }
    const report = auditMemoryAnchors(activeStore, activeRoot, {
      project: canonicalProject,
    });
    return toolResult(report);
  }
  case "memory_adr_record": {
    const adrEntry = recordAdr(activeStore, activeRoot, {
      title: String(a.title),
      context_and_drivers: Array.isArray(a.context_and_drivers) ? a.context_and_drivers.map(String) : [],
      decision: String(a.decision),
      consequences: (a.consequences && typeof a.consequences === "object") ? a.consequences as any : {},
      options_considered: Array.isArray(a.options_considered) ? a.options_considered as any : undefined,
      affected_files: Array.isArray(a.affected_files) ? a.affected_files.map(String) : undefined,
      affected_symbols: Array.isArray(a.affected_symbols) ? a.affected_symbols.map(String) : undefined,
      supersedes: a.supersedes ? String(a.supersedes) : undefined,
      status: a.status as any,
      project: a.project ? String(a.project) : "architecture",
      tags: Array.isArray(a.tags) ? a.tags.map(String) : undefined,
      actor: a.agent ? String(a.agent) : undefined,
    });
    return toolResult({
      adr: adrEntry,
      adr_number: adrEntry.adr?.adr_number,
      id: adrEntry.id,
    });
  }
  case "memory_adr_list": {
    const adrs = listAdrs(activeStore, a.status as any);
    return toolResult({
      total: adrs.length,
      adrs: adrs.map((e) => ({
        id: e.id,
        adr_number: e.adr?.adr_number,
        title: e.title,
        status: e.adr?.status,
        decision: e.adr?.decision,
        updated_at: e.updated_at,
      })),
    });
  }
  case "memory_drift_audit": {
    // T-321: optional project scope filter.
    // T-406 fan-out: the requested name resolves case-insensitively to the
    // canonical store spelling; an unknown project is a loud tool error
    // naming what IS available — not a silent empty report.
    const requestedProject = a.project ? String(a.project).trim() || undefined : undefined;
    const canonicalProject = resolveProjectName(activeStore, requestedProject);
    if (requestedProject && canonicalProject === undefined) {
      return toolError(
        `no memories for project "${requestedProject}" — available: ${formatAvailable(activeStore)}`,
      );
    }
    const report = detectDocumentationCodeDrift(activeStore, activeRoot, {
      project: canonicalProject,
    });
    return toolResult(report);
  }
  case "memory_test_feedback": {
    // T-440: bind a real test run to the memories applied during the work.
    const command = typeof a.command === "string" ? a.command.trim() : "";
    if (!command) return toolError("memory_test_feedback requires command");
    const exitCode = typeof a.exit_code === "number" ? Math.trunc(a.exit_code) : Number.NaN;
    if (!Number.isInteger(exitCode)) return toolError("memory_test_feedback requires an integer exit_code");
    const project = a.project ? String(a.project) : undefined;
    const feedback = recordTestFeedback(
      activeStore,
      {
        command,
        exitCode,
        stdout: typeof a.stdout === "string" ? a.stdout : undefined,
        stderr: typeof a.stderr === "string" ? a.stderr : undefined,
      },
      {
        project,
        memoryIds: Array.isArray(a.memory_ids) ? a.memory_ids.map(String) : [],
        actor: a.actor ? String(a.actor) : "mcp",
        sessionId: a.session_id ? String(a.session_id) : undefined,
      },
    );
    const sentry = runRegressionSentry(activeStore, feedback.run.failures, { project, command });
    return toolResult({
      run: feedback.run,
      feedback: { updated: feedback.updated, skipped: feedback.skipped },
      sentry,
    });
  }
  default:
    return toolError(`unknown tool ${name}`);
  }
}

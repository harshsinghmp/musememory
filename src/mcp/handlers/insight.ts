/**
 * Insight / operations MCP tool handlers, extracted verbatim from
 * `src/mcp/dispatch.ts`.
 *
 * Sixth and final domain of the dispatch split (#610): the long tail of
 * operational, quality-feedback and code-intelligence cases — settings read and
 * write (`memory_settings_get`, `memory_settings_set`), prompt-context
 * compression (`memory_compress`), provenance sources and claims
 * (`memory_source_*`, `memory_claim_*`), execution freezes and prompt
 * templates (`memory_freeze_*`, `memory_prompt_*`), temporal rollups
 * (`memory_rollup`), the loop and strict-verify reports
 * (`memory_loop_*`, `memory_verify_strict`), the application-outcome and
 * conflict surface (`memory_feedback`, `memory_resolve_conflict`,
 * `memory_roi`, `memory_test_feedback`), the learning surface
 * (`memory_observe`, `memory_distill_observations`,
 * `memory_negative_capture`), code intelligence (`memory_code_intel_*`,
 * `memory_enrich`, `memory_ranked_retrieval`), compaction
 * (`memory_compaction_check`, `memory_compact_handoff`), promotion
 * (`memory_evaluate_promotion`, `memory_flush_pending`, `memory_curate`,
 * `memory_lifecycle_status`).
 *
 * Those are thirty-four dispatch cases. They share no prefix, so
 * `dispatchToolCall` claims them by an explicit name set
 * (`INSIGHT_TOOL_NAMES`) rather than a `startsWith` check — the same seam the
 * audit, lifecycle, retrieval and ingest domains use.
 *
 * Behaviour is identical, including the `unknown tool <name>` error an
 * unclaimed name still produces. Two specifiers inside the moved bodies stay
 * exactly as dynamic as they were, with only their relative depth adjusted for
 * this file's directory: `memory_compress` keeps
 * `await import("../../compress.ts")` and `memory_lifecycle_status` keeps
 * `require("../../promotion/archival.ts")`, so module load order is unchanged.
 * `memory_roi` and `memory_lifecycle_status` still answer on both channels via
 * `toolResultStructured`, and every argument coercion and error string is the
 * line that ran before the move.
 *
 * With this module there are no cases left in `src/mcp/dispatch.ts`: it is a
 * router plus the identical unknown-tool rejection.
 */
import { get } from "../../store.ts";
import { clampLimit } from "../../retrieval.ts";
import { getSettings, setSettings, getProjectSettings, setProjectSettings, containsAutoSaveTrue } from "../../settings.ts";
import { addSource, listSources } from "../../provenance.ts";
import { recordClaim, listClaims } from "../../claims.ts";
import { freezeExecutionSnapshot, listExecutionSnapshots } from "../../snapshot.ts";
import {
  recordApplicationOutcome,
  resolveConflict,
  computeMemoryRoi,
  recordTestFeedback,
} from "../../quality/index.ts";
import { runRegressionSentry } from "../../cognition/sentry.ts";
import {
  recordObservation,
  recordNegativeLesson,
  distillObservationsToCandidates,
} from "../../learning/index.ts";
import { defaultRegistry, enrichMemoryWithCodeIntel } from "../../intelligence/index.ts";
import { evaluateContextUsage, generateSessionHandoff } from "../../compaction/index.ts";
import {
  evaluatePromotion,
  appendEvidence,
  getLifecycleStats,
  flushPendingPromotions,
} from "../../promotion/index.ts";
import { listPrompts, getPrompt, renderPrompt } from "../../prompts.ts";
import { rollupTemporal } from "../../compounding/temporal.ts";
import { recordIteration, detectIterationStatus } from "../../iterations.ts";
import { verifyStrictIntegrity } from "../../verify.ts";
import { rankAndRetrieveMemories } from "../../retrieval/index.ts";
import { buildHitReceipts, resolveHitReceipt } from "../../retrieval/receipts.ts";
import { toolResult, toolResultStructured, toolError, parseRequiredId, type ToolResultLike } from "../tool-result.ts";
import type { DispatchContext } from "./context.ts";

/**
 * Every tool name this module claims.
 *
 * A `Set`, not a prefix: these names share no prefix, so the router asks
 * `INSIGHT_TOOL_NAMES.has(name)`. Pinned against the catalog by
 * `test/dispatch_insight_split.test.ts`: a tool added to one side and not the
 * other fails there rather than falling through to `unknown tool` at runtime.
 */
export const INSIGHT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "memory_settings_get",
  "memory_settings_set",
  "memory_compress",
  "memory_source_add",
  "memory_source_list",
  "memory_claim_record",
  "memory_claim_list",
  "memory_freeze_run",
  "memory_freeze_list",
  "memory_prompt_list",
  "memory_prompt_get",
  "memory_prompt_run",
  "memory_rollup",
  "memory_loop_record",
  "memory_loop_status",
  "memory_verify_strict",
  "memory_feedback",
  "memory_resolve_conflict",
  "memory_roi",
  "memory_observe",
  "memory_distill_observations",
  "memory_negative_capture",
  "memory_code_intel_status",
  "memory_code_intel_symbols",
  "memory_code_intel_blast_radius",
  "memory_enrich",
  "memory_ranked_retrieval",
  "memory_compaction_check",
  "memory_compact_handoff",
  "memory_evaluate_promotion",
  "memory_flush_pending",
  "memory_curate",
  "memory_lifecycle_status",
  "memory_test_feedback",
]);

export async function handleInsightTool(
  name: string,
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const { activeStore, activeMemoryDir, activeRoot } = ctx;
  const a = args;

  switch (name) {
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
    if (containsAutoSaveTrue(a.settings)) {
      return toolError("MCP tools cannot set autoSave to true; interactive TTY consent is required.");
    }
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
  case "memory_compress": {
    const { compressPromptContext } = await import("../../compress.ts");
    const text = String(a.text ?? "");
    const level = a.level === "aggressive" ? "aggressive" : "light";
    const result = compressPromptContext(text, { level });
    if (!text || !text.trim()) return toolResult(result);
    // T-601 / T-602: this is a shortened view, so it declares its contract and
    // keeps the original in the recovery buffer. The handle is returned as
    // `recovery` so a caller that wants the pre-formatting text can ask for it
    // with memory_more even though nothing was omitted at level 1 or 2.
    const { produceShortenedView } = await import("../../context/producers.ts");
    const produced = produceShortenedView(activeStore, {
      text,
      shown: result.compressed,
      source: "memory_compress",
      project: typeof a.project === "string" ? a.project : undefined,
      level: result.contract.level,
      kind: result.contract.level === 1 ? "formatting only" : "repeats only",
      kept: `kept ${result.compressedTokens} of ${result.originalTokens} tokens`,
      omitted: result.contract.omitted,
      declaredFormatting: result.contract.declaredFormatting,
    });
    return toolResult({
      ...result,
      note: produced.note,
      recovery: produced.handle ? { handle: produced.handle, tool: "memory_more" } : null,
    });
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
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const entry = get(activeStore, parsed.id);
    if (!entry) return toolError(`memory ${parsed.id} not found`);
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
    const receipts = buildHitReceipts(results, activeMemoryDir);
    return toolResult({
      query: a.query,
      count: results.length,
      results: results.map((r) => {
        const receipt = resolveHitReceipt(r, receipts);
        return {
          id: r.entry.id,
          title: r.entry.title,
          project: r.entry.project,
          type: r.entry.type,
          status: r.entry.status,
          temporal_mode: r.entry.temporal_mode,
          score: Number(r.score.toFixed(3)),
          factors: r.factors,
          content: r.entry.content,
          content_hash: receipt.content_hash,
          audit_seq: receipt.audit_seq,
          ...(receipt.merkle_proof ? { merkle_proof: receipt.merkle_proof } : {}),
        };
      }),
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
    const project = a.project ? String(a.project) : undefined;
    // T-608: store the pre-compaction payloads as originals and list their
    // handles in the handoff's `## Recoverable context` section, so a detail
    // the summary dropped can still be fetched back after compaction.
    const { produceShortenedView, SECRET_NO_COPY_NOTE } = await import(
      "../../context/producers.ts"
    );
    const recoverable: Array<{
      label: string;
      handle: string | null;
      tool?: string;
      note?: string;
    }> = [];
    const storePayload = (label: string, text: string) => {
      if (!text || !text.trim()) return;
      const produced = produceShortenedView(activeStore, {
        text,
        shown: "",
        source: "compaction_handoff",
        project,
        level: 3,
        kind: "pre-compaction",
        kept: "stored for recovery",
        omitted: { characters: text.length },
      });
      if (produced.handle) {
        recoverable.push({ label, handle: produced.handle, tool: "memory_more" });
      } else {
        recoverable.push({ label, handle: null, note: SECRET_NO_COPY_NOTE });
      }
    };
    if (typeof a.pre_compaction_context === "string") {
      storePayload("Full pre-compaction context", a.pre_compaction_context);
    }
    if (Array.isArray(a.tool_results)) {
      for (const item of a.tool_results) {
        if (!item || typeof item !== "object") continue;
        const record = item as Record<string, unknown>;
        storePayload(String(record.label ?? "Tool result"), String(record.text ?? ""));
      }
    }

    const sessionId = a.session_id ? String(a.session_id) : undefined;
    if (sessionId) {
      const { recordRerunCompaction } = await import("../../context/rerun.ts");
      recordRerunCompaction(activeStore, sessionId);
    }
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
        sessionId,
        project,
        recoverable,
      },
    );
    return toolResult(result);
  }
  case "memory_evaluate_promotion": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const entry = get(activeStore, parsed.id);
    if (!entry) return toolError(`entry '${parsed.id}' not found`);
    const evaluation = evaluatePromotion(entry, { forceManual: Boolean(a.force_manual) });
    return toolResult(evaluation);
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
  case "memory_lifecycle_status": {
    let sweepResult = undefined;
    if (Boolean(a.sweep)) {
      const { autoArchiveSweep } = require("../../promotion/archival.ts");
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
    // Same wording the dispatcher produced before the split: an unclaimed
    // insight name is an unknown tool, not a silent success.
    return toolError(`unknown tool ${name}`);
  }
}

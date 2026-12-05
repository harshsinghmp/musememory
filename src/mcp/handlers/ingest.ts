/**
 * Ingest, import, export and lifecycle-alias MCP tool handlers, extracted
 * verbatim from `src/mcp/dispatch.ts`.
 *
 * Fifth domain of the dispatch split (#610): the cases that bring memories in
 * and take them out, plus the entry operations that sit beside the ingest
 * pipeline — agent/transcript harvesting (`memory_harvest`,
 * `memory_import_transcript`, `memory_harvest_turn`), snapshot export/import
 * (`memory_export`, `memory_import`), the `memory_lifecycle` verb switch
 * (`change`, `end`, `correct`, `revert`, `forget`), the disputed-entry
 * `confirm_fix` resolution, `record_session`, store validation
 * (`memory_validate`) and the read-only inspection surface that belongs with
 * ingest: `memory_core`, `memory_trace`, `memory_loops`, `memory_distill`,
 * `memory_distill_route` and `memory_verify`.
 *
 * Those are fifteen dispatch cases. Five of the names in the extraction brief —
 * `change`, `end`, `correct`, `revert`, `forget` — are not cases: they are the
 * nested `switch (verb)` labels inside the single `memory_lifecycle` case, and
 * they moved byte for byte with that case body. The claimed set therefore holds
 * the fifteen routable tool names, not twenty: a name that is not in the
 * catalog must not be claimed by a domain module, or a later catalog tool with
 * one of those spellings would silently route here.
 *
 * These names share no prefix, so `dispatchToolCall` claims them by an explicit
 * name set (`INGEST_TOOL_NAMES`) rather than a `startsWith` check — the same
 * seam the audit, lifecycle and retrieval domains use.
 *
 * Behaviour is identical, including the `unknown tool <name>` error an
 * unclaimed name still produces. `memory_harvest`'s `await import("../../harvester.ts")`
 * stays dynamic so module load order is unchanged.
 *
 * Everything else (the non-ingest cases) moved on to its own domain module in
 * the rest of the #610 split; `src/mcp/dispatch.ts` is a router with no cases.
 */
import {
  get,
  save,
  confirm,
  harvestMemories,
  change,
  end,
  correct,
  revert,
  forget,
} from "../../store.ts";
import { traceGraph } from "../../trace.ts";
import { collectLoops } from "../../loops.ts";
import { distillSkills } from "../../distill.ts";
import { verifyEntry } from "../../verify.ts";
import { recordSessionStart } from "../../sessions.ts";
import { validateStore } from "../../schema.ts";
import { importTranscript } from "../../harvest.ts";
import { exportSnapshot, importSnapshot } from "../../snapshot.ts";
import { CORE_TIERS, readCore, setCore, removeCore, type CoreTier } from "../../core.ts";
import { runDistillRouter } from "../../cognition/index.ts";
import { harvestSessionMemories } from "../../compaction/index.ts";
import type { MemoryEntry } from "../../types.ts";
import { toolResult, toolError, parseRequiredId, type ToolResultLike } from "../tool-result.ts";
import type { DispatchContext } from "./context.ts";

/**
 * Every tool name this module claims.
 *
 * A `Set`, not a prefix: these names share no prefix, so the router asks
 * `INGEST_TOOL_NAMES.has(name)`. Pinned against the catalog by
 * `test/dispatch_ingest_split.test.ts`: a tool added to one side and not the
 * other fails there rather than falling through to `unknown tool` at runtime.
 * The five `memory_lifecycle` verbs (`change`, `end`, `correct`, `revert`,
 * `forget`) are deliberately absent — they are nested labels inside that one
 * case, not tools, and the test asserts they stay unclaimed.
 */
export const INGEST_TOOL_NAMES: ReadonlySet<string> = new Set([
  "memory_harvest",
  "memory_import_transcript",
  "memory_lifecycle",
  "memory_export",
  "memory_import",
  "confirm_fix",
  "record_session",
  "memory_validate",
  "memory_core",
  "memory_trace",
  "memory_loops",
  "memory_distill",
  "memory_distill_route",
  "memory_verify",
  "memory_harvest_turn",
]);

export async function handleIngestTool(
  name: string,
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const { activeStore, activeMemoryDir, activeRoot } = ctx;
  const a = args;

  switch (name) {
  case "memory_harvest": {
    const isAll = a.all === true;
    const isAuto = a.auto === true;

    if (isAll || isAuto) {
      const { harvestAllAgentTranscripts } = await import("../../harvester.ts");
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
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const entry = get(activeStore, parsed.id);
    if (!entry) return toolError(`no entry with id ${parsed.id}`);
    if (entry.status !== "disputed") return toolError(`entry ${parsed.id} is not disputed`);
    const updated = confirm(activeStore, entry.id);
    if (!updated) return toolError(`no entry with id ${parsed.id}`);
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
  case "memory_trace": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const node = traceGraph(activeStore, parsed.id, typeof a.depth === "number" ? a.depth : 5);
    if (!node) return toolError(`no entry with id ${parsed.id}`);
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
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const result = await verifyEntry(activeStore, activeRoot, activeMemoryDir, parsed.id, {
      timeout: typeof a.timeout === "number" ? a.timeout : undefined,
    });
    if (!result.ok) return toolError(result.message);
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
  default:
    // Same wording the dispatcher produced before the split: an unclaimed
    // ingest name is an unknown tool, not a silent success.
    return toolError(`unknown tool ${name}`);
  }
}

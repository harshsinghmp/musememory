/**
 * Retrieval, context and knowledge-read MCP tool handlers, extracted verbatim
 * from `src/mcp/dispatch.ts`.
 *
 * Fourth domain of the dispatch split (#610): the read surface — direct entry
 * reads, prompt-context assembly, session checkpoints, CURRENT.md constraints,
 * recall/search (including the temporal branch), graph status/index, provider
 * and agent detection, connect/migrate, the user profile, transcript search,
 * the tree/wiki/entity read paths and the PageIndex tools.
 *
 * These names share no prefix, so `dispatchToolCall` claims them by an explicit
 * name set (`RETRIEVAL_TOOL_NAMES`) rather than a `startsWith` check — the same
 * seam the audit and lifecycle domains use.
 *
 * Behaviour is identical, including the `unknown tool <name>` error an
 * unclaimed name still produces. Two groups stay fall-through labels on a
 * shared body: `memory_current` / `memory_get_constraints` /
 * `memory_set_constraints`, and `memory_recall` / `search`.
 *
 * Everything else (the non-retrieval cases) moved on to its own domain module in
 * the rest of the #610 split; `src/mcp/dispatch.ts` is a router with no cases.
 */
import { basename } from "node:path";
import { getGlobalMemoryDir } from "../../root.ts";
import { get, propose } from "../../store.ts";
import { formatPromptContext, clampLimit } from "../../retrieval.ts";
import { setCurrent, syncConstraints, updateSessionHandoff } from "../../governor.ts";
import { getGraphStatus, indexGraph } from "../../graph.ts";
import { searchTranscriptWithBookends } from "../../transcript.ts";
import { getUserProfile, setUserProfile } from "../../user.ts";
import { detectProviders, runMigration } from "../../migrator/index.ts";
import { detectAgents } from "../../agents/detect.ts";
import { connectAgent } from "../../connect.ts";
import {
  RetrievalEngine,
  buildTreeIndex,
  loadTreeIndex,
  searchTree,
  queryTieredContext,
  type RetrievalTier,
} from "../../retrieval/index.ts";
import { compileWiki, listWikiPages, getWikiPage } from "../../wiki/index.ts";
import { loadEntities, findEntity, findRelatedEntities } from "../../entities/index.ts";
import { buildPageIndex, searchPageIndex, loadPageIndex, deletePageIndex } from "../../pageindex/index.ts";
import { recordRetrievals } from "../../quality/index.ts";
import { recoverOriginal } from "../../context/recover.ts";
import { queryOriginal } from "../../context/query.ts";
import { evaluateCommandPreflight, formatCommandPreflight } from "../../hooks/command_guard.ts";
import { focusScoredEntries } from "../../context/focus.ts";
import { applySharedBudgetToEntries } from "../../context/shared.ts";
import { produceSharedBudgetView, sharedBudgetPayload } from "../../context/producers.ts";
import { ANNOTATED_TOOL_CATALOG } from "../annotations.ts";
import type { MemoryEntry } from "../../types.ts";
import type { ScoredEntry } from "../../retrieval/contracts.ts";
import { serializeScoredHitsWithReceipts, type SerializeHitsOptions } from "../../retrieval/receipts.ts";
import { toolResult, toolResultStructured, toolError, parseRequiredId, type ToolResultLike } from "../tool-result.ts";
import type { DispatchContext } from "./context.ts";

function serializeScoredEntries(
  entries: ScoredEntry[],
  memoryDir?: string,
  options?: SerializeHitsOptions,
): Array<Record<string, unknown>> {
  return serializeScoredHitsWithReceipts(entries, memoryDir, options);
}

/**
 * Every tool name this module claims.
 *
 * A `Set`, not a prefix: these names share no prefix, so the router asks
 * `RETRIEVAL_TOOL_NAMES.has(name)`. Pinned against the catalog by
 * `test/dispatch_retrieval_split.test.ts`: a tool added to one side and not the
 * other fails there rather than falling through to `unknown tool` at runtime.
 */
export const RETRIEVAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  "memory_read",
  "get_context",
  "memory_checkpoint",
  "memory_current",
  "memory_get_constraints",
  "memory_set_constraints",
  "memory_recall",
  "search",
  "graph_status",
  "graph_index",
  "memory_detect_providers",
  "memory_detect_agents",
  "memory_connect",
  "memory_migrate",
  "memory_get_user_profile",
  "memory_set_user_profile",
  "memory_search_transcripts",
  "memory_tree_search",
  "memory_wiki_get",
  "memory_wiki_search",
  "memory_wiki_compile",
  "memory_entities_get",
  "memory_entities_search",
  "memory_pageindex_index",
  "memory_pageindex_search",
  "memory_pageindex_import",
  "memory_disconnect_pageindex",
  "memory_more",
  "memory_query",
  "memory_preflight",
  "memory_describe",
]);

export async function handleRetrievalTool(
  name: string,
  args: Record<string, unknown>,
  ctx: DispatchContext,
): Promise<ToolResultLike> {
  const { activeStore, activeMemoryDir, activeRoot, enqueueWrites } = ctx;
  const a = args;

  switch (name) {
  case "memory_read": {
    const parsed = parseRequiredId(a.id);
    if (!parsed.ok) return parsed.error;
    const entry = get(activeStore, parsed.id);
    if (!entry) return toolError(`no entry with id ${parsed.id}`);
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
          includeExpired: a.include_expired === true,
          minVeracity: a.min_veracity as any,
          keep: typeof a.keep === "number" ? a.keep : undefined,
          focus: a.focus ? String(a.focus) : undefined,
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
          includeExpired: a.include_expired === true,
          minVeracity: a.min_veracity as any,
          keep: typeof a.keep === "number" ? a.keep : undefined,
          focus: a.focus ? String(a.focus) : undefined,
        });

    const resultIds = formatted.entries
      .map((e) => e.entry.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);

    // Record Hebbian co-activation on retrieved memory units (SOW-204)
    if (resultIds.length >= 2 && activeMemoryDir) {
      try {
        const { recordCoActivation } = await import("../../plasticity.ts");
        deferredWrites.push(() => recordCoActivation(resultIds, activeMemoryDir));
      } catch {}
    }

    // T-028: Record retrievals to update utility stats and salience
    if (resultIds.length > 0) {
      deferredWrites.push(() => recordRetrievals(activeStore, resultIds));
    }

    // Auto-harvest recent agent transcripts (deferred: transcript crawl -> import -> propose -> save)
    if (activeMemoryDir) {
      try {
        const { harvestAllAgentTranscripts } = await import("../../harvester.ts");
        deferredWrites.push(() => {
          harvestAllAgentTranscripts(activeStore, { memoryDir: activeMemoryDir, maxFiles: 3 });
        });
      } catch {}
    }

    let finalMarkdown = formatted.markdown;
    if (a.compress === true) {
      const { compressPromptContext } = await import("../../compress.ts");
      const { produceShortenedView } = await import("../../context/producers.ts");
      const compressed = compressPromptContext(finalMarkdown);
      // T-601: a compressed get_context view declares its contract in the
      // markdown so the reader can tell formatting-only from lossy and knows
      // where the original lives.
      const produced = produceShortenedView(activeStore, {
        text: finalMarkdown,
        shown: compressed.compressed,
        source: "get_context",
        project: a.project ? String(a.project) : undefined,
        level: compressed.contract.level,
        kind: "formatting only",
        kept: `kept ${compressed.compressedTokens} of ${compressed.originalTokens} tokens`,
        omitted: compressed.contract.omitted,
        declaredFormatting: compressed.contract.declaredFormatting,
      });
      finalMarkdown = `${compressed.compressed}\n\n${produced.note}`;
    }

    enqueueWrites(deferredWrites);

    // T-610: when `keep` is supplied, the structured entries carry the same
    // focused bodies as the markdown (receipts still hash the stored original).
    const keepOpt = typeof a.keep === "number" ? a.keep : undefined;
    const focusText = a.focus ? String(a.focus) : queryStr;
    const responseEntries = focusScoredEntries(formatted.entries, focusText, keepOpt);
    const responseUndetermined = formatted.undetermined
      ? focusScoredEntries(formatted.undetermined, focusText, keepOpt)
      : undefined;

    // #495: one object, two channels. `toolResultStructured` serialises this
    // payload into `content[0].text` exactly as `toolResult` did before, and
    // returns the same object as `structuredContent`, so the typed result and
    // the text block can never drift apart.
    return toolResultStructured({
      markdown: finalMarkdown,
      entries: serializeScoredEntries(responseEntries, activeMemoryDir),
      total_tokens_used: formatted.totalTokensUsed,
      constraints: formatted.constraints,
      user_profile: formatted.userProfile,
      stale: formatted.stale ?? false,
      from_cache: formatted.fromCache ?? false,
      mode: formatted.mode,
      no_confident_match: formatted.no_confident_match,
      as_of: formatted.as_of,
      undetermined: responseUndetermined
        ? serializeScoredEntries(responseUndetermined, activeMemoryDir)
        : undefined,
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
    const keep = typeof a.keep === "number" ? a.keep : undefined;
    const focus = a.focus ? String(a.focus) : String(a.query ?? "");
    const explain = a.explain === true;
    const truncationMethod =
      a.shared_budget === true ? "shared_budget" : keep !== undefined && keep < 1 ? "focus" : undefined;
    const buildExplainOpts = (hits: ScoredEntry[]): SerializeHitsOptions | undefined => {
      if (!explain) return undefined;
      const originalContentById = new Map<string, string>();
      for (const hit of hits) {
        originalContentById.set(hit.entry.id, typeof hit.entry.content === "string" ? hit.entry.content : "");
      }
      return { originalContentById, truncationMethod };
    };
    if (a.at_time) {
      const res = RetrievalEngine.searchTemporal(activeStore, activeMemoryDir, String(a.query), String(a.at_time), {
        project: a.project ? String(a.project) : undefined,
        limit: clampLimit(a.limit, 10, 100, 1),
        tokenBudget: typeof a.token_budget === "number" ? a.token_budget : undefined,
        includeSuperseded: a.include_superseded === true,
        includeExpired: a.include_expired === true,
        type: a.type ? String(a.type) : undefined,
        status: a.status ? String(a.status) : undefined,
        verified: a.verified === true,
        minVeracity: a.min_veracity as any,
        // Issue #502: opt-in only — absent means the full-store scan.
        prefilter: a.prefilter === true,
        explain,
      });
      if (res.results.length > 0) {
        const ids = res.results.map((r) => r.entry.id);
        enqueueWrites([() => recordRetrievals(activeStore, ids)]);
      }
      const explainOpts = buildExplainOpts(res.results);
      const sharedView =
        a.shared_budget === true
          ? produceSharedBudgetView(
              activeStore,
              res.results.map((r) => ({ id: r.entry.id, content: r.entry.content ?? "" })),
              focus,
              {
                keep,
                tokenBudget: typeof a.token_budget === "number" ? a.token_budget : undefined,
                source: name,
                project: a.project ? String(a.project) : undefined,
                about: focus,
              },
            )
          : null;
      const focusedResults = sharedView
        ? applySharedBudgetToEntries(res.results, sharedView.selection)
        : focusScoredEntries(res.results, focus, keep);
      // #495: the `at_time` branch returns the same object shape minus
      // `withheld`, so it shares the search output schema.
      return toolResultStructured({
        results: serializeScoredEntries(focusedResults, activeMemoryDir, explainOpts),
        source: res.mode,
        stale: res.stale ?? false,
        from_cache: res.fromCache ?? false,
        total_tokens_used: res.totalTokensUsed,
        explanation: res.explanation,
        mode: res.confidence_mode ?? (res.no_confident_match ? "no_confident_match" : "confident_match"),
        no_confident_match: res.no_confident_match ?? false,
        ...(res.abstention_reason ? { abstention_reason: res.abstention_reason } : {}),
        ...(res.message ? { message: res.message } : {}),
        as_of: res.as_of,
        undetermined: res.undetermined ? serializeScoredEntries(res.undetermined, activeMemoryDir) : undefined,
        ...(sharedView ? { shared_budget: sharedBudgetPayload(sharedView) } : {}),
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
      includeExpired: a.include_expired === true,
      type: a.type ? String(a.type) : undefined,
      status: a.status ? String(a.status) : undefined,
      verified: a.verified === true,
      as_of: a.as_of ? String(a.as_of) : undefined,
      minVeracity: a.min_veracity as any,
      // Issue #502: opt-in only — absent means the full-store scan.
      prefilter: a.prefilter === true,
      explain,
    });
    // T-028: Record retrievals to update utility stats and salience
    if (res.results.length > 0) {
      const ids = res.results.map((r) => r.entry.id);
      enqueueWrites([() => recordRetrievals(activeStore, ids)]);
    }

    const explainOpts = buildExplainOpts(res.results);
    const sharedView =
      a.shared_budget === true
        ? produceSharedBudgetView(
            activeStore,
            res.results.map((r) => ({ id: r.entry.id, content: r.entry.content ?? "" })),
            focus,
            {
              keep,
              tokenBudget: typeof a.token_budget === "number" ? a.token_budget : undefined,
              source: name,
              project: a.project ? String(a.project) : undefined,
              about: focus,
            },
          )
        : null;
    const focusedResults = sharedView
      ? applySharedBudgetToEntries(res.results, sharedView.selection)
      : focusScoredEntries(res.results, focus, keep);
    // #495: the full-store branch also reports the memories the trust gates
    // withheld; `withheld` is optional in the output schema for exactly this
    // reason (the `at_time` branch above does not set it).
    return toolResultStructured({
      results: serializeScoredEntries(focusedResults, activeMemoryDir, explainOpts),
      source: res.mode,
      stale: res.stale ?? false,
      from_cache: res.fromCache ?? false,
      total_tokens_used: res.totalTokensUsed,
      explanation: res.explanation,
      mode: res.confidence_mode ?? (res.no_confident_match ? "no_confident_match" : "confident_match"),
      no_confident_match: res.no_confident_match ?? false,
      ...(res.abstention_reason ? { abstention_reason: res.abstention_reason } : {}),
      ...(res.message ? { message: res.message } : {}),
      as_of: res.as_of,
      undetermined: res.undetermined ? serializeScoredEntries(res.undetermined, activeMemoryDir) : undefined,
      withheld: res.withheld,
      ...(sharedView ? { shared_budget: sharedBudgetPayload(sharedView) } : {}),
    });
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
  // T-603: recover part of a shortened output by handle. Read-only: paging,
  // grep with context, `about` over paragraphs the view did not show, and
  // structured JSON access. The rendering is text, not JSON, so the content
  // block carries it directly.
  case "memory_more": {
    const num = (v: unknown): number | undefined =>
      v === undefined || v === null || v === "" ? undefined : Number(v);
    const result = recoverOriginal(activeStore, {
      handle: String(a.handle ?? ""),
      start_line: num(a.start_line),
      max_lines: num(a.max_lines),
      grep: a.grep !== undefined && a.grep !== null ? String(a.grep) : undefined,
      about: a.about !== undefined && a.about !== null ? String(a.about) : undefined,
      item: num(a.item),
      record: a.record !== undefined && a.record !== null ? String(a.record) : undefined,
      field:
        a.field === undefined || a.field === null
          ? undefined
          : typeof a.field === "string"
            ? a.field === "true" || a.field === ""
              ? true
              : a.field
            : true,
      path: a.path !== undefined && a.path !== null ? String(a.path) : undefined,
    });
    if (!result.ok) return toolError(result.error ?? "could not recover original");
    return { content: [{ type: "text", text: result.text }] };
  }
  // T-613: full catalog entry for one tool, so a client running with lazy
  // tool descriptions can fetch the real schema on demand.
  case "memory_describe": {
    const toolName = String(a.tool ?? "");
    const entry = ANNOTATED_TOOL_CATALOG.find((tool) => tool.name === toolName);
    if (!entry) return toolError(`unknown tool ${toolName}`);
    return toolResult(entry);
  }
  case "memory_query": {
    const result = queryOriginal(activeStore, {
      handle: String(a.handle ?? ""),
      sql: a.sql !== undefined && a.sql !== null ? String(a.sql) : undefined,
    });
    if (!result.ok) return toolError(result.error ?? "query failed");
    return { content: [{ type: "text", text: result.text }] };
  }
  case "memory_preflight": {
    const command = String(a.command ?? "");
    const result = evaluateCommandPreflight(activeStore, command, {
      agent: a.agent !== undefined && a.agent !== null ? String(a.agent) : "mcp",
    });
    return toolResult({
      ...result,
      summary: formatCommandPreflight(result),
    });
  }
  default:
    // Same wording the dispatcher produced before the split: an unclaimed
    // retrieval name is an unknown tool, not a silent success.
    return toolError(`unknown tool ${name}`);
  }
}

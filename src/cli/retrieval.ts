import { preflightContext, DEFAULT_TOKEN_BUDGET } from "../hooks/preflight.ts";
import { evaluateCommandPreflight, formatCommandPreflight } from "../hooks/command_guard.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { queryContext, formatPromptContext, isExpired, VERACITY_RANK_WEIGHTS, type DisclosureDepth } from "../retrieval.ts";
import { queryTieredContext, type RetrievalTier } from "../retrieval/tiered.ts";
import { hybridSearch } from "../vector.ts";
import { searchTree, buildTreeIndex, loadTreeIndex } from "../retrieval/index.ts";
import { importTranscript } from "../harvest.ts";
import { harvestMemories } from "../store.ts";
import { installGitHook, harvestAuto } from "../hook.ts";
import { searchTranscriptWithBookends } from "../transcript.ts";
import { DEFAULT_CONTEXT_LIMIT, type VeracityClass } from "../types.ts";
import { resolveAgentFile, parseAgentMemoryContract } from "../agentcontract.ts";
import { askMemoryQuestion } from "../intelligence/workflows.ts";
import { buildHitReceipts, resolveHitReceipt, serializeScoredHitsWithReceipts, type SerializeHitsOptions } from "../retrieval/receipts.ts";
import { buildIndexExplain, finalizeHitExplain, formatHitExplain } from "../retrieval/explain.ts";
import {
  INSUFFICIENT_EVIDENCE_REASON,
  INSUFFICIENT_EVIDENCE_TEXT,
} from "../retrieval/search_abstention.ts";
import { focusScoredEntries } from "../context/focus.ts";
import { applySharedBudgetToEntries } from "../context/shared.ts";
import { produceSharedBudgetView, sharedBudgetPayload } from "../context/producers.ts";
import { requireRoot, printEntry, usageError, fail, type ParsedArgs } from "./shared.ts";

function buildExplainSerializeOptions(
  explain: boolean,
  results: Array<{ entry: { id: string; content?: string } }>,
  truncationMethod?: string,
): SerializeHitsOptions | undefined {
  if (!explain) return undefined;
  const originalContentById = new Map<string, string>();
  for (const r of results) {
    originalContentById.set(r.entry.id, typeof r.entry.content === "string" ? r.entry.content : "");
  }
  return { originalContentById, truncationMethod };
}

function truncationMethodFor(shared: boolean, keep?: number): string | undefined {
  if (shared) return "shared_budget";
  if (keep !== undefined && keep < 1) return "focus";
  return undefined;
}

/** T-610 + T-611: parse `--keep` (0 < keep <= 1), `--focus` and `--shared-budget`. */
function parseFocusFlags(flags: Record<string, string>): {
  keep?: number;
  focus?: string;
  sharedBudget: boolean;
  error?: string;
} {
  let keep: number | undefined;
  if (flags["keep"] !== undefined) {
    const numeric = Number(flags["keep"]);
    if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 1) {
      return { error: "--keep must be a number greater than 0 and at most 1", sharedBudget: false };
    }
    keep = numeric;
  }
  return {
    keep,
    focus: flags["focus"],
    sharedBudget: flags["shared-budget"] === "true",
  };
}

function applySharedBudget<
  T extends { entry: { id: string; content: string; content_hash?: string } },
>(
  ctx: { store: Parameters<typeof produceSharedBudgetView>[0] },
  results: T[],
  focus: string,
  opts: { keep?: number; tokenBudget?: number; source: string; project?: string },
) {
  const view = produceSharedBudgetView(
    ctx.store,
    results.map((r) => ({ id: r.entry.id, content: r.entry.content ?? "" })),
    focus,
    {
      keep: opts.keep,
      tokenBudget: opts.tokenBudget,
      source: opts.source,
      project: opts.project,
      about: focus,
    },
  );
  return { view, results: applySharedBudgetToEntries(results, view.selection) };
}

export async function handleContextCommand({ positional, flags }: ParsedArgs): Promise<number> {
  // SOW-106: resolve agent memory contract before requireRoot so scope=global can flip the flag.
  let agentTypes: string[] | undefined;
  let agentTags: string[] | undefined;
  if (flags["for-agent"]) {
    const file = resolveAgentFile(flags["for-agent"], flags["dir"] ?? process.cwd());
    if (!file) return usageError(`--for-agent: cannot resolve agent '${flags["for-agent"]}'`);
    const contract = parseAgentMemoryContract(readFileSync(file, "utf8"));
    if (contract) {
      agentTypes = contract.types;
      agentTags = contract.tags;
      if (contract.scope === "global") flags["global"] = "true";
    }
  }
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const limit = parseInt(flags["limit"] ?? String(DEFAULT_CONTEXT_LIMIT), 10) || DEFAULT_CONTEXT_LIMIT;
  const tokenBudget = flags["token-budget"] ? parseInt(flags["token-budget"], 10) : undefined;
  const focusFlags = parseFocusFlags(flags);
  if (focusFlags.error) return usageError(focusFlags.error);
  const query = positional[0] ?? "";
  const focus = focusFlags.focus ?? query;
  const includeExpired = flags["expired"] === "true" || flags["include-expired"] === "true";
  const asOf = flags["as-of"];
  let expiryClock = Date.now();
  if (asOf !== undefined) {
    const parsed = Date.parse(asOf);
    if (Number.isNaN(parsed)) {
      return usageError("--as-of must be a valid timestamp");
    }
    expiryClock = parsed;
  }
  const depth = flags["depth"] as DisclosureDepth | undefined;
  if (depth && depth !== "L1" && depth !== "L2" && depth !== "L3") {
    return usageError("--depth must be one of L1|L2|L3");
  }
  if (flags["tier"] !== undefined) {
    const tierNum = parseInt(flags["tier"], 10) as RetrievalTier;
    if (tierNum !== 0 && tierNum !== 1 && tierNum !== 2) {
      return usageError("--tier must be 0, 1, or 2");
    }
    const tiered = queryTieredContext(ctx.store, ctx.memoryDir, query, {
      limit,
      tokenBudget: tokenBudget ?? (flags["budget"] ? parseInt(flags["budget"], 10) : undefined),
      project: flags["project"],
      includeSuperseded: false,
      includeExpired,
      as_of: asOf,
      type: flags["type"],
      types: agentTypes,
      tags: agentTags,
      status: flags["status"],
      verified: flags["verified"] === "true",
      tier: tierNum,
      keep: focusFlags.keep,
      focus: focusFlags.focus,
    });
    console.log(tiered.markdown);
    return 0;
  }
  if (depth) {
    // Progressive disclosure: render the tiered prompt-injection block
    const formatted = formatPromptContext(ctx.store, ctx.memoryDir, query, {
      limit,
      tokenBudget,
      project: flags["project"],
      includeSuperseded: false,
      includeExpired,
      as_of: asOf,
      type: flags["type"],
      types: agentTypes,
      tags: agentTags,
      status: flags["status"],
      verified: flags["verified"] === "true",
      depth,
      keep: focusFlags.keep,
      focus: focusFlags.focus,
    });
    console.log(formatted.markdown);
    return 0;
  }
  const res = queryContext(ctx.store, query, {
    limit,
    tokenBudget,
    project: flags["project"],
    includeSuperseded: false,
    includeExpired,
    as_of: asOf,
    type: flags["type"],
    types: agentTypes,
    tags: agentTags,
    status: flags["status"],
    verified: flags["verified"] === "true",
  });
  const focusedResults = focusScoredEntries(res.results, focus, focusFlags.keep);
  if (flags["json"] === "true") {
    console.log(
      JSON.stringify(
        {
          entries: serializeScoredHitsWithReceipts(focusedResults, ctx.memoryDir),
          source: res.source,
          stale: res.stale,
          total_tokens_used: res.totalTokensUsed ?? 0,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  const receipts = buildHitReceipts(focusedResults, ctx.memoryDir);
  for (const r of focusedResults) printEntry(r.entry, false, expiryClock, resolveHitReceipt(r, receipts));
  return 0;
}

export async function handleSearchCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  if (positional.length === 0) return usageError("search requires a query");
  const focusFlags = parseFocusFlags(flags);
  if (focusFlags.error) return usageError(focusFlags.error);
  const focus = focusFlags.focus ?? positional[0];
  const explain = flags["explain"] === "true";
  const limit = parseInt(flags["limit"] ?? "10", 10) || 10;
  const tokenBudget = flags["token-budget"] ? parseInt(flags["token-budget"], 10) : undefined;
  const includeExpired = flags["expired"] === "true" || flags["include-expired"] === "true";
  const asOf = flags["as-of"];
  let expiryClock = Date.now();
  if (asOf !== undefined) {
    const parsed = Date.parse(asOf);
    if (Number.isNaN(parsed)) {
      return usageError("--as-of must be a valid timestamp");
    }
    expiryClock = parsed;
  }

  // Tree-indexed retrieval path
  if (flags["tree"] === "true" && asOf === undefined) {
    let index = loadTreeIndex(ctx.memoryDir);
    if (!index) {
      console.log("no tree index found — building tree index now");
      index = buildTreeIndex(ctx.store, ctx.memoryDir);
    }
    const treeRes = searchTree(index, {
      query: positional[0],
      project: flags["project"],
      type: flags["type"] as any,
      maxNodes: limit,
      tokenBudget,
      disclosureDepth: (flags["depth"] as any) || "L2",
    });
    for (let i = 0; i < treeRes.nodes.length; i++) {
      const r = treeRes.nodes[i]!;
      console.log(`- [score=${r.score.toFixed(3)}] ${r.node.title} (${r.node.project})`);
      if (r.node.summary) console.log(`  ${r.node.summary}`);
      if (explain) {
        const stubEntry = {
          id: r.node.memoryIds[0] ?? r.node.id,
          title: r.node.title,
          content: r.node.summary ?? "",
          project: r.node.project,
          status: "unknown" as any,
          created_at: "",
          updated_at: "",
        };
        const hitExplain = buildIndexExplain({
          scorer: "tree_index",
          entry: stubEntry,
          score: r.score,
          evidence: `tree shard score (depth=${flags["depth"] || "L2"})`,
        });
        console.log(formatHitExplain(hitExplain, i + 1));
      }
    }
    console.log(`source=tree-index count=${treeRes.nodes.length} tokens=${treeRes.tokensUsed}`);
    return 0;
  }

  // Hybrid vector+BM25 path (requires a built index)
  if (flags["hybrid"] === "true" && asOf === undefined) {
    // Issue #498: `--hybrid` applies the same recall-time freshness gate AND the
    // same trust/veracity/revalidation gates as `get_context`. The workspace root
    // is the one the CLI resolved, not the store's parent, so cited paths resolve
    // exactly as they did at write time.
    const minVeracityFlag = flags["min-veracity"];
    let minVeracity: number | VeracityClass | undefined;
    if (minVeracityFlag !== undefined) {
      const numeric = Number(minVeracityFlag);
      if (minVeracityFlag.trim() !== "" && Number.isFinite(numeric)) {
        minVeracity = numeric;
      } else if (minVeracityFlag in VERACITY_RANK_WEIGHTS) {
        minVeracity = minVeracityFlag as VeracityClass;
      } else {
        return usageError("--min-veracity must be one of user|agent|external|system or a number");
      }
    }
    // Issue #498: `--candidates union` draws candidate rows from the FTS5 ∪ vec0
    // union instead of the vector index alone, so a lexically-matched memory the
    // vector index never received can still be served. `vec` — the default, and
    // the unchanged path — is the only other accepted value; anything else is a
    // usage error rather than a silent no-op.
    const candidatesFlag = flags["candidates"];
    let candidateSource: "vec" | "union" | undefined;
    if (candidatesFlag !== undefined) {
      if (candidatesFlag !== "vec" && candidatesFlag !== "union") {
        return usageError("--candidates must be one of vec|union");
      }
      candidateSource = candidatesFlag;
    }
    // Issue #498: `--scoring additive` ranks the candidate rows with the same
    // additive multi-factor scorer `get_context` uses (`sortCandidates`) instead
    // of hybrid search's own cosine/BM25 fusion. `fusion` — the default, and the
    // unchanged path — is the only other accepted value; anything else is a usage
    // error rather than a silent no-op. Additive is a full-store scoring path
    // unless `--candidates union` narrows the pool, so it costs what a
    // `get_context` recall costs.
    const scoringFlag = flags["scoring"];
    let scoring: "fusion" | "additive" | undefined;
    if (scoringFlag !== undefined) {
      if (scoringFlag !== "fusion" && scoringFlag !== "additive") {
        return usageError("--scoring must be one of fusion|additive");
      }
      scoring = scoringFlag;
    }
    const hybrid = hybridSearch(ctx.store, ctx.memoryDir, positional[0], {
      limit,
      project: flags["project"],
      workspaceRoot: ctx.root,
      includeExpired,
      includeDrifted: flags["include-drifted"] === "true",
      includeUntrusted: flags["include-untrusted"] === "true",
      minVeracity,
      candidateSource,
      scoring,
      explain,
      requireContentMatch: true,
    });
    if (!hybrid) {
      console.error("no vector index found — run 'memory reindex' first; falling back to live scoring");
    } else {
      const explainOpts = buildExplainSerializeOptions(
        explain,
        hybrid,
        truncationMethodFor(focusFlags.sharedBudget, focusFlags.keep),
      );
      const shared = focusFlags.sharedBudget
        ? applySharedBudget(ctx, hybrid, focus, {
            keep: focusFlags.keep,
            tokenBudget,
            source: "search",
            project: flags["project"],
          })
        : null;
      const focusedHybrid = shared
        ? shared.results
        : focusScoredEntries(hybrid, focus, focusFlags.keep);
      const asScored = focusedHybrid.map((r) => ({
        entry: r.entry,
        score: r.score,
        ...(r.explain ? { explain: r.explain } : {}),
      }));
      const emptyHybrid = positional[0].trim().length > 0 && focusedHybrid.length === 0;
      if (flags["json"] === "true") {
        console.log(
          JSON.stringify(
            {
              results: serializeScoredHitsWithReceipts(asScored, ctx.memoryDir, explainOpts),
              source: "hybrid",
              count: focusedHybrid.length,
              ...(emptyHybrid
                ? { abstention_reason: INSUFFICIENT_EVIDENCE_REASON, message: INSUFFICIENT_EVIDENCE_TEXT }
                : {}),
              ...(shared ? { shared_budget: sharedBudgetPayload(shared.view) } : {}),
            },
            null,
            2,
          ),
        );
        return 0;
      }
      if (emptyHybrid) {
        console.log(INSUFFICIENT_EVIDENCE_TEXT);
        return 0;
      }
      const receipts = buildHitReceipts(asScored, ctx.memoryDir);
      if (shared) {
        console.log(shared.view.text);
        if (explain) {
          for (let i = 0; i < focusedHybrid.length; i++) {
            const r = focusedHybrid[i]!;
            if (!r.explain) continue;
            const receipt = resolveHitReceipt({ entry: r.entry, score: r.score }, receipts);
            const displayed = typeof r.entry.content === "string" ? r.entry.content : "";
            const original = explainOpts?.originalContentById?.get(r.entry.id) ?? displayed;
            console.log(
              formatHitExplain(
                finalizeHitExplain(r.explain, {
                  entry: r.entry,
                  originalContent: original,
                  displayedContent: displayed,
                  receipt,
                  truncationMethod: explainOpts?.truncationMethod,
                }),
                i + 1,
              ),
            );
          }
        }
        return 0;
      }
      for (let i = 0; i < focusedHybrid.length; i++) {
        const r = focusedHybrid[i]!;
        const expired = isExpired(r.entry, expiryClock);
        const statusBadge = r.entry.status !== "active" && r.entry.status !== "expired" ? ` [${r.entry.status}]` : "";
        const expiredBadge = expired ? " [EXPIRED]" : "";
        const receipt = resolveHitReceipt({ entry: r.entry, score: r.score }, receipts);
        const merklePart = receipt.merkle_proof ? ` merkle_root=${receipt.merkle_proof.root}` : "";
        console.log(`- ${r.entry.id}${statusBadge}${expiredBadge} score=${r.score.toFixed(3)} cos=${r.cosine.toFixed(3)} bm25=${r.bm25.toFixed(3)} (${r.entry.project}) ${r.entry.title}`);
        console.log(`  ${r.entry.content}`);
        console.log(`  receipt: content_hash=${receipt.content_hash} audit_seq=${receipt.audit_seq ?? "none"}${merklePart}`);
        if (explain && r.explain) {
          const displayed = typeof r.entry.content === "string" ? r.entry.content : "";
          const original = explainOpts?.originalContentById?.get(r.entry.id) ?? displayed;
          console.log(
            formatHitExplain(
              finalizeHitExplain(r.explain, {
                entry: r.entry,
                originalContent: original,
                displayedContent: displayed,
                receipt,
                truncationMethod: explainOpts?.truncationMethod,
              }),
              i + 1,
            ),
          );
        }
      }
      console.log(`source=hybrid count=${focusedHybrid.length}`);
      return 0;
    }
  }

  const res = queryContext(ctx.store, positional[0], {
    limit,
    tokenBudget,
    project: flags["project"],
    includeSuperseded: flags["include-superseded"] === "true",
    includeConflicted: flags["include-conflicted"] === "true",
    includeExpired,
    as_of: asOf,
    type: flags["type"],
    status: flags["status"],
    verified: flags["verified"] === "true",
    explain,
  });
  const searchExplainOpts = buildExplainSerializeOptions(
    explain,
    res.results,
    truncationMethodFor(focusFlags.sharedBudget, focusFlags.keep),
  );
  const sharedSearch = focusFlags.sharedBudget
    ? applySharedBudget(ctx, res.results, focus, {
        keep: focusFlags.keep,
        tokenBudget,
        source: "search",
        project: flags["project"],
      })
    : null;
  const focusedSearchResults = sharedSearch
    ? sharedSearch.results
    : focusScoredEntries(res.results, focus, focusFlags.keep);
  const emptySearch = positional[0].trim().length > 0 && focusedSearchResults.length === 0;
  if (flags["json"] === "true") {
    console.log(
      JSON.stringify(
        {
          results: serializeScoredHitsWithReceipts(focusedSearchResults, ctx.memoryDir, searchExplainOpts),
          source: res.source,
          stale: res.stale,
          total_tokens_used: res.totalTokensUsed ?? 0,
          count: focusedSearchResults.length,
          ...(emptySearch
            ? {
                abstention_reason: res.abstention_reason ?? INSUFFICIENT_EVIDENCE_REASON,
                message: res.message ?? INSUFFICIENT_EVIDENCE_TEXT,
              }
            : {}),
          ...(sharedSearch ? { shared_budget: sharedBudgetPayload(sharedSearch.view) } : {}),
        },
        null,
        2,
      ),
    );
    return 0;
  }
  if (emptySearch) {
    console.log(res.message ?? INSUFFICIENT_EVIDENCE_TEXT);
    return 0;
  }
  const receipts = buildHitReceipts(focusedSearchResults, ctx.memoryDir);
  if (sharedSearch) {
    console.log(sharedSearch.view.text);
    if (explain) {
      for (let i = 0; i < focusedSearchResults.length; i++) {
        const r = focusedSearchResults[i]!;
        if (!r.explain) continue;
        const receipt = resolveHitReceipt(r, receipts);
        const displayed = typeof r.entry.content === "string" ? r.entry.content : "";
        const original = searchExplainOpts?.originalContentById?.get(r.entry.id) ?? displayed;
        console.log(
          formatHitExplain(
            finalizeHitExplain(r.explain, {
              entry: r.entry,
              originalContent: original,
              displayedContent: displayed,
              receipt,
              truncationMethod: searchExplainOpts?.truncationMethod,
            }),
            i + 1,
          ),
        );
      }
    }
    return 0;
  }
  for (let i = 0; i < focusedSearchResults.length; i++) {
    const r = focusedSearchResults[i]!;
    const expired = r.expired || isExpired(r.entry, expiryClock);
    const statusBadge = r.entry.status !== "active" && r.entry.status !== "expired" ? ` [${r.entry.status}]` : "";
    const expiredBadge = expired ? " [EXPIRED]" : "";
    const receipt = resolveHitReceipt(r, receipts);
    const merklePart = receipt.merkle_proof ? ` merkle_root=${receipt.merkle_proof.root}` : "";
    console.log(`- ${r.entry.id}${statusBadge}${expiredBadge} score=${r.score.toFixed(3)} (${r.entry.project}) ${r.entry.title}`);
    console.log(`  ${r.entry.content}`);
    console.log(`  receipt: content_hash=${receipt.content_hash} audit_seq=${receipt.audit_seq ?? "none"}${merklePart}`);
    if (explain && r.explain) {
      const displayed = typeof r.entry.content === "string" ? r.entry.content : "";
      const original = searchExplainOpts?.originalContentById?.get(r.entry.id) ?? displayed;
      console.log(
        formatHitExplain(
          finalizeHitExplain(r.explain, {
            entry: r.entry,
            originalContent: original,
            displayedContent: displayed,
            receipt,
            truncationMethod: searchExplainOpts?.truncationMethod,
          }),
          i + 1,
        ),
      );
    }
  }
  console.log(`source=${res.source} stale=${res.stale} count=${focusedSearchResults.length}${res.totalTokensUsed ? ` tokens=${res.totalTokensUsed}` : ""}`);
  return 0;
}

export async function handleRecallCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const recent = flags["recent"] === "true";
  const query = recent && !positional[0] ? "" : (positional[0] ?? "");
  const limit = parseInt(flags["limit"] ?? String(DEFAULT_CONTEXT_LIMIT), 10) || DEFAULT_CONTEXT_LIMIT;
  const tokenBudget = flags["token-budget"] ? parseInt(flags["token-budget"], 10) : undefined;
  const focusFlags = parseFocusFlags(flags);
  if (focusFlags.error) return usageError(focusFlags.error);
  const focus = focusFlags.focus ?? query;
  const explain = flags["explain"] === "true";
  const includeExpired = flags["expired"] === "true" || flags["include-expired"] === "true";
  const asOf = flags["as-of"];
  let expiryClock = Date.now();
  if (asOf !== undefined) {
    const parsed = Date.parse(asOf);
    if (Number.isNaN(parsed)) {
      return usageError("--as-of must be a valid timestamp");
    }
    expiryClock = parsed;
  }
  const res = queryContext(ctx.store, query, {
    limit,
    tokenBudget,
    project: flags["project"],
    includeSuperseded: false,
    includeExpired,
    as_of: asOf,
    type: flags["type"],
    status: flags["status"],
    verified: flags["verified"] === "true",
    associative: flags["associative"] === "true",
    explain,
  });
  const recallExplainOpts = buildExplainSerializeOptions(
    explain,
    res.results,
    truncationMethodFor(focusFlags.sharedBudget, focusFlags.keep),
  );
  const sharedRecall = focusFlags.sharedBudget
    ? applySharedBudget(ctx, res.results, focus, {
        keep: focusFlags.keep,
        tokenBudget,
        source: "recall",
        project: flags["project"],
      })
    : null;
  const orderedRecallResults =
    recent && !query.trim()
      ? [...res.results].sort((a, b) => {
          const bTs = Date.parse(b.entry.updated_at || b.entry.created_at || "");
          const aTs = Date.parse(a.entry.updated_at || a.entry.created_at || "");
          return (Number.isNaN(bTs) ? 0 : bTs) - (Number.isNaN(aTs) ? 0 : aTs);
        })
      : res.results;
  const focusedRecallResults = sharedRecall
    ? sharedRecall.results
    : focusScoredEntries(orderedRecallResults, focus, focusFlags.keep);
  const emptyRecall = query.trim().length > 0 && focusedRecallResults.length === 0;
  if (flags["json"] === "true") {
    console.log(
      JSON.stringify(
        {
          results: serializeScoredHitsWithReceipts(focusedRecallResults, ctx.memoryDir, recallExplainOpts),
          associated: res.associated,
          source: res.source,
          stale: res.stale,
          total_tokens_used: res.totalTokensUsed ?? 0,
          ...(emptyRecall
            ? {
                abstention_reason: res.abstention_reason ?? INSUFFICIENT_EVIDENCE_REASON,
                message: res.message ?? INSUFFICIENT_EVIDENCE_TEXT,
              }
            : {}),
          ...(sharedRecall ? { shared_budget: sharedBudgetPayload(sharedRecall.view) } : {}),
        },
        null,
        2,
      ),
    );
    return 0;
  }
  if (emptyRecall) {
    console.log(res.message ?? INSUFFICIENT_EVIDENCE_TEXT);
    return 0;
  }
  const receipts = buildHitReceipts(focusedRecallResults, ctx.memoryDir);
  if (sharedRecall) {
    console.log(sharedRecall.view.text);
    if (explain) {
      for (let i = 0; i < focusedRecallResults.length; i++) {
        const r = focusedRecallResults[i]!;
        if (!r.explain) continue;
        const receipt = resolveHitReceipt(r, receipts);
        const displayed = typeof r.entry.content === "string" ? r.entry.content : "";
        const original = recallExplainOpts?.originalContentById?.get(r.entry.id) ?? displayed;
        console.log(
          formatHitExplain(
            finalizeHitExplain(r.explain, {
              entry: r.entry,
              originalContent: original,
              displayedContent: displayed,
              receipt,
              truncationMethod: recallExplainOpts?.truncationMethod,
            }),
            i + 1,
          ),
        );
      }
    }
    if (res.associated && res.associated.length > 0) {
      console.log("associated:");
      for (const node of res.associated) console.log(`  ${node.id} (depth ${node.depth})`);
    }
    return 0;
  }
  for (let i = 0; i < focusedRecallResults.length; i++) {
    const r = focusedRecallResults[i]!;
    const receipt = resolveHitReceipt(r, receipts);
    printEntry(r.entry, false, expiryClock, receipt);
    if (explain && r.explain) {
      const displayed = typeof r.entry.content === "string" ? r.entry.content : "";
      const original = recallExplainOpts?.originalContentById?.get(r.entry.id) ?? displayed;
      console.log(
        formatHitExplain(
          finalizeHitExplain(r.explain, {
            entry: r.entry,
            originalContent: original,
            displayedContent: displayed,
            receipt,
            truncationMethod: recallExplainOpts?.truncationMethod,
          }),
          i + 1,
        ),
      );
    }
  }
  if (res.associated && res.associated.length > 0) {
    console.log("associated:");
    for (const node of res.associated) console.log(`  ${node.id} (depth ${node.depth})`);
  }
  return 0;
}

export async function handleHarvestCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const target = positional[0];
  if (!target) return usageError("harvest requires <text|file> --project P");
  const project = flags["project"];
  if (!project) return usageError("harvest requires --project");
  const rawText = existsSync(target) ? readFileSync(target, "utf8") : target;
  const created = harvestMemories(ctx.store, {
    text: rawText,
    project,
    confirmed: flags["confirmed"] === "true",
  });
  if (created.length === 0) {
    console.log("no distinct harvest units identified");
    return 0;
  }
  const createdIds = created.map((e) => e.id);
  console.log(`harvested ${createdIds.length} memory units: ${createdIds.join(", ")}`);
  return 0;
}

export async function handleImportTranscriptCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const filePath = positional[0];
  if (!filePath) return usageError("import-transcript requires <file.jsonl|text>");
  const project = flags["project"] ?? "default";
  const isConfirmed = flags["confirmed"] === "true";
  const res = importTranscript(ctx.store, filePath, { project, confirmed: isConfirmed });
  console.log(`imported ${res.imported} memory units from transcript: ${res.entries.map((e) => e.id).join(", ")}`);
  if (res.errors.length > 0) {
    for (const err of res.errors) console.error(`  warning: ${err}`);
  }
  return 0;
}

export async function handleSearchTranscriptCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const query = positional[0];
  const filePath = positional[1];
  if (!query) return usageError("search-transcript requires <query> [file.jsonl]");
  const targetFile = filePath ? (filePath.startsWith("/") ? filePath : join(process.cwd(), filePath)) : join(process.cwd(), "transcript.jsonl");
  if (!existsSync(targetFile)) {
    return fail(`error: transcript file not found: ${targetFile}`);
  }
  const windowSize = flags["window"] ? parseInt(flags["window"], 10) : 2;
  const maxMatches = flags["max"] ? parseInt(flags["max"], 10) : 5;
  const res = searchTranscriptWithBookends(targetFile, query, { windowSize, maxMatches });
  console.log(res.formattedSummary);
  return 0;
}

export async function handleReindexCommand({ flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const { rebuildIndex, saveIndex } = await import("../vector.ts");
  const index = rebuildIndex(ctx.store);
  saveIndex(index, ctx.memoryDir);
  console.log(`indexed ${Object.keys(index.entries).length} entries -> ${join(ctx.memoryDir, "index.json")}`);
  return 0;
}

export async function handleHookCommand({ positional, flags }: ParsedArgs): Promise<number> {
  if (positional[0] !== "install") return usageError("hook requires install");
  if (flags["git"] !== "true") return usageError("hook install requires --git");
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const result = installGitHook(ctx.root);
  console.log(result.message);
  return result.installed ? 0 : 1;
}

/**
 * `memory hooks` — Claude Code lifecycle hook pack (GAP-2).
 *
 *  memory hooks install [--dry-run]     wire SessionStart/PostToolUse/Stop
 *  memory hooks uninstall               remove musememory-owned hook entries
 *  memory hooks session-start           (hook payload; reads Claude Code stdin)
 *  memory hooks post-tool-use           (hook payload)
 *  memory hooks stop                    (hook payload)
 *
 * Payload commands are fail-open: they exit 0 even on error so a memory
 * problem can never block the agent loop.
 */
export async function handleHooksCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const sub = positional[0] ?? "install";
  const {
    installHookPack,
    uninstallHookPack,
    runSessionStartHook,
    runUserPromptSubmitHook,
    runPreToolUseHook,
    runPostToolUseHook,
    runStopHook,
    promptAutoSaveConsent,
  } = await import("../hooks/pack.ts");

  switch (sub) {
    case "install": {
      const dryRun = flags["dry-run"] === "true";
      try {
        const result = installHookPack(undefined, {
          dryRun,
          settingsPath: flags["settings"],
          harness: flags["harness"],
        });
        console.log(`${dryRun ? "[DRY RUN] " : ""}Hook pack -> ${result.settingsPath}`);
        for (const r of result.installed) console.log(`  * ${r.message}`);
        if (result.alreadyPresent) console.log("  (existing musememory hooks were refreshed in place)");
        console.log("\nMemory is now hands-free: context injects at SessionStart, tool results are captured at PostToolUse, sessions distill at Stop.");
        return 0;
      } catch (err: any) {
        return fail(`hooks install error: ${err.message}`);
      }
    }
    case "uninstall": {
      const result = uninstallHookPack(undefined, {
        dryRun: flags["dry-run"] === "true",
        settingsPath: flags["settings"],
        harness: flags["harness"],
      });
      if (result.removed.length === 0) {
        console.log(`No musememory hooks found in ${result.settingsPath}.`);
      } else {
        console.log(`Removed ${result.removed.join(", ")} hook(s) from ${result.settingsPath}.`);
      }
      return 0;
    }
    case "session-start":
      await runSessionStartHook();
      return 0;
    case "user-prompt-submit":
      runUserPromptSubmitHook();
      return 0;
    case "pre-tool-use":
      runPreToolUseHook();
      return 0;
    case "post-tool-use":
      runPostToolUseHook();
      return 0;
    case "stop":
      runStopHook();
      return 0;
    case "consent": {
      const ctx = requireRoot(flags);
      if (!ctx) return 1;
      const res = await promptAutoSaveConsent(ctx.memoryDir, { project: flags["project"] });
      console.log(`autoSave=${String(res.state)} (${res.reason})`);
      return 0;
    }
    default:
      return usageError(`unknown hooks subcommand '${sub}' (expected install | uninstall | session-start | user-prompt-submit | pre-tool-use | post-tool-use | stop | consent)`);
  }
}

export async function handleHarvestAutoCommand({ flags }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const res = harvestAuto(ctx.store, ctx.root, ctx.memoryDir, {
    from: flags["from"],
    project: flags["project"],
  });
  for (const p of res.processed) {
    console.log(`[harvested] ${p.file} -> ${p.movedTo} (${p.imported} unit(s) proposed as candidates)`);
  }
  for (const err of res.errors) {
    console.error(`  warning: ${err}`);
  }
  console.log(res.message);
  return 0;
}

export async function handlePreflightCommand(
  { positional, flags }: ParsedArgs,
  rawArgs: string[] = [],
): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  // T-621: `memory preflight -- <command>` runs the pre-run command guard.
  const dashDashIdx = rawArgs.indexOf("--");
  if (dashDashIdx >= 0 || flags["command"] !== undefined) {
    const command =
      flags["command"] !== undefined
        ? String(flags["command"])
        : rawArgs.slice(dashDashIdx + 1).join(" ").trim();
    if (!command) return usageError("preflight -- requires <command>");
    const result = evaluateCommandPreflight(ctx.store, command, {
      agent: flags["agent"],
      override: flags["force-anyway"] === "true",
    });
    if (flags["json"] === "true") {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatCommandPreflight(result));
    }
    return result.decision === "deny" ? 2 : 0;
  }
  const budgetRaw = flags["budget"];
  const tokenBudget = budgetRaw !== undefined ? parseInt(budgetRaw, 10) : undefined;
  if (budgetRaw !== undefined && (!Number.isFinite(tokenBudget) || (tokenBudget as number) <= 0)) {
    return usageError("--budget requires a positive integer");
  }
  const linesRaw = flags["lines"];
  const changedLines = linesRaw !== undefined ? parseInt(linesRaw, 10) : undefined;
  if (linesRaw !== undefined && !Number.isFinite(changedLines)) {
    return usageError("--lines requires a non-negative integer");
  }
  const files = flags["files"]
    ? String(flags["files"]).split(",").map((file) => file.trim()).filter(Boolean)
    : positional;
  const symbols = flags["symbols"] ? String(flags["symbols"]).split(",").map((s) => s.trim()).filter(Boolean) : undefined;
  const { query, files: changed, context, risk, anchors, markdownTokens, withinBudget } = preflightContext(ctx.store, {
    files: files.length > 0 ? files : undefined,
    branch: flags["branch"],
    tokenBudget,
    project: flags["project"],
    symbols,
    changedLines,
    cwd: ctx.root,
  });
  const overrun = withinBudget ? "" : ` (over the ${tokenBudget ?? DEFAULT_TOKEN_BUDGET} budget)`;
  console.log(`preflight: ${changed.length} file(s) · query "${query}" · ${markdownTokens} tokens${overrun} · risk ${risk.level} (${risk.score}/100)`);
  if (anchors.length > 0) {
    console.log("anchored invariants:");
    for (const anchor of anchors) printEntry(anchor.entry);
  }
  console.log(context.markdown);
  return 0;
}

export async function handleAskCommand({ positional, flags }: ParsedArgs): Promise<number> {
  const question = (flags["query"] ?? positional.join(" ")).trim();
  if (!question) {
    return usageError("ask requires <question>");
  }

  let contextLimit = 8;
  if (flags["context"] !== undefined) {
    const parsed = parseInt(flags["context"], 10);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return usageError("--context requires a positive integer");
    }
    contextLimit = parsed;
  }

  const ctx = requireRoot(flags);
  if (!ctx) return 1;

  try {
    const res = await askMemoryQuestion(ctx.store, question, {
      contextLimit,
      project: flags["project"],
      model: flags["model"],
      memoryDir: ctx.memoryDir,
    });

    if (flags["json"] === "true") {
      console.log(JSON.stringify(res, null, 2));
      return 0;
    }

    console.log(res.answer);
    if (res.citations.length > 0) {
      console.log(`\nCitations: ${res.citations.map((id) => `[${id}]`).join(", ")}`);
    } else if (res.retrieved.length > 0) {
      console.log(`\nSources: ${res.retrieved.map((r) => `[${r.id}]`).join(", ")}`);
    }
    return 0;
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

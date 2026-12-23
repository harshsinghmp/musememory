/**
 * Issue #506 (refactor half): wikilink extraction and post-fusion expansion
 * (T-098), moved verbatim out of `src/retrieval.ts` — the `[[target]]` /
 * `[[target|alias]]` parser, the hop-limited budgeted BFS over
 * `linked_memory_ids` and compiled wiki pages, and the per-entry token estimate
 * both expansion and the facade's prompt packing charge against.
 *
 * `src/retrieval.ts` re-exports all of it, so `retrieval/engine.ts` and the
 * wikilink suites keep importing from the same path.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store.ts";
import { get, slugifyId as slugify } from "../store.ts";
import { rowToMemoryEntry, type DbMemoryRow } from "../sqlite.ts";
import { getWikiPage } from "../wiki/compiler.ts";
import type { MemoryEntry } from "../types.ts";
import { isExpired } from "./validity.ts";
import type { DisclosureDepth, ExpandedWikilink, ScoredEntry } from "./contracts.ts";

/** Estimates prompt token count for a memory entry (~4 characters per token heuristic). */
export function estimateEntryTokens(entry: MemoryEntry): number {
  const text = `${entry.id} ${entry.status} ${entry.project} ${entry.title}\n${entry.content}\n${(entry.tags ?? []).join(" ")} ${entry.type ?? ""} ${entry.verification?.level ?? ""}`;
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * T-098: Extracts [[target]] and [[target|alias]] wikilink references from text.
 */
export function extractWikilinks(text: string): string[] {
  if (!text) return [];
  const regex = /\[\[([a-zA-Z0-9_\-\.\/ ]+?)(?:[|#][^\]]+)?\]\]/g;
  const links: string[] = [];
  let match;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1].trim();
    if (raw && !links.includes(raw)) {
      links.push(raw);
    }
  }
  return links;
}

/**
 * T-098: Progressively expands wikilinks and linked_memory_ids after fusion retrieval.
 * Resolves targets to related memories or compiled wiki pages within token budget and hop limits.
 */
export function expandFusedWikilinks(
  store: Store,
  primaryResults: ScoredEntry[],
  options: {
    tokenBudgetRemaining?: number;
    maxHops?: number;
    depth?: DisclosureDepth;
    includeSuperseded?: boolean;
    includeConflicted?: boolean;
    includeArchived?: boolean;
    includeExpired?: boolean;
    /** Explicit status filter from the caller, mirroring queryContext's gate bypasses. */
    status?: string;
    memoryDir?: string;
  } = {},
): {
  expanded: ExpandedWikilink[];
  tokensUsed: number;
} {
  const maxHops = Math.min(3, Math.max(1, options.maxHops ?? 1));
  const expanded: ExpandedWikilink[] = [];
  let tokensUsed = 0;
  let remainingBudget = options.tokenBudgetRemaining;

  // Track all visited targets (primary results + expanded) to prevent duplicates & cycles
  const visited = new Set<string>();
  for (const r of primaryResults) {
    visited.add(r.entry.id);
    if (r.entry.title) visited.add(r.entry.title);
  }

  const memoryDir = options.memoryDir || store.memoryDir || store.dir;

  // Level-by-level BFS frontier for multi-hop expansion
  let currentFrontier: Array<{ id: string; content: string; title: string; linked_memory_ids?: string[]; score: number }> =
    primaryResults.map((r) => ({
      id: r.entry.id,
      content: r.entry.content,
      title: r.entry.title,
      linked_memory_ids: r.entry.linked_memory_ids,
      score: r.score,
    }));

  for (let hop = 1; hop <= maxHops; hop++) {
    const nextFrontier: Array<{ id: string; content: string; title: string; linked_memory_ids?: string[]; score: number }> = [];

    for (const source of currentFrontier) {
      // Collect candidate targets from [[wikilinks]] and linked_memory_ids
      const extractedLinks = extractWikilinks(source.content + " " + source.title);
      const linkedIds = source.linked_memory_ids ?? [];
      const targets = Array.from(new Set([...extractedLinks, ...linkedIds]));

      for (const target of targets) {
        if (typeof target !== "string" || target.length === 0 || visited.has(target)) continue;
        visited.add(target);

        // Try resolving target as a MemoryEntry in store
        let resolvedEntry: MemoryEntry | null = null;
        try {
          resolvedEntry = get(store, target);
        } catch {}

        if (!resolvedEntry && store.db) {
          try {
            // Issue #408: this fallback used to read `data` straight off the row with no
            // tombstone predicate and no row mapper, so a GDPR-erased memory was emitted
            // into prompt context. Select the full row, gate on `deleted_at`, and map it
            // the way every other read path does.
            const row = store.db
              .query<DbMemoryRow>(
                `SELECT * FROM memories WHERE (id = ? OR title = ?) AND (deleted_at IS NULL OR deleted_at = '') LIMIT 1`,
              )
              .get([target, target]);
            if (row?.data) {
              resolvedEntry = rowToMemoryEntry(row);
            }
          } catch {}
        }

        if (resolvedEntry) {
          visited.add(resolvedEntry.id);
          if (resolvedEntry.title) visited.add(resolvedEntry.title);

          // Issue #436: expanded targets must obey the same lifecycle gates the
          // primary path applies, or a memory the same call counted in
          // `hidden_count` is handed back here in full. The old guard read
          // `status === "superseded" || valid_to` and then only acted on the
          // superseded disjunct, so the `valid_to` half could never change the
          // outcome and `expired` was never consulted at all.
          //
          // `valid_to` is deliberately NOT an expiry rule: it is valid-time,
          // not expiry (#441). Supersession and `isExpired` cover the shapes
          // that actually retire a memory.
          if (
            (!options.includeSuperseded && (resolvedEntry.status === "superseded" || resolvedEntry.status === "rejected")) ||
            (!options.includeConflicted && options.status !== "conflicted" && resolvedEntry.status === "conflicted") ||
            (!options.includeArchived && options.status !== "archived" && resolvedEntry.status === "archived") ||
            (!options.includeExpired && isExpired(resolvedEntry, Date.now()))
          ) {
            continue;
          }

          const entryTokens = estimateEntryTokens(resolvedEntry);
          const compactTokens = Math.max(8, Math.ceil((resolvedEntry.title.length + resolvedEntry.id.length) / 4));

          if (remainingBudget !== undefined) {
            if (remainingBudget < compactTokens) {
              continue; // Budget exhausted
            }
          }

          const hopDecay = Math.pow(0.85, hop);
          const score = Number((source.score * hopDecay).toFixed(4));
          const actualTokens = remainingBudget !== undefined && remainingBudget < entryTokens ? compactTokens : entryTokens;

          if (remainingBudget !== undefined) {
            remainingBudget -= actualTokens;
          }
          tokensUsed += actualTokens;

          expanded.push({
            target,
            sourceId: source.id,
            hop,
            entry: resolvedEntry,
            score,
          });

          nextFrontier.push({
            id: resolvedEntry.id,
            content: resolvedEntry.content,
            title: resolvedEntry.title,
            linked_memory_ids: resolvedEntry.linked_memory_ids,
            score,
          });
          continue;
        }

        // Try resolving target as a compiled wiki page
        if (memoryDir && existsSync(join(memoryDir, "wiki"))) {
          try {
            const page = getWikiPage(memoryDir, target) || getWikiPage(memoryDir, slugify(target));
            if (page) {
              const summary = (page as any).summary || "";
              const pageTokens = Math.max(12, Math.ceil((page.title.length + summary.length) / 4));

              if (remainingBudget !== undefined) {
                if (remainingBudget < pageTokens) continue;
                remainingBudget -= pageTokens;
              }
              tokensUsed += pageTokens;

              const hopDecay = Math.pow(0.80, hop);
              const score = Number((source.score * hopDecay).toFixed(4));

              expanded.push({
                target,
                sourceId: source.id,
                hop,
                wikiPage: {
                  slug: page.slug,
                  title: page.title,
                  type: page.type,
                  summary: summary || undefined,
                },
                score,
              });
            }
          } catch {}
        }
      }
    }

    currentFrontier = nextFrontier;
    if (currentFrontier.length === 0) break;
  }

  return { expanded, tokensUsed };
}

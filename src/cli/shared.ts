import { join } from "node:path";
import { findOrCreateProjectRoot } from "../root.ts";
import { openStore, type Store, type StoreOptions } from "../store.ts";
import { isExpired } from "../retrieval/validity.ts";
import type { HitReceipt } from "../retrieval/receipts.ts";
import type { MemoryEntry } from "../types.ts";

export interface ParsedArgs {
  positional: string[];
  flags: Record<string, string>;
}

function isFlagToken(arg: string): boolean {
  return arg.startsWith("-") && !/^-\d+(\.\d+)?$/.test(arg) && arg !== "--";
}

export function parseFlags(args: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positional.push(...args.slice(i + 1));
      break;
    } else if (a.startsWith("--")) {
      const eqIdx = a.indexOf("=");
      if (eqIdx !== -1) {
        const key = a.slice(2, eqIdx);
        const val = a.slice(eqIdx + 1);
        flags[key] = val;
      } else if (i + 1 < args.length && !isFlagToken(args[i + 1])) {
        flags[a.slice(2)] = args[++i];
      } else {
        flags[a.slice(2)] = "true";
      }
    } else if (a.startsWith("-") && !/^-\d+(\.\d+)?$/.test(a)) {
      const key = a.slice(1);
      if (i + 1 < args.length && !isFlagToken(args[i + 1])) {
        flags[key] = args[++i];
      } else {
        flags[key] = "true";
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

export function requireRoot(
  flags: Record<string, string> = {},
  storeOptions?: StoreOptions,
): { root: string; memoryDir: string; store: Store } | null {
  const isGlobal = flags["global"] === "true";
  const startDir = flags["dir"] || process.cwd();
  const { root, memoryDir } = findOrCreateProjectRoot(startDir, { global: isGlobal });
  return { root, memoryDir, store: openStore(memoryDir, storeOptions) };
}

export function usageError(msg: string): number {
  console.error(`Error: ${msg}`);
  return 2;
}

export function fail(msg: string): number {
  console.error(`Error: ${msg}`);
  return 1;
}

export function printEntry(e: MemoryEntry, badge = false, now = Date.now(), receipt?: HitReceipt): void {
  const expired = isExpired(e, now);
  const status = e.status === "active" || e.status === "expired" ? "" : ` [${e.status}]`;
  const expiredBadge = expired ? " [EXPIRED]" : "";
  const extra = badge ? " [stale-by-policy]" : "";
  const salience = e.salience !== undefined ? ` (salience=${e.salience.toFixed(2)})` : "";
  console.log(`- ${e.id}${status}${expiredBadge}${extra}${salience} (${e.project}) ${e.title}`);
  console.log(`  ${e.content}`);
  if (e.tags?.length) console.log(`  tags: ${e.tags.join(", ")}`);
  if (e.type) console.log(`  type: ${e.type}`);
  if (e.verification?.level) console.log(`  verification: ${e.verification.level}`);
  if (e.related_memory_ids?.length) console.log(`  related: ${e.related_memory_ids.join(", ")}`);
  if (e.session_id) console.log(`  session: ${e.session_id}`);
  if (e.graph?.provider) console.log(`  graph: provider=${e.graph.provider}${e.graph.symbol_names ? ` symbols=[${e.graph.symbol_names.join(",")}]` : ""}`);
  if (receipt) {
    const merklePart = receipt.merkle_proof ? ` merkle_root=${receipt.merkle_proof.root}` : "";
    console.log(`  receipt: content_hash=${receipt.content_hash} audit_seq=${receipt.audit_seq ?? "none"}${merklePart}`);
  }
}

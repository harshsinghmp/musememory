/**
 * T-602 / T-603 CLI surface: `memory more` recovers part of a shortened
 * output, `memory originals` lists, forgets or sweeps the recovery buffer.
 */

import { fail, requireRoot, usageError, type ParsedArgs } from "./shared.ts";
import { recoverOriginal } from "../context/recover.ts";
import {
  forgetOriginal,
  listOriginals,
  originalStats,
  originalsSettings,
  sweepOriginals,
} from "../context/originals.ts";

function num(v: string | undefined): number | undefined {
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export async function handleMoreCommand({ positional = [], flags = {} }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const handle = positional[0] ?? "";
  if (!handle) return usageError("more requires <handle>");

  const result = recoverOriginal(ctx.store, {
    handle,
    start_line: num(flags["start"] ?? flags["start-line"]),
    max_lines: num(flags["lines"] ?? flags["max-lines"]),
    grep: flags["grep"] ? String(flags["grep"]) : undefined,
    about: flags["about"] ? String(flags["about"]) : undefined,
    item: num(flags["item"]),
    record: flags["record"] ? String(flags["record"]) : undefined,
    field:
      flags["field"] !== undefined
        ? flags["field"] === "true" || flags["field"] === ""
          ? true
          : String(flags["field"])
        : undefined,
    path: flags["path"] ? String(flags["path"]) : undefined,
  });
  if (!result.ok) return fail(result.error ?? "could not recover original");
  console.log(result.text);
  return 0;
}

export async function handleOriginalsCommand({ positional = [], flags = {} }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const action = positional[0] ?? "list";

  if (action === "list" || action === "ls") {
    const rows = listOriginals(ctx.store);
    const stats = originalStats(ctx.store);
    if (flags["json"] === "true") {
      console.log(
        JSON.stringify(
          {
            stats,
            originals: rows.map((r) => ({
              handle: r.handle,
              bytes: r.bytes,
              contract_level: r.contract_level,
              source: r.source,
              project: r.project,
              created_at: r.created_at,
              expires_at: r.expires_at,
            })),
          },
          null,
          2,
        ),
      );
      return 0;
    }
    if (rows.length === 0) {
      console.log("no stored originals");
      return 0;
    }
    const { retentionDays, maxMb } = originalsSettings(ctx.store);
    console.log(
      `[originals] ${stats.count} stored, ${stats.bytes} bytes (cap ${maxMb} MB, retention ${retentionDays} days)`,
    );
    for (const r of rows) {
      console.log(
        `${r.handle}  ${r.bytes}B  level ${r.contract_level}  ${r.source}  expires ${r.expires_at}`,
      );
    }
    return 0;
  }

  if (action === "forget") {
    const handle = positional[1] ?? "";
    if (!handle) return usageError("originals forget requires <handle>");
    if (!forgetOriginal(ctx.store, handle)) {
      return fail(`nothing is stored under handle "${handle}"`);
    }
    console.log(`forgot ${handle}`);
    return 0;
  }

  if (action === "sweep") {
    const res = sweepOriginals(ctx.store);
    console.log(
      `swept: ${res.expired} expired, ${res.evicted} evicted, ${res.bytesAfter} bytes remain`,
    );
    return 0;
  }

  return usageError(`unknown originals action "${action}" (expected list | forget | sweep)`);
}

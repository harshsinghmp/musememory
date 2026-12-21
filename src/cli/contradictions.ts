/**
 * T-619 CLI surface: `memory contradictions <a> <b> | list | confirm <id> | reject <id>`.
 */
import { fail, requireRoot, usageError, type ParsedArgs } from "./shared.ts";
import {
  HEURISTIC_LIMIT_NOTE,
  flagContradictionPair,
  listContradictionFlags,
  reviewContradictionFlag,
  type ContradictionFlagStatus,
} from "../quality/contradiction_flags.ts";

export async function handleContradictionsCommand({ positional = [], flags = {} }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const action = positional[0] ?? "list";

  try {
    if (action === "list" || action === "ls") {
      const statusRaw = flags["status"];
      const status =
        statusRaw === "pending" || statusRaw === "confirmed" || statusRaw === "rejected"
          ? (statusRaw as ContradictionFlagStatus)
          : undefined;
      const rows = listContradictionFlags(ctx.store, status);
      if (flags["json"] === "true") {
        console.log(JSON.stringify({ note: HEURISTIC_LIMIT_NOTE, flags: rows }, null, 2));
        return 0;
      }
      if (rows.length === 0) {
        console.log("no contradiction flags");
        return 0;
      }
      for (const f of rows) {
        console.log(`flag ${f.id} ${f.status}: ${f.id_a} <-> ${f.id_b} (${f.reason})`);
      }
      console.log(`note: ${HEURISTIC_LIMIT_NOTE}`);
      return 0;
    }

    if (action === "confirm" || action === "reject") {
      const rawId = positional[1];
      const id = Number(rawId);
      if (!Number.isInteger(id) || id <= 0) {
        return usageError(`contradictions ${action} requires a numeric <flag-id>`);
      }
      const decision = action === "confirm" ? "confirmed" : "rejected";
      const updated = reviewContradictionFlag(ctx.store, id, decision);
      if (flags["json"] === "true") {
        console.log(JSON.stringify({ note: HEURISTIC_LIMIT_NOTE, flag: updated }, null, 2));
        return 0;
      }
      console.log(
        decision === "confirmed"
          ? `both memories kept; flag ${updated.id} confirmed; conflict recorded`
          : `both memories kept; flag ${updated.id} rejected`,
      );
      console.log(`note: ${HEURISTIC_LIMIT_NOTE}`);
      return 0;
    }

    // Default form: `memory contradictions <a> <b>`
    const a = positional[0];
    const b = positional[1];
    if (!a || !b) {
      return usageError("contradictions requires <a> <b> | list | confirm <id> | reject <id>");
    }
    const res = flagContradictionPair(ctx.store, a, b);
    if (flags["json"] === "true") {
      console.log(JSON.stringify(res, null, 2));
      return 0;
    }
    console.log(`flag ${res.flag.id} ${res.flag.status}: ${res.flag.reason}`);
    console.log(`  A: ${res.entryA.id} — ${res.entryA.title}`);
    console.log(`  B: ${res.entryB.id} — ${res.entryB.title}`);
    console.log(`note: ${res.note}`);
    return 0;
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

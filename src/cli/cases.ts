/**
 * T-625 CLI surface: `memory case create | list | show | status | export`.
 */
import { fail, requireRoot, usageError, type ParsedArgs } from "./shared.ts";
import {
  createCaseFile,
  exportCaseFile,
  getCaseFile,
  listCaseFiles,
  transitionCaseStatus,
  type CaseStatus,
} from "../cases/files.ts";

export async function handleCaseCommand({ positional = [], flags = {} }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const action = positional[0] ?? "list";

  try {
    if (action === "create") {
      const title = flags["title"] ?? "";
      const memoryIds = (flags["memory-ids"] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const observations = flags["observations"] ?? "";
      const conclusion = flags["conclusion"] ?? "";
      const unresolved = flags["unresolved"] ?? "";
      const status = (flags["status"] ?? "open") as CaseStatus;
      if (!title) return usageError("case create requires --title <title>");
      const created = createCaseFile(ctx.store, {
        title,
        memoryIds,
        observations,
        conclusion,
        unresolved,
        status,
      });
      if (flags["json"] === "true") {
        console.log(JSON.stringify(created, null, 2));
        return 0;
      }
      console.log(`created case #${created.id} [${created.status}]: ${created.title}`);
      return 0;
    }

    if (action === "list" || action === "ls") {
      const statusRaw = flags["status"];
      const status =
        statusRaw === "open" || statusRaw === "resolved" || statusRaw === "closed"
          ? (statusRaw as CaseStatus)
          : undefined;
      const rows = listCaseFiles(ctx.store, status);
      if (flags["json"] === "true") {
        console.log(JSON.stringify(rows, null, 2));
        return 0;
      }
      if (rows.length === 0) {
        console.log("no case files");
        return 0;
      }
      for (const r of rows) {
        console.log(`#${r.id} [${r.status}] ${r.title} (${r.memory_ids.length} linked)`);
      }
      return 0;
    }

    if (action === "show") {
      const id = Number(positional[1]);
      if (!Number.isInteger(id) || id <= 0) return usageError("case show requires <id>");
      const row = getCaseFile(ctx.store, id);
      if (!row) return fail(`case not found: ${id}`);
      console.log(exportCaseFile(ctx.store, id, flags["json"] === "true" ? "json" : "markdown"));
      return 0;
    }

    if (action === "status") {
      const id = Number(positional[1]);
      const next = positional[2] as CaseStatus;
      if (!Number.isInteger(id) || id <= 0 || !next) {
        return usageError("case status requires <id> <open|resolved|closed>");
      }
      const updated = transitionCaseStatus(ctx.store, id, next);
      console.log(`case #${updated.id} transitioned to ${updated.status}`);
      return 0;
    }

    if (action === "export") {
      const id = Number(positional[1]);
      if (!Number.isInteger(id) || id <= 0) return usageError("case export requires <id>");
      const format = flags["format"] === "markdown" ? "markdown" : "json";
      console.log(exportCaseFile(ctx.store, id, format));
      return 0;
    }

    return usageError(`unknown case action "${action}" (expected create | list | show | status | export)`);
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

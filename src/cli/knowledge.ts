/**
 * T-623 CLI surface: `memory knowledge import|review|export`.
 */
import { fail, requireRoot, usageError, type ParsedArgs } from "./shared.ts";
import {
  KNOWLEDGE_PACK_LIMIT_NOTE,
  editKnowledgeStatement,
  exportKnowledgeContextPack,
  importKnowledgeExport,
  listKnowledgeStatements,
  reviewKnowledgeStatement,
  type KnowledgeSensitivity,
} from "../knowledge/packs.ts";

export async function handleKnowledgeCommand({ positional = [], flags = {} }: ParsedArgs): Promise<number> {
  const ctx = requireRoot(flags);
  if (!ctx) return 1;
  const action = positional[0] ?? "review";

  try {
    if (action === "import") {
      const sourcePath = positional[1] ?? flags["from"];
      if (!sourcePath) return usageError("knowledge import requires <path>");
      const project = flags["project"] ?? "default";
      const summary = importKnowledgeExport(ctx.store, {
        sourcePath,
        project,
        platform: flags["platform"],
        method: flags["method"],
      });
      if (flags["json"] === "true") {
        console.log(JSON.stringify(summary, null, 2));
        return 0;
      }
      console.log(
        `${summary.proposed} statements proposed, ${summary.skippedDuplicate} skipped (duplicate), ${summary.skippedCredential} skipped (still looks like a credential)`,
      );
      return 0;
    }

    if (action === "review") {
      if (flags["approve"] !== undefined) {
        const id = Number(flags["approve"]);
        const sens = (flags["sensitivity"] ?? "internal") as KnowledgeSensitivity;
        if (!Number.isInteger(id) || id <= 0) return usageError("--approve requires numeric <id>");
        if (sens !== "internal" && sens !== "sensitive") {
          return usageError("--sensitivity must be 'internal' or 'sensitive'");
        }
        const row = reviewKnowledgeStatement(ctx.store, id, { decision: "approve", sensitivity: sens });
        console.log(`statement ${row.id} approved (${row.sensitivity})`);
        return 0;
      }
      if (flags["reject"] !== undefined) {
        const id = Number(flags["reject"]);
        if (!Number.isInteger(id) || id <= 0) return usageError("--reject requires numeric <id>");
        const row = reviewKnowledgeStatement(ctx.store, id, { decision: "reject" });
        console.log(`statement ${row.id} rejected`);
        return 0;
      }
      if (flags["edit"] !== undefined) {
        const id = Number(flags["edit"]);
        const text = flags["text"] ?? "";
        if (!Number.isInteger(id) || id <= 0 || !text) {
          return usageError("--edit requires numeric <id> and --text <text>");
        }
        const row = editKnowledgeStatement(ctx.store, id, text);
        console.log(`statement ${row.id} updated to v${row.version}`);
        return 0;
      }
      const rows = listKnowledgeStatements(ctx.store, { project: flags["project"] });
      if (flags["json"] === "true") {
        console.log(JSON.stringify({ note: KNOWLEDGE_PACK_LIMIT_NOTE, statements: rows }, null, 2));
        return 0;
      }
      if (rows.length === 0) {
        console.log("no knowledge statements");
        return 0;
      }
      for (const r of rows) {
        console.log(`#${r.id} [${r.status}${r.sensitivity ? `/${r.sensitivity}` : ""}] v${r.version} (${r.source_platform}) ${r.masked_excerpt}`);
      }
      console.log(`note: ${KNOWLEDGE_PACK_LIMIT_NOTE}`);
      return 0;
    }

    if (action === "export") {
      const project = flags["project"] ?? "default";
      const client = flags["client"] ?? "cli";
      const allowRaw = (flags["allow"] ?? "internal")
        .split(",")
        .map((s) => s.trim())
        .filter((s): s is KnowledgeSensitivity => s === "internal" || s === "sensitive");
      const pack = exportKnowledgeContextPack(ctx.store, {
        client,
        project,
        allowedSensitivity: allowRaw,
      });
      if (pack) console.log(pack);
      return 0;
    }

    return usageError(`unknown knowledge action "${action}" (expected import | review | export)`);
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

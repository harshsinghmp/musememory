import { describe, test, expect } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv from "ajv";
import {
  openStore,
  propose,
  get,
  deleteEntry,
} from "../src/store.ts";
import { restoreFromMirror } from "../src/store/lifecycle.ts";
import {
  createSessionMerkleCheckpoint,
  verifyMerkleProof,
  getAuditTrail,
} from "../src/audit.ts";
import { computeContentDigest } from "../src/util/digest.ts";
import { rebuildIndex, saveIndex, loadIndex } from "../src/vector.ts";
import { handleRetrievalTool } from "../src/mcp/handlers/retrieval.ts";
import { handleInsightTool } from "../src/mcp/handlers/insight.ts";
import { SEARCH_OUTPUT_SCHEMA, CONTEXT_OUTPUT_SCHEMA } from "../src/mcp/output-schemas.ts";
import { handleRecallCommand, handleSearchCommand, handleContextCommand } from "../src/cli/retrieval.ts";
import { handleRestoreCommand } from "../src/cli/lifecycle.ts";

const BIN = join(import.meta.dir, "..", "bin", "musememory.ts");

function makeTmp(): { root: string; memoryDir: string } {
  const root = mkdtempSync(join(tmpdir(), "muse-t507-"));
  return { root, memoryDir: join(root, ".memory") };
}

async function captureOutput<T>(fn: () => Promise<T> | T): Promise<{ result: T; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args: unknown[]) => out.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => err.push(args.map(String).join(" "));
  try {
    const result = await fn();
    return { result, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

describe("T-507: Per-hit verifiable receipts & incremental restore", () => {
  test("MCP search, memory_recall, get_context, and memory_ranked_retrieval include content_hash, audit_seq, and optional merkle_proof without breaking schemas", async () => {
    const { root, memoryDir } = makeTmp();
    const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
    const store = openStore(memoryDir);
    try {
      const sessionId = "sess_receipt_verify";
      const e1 = propose(store, {
        title: "Receipt verification architecture",
        content: "Every served hit includes a deterministic content hash and audit sequence handle.",
        project: "receipts",
        type: "architecture",
        confirmed: true,
        session_id: sessionId,
      });
      const e2 = propose(store, {
        title: "Uncheckpointed receipt entry",
        content: "An entry without a Merkle checkpoint still returns content_hash and audit_seq.",
        project: "receipts",
        type: "decision",
        confirmed: true,
      });

      // Tag one audit event with session_id so createSessionMerkleCheckpoint covers e1
      const trail = getAuditTrail(memoryDir, { entryId: e1.id });
      expect(trail.length).toBeGreaterThan(0);
      expect(typeof trail[0]!.seq).toBe("number");

      // Record a session-scoped event for e1 and checkpoint it
      const { recordAuditEvent } = await import("../src/audit.ts");
      const sessEvent = recordAuditEvent(memoryDir, {
        operation: "verify",
        entry_id: e1.id,
        project: "receipts",
        details: { session_id: sessionId },
      });
      const checkpoint = createSessionMerkleCheckpoint(memoryDir, sessionId);
      expect(checkpoint.leaf_count).toBe(1);
      expect(sessEvent.seq).toBeGreaterThan(trail[0]!.seq!);

      const ctx = {
        name: "search",
        activeStore: store,
        activeMemoryDir: memoryDir,
        activeRoot: root,
        activeProfile: "full" as const,
        enqueueWrites: () => {},
      };

      const searchRes = await handleRetrievalTool(
        "search",
        { query: "receipt verification architecture", project: "receipts", limit: 5 },
        ctx,
      );
      expect(ajv.compile(SEARCH_OUTPUT_SCHEMA)(searchRes.structuredContent)).toBe(true);
      const searchHits = (searchRes.structuredContent as { results: Array<Record<string, unknown>> }).results;
      const hit1 = searchHits.find((h) => h.id === e1.id)!;
      const hit2 = searchHits.find((h) => h.id === e2.id)!;

      expect(hit1.content_hash).toBe(e1.content_hash);
      expect(hit1.content_hash).toBe(computeContentDigest(e1.content));
      expect(hit1.audit_seq).toBe(sessEvent.seq);
      expect(hit1.merkle_proof).toBeDefined();
      expect(verifyMerkleProof(hit1.merkle_proof as any)).toBe(true);

      expect(hit2.content_hash).toBe(e2.content_hash);
      expect(typeof hit2.audit_seq).toBe("number");
      expect(hit2.merkle_proof).toBeUndefined();

      // memory_recall parity
      const recallRes = await handleRetrievalTool(
        "memory_recall",
        { query: "receipt verification", project: "receipts", limit: 5 },
        { ...ctx, name: "memory_recall" },
      );
      expect(ajv.compile(SEARCH_OUTPUT_SCHEMA)(recallRes.structuredContent)).toBe(true);
      const recallHit1 = (recallRes.structuredContent as { results: Array<Record<string, unknown>> }).results.find(
        (h) => h.id === e1.id,
      )!;
      expect(recallHit1.content_hash).toBe(e1.content_hash);
      expect(recallHit1.audit_seq).toBe(sessEvent.seq);
      expect(verifyMerkleProof(recallHit1.merkle_proof as any)).toBe(true);

      // get_context parity
      const contextRes = await handleRetrievalTool(
        "get_context",
        { query: "receipt verification", project: "receipts", limit: 5 },
        { ...ctx, name: "get_context" },
      );
      expect(ajv.compile(CONTEXT_OUTPUT_SCHEMA)(contextRes.structuredContent)).toBe(true);
      const ctxEntry1 = (contextRes.structuredContent as { entries: Array<Record<string, unknown>> }).entries.find(
        (h) => h.id === e1.id,
      )!;
      expect(ctxEntry1.content_hash).toBe(e1.content_hash);
      expect(ctxEntry1.audit_seq).toBe(sessEvent.seq);

      // memory_ranked_retrieval parity
      const rankedRes = await handleInsightTool(
        "memory_ranked_retrieval",
        { query: "receipt verification", project: "receipts", limit: 5 },
        { ...ctx, name: "memory_ranked_retrieval" },
      );
      const rankedPayload = JSON.parse((rankedRes.content as Array<{ text: string }>)[0]!.text) as {
        results: Array<Record<string, unknown>>;
      };
      const rankedHit1 = rankedPayload.results.find((h) => h.id === e1.id)!;
      expect(rankedHit1.content_hash).toBe(e1.content_hash);
      expect(rankedHit1.audit_seq).toBe(sessEvent.seq);
      expect(verifyMerkleProof(rankedHit1.merkle_proof as any)).toBe(true);
    } finally {
      store.db?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("CLI recall, search, and context --json emit matching receipts", async () => {
    const { root, memoryDir } = makeTmp();
    const prevDir = process.env.MEMORY_DIR;
    process.env.MEMORY_DIR = memoryDir;
    const store = openStore(memoryDir);
    try {
      const e = propose(store, {
        title: "CLI receipt serialization",
        content: "CLI recall and search serialize verifiable content hashes and audit sequence numbers.",
        project: "cli-rec",
        type: "decision",
        confirmed: true,
      });

      const recallJson = await captureOutput(() =>
        handleRecallCommand({ positional: ["CLI receipt"], flags: { dir: root, project: "cli-rec", json: "true" } }),
      );
      expect(recallJson.result).toBe(0);
      const parsedRecall = JSON.parse(recallJson.stdout) as { results: Array<Record<string, unknown>> };
      expect(parsedRecall.results[0]!.id).toBe(e.id);
      expect(parsedRecall.results[0]!.content_hash).toBe(e.content_hash);
      expect(typeof parsedRecall.results[0]!.audit_seq).toBe("number");

      const searchJson = await captureOutput(() =>
        handleSearchCommand({ positional: ["CLI receipt"], flags: { dir: root, project: "cli-rec", json: "true" } }),
      );
      expect(searchJson.result).toBe(0);
      const parsedSearch = JSON.parse(searchJson.stdout) as { results: Array<Record<string, unknown>> };
      expect(parsedSearch.results[0]!.content_hash).toBe(e.content_hash);

      const contextJson = await captureOutput(() =>
        handleContextCommand({ positional: ["CLI receipt"], flags: { dir: root, project: "cli-rec", json: "true" } }),
      );
      expect(contextJson.result).toBe(0);
      const parsedContext = JSON.parse(contextJson.stdout) as { entries: Array<Record<string, unknown>> };
      expect(parsedContext.entries[0]!.content_hash).toBe(e.content_hash);
    } finally {
      store.db?.close();
      if (prevDir === undefined) delete process.env.MEMORY_DIR;
      else process.env.MEMORY_DIR = prevDir;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("restoreFromMirror rebuilds only missing rows/indexes, preserves intact and tombstoned rows, and is idempotent", () => {
    const { root, memoryDir } = makeTmp();
    const store = openStore(memoryDir);
    try {
      const e1 = propose(store, {
        title: "Intact entry",
        content: "Should remain untouched during restore",
        project: "restore-p",
        confirmed: true,
      });
      const e2 = propose(store, {
        title: "Missing DB row entry",
        content: "Will be deleted from SQLite and rebuilt from YAML",
        project: "restore-p",
        confirmed: true,
      });
      const e3 = propose(store, {
        title: "Missing FTS row entry",
        content: "SQLite row intact, FTS row deleted and rebuilt",
        project: "restore-p",
        confirmed: true,
      });
      const e4 = propose(store, {
        title: "Tombstoned entry",
        content: "Soft-deleted entry must never be un-tombstoned by restore",
        project: "restore-p",
        confirmed: true,
      });

      // Build vector index snapshot so missing vector entries are also tested
      saveIndex(rebuildIndex(store), memoryDir);

      // Bump access_count on e1 directly in DB to prove intact row is never overwritten
      store.db!.run("UPDATE memories SET access_count = 42 WHERE id = ?", [e1.id]);

      // Delete e2 completely from DB + FTS + vector index
      store.db!.run("DELETE FROM memories WHERE id = ?", [e2.id]);
      store.db!.run("DELETE FROM memories_fts WHERE id = ?", [e2.id]);

      // Delete ONLY FTS row for e3 (leaving memories row intact with custom access_count)
      store.db!.run("UPDATE memories SET access_count = 17 WHERE id = ?", [e3.id]);
      store.db!.run("DELETE FROM memories_fts WHERE id = ?", [e3.id]);

      // Soft-delete (tombstone) e4
      expect(deleteEntry(store, e4.id, "gdpr test")).toBe(true);

      // First restore: e2 (missing row) + e3 (missing FTS) = 2 restored; e1 + e4 = 2 skipped
      const first = restoreFromMirror(store);
      expect(first.total).toBe(4);
      expect(first.restored).toBe(2);
      expect(first.skipped).toBe(2);
      expect(first.failed).toBe(0);

      // Intact row access_count preserved (not overwritten from YAML)
      const e1Db = store.db!.query<{ access_count: number }>("SELECT access_count FROM memories WHERE id = ?").get([e1.id]);
      expect(e1Db?.access_count).toBe(42);
      const e3Db = store.db!.query<{ access_count: number }>("SELECT access_count FROM memories WHERE id = ?").get([e3.id]);
      expect(e3Db?.access_count).toBe(17);

      // e2 restored and searchable via FTS
      expect(get(store, e2.id)?.title).toBe("Missing DB row entry");
      expect(store.db!.query<{ id: string }>("SELECT id FROM memories_fts WHERE id = ?").get([e3.id])?.id).toBe(e3.id);

      // e4 remains tombstoned and invisible to get()
      expect(get(store, e4.id)).toBeNull();
      const tRow = store.db!.query<{ deleted_at: string | null }>("SELECT deleted_at FROM memories WHERE id = ?").get([e4.id]);
      expect(tRow?.deleted_at).toBeTruthy();

      // Vector index contains e2 again if json index was used
      const idxAfter = loadIndex(memoryDir);
      if (idxAfter) expect(idxAfter.entries[e2.id]).toBeDefined();

      // Second restore is completely idempotent: skipped === total
      const second = restoreFromMirror(store);
      expect(second.total).toBe(4);
      expect(second.skipped).toBe(second.total);
      expect(second.restored).toBe(0);
      expect(second.failed).toBe(0);

      if (process.platform !== "win32") {
        expect(statSync(memoryDir).mode & 0o777).toBe(0o700);
        expect(statSync(join(memoryDir, "memories")).mode & 0o777).toBe(0o700);
        expect(statSync(join(memoryDir, "memory.db")).mode & 0o777).toBe(0o600);
      }
    } finally {
      store.db?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("restore --from-mirror reports corrupt YAML as failed without aborting valid entries", async () => {
    const { root, memoryDir } = makeTmp();
    const store = openStore(memoryDir);
    try {
      const valid = propose(store, {
        title: "Valid survivor",
        content: "Must still be restored when another YAML file is corrupt",
        project: "corrupt-p",
        confirmed: true,
      });
      store.db!.close();

      // Wipe SQLite DB completely and write one corrupt YAML file
      rmSync(join(memoryDir, "memory.db"), { force: true });
      rmSync(join(memoryDir, "memory.db-wal"), { force: true });
      rmSync(join(memoryDir, "memory.db-shm"), { force: true });
      writeFileSync(join(memoryDir, "memories", "corrupt_entry.yaml"), ":::\n  bad: [unclosed", "utf8");

      const run1 = spawnSync("bun", [BIN, "restore", "--from-mirror", "--json", "--dir", root], {
        cwd: root,
        encoding: "utf8",
      });
      expect(run1.status).toBe(1);
      expect(run1.stderr).toContain("corrupt_entry.yaml");
      const report1 = JSON.parse(run1.stdout) as { restored: number; skipped: number; failed: number; total: number };
      expect(report1.restored).toBe(1);
      expect(report1.skipped).toBe(0);
      expect(report1.failed).toBe(1);
      expect(report1.total).toBe(2);

      // Second run skips the restored valid entry and still flags the corrupt one
      const run2 = spawnSync("bun", [BIN, "restore", "--from-mirror", "--json", "--dir", root], {
        cwd: root,
        encoding: "utf8",
      });
      expect(run2.status).toBe(1);
      const report2 = JSON.parse(run2.stdout) as { restored: number; skipped: number; failed: number };
      expect(report2.restored).toBe(0);
      expect(report2.skipped).toBe(1);
      expect(report2.failed).toBe(1);

      // Remove corrupt file and verify handleRestoreCommand returns 0 and skipped == total
      rmSync(join(memoryDir, "memories", "corrupt_entry.yaml"));
      const prevDir = process.env.MEMORY_DIR;
      process.env.MEMORY_DIR = memoryDir;
      try {
        const cleanRun = await captureOutput(() =>
          handleRestoreCommand({ positional: [], flags: { "from-mirror": "true", json: "true", dir: root } }),
        );
        expect(cleanRun.result).toBe(0);
        const cleanReport = JSON.parse(cleanRun.stdout) as { restored: number; skipped: number; failed: number; total: number };
        expect(cleanReport.skipped).toBe(cleanReport.total);
        expect(cleanReport.total).toBe(1);
        expect(cleanReport.restored).toBe(0);
        expect(cleanReport.failed).toBe(0);

        const reopened = openStore(memoryDir);
        expect(get(reopened, valid.id)?.content).toBe("Must still be restored when another YAML file is corrupt");
        reopened.db?.close();
      } finally {
        if (prevDir === undefined) delete process.env.MEMORY_DIR;
        else process.env.MEMORY_DIR = prevDir;
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

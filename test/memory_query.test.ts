import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { openStore } from "../src/store.ts";
import { putOriginal } from "../src/context/originals.ts";
import { parseFrames, verifyFrameRoundTrip, MAX_FRAME_BUILD_BYTES } from "../src/context/frames.ts";
import {
  queryOriginal,
  validateReadOnlySql,
  executeFramesSql,
  createReadOnlyAuthorizer,
} from "../src/context/query.ts";
import { TOOL_ANNOTATIONS } from "../src/mcp/annotations.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { makeTempRoot } from "./helpers.ts";

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

function setupStore() {
  const root = makeTempRoot();
  cleanups.push(root);
  const memoryDir = join(root, ".memory");
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  return { root, memoryDir, store: openStore(memoryDir) };
}

describe("T-604: frame parsing and round-trip verification", () => {
  test("parses wrapped JSON, JSONL, CSV, and kv_log with row addresses", () => {
    const jsonText = JSON.stringify({
      runs: [
        { id: "r1", status: "ok", duration_ms: 120, "http.status": 200 },
        { id: "r2", status: "failed", duration_ms: 450, "http.status": 502 },
      ],
    });
    const j = parseFrames(jsonText);
    expect(j.ok).toBe(true);
    expect(j.tables.length).toBe(1);
    expect(j.tables[0]!.name).toBe("runs");
    expect(j.tables[0]!.rows.map((r) => r.address)).toEqual(["$.runs[0]", "$.runs[1]"]);

    const jsonlText = [
      JSON.stringify({ run: 1, state: "ok" }),
      JSON.stringify({ run: 2, state: "failed" }),
    ].join("\n");
    const jl = parseFrames(jsonlText);
    expect(jl.tables[0]!.format).toBe("jsonl");
    expect(jl.tables[0]!.rows.map((r) => r.address)).toEqual(["line 1", "line 2"]);

    const csvText = "id,status,ms\n1,ok,10\n2,failed,99";
    const c = parseFrames(csvText);
    expect(c.tables[0]!.format).toBe("csv");
    expect(c.tables[0]!.rows.map((r) => r.address)).toEqual(["line 2", "line 3"]);

    const kvText = "ts=100 level=info status=ok\nts=200 level=error status=failed";
    const kv = parseFrames(kvText);
    expect(kv.tables[0]!.format).toBe("kv_log");
    expect(kv.tables[0]!.rows.length).toBe(2);
  });

  test("round-trip check rejects a tampered frame that does not match the original", () => {
    const original = JSON.stringify({ runs: [{ id: "r1", status: "ok" }] });
    const parsed = parseFrames(original);
    const tampered = structuredClone(parsed.tables[0]!);
    tampered.rows[0]!.values.status = "invented";
    const check = verifyFrameRoundTrip(original, tampered);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toContain("value mismatch");
  });

  test("enforces 16 MB frame build cap", () => {
    const huge = "a".repeat(MAX_FRAME_BUILD_BYTES + 10);
    const res = parseFrames(huge);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("cap");
  });
});

describe("T-604: memory_query execution, shortcuts, forgiving names, and read-only safety", () => {
  test("empty SQL lists schema; SELECT without FROM, shortcuts, and contains work", () => {
    const { store } = setupStore();
    const runs = [
      { id: "r1", status: "ok", message: "completed cleanly", http_status: 200 },
      { id: "r2", status: "failed", message: "connection timeout", http_status: 504 },
      { id: "r3", status: "failed", message: "upstream refused", http_status: 502 },
    ];
    const put = putOriginal(store, { text: JSON.stringify({ runs }), source: "test" });
    expect(put.handle).toBeTruthy();
    const handle = put.handle!;

    const schema = queryOriginal(store, { handle, sql: "" });
    expect(schema.ok).toBe(true);
    expect(schema.text).toContain("runs [json, 3 row(s)]");
    expect(schema.text).toContain("Examples:");

    const agg = queryOriginal(store, { handle, sql: "SELECT status, COUNT(*) GROUP BY status" });
    expect(agg.ok).toBe(true);
    expect(agg.understoodSql).toContain("FROM runs");
    expect(agg.text).toContain("[query understood as:");
    expect(agg.rows).toEqual([
      { status: "failed", "COUNT(*)": 2 },
      { status: "ok", "COUNT(*)": 1 },
    ]);

    const counted = queryOriginal(store, { handle, sql: "count status = 'failed'" });
    expect(counted.ok).toBe(true);
    expect(counted.rows?.[0]?.count).toBe(2);

    const found = queryOriginal(store, { handle, sql: "find id = r2" });
    expect(found.ok).toBe(true);
    expect(found.addresses).toEqual(["$.runs[1]"]);

    const grepped = queryOriginal(store, { handle, sql: "grep timeout" });
    expect(grepped.ok).toBe(true);
    expect(grepped.rows?.length).toBe(1);
    expect(grepped.addresses).toEqual(["$.runs[1]"]);

    const contains = queryOriginal(store, {
      handle,
      sql: "SELECT _address, id FROM runs WHERE message contains 'refused'",
    });
    expect(contains.ok).toBe(true);
    expect(contains.rows).toEqual([{ id: "r3" }]);
    expect(contains.addresses).toEqual(["$.runs[2]"]);
  });

  test("forgiving column names resolve uniquely and list candidates on ambiguity", () => {
    const { store } = setupStore();
    const data = JSON.stringify([
      { "net.latency": 12, status_code: 200, status_text: "ok" },
    ]);
    const handle = putOriginal(store, { text: data, source: "test" }).handle!;

    const dotted = queryOriginal(store, { handle, sql: "SELECT latency FROM rows" });
    expect(dotted.ok).toBe(true);
    expect(dotted.rows?.[0]?.net_latency).toBe(12);

    const ambig = queryOriginal(store, { handle, sql: "SELECT status FROM rows" });
    expect(ambig.ok).toBe(false);
    expect(ambig.error).toContain("ambiguous column");
    expect(ambig.error).toContain("status_code");
    expect(ambig.error).toContain("status_text");
  });

  test("rejects mutating statements, ATTACH, writable_schema, comments, and chaining", () => {
    for (const bad of [
      "ATTACH DATABASE '/tmp/x.db' AS x",
      "PRAGMA writable_schema = ON",
      "PRAGMA journal_mode = WAL",
      "INSERT INTO rows VALUES (1, 'a')",
      "UPDATE rows SET status = 'ok'",
      "DELETE FROM rows",
      "DROP TABLE rows",
      "SELECT 1; SELECT 2",
      "SELECT 1 -- comment",
      "SELECT load_extension('evil')",
    ]) {
      const check = validateReadOnlySql(bad);
      expect(check.ok).toBe(false);
    }

    expect(validateReadOnlySql("PRAGMA table_info(rows)").ok).toBe(true);
    expect(validateReadOnlySql("SELECT * FROM rows;").ok).toBe(true);
  });

  test("node:sqlite authorizer blocks ATTACH, PRAGMA writable_schema, and INSERT", () => {
    const authorizer = createReadOnlyAuthorizer({
      SQLITE_OK: 0,
      SQLITE_DENY: 1,
      SQLITE_SELECT: 21,
      SQLITE_READ: 20,
      SQLITE_FUNCTION: 31,
      SQLITE_PRAGMA: 19,
      SQLITE_RECURSIVE: 33,
    });
    expect(authorizer(21, null)).toBe(0);
    expect(authorizer(20, "runs")).toBe(0);
    expect(authorizer(19, "table_info")).toBe(0);
    expect(authorizer(19, "writable_schema")).toBe(1);
    expect(authorizer(24, "x.db")).toBe(1); // ATTACH
    expect(authorizer(18, "runs")).toBe(1); // INSERT
    expect(authorizer(31, "load_extension")).toBe(1);
    expect(authorizer(31, "count")).toBe(0);

    // Confirm real node:sqlite rejects writes when wired with setAuthorizer.
    const nodeCheck = spawnSync(
      "node",
      [
        "-e",
        `const s = require("node:sqlite");
         const db = new s.DatabaseSync(":memory:");
         db.exec("CREATE TABLE t(a INT); INSERT INTO t VALUES (1);");
         db.setAuthorizer((action, arg1) => {
           if (action === s.constants.SQLITE_SELECT || action === s.constants.SQLITE_READ) return s.constants.SQLITE_OK;
           if (action === s.constants.SQLITE_PRAGMA && arg1 === "table_info") return s.constants.SQLITE_OK;
           return s.constants.SQLITE_DENY;
         });
         const ok = db.prepare("SELECT a FROM t").all().length === 1;
         let blocked = 0;
         for (const bad of ["ATTACH ':memory:' AS x", "PRAGMA writable_schema = ON", "INSERT INTO t VALUES (2)"]) {
           try { db.exec(bad); } catch { blocked++; }
         }
         console.log(JSON.stringify({ ok, blocked }));`,
      ],
      { encoding: "utf8" },
    );
    expect(nodeCheck.status).toBe(0);
    expect(JSON.parse(nodeCheck.stdout.trim())).toEqual({ ok: true, blocked: 3 });
  });

  test("enforces timeout and value cap", () => {
    const tables = parseFrames(JSON.stringify([{ a: 1 }])).tables;
    const runaway = executeFramesSql(
      tables,
      "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r",
      { timeoutMs: 150 },
    );
    expect(runaway.ok).toBe(false);
    if (!runaway.ok) expect(runaway.timedOut).toBe(true);

    const capped = executeFramesSql(tables, "SELECT a FROM rows", { maxValueBytes: 5 });
    expect(capped.ok).toBe(false);
    if (!capped.ok) expect(capped.error).toContain("cap");
  });

  test("memory_query MCP tool is annotated read-only and routed through dispatch", async () => {
    const { root, memoryDir, store } = setupStore();
    expect(TOOL_ANNOTATIONS.memory_context?.readOnlyHint).toBe(true);
    const handle = putOriginal(store, {
      text: JSON.stringify([{ id: "m1", status: "ok" }]),
      source: "test",
    }).handle!;
    const res = await dispatchToolCall(
      { action: "query", handle, sql: "count" },
      {
        name: "memory_context",
        activeStore: store,
        activeMemoryDir: memoryDir,
        activeRoot: root,
        activeProfile: "full",
        enqueueWrites: () => {},
      },
    );
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain("1");
  });
});

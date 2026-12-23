import { describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, get, list, propose } from "../src/store.ts";
import { startSpan, resetTraceState } from "../src/observability/trace.ts";
import { ingestTraceSpans, computeSpanSignature } from "../src/observability/bridge.ts";
import { buildDailySummary } from "../src/intelligence/workflows.ts";
import { scanSecrets } from "../src/secrets.ts";

const BIN = join(import.meta.dir, "..", "bin", "musememory.ts");

function makeWorkspace(): { root: string; memoryDir: string } {
  const root = mkdtempSync(join(tmpdir(), "muse-t510-"));
  mkdirSync(join(root, ".git"), { recursive: true });
  const memoryDir = join(root, ".memory");
  mkdirSync(memoryDir, { recursive: true });
  return { root, memoryDir };
}

describe("T-510: OTel span bridge and deterministic daily summary", () => {
  test("startSpan redacts secrets from attributes and error payloads", () => {
    const { root, memoryDir } = makeWorkspace();
    const traceFile = join(memoryDir, "traces.ndjson");
    const prevTrace = process.env.MUSE_TRACE;
    const prevFile = process.env.MUSE_TRACE_FILE;
    process.env.MUSE_TRACE_FILE = traceFile;
    resetTraceState();

    const fakeSecret = ["sk", "proj", "abcdefghijklmnop1234567890"].join("-");
    try {
      const span = startSpan("mcp.tool", { "tool.name": "search", "debug.token": fakeSecret });
      span.fail(new Error(`auth failed for ${fakeSecret}`));

      const raw = readFileSync(traceFile, "utf8");
      expect(raw).not.toContain(fakeSecret);
      expect(scanSecrets(raw)).toHaveLength(0);
    } finally {
      if (prevTrace === undefined) delete process.env.MUSE_TRACE;
      else process.env.MUSE_TRACE = prevTrace;
      if (prevFile === undefined) delete process.env.MUSE_TRACE_FILE;
      else process.env.MUSE_TRACE_FILE = prevFile;
      resetTraceState();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("ingestTraceSpans deduplicates by sig=sha256(signature) and reinforces confidence on repeat", () => {
    const { root, memoryDir } = makeWorkspace();
    const store = openStore(memoryDir);
    const traceFile = join(memoryDir, "traces.ndjson");
    try {
      const errSpan = {
        traceId: "11111111111111111111111111111111",
        spanId: "aaaaaaaaaaaaaaaa",
        name: "mcp.tool",
        startTimeUnixNano: "1700000000000000000",
        endTimeUnixNano: "1700000000050000000",
        durationMs: 50,
        attributes: {
          "tool.name": "get_context",
          "error.type": "TimeoutError",
          "error.message": "SQLite lock wait exceeded 5000ms",
        },
        status: { code: "ERROR" },
      };
      const slowSpan = {
        traceId: "22222222222222222222222222222222",
        spanId: "bbbbbbbbbbbbbbbb",
        name: "retrieval.query",
        durationMs: 2400,
        attributes: { "tool.name": "hybridSearch" },
        status: { code: "OK" },
      };
      const costlySpan = {
        traceId: "33333333333333333333333333333333",
        spanId: "cccccccccccccccc",
        name: "llm.complete",
        durationMs: 400,
        attributes: { "llm.tokens": 12000 },
        status: { code: "OK" },
      };
      const healthySpan = {
        traceId: "44444444444444444444444444444444",
        spanId: "dddddddddddddddd",
        name: "mcp.tool",
        durationMs: 5,
        attributes: { "tool.name": "memory_read" },
        status: { code: "OK" },
      };

      // Repeat the identical error span twice in the NDJSON file
      writeFileSync(
        traceFile,
        [
          JSON.stringify(errSpan),
          JSON.stringify(errSpan),
          JSON.stringify(slowSpan),
          JSON.stringify(costlySpan),
          JSON.stringify(healthySpan),
        ].join("\n") + "\n",
        "utf8",
      );

      const report1 = ingestTraceSpans(store, memoryDir, { project: "otel-proj" });
      expect(report1.processed).toBe(5);
      expect(report1.created).toBe(3);
      expect(report1.reinforced).toBe(1);
      expect(report1.skipped).toBe(1);
      expect(report1.secretsBlocked).toBe(0);
      expect(report1.memoryIds).toHaveLength(3);

      const { sig } = computeSpanSignature("error", errSpan);
      const errMem = get(store, report1.memoryIds[0]!)!;
      expect(errMem.type).toBe("failure");
      expect(errMem.tags).toContain(`sig=${sig}`);
      expect(errMem.reinforcement).toBe(2);
      const confAfterTwo = errMem.confidence!;
      expect(confAfterTwo).toBeGreaterThan(0.3);

      // Ingesting a third repeat reinforces confidence further without creating a duplicate
      writeFileSync(traceFile, JSON.stringify(errSpan) + "\n", "utf8");
      const report2 = ingestTraceSpans(store, memoryDir, { project: "otel-proj" });
      expect(report2.created).toBe(0);
      expect(report2.reinforced).toBe(1);
      const errMemAfterThree = get(store, errMem.id)!;
      expect(errMemAfterThree.reinforcement).toBe(3);
      expect(errMemAfterThree.confidence!).toBeGreaterThan(confAfterTwo);
      expect(list(store, { project: "otel-proj" })).toHaveLength(3);
    } finally {
      store.db?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("Vibeguard blocks spans containing raw secrets before persistence", () => {
    const { root, memoryDir } = makeWorkspace();
    const store = openStore(memoryDir);
    const traceFile = join(memoryDir, "traces.ndjson");
    const fakeSecret = ["ghp", "1234567890abcdef1234567890abcdef1234"].join("_");
    try {
      const secretSpan = {
        traceId: "55555555555555555555555555555555",
        spanId: "eeeeeeeeeeeeeeee",
        name: "mcp.tool",
        durationMs: 12,
        attributes: { "error.message": `failed auth with ${fakeSecret}` },
        status: { code: "ERROR" },
      };
      const cleanSpan = {
        traceId: "66666666666666666666666666666666",
        spanId: "ffffffffffffffff",
        name: "mcp.tool",
        durationMs: 2500,
        attributes: { "tool.name": "search" },
        status: { code: "OK" },
      };

      writeFileSync(traceFile, [JSON.stringify(secretSpan), JSON.stringify(cleanSpan)].join("\n") + "\n", "utf8");

      const report = ingestTraceSpans(store, memoryDir, { project: "sec-proj" });
      expect(report.secretsBlocked).toBe(1);
      expect(report.created).toBe(1);
      const all = list(store, { project: "sec-proj" });
      expect(all).toHaveLength(1);
      expect(all[0]!.content).not.toContain(fakeSecret);
      expect(scanSecrets(all[0]!.content)).toHaveLength(0);

      // CLI `traces ingest --json` exits 1 when a secret span was blocked, while reporting structured counts
      const cli = spawnSync("bun", [BIN, "traces", "ingest", "--json", "--dir", root, "--project", "sec-proj"], {
        cwd: root,
        encoding: "utf8",
      });
      expect(cli.status).toBe(1);
      const cliJson = JSON.parse(cli.stdout) as { secretsBlocked: number };
      expect(cliJson.secretsBlocked).toBe(1);
    } finally {
      store.db?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("daily summary is byte-stable for a fixed store without LLM or daemon", () => {
    const { root, memoryDir } = makeWorkspace();
    const store = openStore(memoryDir);
    const targetDate = new Date().toISOString().slice(0, 10);
    try {
      propose(store, {
        title: "Daily summary capture A",
        content: "Captured deterministic event A",
        project: "daily-p",
        type: "decision",
        confirmed: true,
      });
      propose(store, {
        title: "Daily summary capture B",
        content: "Captured deterministic event B",
        project: "daily-p",
        type: "failure",
      });
      store.db!.close();

      const reopened = openStore(memoryDir);
      const s1 = buildDailySummary(reopened, root, memoryDir, { date: targetDate, project: "daily-p" });
      const s2 = buildDailySummary(reopened, root, memoryDir, { date: targetDate, project: "daily-p" });
      expect(s1.markdown).toBe(s2.markdown);
      expect(s1.markdown).toContain(`# Daily Summary (${targetDate})`);
      expect(s1.markdown).toContain("## Captures (");
      expect(s1.markdown).toContain("## Conflicts (");
      expect(s1.markdown).toContain("## Expiry Dry-Run (");
      expect(s1.markdown).toContain("## Open Loops (");
      reopened.db?.close();

      const cli1 = spawnSync("bun", [BIN, "daily-summary", "--date", targetDate, "--project", "daily-p", "--dir", root], {
        cwd: root,
        encoding: "utf8",
      });
      const cli2 = spawnSync("bun", [BIN, "daily-summary", "--date", targetDate, "--project", "daily-p", "--dir", root], {
        cwd: root,
        encoding: "utf8",
      });
      expect(cli1.status).toBe(0);
      expect(cli2.status).toBe(0);
      expect(cli1.stdout).toBe(cli2.stdout);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

import { describe, test, expect, afterEach } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as yaml from "js-yaml";
import {
  openStore,
  propose,
  confirm,
  get,
  recordAccess,
  fileForId,
  closeStore,
} from "../src/store.ts";
import { getFromYaml } from "../src/store/mirror.ts";
import {
  getMemoryById,
  getMemoryByIdempotencyKey,
  getMemoryByContentHash,
} from "../src/sqlite.ts";
import { queryContext } from "../src/retrieval.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import type { DispatchContext } from "../src/mcp/handlers/context.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const DIST_ENTRY = join(REPO_ROOT, "dist/index.js");
const REAL_MEMORY_DIR = join(REPO_ROOT, ".memory");

const tempRoots: string[] = [];

function makeTempDir(prefix = "muse-t501-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function runNodeCli(args: string[], memoryDir: string, input?: string) {
  return spawnSync("node", [DIST_ENTRY, ...args], {
    env: { ...process.env, MEMORY_DIR: memoryDir },
    input,
    encoding: "utf8",
    timeout: 15000,
  });
}

function runNodeMcp(requests: object[], memoryDir: string) {
  const init = {
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "t501-test", version: "1.0.0" },
    },
  };
  const payload = [init, ...requests].map((r) => JSON.stringify(r)).join("\n") + "\n";
  return spawnSync("node", [DIST_ENTRY, "mcp"], {
    env: { ...process.env, MEMORY_DIR: memoryDir },
    input: payload,
    encoding: "utf8",
    timeout: 15000,
  });
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("T-501: SQLite parameter bind safety across store, CLI, and MCP", () => {
  test("getMemoryById, lookup helpers, recordAccess, get, and getFromYaml reject or safely no-op on non-string/empty ids", async () => {
    const root = makeTempDir();
    const memoryDir = join(root, ".memory");
    const store = openStore(memoryDir);
    try {
      const created = propose(store, {
        content: "Valid memory entry for T-501 bind safety verification",
        project: "t501",
        title: "T-501 valid entry",
        type: "discovery",
      });
      const confirmed = confirm(store, created.id)!;
      expect(confirmed.id).toBe(created.id);

      const badIds: unknown[] = [undefined, null, "", { bad: true }, ["arr"], 12345, true];

      for (const bad of badIds) {
        expect(() => getMemoryById(store.db!, bad as string)).not.toThrow();
        expect(getMemoryById(store.db!, bad as string)).toBeNull();

        expect(() => getMemoryByIdempotencyKey(store.db!, bad as string)).not.toThrow();
        expect(getMemoryByIdempotencyKey(store.db!, bad as string)).toBeNull();

        expect(() => getMemoryByContentHash(store.db!, bad as string, bad as string)).not.toThrow();
        expect(getMemoryByContentHash(store.db!, bad as string, bad as string)).toBeNull();

        expect(() => get(store, bad as string)).not.toThrow();
        expect(get(store, bad as string)).toBeNull();

        expect(() => getFromYaml(store, bad as string)).not.toThrow();
        expect(getFromYaml(store, bad as string)).toBeNull();

        expect(() => fileForId(store, bad as string)).toThrow(TypeError);

        const malformedEntry = { ...confirmed, id: bad as string };
        expect(() => recordAccess(store, malformedEntry)).not.toThrow();
      }
    } finally {
      await closeStore(store);
    }
  });

  test("fresh temp MEMORY_DIR with YAML mirror missing id never throws SQLite bind error in get, queryContext, CLI, or MCP", async () => {
    const root = makeTempDir();
    const memoryDir = join(root, ".memory");
    const store = openStore(memoryDir);

    const created = propose(store, {
      content: "Fresh temp store discovery about sqlite parameter binding",
      project: "t501",
      title: "SQLite bind invariant",
      type: "discovery",
      confirmed: true,
    });
    confirm(store, created.id);

    // Drop a YAML mirror file missing its `id` field (mirrors the real-store failure mode)
    const missingIdStem = "m_1788296968578_missingidyaml";
    writeFileSync(
      join(store.dir, `${missingIdStem}.yaml`),
      yaml.dump({
        title: "Corrupt YAML without id",
        content: "Missing id field should never crash read or telemetry",
        project: "t501",
        status: "active",
        type: "discovery",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
      "utf8",
    );

    const numericIdStem = "m_1788296968579_numericidyaml";
    writeFileSync(
      join(store.dir, `${numericIdStem}.yaml`),
      yaml.dump({
        id: 999,
        title: "YAML with numeric id",
        content: "Numeric id should never reach SQLite bind",
        project: "t501",
        status: "active",
        type: "discovery",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
      "utf8",
    );

    // Direct read of malformed YAML mirrors must return null cleanly (not crash recordAccess -> getMemoryById)
    expect(() => getFromYaml(store, missingIdStem)).not.toThrow();
    expect(getFromYaml(store, missingIdStem)).toBeNull();
    expect(() => get(store, missingIdStem)).not.toThrow();
    expect(get(store, missingIdStem)).toBeNull();
    expect(() => get(store, numericIdStem)).not.toThrow();
    expect(get(store, numericIdStem)).toBeNull();

    // queryContext with recordAccess enabled must succeed
    const ctxRes = queryContext(store, "sqlite parameter binding", { limit: 5, recordAccess: true });
    expect(ctxRes.results.length).toBeGreaterThan(0);

    // MCP dispatch: memory_context(session) succeeds, and memory_context(read) with non-string id returns a clean toolError
    const dispatchCtx: DispatchContext = {
      name: "memory_context",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full",
      enqueueWrites: () => {},
    };
    const getContextRes = await dispatchToolCall({ action: "session", query: "sqlite parameter binding" }, dispatchCtx);
    expect(getContextRes.isError).toBeFalsy();

    for (const bad of [undefined, null, "", { bad: 1 }, ["arr"], 42]) {
      const readRes = await dispatchToolCall({ action: "read", id: bad }, dispatchCtx);
      expect(readRes.isError).toBe(true);
      expect(readRes.content[0]?.text).toContain("Invalid 'id'");
    }

    await closeStore(store);

    // Built dist/index.js under Node (node:sqlite) must not fail with SQLite bind TypeError
    if (existsSync(DIST_ENTRY)) {
      for (const cliArgs of [
        ["context", "sqlite"],
        ["search", "sqlite"],
        ["current", "get"],
        ["trace", missingIdStem],
      ]) {
        const res = runNodeCli(cliArgs, memoryDir);
        const combined = `${res.stdout}\n${res.stderr}`;
        expect(combined).not.toContain("Provided value cannot be bound to SQLite parameter");
        expect(combined).not.toContain("ERR_INVALID_ARG_TYPE");
        if (cliArgs[0] !== "trace") {
          expect(res.status).toBe(0);
        }
      }

      const mcpRes = runNodeMcp(
        [
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "memory_context", arguments: { action: "session", query: "sqlite" } },
          },
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "memory_context", arguments: { action: "read", id: { bad: 1 } } },
          },
        ],
        memoryDir,
      );
      expect(mcpRes.status).toBe(0);
      expect(mcpRes.stderr).not.toContain("Provided value cannot be bound to SQLite parameter");
      const lines = mcpRes.stdout.trim().split("\n").map((l) => JSON.parse(l));
      const ctxReply = lines.find((m) => m.id === 1);
      expect(ctxReply?.error).toBeUndefined();
      expect(ctxReply?.result?.isError).toBeFalsy();
      const readReply = lines.find((m) => m.id === 2);
      expect(readReply?.result?.isError).toBe(true);
      expect(readReply?.result?.content?.[0]?.text).toContain("Invalid 'id'");
    }
  });

  test("copied store (real .memory copy when present, or fixture copy) runs context, search, current get, trace, and MCP get_context without SQLite bind errors", async () => {
    const root = makeTempDir("muse-t501-copy-");
    const copiedMemoryDir = join(root, ".memory");
    let badStem = "m_1788296968578_realsamplemissingid";

    if (existsSync(REAL_MEMORY_DIR)) {
      cpSync(REAL_MEMORY_DIR, copiedMemoryDir, { recursive: true });
      const memDir = join(copiedMemoryDir, "memories");
      if (existsSync(memDir)) {
        for (const f of readdirSync(memDir)) {
          if (!f.endsWith(".yaml")) continue;
          try {
            const parsed = yaml.load(readFileSync(join(memDir, f), "utf8"), { schema: yaml.JSON_SCHEMA }) as Record<string, unknown> | null;
            if (parsed && typeof parsed === "object" && typeof parsed.id !== "string") {
              badStem = f.slice(0, -5);
              break;
            }
          } catch {}
        }
      }
    } else {
      mkdirSync(join(copiedMemoryDir, "memories"), { recursive: true });
      const s = openStore(copiedMemoryDir);
      const e = propose(s, {
        content: "Copied store baseline entry",
        project: "musememory",
        title: "Copied store baseline",
        type: "discovery",
        confirmed: true,
      });
      confirm(s, e.id);
      await closeStore(s);
      writeFileSync(
        join(copiedMemoryDir, "memories", `${badStem}.yaml`),
        yaml.dump({
          title: "Real-store style YAML missing id",
          content: "Missing id field in copied store",
          project: "musememory",
          status: "active",
          type: "fix",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
        "utf8",
      );
    }

    if (!existsSync(DIST_ENTRY)) return;

    for (const cliArgs of [
      ["context", "musememory"],
      ["search", "musememory"],
      ["current", "get"],
    ]) {
      const res = runNodeCli(cliArgs, copiedMemoryDir);
      const combined = `${res.stdout}\n${res.stderr}`;
      expect(combined).not.toContain("Provided value cannot be bound to SQLite parameter");
      expect(combined).not.toContain("ERR_INVALID_ARG_TYPE");
      expect(res.status).toBe(0);
    }

    const traceRes = runNodeCli(["trace", badStem], copiedMemoryDir);
    const traceCombined = `${traceRes.stdout}\n${traceRes.stderr}`;
    expect(traceCombined).not.toContain("Provided value cannot be bound to SQLite parameter");
    expect(traceCombined).not.toContain("ERR_INVALID_ARG_TYPE");

    const mcpRes = runNodeMcp(
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "memory_context", arguments: { action: "session", query: "musememory" } },
        },
      ],
      copiedMemoryDir,
    );
    expect(mcpRes.status).toBe(0);
    expect(mcpRes.stderr).not.toContain("Provided value cannot be bound to SQLite parameter");
    const lines = mcpRes.stdout.trim().split("\n").map((l) => JSON.parse(l));
    const ctxReply = lines.find((m) => m.id === 1);
    expect(ctxReply?.error).toBeUndefined();
    expect(ctxReply?.result?.isError).toBeFalsy();
  });
});

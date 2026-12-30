import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import Ajv from "ajv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { createServer, getCachedStore } from "../src/mcp.ts";
import { propose } from "../src/store.ts";
import { setCurrent, updateSessionHandoff } from "../src/governor.ts";
import { setCore } from "../src/core.ts";
import { setUserProfile } from "../src/user.ts";
import { STRUCTURED_OUTPUT_TOOLS, TOOL_OUTPUT_SCHEMAS } from "../src/mcp/output-schemas.ts";
import { LEAN_TOOL_DEFINITIONS } from "../src/mcp/lean-registry.ts";
import { makeTempRoot, cleanup } from "./helpers.ts";
import { join } from "node:path";

/**
 * #495: the structured-result half of the MCP surface.
 *
 * Drives the real server through the SDK's `InMemoryTransport` (as
 * `test/mcp_resources_prompts.test.ts` does) and checks the four promises the
 * change makes:
 *   1. `tools/list` advertises an `outputSchema` for every covered read tool and
 *      for no other tool, and `COVERED_CALLS` names a call for every one of them
 *      — the registry, the served schemas and the exercised set are the same
 *      list, so a new schema cannot ship unexercised;
 *   2. a call's `structuredContent` validates against that very schema (the
 *      installed `ajv`, not a hand-written assertion);
 *   3. `content[0].text` still parses to the same object — the text channel is
 *      unchanged, so a client that ignores `structuredContent` sees no
 *      difference;
 *   4. an error result is still `isError: true` with no `structuredContent`.
 */

const root = makeTempRoot();
const memoryDir = join(root, ".memory");
let client: Client;
let tools: Tool[];
let disconnect: () => Promise<void>;
let seededId: string;

// Same validator options the SDK's client uses: no strict-mode complaints, and
// `format` keywords are not enforced (the shipped schemas avoid them).
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });

async function connect(): Promise<{ client: Client; close: () => Promise<void> }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer(root);
  await server.connect(serverTransport);
  const sdkClient = new Client({ name: "mcp-structured-content-test", version: "1.0.0" }, { capabilities: {} });
  await sdkClient.connect(clientTransport);
  return {
    client: sdkClient,
    close: async () => {
      await sdkClient.close();
      await server.close();
    },
  };
}

function toolByName(name: string): Tool {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`tool '${name}' is missing from tools/list`);
  return tool;
}

/**
 * One representative lean call per covered read action, keyed by its historical
 * handler name (matching `STRUCTURED_OUTPUT_TOOLS` / `TOOL_OUTPUT_SCHEMAS`).
 */
const COVERED_CALLS: Record<string, { tool: string; args: Record<string, unknown> }> = {
  search: { tool: "memory_context", args: { action: "search", query: "structured tool results", limit: 5 } },
  memory_recall: { tool: "memory_context", args: { action: "recall", query: "structured tool results" } },
  get_context: { tool: "memory_context", args: { action: "session", query: "structured tool results" } },
  muse_health: { tool: "memory_verify", args: { action: "health" } },
  memory_read: { tool: "memory_context", args: { action: "read" } },
  graph_status: { tool: "memory_code_read", args: { action: "graph_status" } },
  memory_audit: { tool: "memory_verify", args: { action: "audit", limit: 5 } },
  memory_lifecycle_status: { tool: "memory_context", args: { action: "lifecycle_status" } },
  memory_roi: { tool: "memory_verify", args: { action: "roi" } },
};

function findLeanRoute(internalName: string): { tool: string; action: string } {
  for (const def of LEAN_TOOL_DEFINITIONS) {
    for (const [action, binding] of Object.entries(def.actions)) {
      if (binding.internalName === internalName) return { tool: def.name, action };
    }
  }
  throw new Error(`no lean route found for internal handler '${internalName}'`);
}

/** Validate a schema with ajv and fail with the validator's own errors. */
function assertValid(schema: unknown, value: unknown, label: string): void {
  const validate = ajv.compile(schema as object);
  const ok = validate(value);
  if (!ok) throw new Error(`${label} does not validate: ${JSON.stringify(validate.errors, null, 2)}`);
  expect(ok).toBe(true);
}

/**
 * Call a covered action through its lean tool and assert:
 *   1. `describe` exposes the exact per-action `outputSchema`;
 *   2. `structuredContent` validates against that schema via `ajv`;
 *   3. `content[0].text` parses to the exact same object.
 */
async function callStructured(
  internalName: string,
  extraArgs: Record<string, unknown>,
): Promise<{ structured: Record<string, unknown>; text: string }> {
  const route = COVERED_CALLS[internalName]!;
  const leanRoute = findLeanRoute(internalName);
  const described = await client.callTool({
    name: "memory_verify",
    arguments: { action: "describe", tool: leanRoute.tool, sub_action: leanRoute.action },
  });
  expect(described.isError).toBeUndefined();
  const describedPayload = JSON.parse((described.content as Array<{ text: string }>)[0]!.text);
  expect(describedPayload.outputSchema).toEqual(TOOL_OUTPUT_SCHEMAS[internalName]);

  const result = await client.callTool({ name: route.tool, arguments: { ...route.args, ...extraArgs } });
  expect(result.isError).toBeUndefined();

  const structured = result.structuredContent as Record<string, unknown> | undefined;
  expect(structured).toBeDefined();

  // 1. The payload matches the action's registered outputSchema.
  assertValid(describedPayload.outputSchema, structured, `${internalName} structuredContent`);

  // 2. The text channel is the same object, serialised exactly as before.
  const text = (result.content as Array<{ type: string; text: string }>)[0];
  expect(text.type).toBe("text");
  const parsed = JSON.parse(text.text);
  expect(parsed).toEqual(structured);
  expect(JSON.stringify(parsed)).toBe(JSON.stringify(structured));

  return { structured: structured!, text: text.text };
}

beforeAll(async () => {
  const store = getCachedStore(memoryDir);
  const entry = propose(store, {
    content:
      "Structured tool results carry the same object as the text block: search, memory_recall, get_context and muse_health publish an outputSchema.",
    project: "musememory",
    title: "Structured tool results slice",
    type: "architecture",
    confirmed: true,
    tags: ["mcp", "structured-content"],
  });
  seededId = entry.id;
  COVERED_CALLS.memory_read.args.id = seededId;
  propose(store, {
    content: "A second memory so retrieval pages have more than one candidate to rank.",
    project: "musememory",
    title: "Ranking companion entry",
    type: "decision",
    confirmed: true,
  });

  setCurrent(memoryDir, "Never read, write or modify the tracked .memory directory during a task.", "musememory");
  setCore(memoryDir, "directives", "Run every gate before opening a pull request.");
  setUserProfile(memoryDir, "# User Profile\n\n- Prefers Bun + TypeScript.\n");
  updateSessionHandoff(memoryDir, {
    status: "IN-PROGRESS",
    agent: "mcp-structured-content-test",
    task: "Verify structuredContent",
  });

  const connected = await connect();
  client = connected.client;
  disconnect = connected.close;
  tools = (await client.listTools()).tools;
});

afterAll(async () => {
  await disconnect?.();
  cleanup(root);
});

describe("#495: lean multiplexed tools keep per-action outputSchema in describe", () => {
  test("every covered read action keeps a strict object schema in TOOL_OUTPUT_SCHEMAS", () => {
    expect([...STRUCTURED_OUTPUT_TOOLS]).toEqual([
      "get_context",
      "graph_status",
      "memory_audit",
      "memory_lifecycle_status",
      "memory_read",
      "memory_recall",
      "memory_roi",
      "muse_health",
      "search",
    ]);
    for (const name of STRUCTURED_OUTPUT_TOOLS) {
      const schema = TOOL_OUTPUT_SCHEMAS[name];
      expect(schema).toBeDefined();
      expect(schema!.type).toBe("object");
      expect(schema!.properties).toBeTypeOf("object");
      expect(Array.isArray(schema!.required)).toBe(true);
      if (name === "memory_read") {
        expect(schema!.additionalProperties).toBe(true);
        const required = schema!.required as string[];
        for (const core of ["id", "title", "content", "project", "status", "created_at", "updated_at"]) {
          expect(required).toContain(core);
        }
      } else {
        expect(schema!.additionalProperties).toBe(false);
      }
    }
  });

  test("multiplexed lean tools omit root outputSchema on tools/list", () => {
    const advertised = tools.filter((t) => t.outputSchema !== undefined).map((t) => t.name);
    expect(advertised).toEqual([]);
    for (const control of ["memory_destructive", "memory_capture", "memory_state_read"]) {
      expect(toolByName(control).outputSchema).toBeUndefined();
    }
  });

  test("every covered action has a representative lean call", () => {
    expect(Object.keys(COVERED_CALLS).sort()).toEqual([...STRUCTURED_OUTPUT_TOOLS]);
  });

  test("no covered schema accepts an empty object", () => {
    for (const name of STRUCTURED_OUTPUT_TOOLS) {
      const validate = ajv.compile(TOOL_OUTPUT_SCHEMAS[name] as object);
      expect(validate({})).toBe(false);
    }
  });

  test("the search schema keeps required fields and optional withheld", () => {
    const search = TOOL_OUTPUT_SCHEMAS.search!;
    const required = search.required as string[];
    expect(required).toContain("results");
    expect(required).toContain("total_tokens_used");
    const properties = search.properties as Record<string, Record<string, unknown>>;
    expect(properties.results.type).toBe("array");
    expect(required).not.toContain("withheld");
  });
});

describe("#495: calls return validated structuredContent", () => {
  test("search returns the ranked page as structuredContent", async () => {
    const { structured } = await callStructured("search", { query: "structured tool results", limit: 5 });
    const results = structured.results as Array<Record<string, unknown>>;
    expect(results.length).toBeGreaterThan(0);
    expect(results.some((r) => r.id === seededId)).toBe(true);
    expect(typeof results[0].score).toBe("number");
    expect(structured.source).toBeTypeOf("string");
  });

  test("search honours the same schema on the at_time branch", async () => {
    const { structured } = await callStructured("search", {
      query: "structured tool results",
      at_time: new Date().toISOString(),
      limit: 5,
    });
    expect(Array.isArray(structured.results)).toBe(true);
  });

  test("memory_recall returns the same shape as search", async () => {
    const { structured } = await callStructured("memory_recall", { query: "structured tool results" });
    expect(Array.isArray(structured.results)).toBe(true);
    expect(structured.mode).toBeTypeOf("string");
  });

  test("get_context returns the rendered context and its parts", async () => {
    const { structured } = await callStructured("get_context", { query: "structured tool results" });
    expect(structured.markdown).toBeTypeOf("string");
    expect(structured.markdown as string).toContain("Never read, write or modify the tracked .memory directory");
    expect(Array.isArray(structured.constraints)).toBe(true);
    expect(structured.user_profile).toContain("Prefers Bun + TypeScript");
  });

  test("muse_health returns the five-pillar report", async () => {
    const { structured } = await callStructured("muse_health", {});
    const pillars = structured.pillars as Record<string, unknown>;
    expect(Object.keys(pillars).sort()).toEqual([
      "code_anchors",
      "doc_code_alignment",
      "negative_anti_patterns",
      "store_integrity",
      "technical_debt",
    ]);
    expect(structured.gate_status).toBeTypeOf("string");
    expect(typeof structured.overall_score).toBe("number");
  });

  test("every covered action is exercised against the real server", async () => {
    for (const name of STRUCTURED_OUTPUT_TOOLS) {
      await callStructured(name, {});
    }
  });

  test("memory_read returns the stored entry verbatim", async () => {
    const { structured } = await callStructured("memory_read", { id: seededId });
    expect(structured.id).toBe(seededId);
    expect(structured.title).toBe("Structured tool results slice");
    expect(structured.status).toBeTypeOf("string");
    expect(structured.created_at).toBeTypeOf("string");
    // Open root: fields outside the required core pass through untouched.
    expect(structured).toHaveProperty("tags");
  });

  test("graph_status returns the provider probe", async () => {
    const { structured } = await callStructured("graph_status", {});
    expect(["codegraph", "graphify", "none"]).toContain(structured.provider as string);
    expect(typeof structured.available).toBe("boolean");
    expect(structured.root).toBeTypeOf("string");
    // The `none` branch leaves these undefined; the text channel omits them.
    if (structured.provider === "none") expect(structured.available).toBe(false);
  });

  test("memory_audit returns a page of the trail", async () => {
    const { structured } = await callStructured("memory_audit", { limit: 5 });
    const entries = structured.entries as Array<Record<string, unknown>>;
    expect(typeof structured.total).toBe("number");
    expect(Array.isArray(entries)).toBe(true);
    expect(entries.length).toBe(structured.total as number);
    for (const record of entries) {
      expect(record.timestamp).toBeTypeOf("string");
      expect(record.operation).toBeTypeOf("string");
      expect(record.entry_id).toBeTypeOf("string");
    }
  });

  test("memory_lifecycle_status returns the counters with no sweep key", async () => {
    const { structured, text } = await callStructured("memory_lifecycle_status", {});
    const stats = structured.stats as Record<string, unknown>;
    expect(typeof stats.total).toBe("number");
    expect(stats.total as number).toBeGreaterThanOrEqual(2);
    expect(stats.by_status).toBeTypeOf("object");
    expect(stats.by_scope).toBeTypeOf("object");
    // No sweep ran, so the key is absent from the text channel exactly as before.
    expect(text).not.toContain('"sweep"');
  });

  test("memory_roi returns the reuse report", async () => {
    const { structured } = await callStructured("memory_roi", {});
    expect(structured.totalMemories as number).toBeGreaterThanOrEqual(2);
    expect(typeof structured.overallReuseSuccessRate).toBe("number");
    expect(Array.isArray(structured.topPerformingMemories)).toBe(true);
    expect(Array.isArray(structured.concerningMemories)).toBe(true);
  });

  test("memory_lifecycle_status reports the sweep when one is requested", async () => {
    // Last, because a sweep can legitimately change the store: the fresh seeded
    // entries should not move, but the assertion must not depend on that.
    const { structured } = await callStructured("memory_lifecycle_status", { sweep: true });
    const sweep = structured.sweep as Record<string, unknown>;
    expect(typeof sweep.swept).toBe("number");
    expect(Array.isArray(sweep.cold)).toBe(true);
    expect(Array.isArray(sweep.dormant)).toBe(true);
    expect(Array.isArray(sweep.archived)).toBe(true);
  });
});

describe("#495: the error path stays a plain tool error", () => {
  test("memory_read of an unknown id is a plain tool error", async () => {
    const result = await client.callTool({
      name: "memory_context",
      arguments: { action: "read", id: "m_0_does_not_exist" },
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = (result.content as Array<{ type: string; text: string }>)[0];
    expect(text.text).toContain("no entry with id m_0_does_not_exist");
  });

  test("a covered action that fails returns isError with no structuredContent", async () => {
    const result = await client.callTool({
      name: "memory_verify",
      arguments: { action: "health", project: "no-such-project-xyz" },
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = (result.content as Array<{ type: string; text: string }>)[0];
    expect(text.text).toContain('no memories for project "no-such-project-xyz"');
  });
});

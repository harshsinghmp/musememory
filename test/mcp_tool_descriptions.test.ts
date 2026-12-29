import { describe, test, expect, afterEach } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/mcp.ts";
import { MCP_TOOL_CATALOG } from "../src/mcp/catalog.ts";
import { ANNOTATED_TOOL_CATALOG } from "../src/mcp/annotations.ts";
import {
  getToolDescriptionMode,
  projectToolForMode,
  shortDescription,
  stripSchemaDescriptions,
  toolSurfaceByProfile,
} from "../src/mcp/descriptions.ts";
import { runDoctor, printDoctorReport } from "../src/doctor.ts";
import { openStore } from "../src/store.ts";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeTempRoot } from "./helpers.ts";

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

async function connect(root: string): Promise<{ client: Client; close: () => Promise<void> }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer(root);
  await server.connect(serverTransport);
  const client = new Client({ name: "mcp-tool-descriptions-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

async function withDescriptionMode<T>(mode: string | undefined, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.MUSE_TOOL_DESCRIPTIONS;
  if (mode === undefined) delete process.env.MUSE_TOOL_DESCRIPTIONS;
  else process.env.MUSE_TOOL_DESCRIPTIONS = mode;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.MUSE_TOOL_DESCRIPTIONS;
    else process.env.MUSE_TOOL_DESCRIPTIONS = previous;
  }
}

function hasDescriptionKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasDescriptionKey);
  if (!value || typeof value !== "object") return false;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === "description") return true;
    if (hasDescriptionKey(child)) return true;
  }
  return false;
}

describe("T-613: tool description modes", () => {
  test("MUSE_TOOL_DESCRIPTIONS parses full/compact/lazy and falls back to full", () => {
    expect(getToolDescriptionMode({})).toBe("full");
    expect(getToolDescriptionMode({ MUSE_TOOL_DESCRIPTIONS: "full" })).toBe("full");
    expect(getToolDescriptionMode({ MUSE_TOOL_DESCRIPTIONS: "compact" })).toBe("compact");
    expect(getToolDescriptionMode({ MUSE_TOOL_DESCRIPTIONS: "lazy" })).toBe("lazy");
    expect(getToolDescriptionMode({ MUSE_TOOL_DESCRIPTIONS: "bogus" })).toBe("full");
    expect(getToolDescriptionMode({ MUSE_TOOL_DESCRIPTIONS: "" })).toBe("full");
  });

  test("compact shortens descriptions and strips nested schema descriptions", () => {
    const ctxTool = ANNOTATED_TOOL_CATALOG.find((t) => t.name === "memory_context")!;
    const compact = projectToolForMode(ctxTool, "compact");
    expect(compact.description).toBe(shortDescription(ctxTool.description));
    expect(compact.description!.length).toBeLessThanOrEqual(90);
    expect(compact.inputSchema).toBeDefined();
    expect(hasDescriptionKey(compact.inputSchema)).toBe(false);
    // Structure survives: keys and required lists are still present.
    const fullProps = Object.keys((ctxTool.inputSchema as any).properties ?? {});
    const compactProps = Object.keys((compact.inputSchema as any).properties ?? {});
    expect(compactProps).toEqual(fullProps);
    expect(compact.name).toBe(ctxTool.name);
  });

  test("lazy keeps a short description, a generic input schema and no output schema", () => {
    const ctxTool = ANNOTATED_TOOL_CATALOG.find((t) => t.name === "memory_context")!;
    const lazy = projectToolForMode(ctxTool, "lazy");
    expect(lazy.description).toBe(shortDescription(ctxTool.description));
    expect(lazy.inputSchema).toEqual({ type: "object", properties: {} });
    expect("outputSchema" in lazy).toBe(false);
    expect(lazy.name).toBe(ctxTool.name);
    expect(projectToolForMode(ctxTool, "full")).toBe(ctxTool);
  });

  test("stripSchemaDescriptions is pure and removes only description keys", () => {
    const input = {
      type: "object",
      description: "root",
      properties: {
        query: { type: "string", description: "q" },
        nested: { type: "array", items: { type: "object", description: "x", properties: {} } },
      },
      required: ["query"],
    };
    expect(stripSchemaDescriptions(input)).toEqual({
      type: "object",
      properties: {
        query: { type: "string" },
        nested: { type: "array", items: { type: "object", properties: {} } },
      },
      required: ["query"],
    });
    expect(input.description).toBe("root");
  });

  test("the server serves every tool in every mode and lazy/compact cut the surface", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    mkdirSync(join(root, ".memory", "memories"), { recursive: true });
    const { client, close } = await connect(root);
    try {
      for (const mode of ["full", "compact", "lazy"] as const) {
        const { tools } = await withDescriptionMode(mode, () => client.listTools());
        expect(tools.length).toBe(12);
        expect(tools.map((t) => t.name).sort()).toEqual(MCP_TOOL_CATALOG.map((t) => t.name).sort());
        if (mode === "lazy") {
          for (const tool of tools) {
            expect(tool.inputSchema).toEqual({ type: "object", properties: {} });
            expect(tool.outputSchema).toBeUndefined();
            expect((tool.description ?? "").length).toBeLessThanOrEqual(90);
          }
        } else if (mode === "compact") {
          for (const tool of tools) {
            expect(hasDescriptionKey(tool.inputSchema)).toBe(false);
            expect(hasDescriptionKey(tool.outputSchema)).toBe(false);
          }
        } else {
          const original = ANNOTATED_TOOL_CATALOG.find((t) => t.name === "memory_context")!;
          const served = tools.find((t) => t.name === "memory_context")!;
          expect(served.description).toBe(original.description);
        }
      }

      // memory_verify(action="describe") returns the full lean tool entry and per-action schemas even under lazy.
      const lazyTools = await withDescriptionMode("lazy", () => client.listTools());
      expect(lazyTools.tools.some((t) => t.name === "memory_verify")).toBe(true);
      const described = await withDescriptionMode("lazy", () =>
        client.callTool({ name: "memory_verify", arguments: { action: "describe", tool: "memory_context" } }),
      );
      expect(described.isError).toBeUndefined();
      const payload = JSON.parse((described.content as Array<{ text: string }>)[0]!.text);
      expect(payload.name).toBe("memory_context");
      expect(payload.safety).toBe("RO");
      expect(payload.actions).toContain("search");

      const describedAction = await withDescriptionMode("lazy", () =>
        client.callTool({
          name: "memory_verify",
          arguments: { action: "describe", tool: "memory_context", sub_action: "search" },
        }),
      );
      expect(describedAction.isError).toBeUndefined();
      const actionPayload = JSON.parse((describedAction.content as Array<{ text: string }>)[0]!.text);
      expect(actionPayload.internalHandler).toBe("search");
      expect(actionPayload.outputSchema).toBeDefined();

      // An invalid env value falls back to full.
      const bogus = await withDescriptionMode("bogus", () => client.listTools());
      const bogusCtx = bogus.tools.find((t) => t.name === "memory_context")!;
      expect(bogusCtx.description).toBe(
        ANNOTATED_TOOL_CATALOG.find((t) => t.name === "memory_context")!.description,
      );
    } finally {
      await close();
    }
  });

  test("memory_verify(action=describe) returns metadata for every lean tool", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);
    const { dispatchToolCall } = await import("../src/mcp/dispatch.ts");
    const ctx = {
      name: "memory_verify",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    for (const tool of ANNOTATED_TOOL_CATALOG) {
      const res = await withDescriptionMode("lazy", () =>
        dispatchToolCall({ action: "describe", tool: tool.name }, ctx),
      );
      expect(res.isError).toBeFalsy();
      const payload = JSON.parse(res.content[0]!.text);
      expect(payload.name).toBe(tool.name);
      expect(payload.description).toBe(tool.description);
      expect(payload.annotations).toEqual(tool.annotations);
      expect(Array.isArray(payload.actions)).toBe(true);
    }
    const unknown = await dispatchToolCall({ action: "describe", tool: "not_a_tool" }, ctx);
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain("unknown tool not_a_tool");
  });

  test("snapshot: token cost per profile in full description mode", async () => {
    const full = await toolSurfaceByProfile("full");
    expect(full).toEqual({
      readonly: { count: 7, tokens: 1625 },
      core: { count: 11, tokens: 2638 },
      full: { count: 12, tokens: 2878 },
    });
    const compact = await toolSurfaceByProfile("compact");
    const lazy = await toolSurfaceByProfile("lazy");
    for (const profile of Object.keys(full)) {
      expect(compact[profile]!.count).toBe(full[profile]!.count);
      expect(lazy[profile]!.count).toBe(full[profile]!.count);
      expect(compact[profile]!.tokens).toBeLessThan(full[profile]!.tokens);
      expect(lazy[profile]!.tokens).toBeLessThan(compact[profile]!.tokens);
    }
  });

  test("doctor reports and prints the tool-surface cost per profile", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const report = await runDoctor(root);
    expect(report.tools?.mode).toBe("full");
    expect(report.tools?.profiles.full).toEqual({ count: 12, tokens: 2878 });
    expect(report.tools?.profiles.core).toEqual({ count: 11, tokens: 2638 });
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    try {
      printDoctorReport(report);
    } finally {
      console.log = originalLog;
    }
    const printed = logs.join("\n");
    expect(printed).toContain("[TOOLS] MCP Tool Surface (descriptions: full)");
    expect(printed).toContain("MUSE_TOOL_DESCRIPTIONS=compact|lazy");
    expect(printed).toContain("full");
    expect(printed).toContain("2878 tokens");
  });
});

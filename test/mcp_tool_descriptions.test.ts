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
    const search = ANNOTATED_TOOL_CATALOG.find((t) => t.name === "search")!;
    const compact = projectToolForMode(search, "compact");
    expect(compact.description).toBe(shortDescription(search.description));
    expect(compact.description!.length).toBeLessThanOrEqual(90);
    expect(compact.inputSchema).toBeDefined();
    expect(hasDescriptionKey(compact.inputSchema)).toBe(false);
    expect(compact.outputSchema).toBeDefined();
    expect(hasDescriptionKey(compact.outputSchema)).toBe(false);
    // Structure survives: keys and required lists are still present.
    const fullProps = Object.keys((search.inputSchema as any).properties ?? {});
    const compactProps = Object.keys((compact.inputSchema as any).properties ?? {});
    expect(compactProps).toEqual(fullProps);
    expect(compact.name).toBe(search.name);
  });

  test("lazy keeps a short description, a generic input schema and no output schema", () => {
    const search = ANNOTATED_TOOL_CATALOG.find((t) => t.name === "search")!;
    const lazy = projectToolForMode(search, "lazy");
    expect(lazy.description).toBe(shortDescription(search.description));
    expect(lazy.inputSchema).toEqual({ type: "object", properties: {} });
    expect("outputSchema" in lazy).toBe(false);
    expect(lazy.name).toBe(search.name);
    expect(projectToolForMode(search, "full")).toBe(search);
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
        expect(tools.length).toBe(128);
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
          const original = ANNOTATED_TOOL_CATALOG.find((t) => t.name === "search")!;
          const served = tools.find((t) => t.name === "search")!;
          expect(served.description).toBe(original.description);
          expect(served.outputSchema).toBeDefined();
        }
      }

      // memory_describe is present and returns the full entry even under lazy.
      const lazyTools = await withDescriptionMode("lazy", () => client.listTools());
      expect(lazyTools.tools.some((t) => t.name === "memory_describe")).toBe(true);
      const described = await withDescriptionMode("lazy", () =>
        client.callTool({ name: "memory_describe", arguments: { tool: "search" } }),
      );
      expect(described.isError).toBeUndefined();
      const payload = JSON.parse((described.content as Array<{ text: string }>)[0]!.text);
      expect(payload).toEqual(ANNOTATED_TOOL_CATALOG.find((t) => t.name === "search")!);

      // An invalid env value falls back to full.
      const bogus = await withDescriptionMode("bogus", () => client.listTools());
      const bogusSearch = bogus.tools.find((t) => t.name === "search")!;
      expect(bogusSearch.description).toBe(
        ANNOTATED_TOOL_CATALOG.find((t) => t.name === "search")!.description,
      );
    } finally {
      await close();
    }
  });

  test("memory_describe returns the same text as full mode for every tool", async () => {
    const root = makeTempRoot();
    cleanups.push(root);
    const memoryDir = join(root, ".memory");
    mkdirSync(join(memoryDir, "memories"), { recursive: true });
    const store = openStore(memoryDir);
    const { dispatchToolCall } = await import("../src/mcp/dispatch.ts");
    const ctx = {
      name: "memory_describe",
      activeStore: store,
      activeMemoryDir: memoryDir,
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    for (const tool of ANNOTATED_TOOL_CATALOG) {
      const res = await withDescriptionMode("lazy", () =>
        dispatchToolCall({ tool: tool.name }, ctx),
      );
      expect(res.isError).toBeFalsy();
      expect(JSON.parse(res.content[0]!.text)).toEqual(tool);
    }
    const unknown = await dispatchToolCall({ tool: "not_a_tool" }, ctx);
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain("unknown tool not_a_tool");
  });

  test("snapshot: token cost per profile in full description mode", async () => {
    const full = await toolSurfaceByProfile("full");
    expect(full).toEqual({
      core: { count: 5, tokens: 4511 },
      coding: { count: 9, tokens: 2744 },
      debugging: { count: 10, tokens: 2215 },
      review: { count: 12, tokens: 3310 },
      architecture: { count: 27, tokens: 6038 },
      maintenance: { count: 16, tokens: 3960 },
      full: { count: 128, tokens: 27128 },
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
    expect(report.tools?.profiles.full).toEqual({ count: 128, tokens: 27128 });
    expect(report.tools?.profiles.core).toEqual({ count: 5, tokens: 4511 });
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
    expect(printed).toContain("27128 tokens");
  });
});

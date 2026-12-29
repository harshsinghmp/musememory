import { describe, test, expect, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  formatContractNote,
  parseContractNote,
  type CompressionContract,
} from "../src/context/contract.ts";
import { produceShortenedView, SECRET_NO_COPY_NOTE } from "../src/context/producers.ts";
import { compressPromptContext } from "../src/compress.ts";
import { openStore, type Store } from "../src/store.ts";
import { makeTempRoot } from "./helpers.ts";

const BIN = join(import.meta.dir, "..", "bin", "memory.ts");

const HANDLE = "a1b2c3d4e5f60718";

function tempStore(): { root: string; memoryDir: string; store: Store } {
  const root = makeTempRoot();
  const memoryDir = join(root, ".memory");
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  return { root, memoryDir, store: openStore(memoryDir) };
}

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

describe("T-601: compression contract note grammar", () => {
  test("level 1 declares formatting only and no omission", () => {
    const note = formatContractNote({
      level: 1,
      kind: "formatting only",
      kept: "kept 4 of 5 tokens",
    });
    expect(note).toMatch(/^\[muse: level 1, formatting only: kept 4 of 5 tokens; all values preserved, nothing omitted\]$/);
    const parsed = parseContractNote(note);
    expect(parsed).toEqual({ level: 1, kind: "formatting only", handle: undefined, noCopy: false });
  });

  test("level 1 rejects any declared omission", () => {
    expect(() =>
      formatContractNote({ level: 1, kind: "formatting only", omitted: { lines: 1 } }),
    ).toThrow(/level-1/);
  });

  test("level 2 counts repeats without saying 'do not guess'", () => {
    const note = formatContractNote({
      level: 2,
      kind: "repeats only",
      kept: "kept 2 of 9 tokens",
      omitted: { repeats: 3 },
    });
    expect(note).toContain("[muse: level 2, repeats only");
    expect(note).toContain("every kind of line shown, 3 repeats counted");
    expect(note).not.toContain("do not guess");
    const parsed = parseContractNote(note);
    expect(parsed?.level).toBe(2);
    expect(parsed?.handle).toBeUndefined();
  });

  test("level 2 rejects non-repeat omissions", () => {
    expect(() =>
      formatContractNote({ level: 2, kind: "repeats only", omitted: { passages: 2 } }),
    ).toThrow(/level-2/);
  });

  test("level 3 requires a recovery handle", () => {
    expect(() =>
      formatContractNote({ level: 3, kind: "focused", omitted: { passages: 3 } }),
    ).toThrow(/level-3/);
  });

  test("level 3 with recovery emits the exact call and round-trips", () => {
    const note = formatContractNote({
      level: 3,
      kind: "focused",
      kept: "kept 3 of 240 passages",
      omitted: { passages: 237 },
      recovery: { handle: HANDLE, tool: "memory_more", about: "retry policy" },
    });
    expect(note).toContain("237 passages NOT shown, do not guess them");
    expect(note).toContain(`memory_more(handle='${HANDLE}', about='retry policy')`);
    expect(note.split("\n").length).toBe(1);
    const parsed = parseContractNote(note);
    expect(parsed).toEqual({ level: 3, kind: "focused", handle: HANDLE, noCopy: false });
  });

  test("a secret no-copy note is allowed at level 3 without a handle", () => {
    const note = formatContractNote({
      level: 3,
      kind: "focused",
      kept: "kept 3 of 240 passages",
      omitted: { passages: 237 },
      notes: [SECRET_NO_COPY_NOTE],
    });
    expect(note).toContain("no copy kept");
    expect(note).not.toContain("memory_more(handle=");
    const parsed = parseContractNote(note);
    expect(parsed?.level).toBe(3);
    expect(parsed?.noCopy).toBe(true);
    expect(parsed?.handle).toBeUndefined();
  });

  test("contract quoting escapes a single quote in an about hint", () => {
    const note = formatContractNote({
      level: 3,
      kind: "focused",
      recovery: { handle: HANDLE, about: "user's retry" },
    });
    expect(note).toContain(`about='user\\'s retry'`);
  });
});

describe("T-601: producers emit a note and store their original", () => {
  test("compressPromptContext level 1 and 2 produce contract metadata", () => {
    const text = [
      "### Active Working Constraints (CURRENT.md)",
      "",
      "- Keep every fact.",
      "",
      "",
      "",
      "repeat me",
      "repeat me",
      "repeat me",
      "repeat me",
    ].join("\n");
    const light = compressPromptContext(text, { level: "light" });
    expect(light.contract.level).toBe(1);
    expect(light.contract.omitted).toEqual({});
    expect(light.note).toContain("[muse: level 1, formatting only:");
    expect(light.note).toContain("all values preserved, nothing omitted");

    const aggressive = compressPromptContext(text, { level: "aggressive" });
    expect(aggressive.contract.level).toBe(2);
    expect(aggressive.contract.omitted.repeats).toBe(3);
    expect(aggressive.compressed).toContain("repeat me  [×4]");
    expect(aggressive.note).toContain("every kind of line shown, 3 repeats counted");
  });

  test("produceShortenedView stores a level-3 original and names its handle", () => {
    const { root, memoryDir, store } = tempStore();
    cleanups.push(root);
    const original = Array.from({ length: 40 }, (_, i) => `line ${i + 1}: detail ${i + 1}`).join("\n");
    const shown = original.split("\n").slice(0, 5).join("\n");
    const produced = produceShortenedView(store, {
      text: original,
      shown,
      source: "test_producer",
      level: 3,
      kind: "focused",
      kept: "kept 5 of 40 lines",
      omitted: { lines: 35 },
      about: "detail 37",
    });
    expect(produced.stored).toBe(true);
    expect(produced.handle).toMatch(/^[0-9a-f]{16}$/);
    expect(produced.note).toContain("35 lines NOT shown");
    expect(produced.note).toContain(`memory_more(handle='${produced.handle}'`);
    expect(produced.contract).toEqual({
      level: 3,
      declaredFormatting: [],
      omitted: { lines: 35 },
      recovery: {
        handle: produced.handle!,
        tool: "memory_more",
        args: { about: "detail 37" },
      },
    });
    expect(memoryDir.length).toBeGreaterThan(0);
  });

  test("note round-trips through the MCP memory_compress output", async () => {
    const { root, store } = tempStore();
    cleanups.push(root);
    const { dispatchToolCall } = await import("../src/mcp/dispatch.ts");
    const text = "### Relevant Memories & Learned Patterns\n\n\n\nkeep this fact\n";
    const ctx = {
      name: "memory_context",
      activeStore: store,
      activeMemoryDir: join(root, ".memory"),
      activeRoot: root,
      activeProfile: "full" as const,
      enqueueWrites: () => {},
    };
    const res = await dispatchToolCall({ action: "compress", text, level: "light" }, ctx);
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(res.content[0]!.text);
    expect(payload.note).toMatch(/^\[muse: level 1, formatting only:/);
    expect(payload.recovery.handle).toMatch(/^[0-9a-f]{16}$/);
    expect(parseContractNote(payload.note)?.level).toBe(1);
  });

  test("note and handle round-trip through CLI compress -> memory more", () => {
    const { root } = tempStore();
    cleanups.push(root);
    const text = "alpha   beta\n\n\n\ngamma";
    const compressed = spawnSync("bun", [BIN, "compress", text, "--json"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(compressed.status).toBe(0);
    const payload = JSON.parse(compressed.stdout);
    expect(payload.note).toMatch(/^\[muse: level 1, formatting only:/);
    expect(payload.compressed).toBe("alpha beta\n\ngamma");
    const handle = payload.recovery.handle as string;
    expect(handle).toMatch(/^[0-9a-f]{16}$/);

    const more = spawnSync("bun", [BIN, "more", handle], { cwd: root, encoding: "utf8" });
    expect(more.status).toBe(0);
    expect(more.stdout).toContain("alpha   beta");
  });
});

import { describe, test, expect, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  selectFocusedPassages,
  focusScoredEntries,
  DEFAULT_FOCUS_KEEP,
} from "../src/context/focus.ts";
import { formatPromptContext } from "../src/retrieval.ts";
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { openStore, save, type Store } from "../src/store.ts";
import { makeTempRoot } from "./helpers.ts";

const BIN = join(import.meta.dir, "..", "bin", "memory.ts");

const cleanups: string[] = [];
afterEach(() => {
  while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true });
});

function tempStore(): { root: string; memoryDir: string; store: Store } {
  const root = makeTempRoot();
  cleanups.push(root);
  const memoryDir = join(root, ".memory");
  mkdirSync(join(memoryDir, "memories"), { recursive: true });
  return { root, memoryDir, store: openStore(memoryDir) };
}

function filler(n: number): string {
  return Array.from(
    { length: n },
    (_, i) =>
      `Filler paragraph ${i + 1} covers scheduling, billing and release coordination. It adds no detail about authentication tokens or why sessions expire.`,
  ).join("\n\n");
}

function longAuthEntry(): string {
  return [
    "# Auth notes",
    "",
    "General service overview paragraph with no special detail.",
    "",
    "## Expiry behaviour",
    "",
    "The auth token expires after 24 hours. Expired tokens are rejected with 401 and the client must refresh them.",
    "",
    "## Operations",
    "",
    filler(14),
  ].join("\n");
}

function storeAuthEntry(store: Store, content = longAuthEntry()) {
  const now = new Date().toISOString();
  save(store, {
    id: "m_auth_focus",
    title: "Why auth tokens expire",
    content,
    project: "test",
    status: "confirmed",
    created_at: now,
    updated_at: now,
    tags: ["auth"],
  });
}

describe("T-610: focus-aware passage selection", () => {
  test("keeps the relevant paragraph buried in filler and accounts omissions exactly", () => {
    const text = longAuthEntry();
    const result = selectFocusedPassages(text, "why did auth expire", { keep: 0.3 });
    expect(result.changed).toBe(true);
    expect(result.method).toBe("hashed-trigram+bm25");
    expect(result.text).toContain("The auth token expires after 24 hours.");
    expect(result.text).toContain("## Expiry behaviour");
    expect(result.text).not.toContain("Filler paragraph 1 covers");
    expect(result.tokensAfter).toBeLessThanOrEqual(result.budgetTokens);

    const markers = [...result.text.matchAll(/\[… (\d+) paragraphs? omitted …\]/g)];
    const markerTotal = markers.reduce((sum, m) => sum + Number(m[1]), 0);
    expect(markerTotal).toBe(result.omittedUnits);
    expect(markerTotal).toBeGreaterThan(0);
    expect(result.omittedUnits).toBe(
      result.units.filter((u) => u.kind !== "heading" && !u.kept).length,
    );

    // Source order is preserved: the kept expiry paragraph precedes every filler/gap.
    expect(result.text.indexOf("## Expiry behaviour")).toBeLessThan(
      result.text.indexOf("## Operations"),
    );
    expect(result.text.indexOf("The auth token expires")).toBeLessThan(
      result.text.indexOf("paragraphs omitted"),
    );
  });

  test("is deterministic for the same input and focus", () => {
    const text = longAuthEntry();
    const a = selectFocusedPassages(text, "why did auth expire", { keep: 0.4 });
    const b = selectFocusedPassages(text, "why did auth expire", { keep: 0.4 });
    expect(a).toEqual(b);
    expect(a.text).toBe(b.text);
  });

  test("never exceeds the budget across keep ratios (except a single oversized unit)", () => {
    const text = longAuthEntry();
    for (const keep of [0.25, 0.4, 0.5, 0.75]) {
      const result = selectFocusedPassages(text, "why did auth expire", { keep });
      if (result.changed) {
        expect(result.tokensAfter).toBeLessThanOrEqual(result.budgetTokens);
      }
    }
  });

  test("headings pin only when they cost at most half the budget", () => {
    const smallHeading = ["# Notes", "", filler(10)].join("\n\n");
    const pinned = selectFocusedPassages(smallHeading, "authentication tokens expire", {
      keep: 0.5,
    });
    expect(pinned.changed).toBe(true);
    expect(pinned.text).toContain("# Notes");

    // A giant heading costs more than half the tiny budget: it is not pinned and
    // does not fit with the kept paragraph, so it is omitted.
    const hugeHeading = `# ${"Auth notes ".repeat(25)}`.trim();
    const headingHeavy = [hugeHeading, "", "Auth tokens expire after 24 hours.", "", filler(8)].join(
      "\n\n",
    );
    const unpinned = selectFocusedPassages(headingHeavy, "auth tokens expire", {
      keep: 0.15,
    });
    expect(unpinned.changed).toBe(true);
    expect(unpinned.text).not.toContain(hugeHeading);
    expect(unpinned.text).toContain("Auth tokens expire after 24 hours.");
  });

  test("splits oversized paragraphs at sentence ends into bounded units", () => {
    const sentences = Array.from(
      { length: 24 },
      (_, i) =>
        `Sentence ${i + 1} describes unrelated operational detail number ${i + 1} for the release pipeline.`,
    );
    const text = `# Log\n\n${sentences.join(" ")}`;
    const result = selectFocusedPassages(text, "release pipeline detail", {
      keep: 0.4,
      maxUnitTokens: 40,
    });
    expect(result.changed).toBe(true);
    expect(result.totalUnits).toBeGreaterThan(4);
    expect(result.units.filter((u) => u.kind === "paragraph").length).toBeGreaterThan(4);
    expect(result.tokensAfter).toBeLessThanOrEqual(result.budgetTokens);
  });

  test("entries under 4 units pass whole", () => {
    const short = "One paragraph.\n\nTwo paragraph.\n\nThree paragraph.";
    const result = selectFocusedPassages(short, "one", { keep: 0.1 });
    expect(result.changed).toBe(false);
    expect(result.text).toBe(short);
    expect(result.omittedUnits).toBe(0);
  });

  test("keep >= 1, empty focus and no-gain cases pass through unchanged", () => {
    const text = longAuthEntry();
    expect(selectFocusedPassages(text, "", { keep: 0.2 }).text).toBe(text);
    expect(selectFocusedPassages(text, "why did auth expire", { keep: 1 }).text).toBe(text);
    expect(DEFAULT_FOCUS_KEEP).toBe(0.5);

    // A gap marker costs more than the tokens saved, so there is no gain.
    const tiny = "aa\n\nbb\n\ncc\n\ndd";
    const noGain = selectFocusedPassages(tiny, "aa", { keep: 0.75 });
    expect(noGain.changed).toBe(false);
    expect(noGain.text).toBe(tiny);
  });

  test("focusScoredEntries preserves the original provenance hash", () => {
    const text = longAuthEntry();
    const results: Array<{
      entry: { id: string; content: string; content_hash?: string };
      score: number;
    }> = focusScoredEntries(
      [{ entry: { id: "m1", content: text }, score: 0.9 }],
      "why did auth expire",
      0.3,
    );
    expect(results[0].entry.content).toContain("paragraphs omitted");
    expect(results[0].entry.content_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("T-610: recall and context wiring", () => {
  test("memory_recall and get_context expose keep and focus in the catalog", () => {
    for (const name of ["memory_recall", "search", "get_context"]) {
      const tool = ACTION_CATALOG.find((t) => t.name === name);
      expect(tool?.inputSchema.properties?.keep).toBeDefined();
      expect(tool?.inputSchema.properties?.focus).toBeDefined();
    }
  });

  test("formatPromptContext focuses bodies when keep < 1 and keeps cache keys distinct", () => {
    const { memoryDir, store } = tempStore();
    storeAuthEntry(store);

    const plain = formatPromptContext(store, memoryDir, "why did auth expire", {
      project: "test",
      limit: 5,
    });
    expect(plain.entries.length).toBe(1);
    expect(plain.markdown).toContain("Filler paragraph 14");

    const focused = formatPromptContext(store, memoryDir, "why did auth expire", {
      project: "test",
      limit: 5,
      keep: 0.3,
    });
    expect(focused.markdown).toContain("The auth token expires after 24 hours.");
    expect(focused.markdown).toContain("paragraphs omitted");
    expect(focused.markdown).not.toContain("Filler paragraph 1 covers");
  });

  test("memory_recall shortens entry content under keep and preserves the receipt hash", async () => {
    const { root, memoryDir, store } = tempStore();
    storeAuthEntry(store);
    const res = await dispatchToolCall(
      { action: "recall", query: "why did auth expire", keep: 0.3 },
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
    const payload = JSON.parse(res.content[0]!.text);
    expect(payload.results.length).toBeGreaterThan(0);
    expect(payload.results[0].content).toContain("paragraphs omitted");
    expect(payload.results[0].content_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("get_context focuses markdown and structured entries under keep", async () => {
    const { root, memoryDir, store } = tempStore();
    storeAuthEntry(store);
    const res = await dispatchToolCall(
      { action: "session", query: "why did auth expire", keep: 0.3 },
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
    const payload = JSON.parse(res.content[0]!.text);
    expect(payload.markdown).toContain("paragraphs omitted");
    expect(payload.entries[0].content).toContain("paragraphs omitted");
    expect(payload.entries[0].content_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("CLI recall --keep prints focused content and rejects an out-of-range keep", () => {
    const { root, store } = tempStore();
    storeAuthEntry(store);
    const ok = spawnSync(
      "bun",
      [BIN, "recall", "why did auth expire", "--keep", "0.3", "--json"],
      { cwd: root, encoding: "utf8" },
    );
    expect(ok.status).toBe(0);
    const payload = JSON.parse(ok.stdout);
    expect(payload.results.length).toBeGreaterThan(0);
    expect(payload.results[0].content).toContain("paragraphs omitted");

    const bad = spawnSync("bun", [BIN, "recall", "auth", "--keep", "2"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--keep");
  });
});

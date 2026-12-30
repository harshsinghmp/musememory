import { describe, test, expect, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import Ajv from "ajv";
import {
  selectSharedBudgetPassages,
  applySharedBudgetToEntries,
  type SharedBudgetSelection,
} from "../src/context/shared.ts";
import { produceSharedBudgetView } from "../src/context/producers.ts";
import { recoverOriginal } from "../src/context/recover.ts";
import { readOriginalText } from "../src/context/originals.ts";
import { computeContentDigest } from "../src/util/digest.ts";
import { ACTION_CATALOG } from "../src/mcp/action-catalog.ts";
import { dispatchToolCall } from "../src/mcp/dispatch.ts";
import { SEARCH_OUTPUT_SCHEMA } from "../src/mcp/output-schemas.ts";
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

function filler(n: number, topic: string): string {
  return Array.from(
    { length: n },
    (_, i) =>
      `Filler paragraph ${i + 1} covers ${topic} scheduling, billing and release coordination across teams. It says nothing about proxy timeouts or retry backoff.`,
  ).join("\n\n");
}

function bigReleaseMemory(): string {
  return [
    "# Release notes",
    "",
    filler(18, "deployment"),
    "",
    "A retry happens once when the nightly import fails.",
  ].join("\n");
}

function retryMemory(): string {
  return [
    "# Incident notes",
    "",
    "The retry uses exponential backoff with jitter after the proxy timeout. This keeps traffic smooth.",
    "",
    filler(4, "office"),
  ].join("\n");
}

function unrelatedMemory(): string {
  return ["# Unrelated", "", filler(6, "cafeteria menus")].join("\n");
}

function sharedFixture(): Array<{ id: string; content: string }> {
  return [
    { id: "m_611_release_big", content: bigReleaseMemory() },
    { id: "m_611_office_mid", content: unrelatedMemory() },
    { id: "m_611_retry_small", content: retryMemory() },
  ];
}

function storeEntries(store: Store, entries: Array<{ id: string; content: string }>) {
  const now = new Date().toISOString();
  for (const e of entries) {
    save(store, {
      id: e.id,
      title: e.id,
      content: e.content,
      project: "test",
      status: "confirmed",
      created_at: now,
      updated_at: now,
      tags: ["shared-budget"],
    });
  }
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe("T-611: shared-budget multi-memory selection", () => {
  test("scores all passages on one scale and keeps the best passage of a low-ranked memory", () => {
    const entries = sharedFixture();
    const focus = "why retry backoff after proxy timeout";
    const selection = selectSharedBudgetPassages(entries, focus, { keep: 0.25 });

    expect(selection.changed).toBe(true);
    expect(selection.method).toBe("hashed-trigram+bm25");
    expect(selection.keptMemoryIds).toContain("m_611_retry_small");
    expect(selection.text).toContain(
      "The retry uses exponential backoff with jitter after the proxy timeout.",
    );
    expect(selection.emptyMemoryIds).toContain("m_611_office_mid");
    expect(selection.tokensAfter).toBeLessThanOrEqual(selection.budgetTokens);
  });

  test("groups output under source labels in original memory and passage order", () => {
    const entries = sharedFixture();
    const selection = selectSharedBudgetPassages(
      entries,
      "why retry backoff after proxy timeout",
      { keep: 0.25 },
    );
    expect(selection.changed).toBe(true);

    const releaseAt = selection.text.indexOf("[source: memory://entry/m_611_release_big]");
    const retryAt = selection.text.indexOf("[source: memory://entry/m_611_retry_small]");
    expect(releaseAt).toBeGreaterThanOrEqual(0);
    expect(retryAt).toBeGreaterThan(releaseAt);

    // Within a memory, kept units stay in source order.
    const keptRelease = selection.keptEntryTexts[0]!;
    expect(keptRelease.indexOf("# Release notes")).toBeLessThan(
      keptRelease.indexOf("A retry happens once"),
    );
    expect(keptRelease.indexOf("Filler paragraph")).toBeLessThan(
      keptRelease.indexOf("A retry happens once"),
    );

    // Put the small memory first: input order still wins over score order.
    const reversed = selectSharedBudgetPassages(
      [entries[2], entries[1], entries[0]],
      "why retry backoff after proxy timeout",
      { keep: 0.25 },
    );
    expect(reversed.changed).toBe(true);
    expect(reversed.text.indexOf("[source: memory://entry/m_611_retry_small]")).toBe(0);
  });

  test("deduplicates exact repeated passages across memories and counts them once shown", () => {
    const repeated =
      "The proxy timeout is 30 seconds and retry uses exponential backoff with jitter after that timeout.";
    const entries = [
      {
        id: "m_one",
        content: ["# One", "", repeated, "", filler(5, "deployment")].join("\n"),
      },
      {
        id: "m_two",
        content: ["# Two", "", repeated, "", filler(5, "office")].join("\n"),
      },
      { id: "m_three", content: unrelatedMemory() },
    ];
    const selection = selectSharedBudgetPassages(entries, "proxy timeout retry backoff", {
      keep: 0.3,
    });
    expect(selection.changed).toBe(true);
    expect(occurrences(selection.text, repeated)).toBe(1);
    expect(selection.repeatedPassages).toBeGreaterThanOrEqual(1);
    expect(selection.omittedPassages).toBe(selection.totalPassages - selection.keptPassages);
  });

  test("accounts for the source label and an 8-token join marker in the shared budget", () => {
    const entries = sharedFixture();
    const focus = "why retry backoff after proxy timeout";
    const tight = selectSharedBudgetPassages(entries, focus, {
      tokenBudget: 140,
      joinTokens: 8,
    });
    const freeJoin = selectSharedBudgetPassages(entries, focus, {
      tokenBudget: 140,
      joinTokens: 0,
    });
    expect(tight.changed).toBe(true);
    expect(tight.tokensAfter).toBeLessThanOrEqual(140);
    expect(tight.keptPassages).toBeLessThanOrEqual(freeJoin.keptPassages);

    // Across keep ratios, the chosen view never exceeds the declared budget.
    for (const keep of [0.15, 0.25, 0.4, 0.6]) {
      const result = selectSharedBudgetPassages(entries, focus, { keep });
      if (result.changed) {
        expect(result.tokensAfter).toBeLessThanOrEqual(result.budgetTokens);
      }
    }

    // Explicit absolute budget overrides keep.
    const explicit = selectSharedBudgetPassages(entries, focus, {
      keep: 0.9,
      tokenBudget: 120,
    });
    expect(explicit.budgetTokens).toBe(120);
    if (explicit.changed) expect(explicit.tokensAfter).toBeLessThanOrEqual(120);
  });

  test("is deterministic for the same input, focus and options", () => {
    const entries = sharedFixture();
    const a = selectSharedBudgetPassages(entries, "proxy timeout retry backoff", {
      keep: 0.3,
    });
    const b = selectSharedBudgetPassages(entries, "proxy timeout retry backoff", {
      keep: 0.3,
    });
    expect(a).toEqual(b);
    expect(a.text).toBe(b.text);
  });

  test("no-gain cases pass through unchanged and say why", () => {
    const entries = sharedFixture();
    const originalText = selectSharedBudgetPassages(entries, "", { keep: 0.2 }).originalText;

    const noFocus = selectSharedBudgetPassages(entries, "   ", { keep: 0.2 });
    expect(noFocus.changed).toBe(false);
    expect(noFocus.text).toBe(originalText);
    expect(noFocus.reason).toBe("empty focus");

    const keepOne = selectSharedBudgetPassages(entries, "retry", { keep: 1 });
    expect(keepOne.changed).toBe(false);
    expect(keepOne.text).toBe(originalText);
    expect(keepOne.reason).toBe("keep is 1");

    const allFit = selectSharedBudgetPassages(entries, "retry backoff", {
      tokenBudget: 100_000,
    });
    expect(allFit.changed).toBe(false);
    expect(allFit.text).toBe(originalText);
    expect(allFit.reason).toBe("all passages fit");
    expect(allFit.method).toBe("hashed-trigram+bm25");

    const tiny = selectSharedBudgetPassages(entries, "retry backoff", {
      tokenBudget: 2,
    });
    expect(tiny.changed).toBe(false);
    expect(tiny.text).toBe(originalText);
    expect(tiny.reason).toBe("no passage fits");
  });

  test("produces a level-3 footer naming empty memories, repeats and a recovery handle", () => {
    const { store } = tempStore();
    const repeated =
      "The proxy timeout is 30 seconds and retry uses exponential backoff with jitter after that timeout.";
    const entries = [
      { id: "m_one", content: repeated },
      { id: "m_two", content: repeated },
      { id: "m_three", content: unrelatedMemory() },
      { id: "m_four", content: retryMemory() },
    ];
    const view = produceSharedBudgetView(
      store,
      entries,
      "proxy timeout retry backoff after outage",
      { keep: 0.2, source: "memory_recall", project: "test" },
    );
    expect(view.selection.changed).toBe(true);
    expect(view.note).not.toBeNull();
    expect(view.handle).toMatch(/^[0-9a-f]{16}$/);
    expect(view.note!).toContain("[muse: level 3, focused:");
    expect(view.note!).toContain("4 memories, kept ");
    expect(view.note!).toContain("memories with nothing kept:");
    const emptyIds = view.selection.emptyMemoryIds;
    expect(emptyIds.length).toBeGreaterThan(0);
    for (const id of emptyIds) expect(view.note!).toContain(id);
    if (view.selection.repeatedPassages > 0) {
      expect(view.note!).toContain("repeated in another memory shown once");
    }
    expect(view.note!).toContain(`memory_more(handle='${view.handle}')`);
    expect(view.text.startsWith(view.selection.text)).toBe(true);
    expect(view.text.endsWith(view.note!)).toBe(true);

    const recovered = recoverOriginal(store, { handle: view.handle! });
    expect(recovered.ok).toBe(true);
    expect(recovered.text).toContain("1: [source: memory://entry/m_one]");
    expect(readOriginalText(store, view.handle!)).toBe(view.selection.originalText);
  });

  test("applySharedBudgetToEntries shortens kept entries and preserves original receipt hash", () => {
    const entries = sharedFixture();
    const selection = selectSharedBudgetPassages(
      entries,
      "why retry backoff after proxy timeout",
      { keep: 0.25 },
    );
    interface AppliedEntry {
      id: string;
      title: string;
      content: string;
      content_hash?: string;
      project: string;
      status: "confirmed";
      created_at: string;
      updated_at: string;
    }
    const results: Array<{ entry: AppliedEntry; score: number }> = entries.map((e, i) => ({
      entry: {
        id: e.id,
        title: e.id,
        content: e.content,
        project: "test",
        status: "confirmed",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
      score: 1 - i / 10,
    }));
    const applied = applySharedBudgetToEntries(results, selection);
    expect(applied.map((r) => r.entry.id)).not.toContain("m_611_office_mid");
    const retry = applied.find((r) => r.entry.id === "m_611_retry_small")!;
    const originalRetry = results.find((r) => r.entry.id === "m_611_retry_small")!;
    expect(retry.entry.content).toContain("exponential backoff");
    expect(retry.entry.content).toBe(selection.keptEntryTexts[2]);
    expect(retry.entry.content.length).toBeLessThan(originalRetry.entry.content.length);
    expect(selection.omittedPassages).toBeGreaterThan(0);
    expect(retry.entry.content_hash).toBe(
      results.find((r) => r.entry.id === "m_611_retry_small")!.entry.content_hash ??
        retry.entry.content_hash,
    );
    expect(retry.entry.content_hash).toBe(computeContentDigest(originalRetry.entry.content));
    expect(retry.entry.content_hash).toMatch(/^[0-9a-f]{64}$/);

    // No change returns the exact same array reference.
    const unchanged: SharedBudgetSelection = {
      ...selection,
      changed: false,
    };
    expect(applySharedBudgetToEntries(results, unchanged)).toBe(results);
  });
});

describe("T-611: recall, search and CLI wiring", () => {
  test("memory_recall and search expose shared_budget in the catalog", () => {
    for (const name of ["memory_recall", "search"]) {
      const tool = ACTION_CATALOG.find((t) => t.name === name);
      expect(tool?.inputSchema.properties?.shared_budget).toBeDefined();
    }
  });

  test("memory_recall shared_budget returns grouped view, footer and valid structured output", async () => {
    const { root, memoryDir, store } = tempStore();
    storeEntries(store, sharedFixture());
    const res = await dispatchToolCall(
      { action: "recall", query: "why retry backoff after proxy timeout", shared_budget: true, keep: 0.25, limit: 10 },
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
    const ajv = new Ajv({ allErrors: true, strict: false });
    expect(ajv.compile(SEARCH_OUTPUT_SCHEMA)(res.structuredContent)).toBe(true);

    expect(payload.shared_budget).toBeDefined();
    expect(payload.shared_budget.changed).toBe(true);
    expect(payload.shared_budget.text).toContain("[source: memory://entry/m_611_retry_small]");
    expect(payload.shared_budget.text).toContain("exponential backoff");
    expect(payload.shared_budget.text).toContain("[muse: level 3, focused:");
    expect(payload.shared_budget.text).toContain("memory_more(handle='");
    expect(payload.shared_budget.handle).toMatch(/^[0-9a-f]{16}$/);
    expect(payload.shared_budget.tokens_after).toBeLessThanOrEqual(
      payload.shared_budget.budget_tokens,
    );
    expect(payload.results.some((r: { id: string }) => r.id === "m_611_retry_small")).toBe(true);
    const retryHit = payload.results.find((r: { id: string }) => r.id === "m_611_retry_small");
    expect(retryHit.content).toContain("exponential backoff");
    expect(retryHit.content_hash).toBe(computeContentDigest(sharedFixture()[2]!.content));
  });

  test("search shared_budget no-gain passes through without a footer", async () => {
    const { root, memoryDir, store } = tempStore();
    storeEntries(store, sharedFixture());
    const res = await dispatchToolCall(
      {
        action: "search",
        query: "why retry backoff after proxy timeout",
        shared_budget: true,
        keep: 1,
        limit: 10,
      },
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
    expect(payload.shared_budget.changed).toBe(false);
    expect(payload.shared_budget.reason).toBe("keep is 1");
    expect(payload.shared_budget.note).toBeNull();
    expect(payload.shared_budget.text).not.toContain("memory_more(handle=");
    expect(payload.results.length).toBeGreaterThan(0);
  });

  test("CLI recall --shared-budget prints the grouped view and JSON payload", () => {
    const { root, store } = tempStore();
    storeEntries(store, sharedFixture());

    const human = spawnSync(
      "bun",
      [BIN, "recall", "why retry backoff after proxy timeout", "--shared-budget", "--keep", "0.25", "--limit", "10"],
      { cwd: root, encoding: "utf8" },
    );
    expect(human.status).toBe(0);
    expect(human.stdout).toContain("[source: memory://entry/m_611_retry_small]");
    expect(human.stdout).toContain("[muse: level 3, focused:");
    expect(human.stdout).toContain("memory_more(handle='");

    const json = spawnSync(
      "bun",
      [BIN, "recall", "why retry backoff after proxy timeout", "--shared-budget", "--keep", "0.25", "--limit", "10", "--json"],
      { cwd: root, encoding: "utf8" },
    );
    expect(json.status).toBe(0);
    const payload = JSON.parse(json.stdout);
    expect(payload.shared_budget.changed).toBe(true);
    expect(payload.shared_budget.text).toContain("[source: memory://entry/m_611_retry_small]");
    expect(payload.results.some((r: { id: string }) => r.id === "m_611_retry_small")).toBe(true);
  });
});

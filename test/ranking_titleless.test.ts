import { describe, test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, propose } from "../src/store.ts";
import { queryContext, estimateEntryTokens } from "../src/retrieval.ts";

describe("benchmark packing: title-less memories", () => {
  test("bounded packing keeps the title-less entry and stops at the token budget", () => {
    const memoryDir = mkdtempSync(join(tmpdir(), "muse-titleless-"));
    try {
      const store = openStore(memoryDir);
      const titleless = propose(store, { content: "a memory without an explicit title", project: "p", confirmed: true });
      // An otherwise matching entry that is far too large for the 200-token
      // budget. It makes the count below a budget fact rather than a limit fact:
      // `limit: 3` could pack both, the budget cannot.
      const words = "amber bridge cedar delta ember forest glacier harbor island juniper kelp lantern meadow nectar orchard prairie quartz ridge summit tundra umber valley willow xenon yarrow zephyr".split(" ");
      const oversized = propose(store, {
        title: "Long note on the absence of titles",
        content: Array.from({ length: 260 }, (_, i) => `${words[i % words.length]}${i}`).join(" "),
        project: "p",
        confirmed: true,
      });
      expect(estimateEntryTokens(oversized)).toBeGreaterThan(200);

      const result = queryContext(store, "memory without an explicit title", { tokenBudget: 200, limit: 3, project: "p" });
      const ids = result.results.map((r) => r.entry.id);

      // The title-less entry survives packing...
      expect(ids).toContain(titleless.id);
      // ...the oversized one does not fit...
      expect(ids).not.toContain(oversized.id);
      // ...so exactly one entry is what the 200-token budget allows here.
      expect(result.results.length).toBe(1);
      // Accounting matches what was packed, never exceeds the budget, and is real.
      expect(result.totalTokensUsed).toBe(estimateEntryTokens(titleless));
      expect(result.totalTokensUsed).toBeGreaterThan(0);
      expect(result.totalTokensUsed).toBeLessThanOrEqual(200);
    } finally {
      rmSync(memoryDir, { recursive: true, force: true });
    }
  });
});

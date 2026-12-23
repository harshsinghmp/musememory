import { describe, test, expect } from "bun:test";
import { sortCandidates, tokenize } from "../src/retrieval/scoring.ts";
import { normalizeApplicableSignals, NORMALIZED_SIGNAL_SPECS } from "../src/retrieval/normalized_scoring.ts";
import type { MemoryEntry } from "../src/types.ts";
import type { SignalBreakdownItem } from "../src/retrieval/explain.ts";

function makeEntry(overrides: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: overrides.id ?? "m_1",
    title: overrides.title ?? "Test memory",
    content: overrides.content ?? "Retry uses exponential backoff for auth failures",
    project: overrides.project ?? "p",
    status: overrides.status ?? "confirmed",
    type: overrides.type ?? "discovery",
    created_at: overrides.created_at ?? "2026-12-01T00:00:00.000Z",
    updated_at: overrides.updated_at ?? "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("T-617: applicable-signal normalized scoring", () => {
  test("property: score always stays in [0, 1] across 1,000 randomized signal vectors", () => {
    const factors = Object.keys(NORMALIZED_SIGNAL_SPECS);
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    for (let trial = 0; trial < 1000; trial++) {
      const signals: SignalBreakdownItem[] = factors.map((factor) => {
        const applicable = rand() > 0.35;
        const spec = NORMALIZED_SIGNAL_SPECS[factor]!;
        const span = spec.max - spec.min;
        const value = spec.min + (rand() * 1.4 - 0.2) * span;
        return {
          factor,
          weight: applicable ? 1 : null,
          raw: applicable ? value : null,
          contribution: applicable ? value : 0,
          applicable,
          evidence: applicable ? "active" : "not applicable",
        };
      });
      const res = normalizeApplicableSignals(signals);
      expect(res.score).toBeGreaterThanOrEqual(0);
      expect(res.score).toBeLessThanOrEqual(1);
      const sum = res.signals.reduce((acc, s) => acc + s.contribution, 0);
      expect(Math.abs(sum - res.score)).toBeLessThan(1e-9);
      for (const s of res.signals) {
        if (!s.applicable) {
          expect(s.weight).toBeNull();
          expect(s.contribution).toBe(0);
        }
      }
    }
  });

  test("inapplicable signals leave the denominator and explain sums reproduce score", () => {
    const now = Date.parse("2026-12-21T00:00:00.000Z");
    const entryA = makeEntry({ id: "m_strong", title: "Retry backoff", content: "retry backoff policy" });
    const entryB = makeEntry({
      id: "m_weak_many",
      title: "Unrelated note",
      content: "retry mentioned once",
      salience: 0.1,
      reinforcement: 1,
    });

    const ranked = sortCandidates(
      [entryA, entryB],
      tokenize("retry backoff"),
      now,
      undefined,
      undefined,
      undefined,
      true,
      true,
    );
    expect(ranked[0]!.entry.id).toBe("m_strong");
    for (const hit of ranked) {
      expect(hit.score).toBeGreaterThanOrEqual(0);
      expect(hit.score).toBeLessThanOrEqual(1);
      expect(hit.explain?.scorer).toBe("normalized");
      const total = (hit.explain?.signals_total ?? 0) + (hit.explain?.adjustments_total ?? 0);
      expect(Math.abs(total - hit.score)).toBeLessThan(1e-6);
    }

    // Default (flag off) keeps additive scorer byte-identical.
    const additive = sortCandidates([entryA], tokenize("retry backoff"), now, undefined, undefined, undefined, true);
    expect(additive[0]!.explain?.scorer).toBe("additive");
  });
});

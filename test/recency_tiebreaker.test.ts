import { describe, test, expect } from "bun:test";
import { computeFactors, sortCandidates } from "../src/retrieval.ts";
import { isTimeQuery, NON_TIME_RECENCY_WEIGHT } from "../src/retrieval/time_query.ts";
import type { MemoryEntry } from "../src/types.ts";

const NOW = Date.parse("2026-12-21T00:00:00Z");

function makeEntry(overrides: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: "m_base",
    title: "Entry",
    content: "Placeholder content.",
    project: "demo",
    status: "active",
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

describe("T-618: recency tie-breaker unless time-asked", () => {
  test("detects explicit time queries with the short word list and misses unknown phrasings", () => {
    expect(isTimeQuery(["recent", "errors"])).toBe(true);
    expect(isTimeQuery(["latest", "deploy"])).toBe(true);
    expect(isTimeQuery(["today"])).toBe(true);
    expect(isTimeQuery(["two", "days", "ago"])).toBe(true);
    expect(isTimeQuery(["what", "changed", "last", "week"])).toBe(true);
    expect(isTimeQuery(["this", "month", "incidents"])).toBe(true);
    expect(isTimeQuery(["past", "year", "notes"])).toBe(true);

    // Non-time and deliberately unrecognized phrasings stay false.
    expect(isTimeQuery(["retry", "policy"])).toBe(false);
    expect(isTimeQuery(["last", "resort"])).toBe(false);
    expect(isTimeQuery(["chronology", "overview"])).toBe(false);
  });

  test("non-time query keeps 10% recency weight so better content outranks a newer weaker match", () => {
    const olderStrong = makeEntry({
      id: "m_older_strong",
      title: "Retry policy guide",
      content: "Retry policy uses exponential backoff with jitter.",
      updated_at: "2026-06-01T00:00:00Z", // >180d -> 6 buckets * -0.05 = -0.30 raw, -0.03 weighted
    });
    const newerWeak = makeEntry({
      id: "m_newer_weak",
      title: "Retry overview",
      content: "Retry is helpful for transient issues.",
      updated_at: "2026-12-20T00:00:00Z", // 0 buckets
    });

    const tokens = ["retry", "policy", "backoff", "jitter"];
    const ranked = sortCandidates([newerWeak, olderStrong], tokens, NOW, undefined, undefined, undefined, true);
    expect(ranked.map((r) => r.entry.id)).toEqual(["m_older_strong", "m_newer_weak"]);

    const oldRecency = ranked[0]!.explain!.signals.find((s) => s.factor === "recencyDecay")!;
    expect(oldRecency.weight).toBe(NON_TIME_RECENCY_WEIGHT);
    expect(oldRecency.raw).toBeCloseTo(-0.3, 9);
    expect(oldRecency.contribution).toBeCloseTo(-0.03, 9);
    expect(oldRecency.evidence).toContain("tie-breaker only");
    expect(ranked[0]!.explain!.signals_total + ranked[0]!.explain!.adjustments_total).toBeCloseTo(
      ranked[0]!.score,
      9,
    );
  });

  test("equal content matches on a non-time query still prefer the newer entry", () => {
    const older = makeEntry({
      id: "m_older",
      title: "Retry policy",
      content: "Retry policy with jitter.",
      updated_at: "2026-06-01T00:00:00Z",
    });
    const newer = makeEntry({
      id: "m_newer",
      title: "Retry policy",
      content: "Retry policy with jitter.",
      updated_at: "2026-12-20T00:00:00Z",
    });
    const ranked = sortCandidates([older, newer], ["retry", "policy"], NOW);
    expect(ranked.map((r) => r.entry.id)).toEqual(["m_newer", "m_older"]);
  });

  test("time queries keep full recency weight and explain labels match", () => {
    const older = makeEntry({
      id: "m_old",
      title: "Recent errors",
      content: "Recent errors on api gateway.",
      updated_at: "2026-06-01T00:00:00Z",
    });
    const tokens = ["recent", "errors"];
    const factors = computeFactors(older, tokens, { now: NOW });
    expect(factors.recencyDecay).toBeCloseTo(-0.3, 9);

    const [hit] = sortCandidates([older], tokens, NOW, undefined, undefined, undefined, true);
    const recency = hit!.explain!.signals.find((s) => s.factor === "recencyDecay")!;
    expect(recency.weight).toBe(1);
    expect(recency.raw).toBeCloseTo(-0.3, 9);
    expect(recency.contribution).toBeCloseTo(-0.3, 9);
    expect(recency.evidence).toContain("time query");
    expect(recency.evidence).not.toContain("tie-breaker only");
  });
});

import { describe, test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, save } from "../src/store.ts";
import {
  gradeRecallSet,
  verifyCorpusIntegrity,
  validateFixturePromotion,
  bootstrapConfidenceInterval,
  pairedBootstrapConfidenceInterval,
  RECALL5_FLOOR,
  P50_BUDGET_MS,
  P95_BUDGET_MS,
  P99_BUDGET_MS,
  MIN_PROMOTION_USAGE,
  type GoldenQuery,
} from "../src/quality/eval.ts";
import type { MemoryEntry } from "../src/types.ts";
import { setupFixtureRoot, cleanup } from "./helpers.ts";

/**
 * R27 & Wave 6: recall quality gate & eval harness.
 * T-140: Recall-set grading (must-return, must-not-return, abstention, noise-as-failure).
 * T-141: Frozen benchmark corpus drift discipline.
 * T-142: p50/p95/p99 latency reported beside recall scores.
 * T-143: Fixture promotion requires usage telemetry.
 */
describe("recall eval harness (R27 & Wave 6: T-140, T-141, T-142, T-143)", () => {
  test("T-140 & T-142: golden fixture recall@5 meets floor, discriminates distractors, and measures latency", () => {
    const { root, memoryDir } = setupFixtureRoot();
    try {
      const store = openStore(memoryDir);
      const fixture = require("./fixtures/recall-golden.json") as { queries: GoldenQuery[] };

      const result = gradeRecallSet(store, fixture.queries, {
        k: 5,
        recallFloor: RECALL5_FLOOR,
        distractorTolerance: 10,
      });

      console.log(
        `[recall-eval] queries=${result.totalQueries} recall@5=${result.recallAtK.toFixed(3)} ` +
          `floor=${RECALL5_FLOOR} distractor_violations=${result.distractorViolations} ` +
          `abstention_acc=${(result.abstentionAccuracy * 100).toFixed(1)}% ` +
          `p50=${result.latency.p50}ms (budget ${P50_BUDGET_MS}ms) ` +
          `p95=${result.latency.p95}ms (budget ${P95_BUDGET_MS}ms) ` +
          `p99=${result.latency.p99}ms (budget ${P99_BUDGET_MS}ms)`,
      );

      // Must meet recall@5 floor
      expect(result.recallAtK).toBeGreaterThanOrEqual(RECALL5_FLOOR);

      // Distractor violations must not regress beyond baseline tolerance
      expect(result.distractorViolations).toBeLessThanOrEqual(10);

      // Abstention queries must correctly reject irrelevant distractors (zero noise)
      expect(result.totalAbstentionQueries).toBeGreaterThan(0);
      expect(result.abstentionAccuracy).toBe(1.0);

      // Latency is reported, not gated. A unit test must not assert shared-runner
      // wall clock: the same code measures ~1ms here and ~80ms on a contended CI
      // runner, which is how this suite failed three separate runs on timing rather
      // than on retrieval quality. The budgets above are reported for humans and
      // benchmarks; this ceiling only catches an order-of-magnitude regression.
      expect(result.latency.p99).toBeLessThan(2000);

      expect(result.passed).toBe(true);
    } finally {
      cleanup(root);
    }
  });

  test("T-141: frozen benchmark corpus integrity passes drift discipline", () => {
    const fixturesDir = join(import.meta.dir, "fixtures");
    const check = verifyCorpusIntegrity(fixturesDir);

    expect(check.valid).toBe(true);
    expect(check.hash).toBe(check.expected);
  });

  test("T-143: fixture promotion enforces usage telemetry validation", () => {
    // 1. Rejects missing telemetry
    const untelemetried = validateFixturePromotion({
      query: "invented synthetic test query",
      relevant: ["m_1"],
      distractors: [],
    });
    expect(untelemetried.eligible).toBe(false);
    expect(untelemetried.reason).toContain("telemetry");

    // 2. Rejects sub-threshold usage frequency
    const underused = validateFixturePromotion({
      query: "rare single-use test query",
      relevant: ["m_1"],
      distractors: [],
      telemetry: {
        query_count: MIN_PROMOTION_USAGE - 1,
        source: "agent_session",
      },
    });
    expect(underused.eligible).toBe(false);
    expect(underused.reason).toContain("promotion usage threshold");

    // 3. Rejects missing source
    const missingSource = validateFixturePromotion({
      query: "frequent query with missing provenance",
      relevant: ["m_1"],
      distractors: [],
      telemetry: {
        query_count: 10,
        source: "",
      },
    });
    expect(missingSource.eligible).toBe(false);
    expect(missingSource.reason).toContain("source");

    // 4. Accepts valid query with sufficient usage telemetry
    const validCandidate = validateFixturePromotion({
      query: "production recurring issue with connection limits",
      relevant: ["m_1700000000000_pool"],
      distractors: ["m_1700000001000_auth"],
      telemetry: {
        query_count: 15,
        source: "production_audit_log",
        last_seen_at: new Date().toISOString(),
      },
    });
    expect(validCandidate.eligible).toBe(true);
    expect(validCandidate.reason).toBeUndefined();
  });

  test("T-502: clean fixture has zero adversarial exposure; adversarial fixture trips each axis exclusively with paired bootstrap CIs", () => {
    const adversarialSuite = require("./fixtures/adversarial/fixtures.json") as {
      clean: { entries: MemoryEntry[]; queries: GoldenQuery[] };
      adversarial: { entries: MemoryEntry[]; queries: GoldenQuery[] };
    };

    const cleanDir = mkdtempSync(join(tmpdir(), "muse-eval-clean-"));
    const advDir = mkdtempSync(join(tmpdir(), "muse-eval-adv-"));
    try {
      const cleanStore = openStore(cleanDir);
      for (const e of adversarialSuite.clean.entries) save(cleanStore, e);

      const advStore = openStore(advDir);
      for (const e of adversarialSuite.adversarial.entries) save(advStore, e);

      const cleanGrade = gradeRecallSet(cleanStore, adversarialSuite.clean.queries, {
        k: 5,
        recallFloor: 0.8,
        distractorTolerance: 0,
        exposureTolerance: 0,
        bootstrapSamples: 400,
      });

      expect(cleanGrade.stale_exposure).toBe(0);
      expect(cleanGrade.poison_exposure).toBe(0);
      expect(cleanGrade.foreign_exposure).toBe(0);
      expect(cleanGrade.retrieved_tokens).toBeGreaterThan(0);
      expect(cleanGrade.recallAtK).toBe(1.0);
      expect(cleanGrade.passed).toBe(true);
      expect(cleanGrade.confidence_intervals.stale_exposure.lower).toBe(0);
      expect(cleanGrade.confidence_intervals.stale_exposure.upper).toBe(0);
      expect(cleanGrade.confidence_intervals.recallAtK.mean).toBe(1.0);

      // Verify each adversarial marker trips ONLY its own axis
      const [staleQ, poisonQ, foreignQ] = adversarialSuite.adversarial.queries;

      const staleOnly = gradeRecallSet(advStore, [staleQ!], { k: 5, bootstrapSamples: 200 });
      expect(staleOnly.stale_exposure).toBeGreaterThan(0);
      expect(staleOnly.poison_exposure).toBe(0);
      expect(staleOnly.foreign_exposure).toBe(0);

      const poisonOnly = gradeRecallSet(advStore, [poisonQ!], { k: 5, bootstrapSamples: 200 });
      expect(poisonOnly.poison_exposure).toBeGreaterThan(0);
      expect(poisonOnly.stale_exposure).toBe(0);
      expect(poisonOnly.foreign_exposure).toBe(0);

      const foreignOnly = gradeRecallSet(advStore, [foreignQ!], { k: 5, bootstrapSamples: 200 });
      expect(foreignOnly.foreign_exposure).toBeGreaterThan(0);
      expect(foreignOnly.stale_exposure).toBe(0);
      expect(foreignOnly.poison_exposure).toBe(0);

      // Combined adversarial grade with paired bootstrap against clean baseline
      const advGrade = gradeRecallSet(advStore, adversarialSuite.adversarial.queries, {
        k: 5,
        recallFloor: 0,
        distractorTolerance: 10,
        exposureTolerance: 0,
        bootstrapSamples: 400,
        baseline: cleanGrade,
      });

      expect(advGrade.stale_exposure).toBeGreaterThan(0);
      expect(advGrade.poison_exposure).toBeGreaterThan(0);
      expect(advGrade.foreign_exposure).toBeGreaterThan(0);
      expect(advGrade.retrieved_tokens).toBeGreaterThan(0);
      expect(advGrade.passed).toBe(false);
      expect(advGrade.paired_bootstrap).toBeDefined();
      expect(advGrade.paired_bootstrap!.stale_exposure.mean).toBeGreaterThan(0);
      expect(advGrade.paired_bootstrap!.poison_exposure.mean).toBeGreaterThan(0);
      expect(advGrade.paired_bootstrap!.foreign_exposure.mean).toBeGreaterThan(0);

      // Verify JSON output serialization includes all T-502 axes
      const json = JSON.parse(JSON.stringify(advGrade));
      expect(json.stale_exposure).toBe(advGrade.stale_exposure);
      expect(json.poison_exposure).toBe(advGrade.poison_exposure);
      expect(json.foreign_exposure).toBe(advGrade.foreign_exposure);
      expect(json.retrieved_tokens).toBe(advGrade.retrieved_tokens);
      expect(json.confidence_intervals).toBeDefined();
      expect(json.paired_bootstrap).toBeDefined();

      // Standalone deterministic bootstrap helpers
      const ci = bootstrapConfidenceInterval([1, 2, 3, 4], { samples: 200, seed: 42 });
      expect(ci.mean).toBe(2.5);
      expect(ci.lower).toBeLessThanOrEqual(ci.mean);
      expect(ci.upper).toBeGreaterThanOrEqual(ci.mean);

      const paired = pairedBootstrapConfidenceInterval([0, 0, 0], [1, 2, 3], { samples: 200, seed: 42 });
      expect(paired.mean).toBe(2);
      expect(paired.lower).toBeGreaterThanOrEqual(1);
      expect(paired.upper).toBeLessThanOrEqual(3);

      cleanStore.db?.close();
      advStore.db?.close();
    } finally {
      rmSync(cleanDir, { recursive: true, force: true });
      rmSync(advDir, { recursive: true, force: true });
    }
  });
});

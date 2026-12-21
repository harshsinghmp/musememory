import { describe, test, expect } from "bun:test";
import {
  BUDGET_TIGHTENING_STEPS,
  DEFAULT_CONSUMER_BUDGETS,
  DEFAULT_FULL_VIEW_TOKENS,
  EXTREME_OVERAGE_FACTOR,
  chooseBudgetedView,
  resolveConsumerBudget,
  type ConsumerKind,
} from "../src/context/budgets.ts";

describe("T-612: consumer-matched budgets and complete-view-first", () => {
  test("budget table covers every consumer and supports overrides", () => {
    const consumers: ConsumerKind[] = ["mcp_text", "tool_result", "cli", "file_export"];
    for (const consumer of consumers) {
      expect(DEFAULT_CONSUMER_BUDGETS[consumer]).toBeGreaterThan(0);
      expect(resolveConsumerBudget(consumer)).toBe(DEFAULT_CONSUMER_BUDGETS[consumer]);
      expect(resolveConsumerBudget(consumer, { [consumer]: 4321 })).toBe(4321);
      // Invalid overrides fall back cleanly.
      expect(resolveConsumerBudget(consumer, { [consumer]: 0 })).toBe(DEFAULT_CONSUMER_BUDGETS[consumer]);
      expect(resolveConsumerBudget(consumer, { [consumer]: Number.NaN })).toBe(DEFAULT_CONSUMER_BUDGETS[consumer]);
    }
    expect(DEFAULT_FULL_VIEW_TOKENS).toBe(6000);
  });

  test("prefers complete level-1 view whenever it fits fullViewTokens and budget", () => {
    const text = "x".repeat(5400 * 4); // ~5,400 tokens
    let l3Called = false;
    const res = chooseBudgetedView({
      text,
      consumer: "mcp_text",
      fullViewTokens: 6000,
      buildLevel1: () => ({ text: "table-view", tokens: 5400 }),
      buildLevel2: () => ({ text: "repeats-view", tokens: 2000 }),
      buildLevel3: () => {
        l3Called = true;
        return { text: "focused", tokens: 500 };
      },
    });
    expect(res.level).toBe(1);
    expect(res.mode).toBe("complete");
    expect(res.complete).toBe(true);
    expect(res.withinBudget).toBe(true);
    expect(res.text).toBe("table-view");
    expect(l3Called).toBe(false);
  });

  test("uses complete level-2 view when level-1 exceeds fullViewTokens but level-2 fits consumer budget", () => {
    const res = chooseBudgetedView({
      text: "x".repeat(92000 * 4),
      consumer: "tool_result", // 12,000 budget
      fullViewTokens: 6000,
      buildLevel1: () => ({ text: "huge-table", tokens: 92000 }),
      buildLevel2: () => ({ text: "repeats-only", tokens: 8500 }),
      buildLevel3: () => ({ text: "focused", tokens: 1000 }),
    });
    expect(res.level).toBe(2);
    expect(res.mode).toBe("complete");
    expect(res.complete).toBe(true);
    expect(res.withinBudget).toBe(true);
    expect(res.tokensAfter).toBeLessThanOrEqual(res.budget);
  });

  test("tightens in fixed steps and jumps straight to tightest step on extreme overages", () => {
    // Moderate overage: tries steps in order until one fits.
    const normalRes = chooseBudgetedView({
      text: "x".repeat(15000 * 4), // 2.5x mcp_text budget (6,000)
      consumer: "mcp_text",
      buildLevel3: (stepBudget, ratio) => ({
        text: `focused-${ratio}`,
        tokens: ratio <= 0.5 ? stepBudget : 7000,
      }),
    });
    expect(normalRes.level).toBe(3);
    expect(normalRes.mode).toBe("tightened");
    expect(normalRes.withinBudget).toBe(true);
    expect(normalRes.jumpedToTightest).toBe(false);
    expect(normalRes.stepsTried).toEqual([1.0, 0.75, 0.5]);
    expect(normalRes.selectedStepRatio).toBe(0.5);
    expect(normalRes.tokensAfter).toBeLessThanOrEqual(normalRes.budget);

    // Extreme overage (> 10x budget): jumps directly to tightest step.
    const extremeRes = chooseBudgetedView({
      text: "x".repeat((DEFAULT_CONSUMER_BUDGETS.mcp_text * EXTREME_OVERAGE_FACTOR + 500) * 4),
      consumer: "mcp_text",
      buildLevel3: (stepBudget, ratio) => ({ text: `tight-${ratio}`, tokens: stepBudget }),
    });
    expect(extremeRes.jumpedToTightest).toBe(true);
    expect(extremeRes.stepsTried).toEqual([BUDGET_TIGHTENING_STEPS[BUDGET_TIGHTENING_STEPS.length - 1]!]);
    expect(extremeRes.selectedStepRatio).toBe(0.1);
    expect(extremeRes.withinBudget).toBe(true);
  });

  test("passes text through unchanged with an honest note when every step still exceeds budget", () => {
    const raw = "blob-".repeat(10000);
    const res = chooseBudgetedView({
      text: raw,
      consumer: "mcp_text",
      budgets: { mcp_text: 500 },
      buildLevel3: () => ({ text: "still-huge", tokens: 900 }),
    });
    expect(res.mode).toBe("passthrough");
    expect(res.withinBudget).toBe(false);
    expect(res.text).toBe(raw);
    expect(res.note).toContain("passthrough");
    expect(res.note).toContain("mcp_text");
    expect(res.note).toContain("500 tokens");
  });
});

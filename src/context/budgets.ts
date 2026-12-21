/**
 * T-612: Consumer-matched token budgets and complete-view-first selection.
 *
 * Keeps produced views inside each consumer's real display limit, prefers a
 * complete level-1 or level-2 view whenever it fits `fullViewTokens` (default
 * 6,000), tightens in fixed deterministic steps (jumping straight to the
 * tightest step on extreme overages), and falls back to an honest passthrough
 * with a note when every step still exceeds the consumer budget.
 */
import type { ContractLevel } from "./contract.ts";
import { estimateTokens } from "./focus.ts";

export type ConsumerKind = "mcp_text" | "tool_result" | "cli" | "file_export";

export const DEFAULT_FULL_VIEW_TOKENS = 6000;

/** Configurable per-consumer default token budgets. */
export const DEFAULT_CONSUMER_BUDGETS: Readonly<Record<ConsumerKind, number>> = {
  mcp_text: 6000,
  tool_result: 12000,
  cli: 24000,
  file_export: 200000,
};

/** Fixed tightening step ratios applied when a view exceeds the consumer budget. */
export const BUDGET_TIGHTENING_STEPS = [1.0, 0.75, 0.5, 0.25, 0.1] as const;

/** When input tokens exceed `budget * EXTREME_OVERAGE_FACTOR`, jump to the tightest step. */
export const EXTREME_OVERAGE_FACTOR = 10;

export interface BudgetedCandidate {
  text: string;
  tokens?: number;
}

export interface BudgetedViewInput {
  text: string;
  consumer: ConsumerKind;
  fullViewTokens?: number;
  budgets?: Partial<Record<ConsumerKind, number>>;
  buildLevel1?: () => BudgetedCandidate;
  buildLevel2?: () => BudgetedCandidate;
  buildLevel3?: (stepBudget: number, stepRatio: number) => BudgetedCandidate;
}

export interface BudgetedViewResult {
  consumer: ConsumerKind;
  text: string;
  level: ContractLevel;
  mode: "complete" | "tightened" | "passthrough";
  complete: boolean;
  withinBudget: boolean;
  budget: number;
  fullViewLimit: number;
  tokensBefore: number;
  tokensAfter: number;
  selectedStepRatio: number | null;
  jumpedToTightest: boolean;
  stepsTried: number[];
  reason: string;
  note: string | null;
}

export function resolveConsumerBudget(
  consumer: ConsumerKind,
  overrides?: Partial<Record<ConsumerKind, number>>,
): number {
  const override = overrides?.[consumer];
  if (typeof override === "number" && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  return DEFAULT_CONSUMER_BUDGETS[consumer];
}

function measure(candidate: BudgetedCandidate): { text: string; tokens: number } {
  const tokens =
    typeof candidate.tokens === "number" && Number.isFinite(candidate.tokens) && candidate.tokens >= 0
      ? Math.ceil(candidate.tokens)
      : estimateTokens(candidate.text);
  return { text: candidate.text, tokens };
}

/**
 * Chooses the most complete view that fits the target consumer's budget.
 * Never silently emits a view over budget: impossible cases pass the original
 * text through unchanged with an explicit note.
 */
export function chooseBudgetedView(input: BudgetedViewInput): BudgetedViewResult {
  const budget = resolveConsumerBudget(input.consumer, input.budgets);
  const requestedFull =
    typeof input.fullViewTokens === "number" &&
    Number.isFinite(input.fullViewTokens) &&
    input.fullViewTokens > 0
      ? Math.floor(input.fullViewTokens)
      : DEFAULT_FULL_VIEW_TOKENS;
  const fullViewLimit = Math.min(budget, requestedFull);
  const tokensBefore = estimateTokens(input.text);
  const stepsTried: number[] = [];

  // 1. Complete-view-first: prefer level 1 while it fits `fullViewLimit`.
  const level1 = input.buildLevel1 ? measure(input.buildLevel1()) : { text: input.text, tokens: tokensBefore };
  if (level1.tokens <= fullViewLimit && level1.tokens <= budget) {
    return {
      consumer: input.consumer,
      text: level1.text,
      level: 1,
      mode: "complete",
      complete: true,
      withinBudget: true,
      budget,
      fullViewLimit,
      tokensBefore,
      tokensAfter: level1.tokens,
      selectedStepRatio: null,
      jumpedToTightest: false,
      stepsTried,
      reason: "complete_level1_fits",
      note: null,
    };
  }

  // 2. Complete level-2 view (every distinct kind shown, repeats counted).
  const level2 = input.buildLevel2 ? measure(input.buildLevel2()) : null;
  if (level2 && level2.tokens <= fullViewLimit && level2.tokens <= budget) {
    return {
      consumer: input.consumer,
      text: level2.text,
      level: 2,
      mode: "complete",
      complete: true,
      withinBudget: true,
      budget,
      fullViewLimit,
      tokensBefore,
      tokensAfter: level2.tokens,
      selectedStepRatio: null,
      jumpedToTightest: false,
      stepsTried,
      reason: "complete_level2_fits",
      note: null,
    };
  }

  // 3. Level 2 fits the consumer budget even if above `fullViewLimit`.
  if (level2 && level2.tokens <= budget) {
    return {
      consumer: input.consumer,
      text: level2.text,
      level: 2,
      mode: "complete",
      complete: true,
      withinBudget: true,
      budget,
      fullViewLimit,
      tokensBefore,
      tokensAfter: level2.tokens,
      selectedStepRatio: null,
      jumpedToTightest: false,
      stepsTried,
      reason: "level2_fits_budget",
      note: null,
    };
  }

  // 4. Tighten via level 3 in fixed steps; extreme overage jumps to tightest immediately.
  const jumpedToTightest = tokensBefore > budget * EXTREME_OVERAGE_FACTOR;
  if (input.buildLevel3) {
    const plan = jumpedToTightest
      ? [BUDGET_TIGHTENING_STEPS[BUDGET_TIGHTENING_STEPS.length - 1]!]
      : [...BUDGET_TIGHTENING_STEPS];
    for (const ratio of plan) {
      stepsTried.push(ratio);
      const stepBudget = Math.max(1, Math.floor(budget * ratio));
      const candidate = measure(input.buildLevel3(stepBudget, ratio));
      if (candidate.tokens <= budget) {
        return {
          consumer: input.consumer,
          text: candidate.text,
          level: 3,
          mode: "tightened",
          complete: false,
          withinBudget: true,
          budget,
          fullViewLimit,
          tokensBefore,
          tokensAfter: candidate.tokens,
          selectedStepRatio: ratio,
          jumpedToTightest,
          stepsTried,
          reason: jumpedToTightest ? "extreme_overage_tightest_step" : "tightened_to_budget",
          note: null,
        };
      }
    }
  }

  // 5. Impossible to fit within budget: pass through unchanged with an honest note.
  const note = `[muse: passthrough — output (${tokensBefore} tokens) exceeds ${input.consumer} budget (${budget} tokens) after tightening; returned unchanged rather than truncating silently]`;
  return {
    consumer: input.consumer,
    text: input.text,
    level: 1,
    mode: "passthrough",
    complete: true,
    withinBudget: false,
    budget,
    fullViewLimit,
    tokensBefore,
    tokensAfter: tokensBefore,
    selectedStepRatio: null,
    jumpedToTightest,
    stepsTried,
    reason: "exceeds_budget_after_tightening",
    note,
  };
}

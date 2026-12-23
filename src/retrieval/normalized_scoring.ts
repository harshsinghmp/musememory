/**
 * T-617: Applicable-signal normalized scoring (opt-in via `retrieval.normalizedScoring`).
 *
 * Replaces raw additive summation with a weighted mean over applicable signals:
 *   score = Σ(weight_i × s_i) / Σ(weight_i)   for applicable signals i
 *
 * Inapplicable signals leave the denominator and remain explicitly marked
 * `applicable: false` in explain output. Each applicable signal is mapped into
 * [0, 1] over its natural domain so the resulting score always lies in [0, 1]
 * and remains scale-comparable when signals are missing.
 */
import type { SignalBreakdownItem } from "./explain.ts";

export interface NormalizedSignalSpec {
  /** Positive mixing weight derived from the additive scorer's factor magnitude. */
  weight: number;
  /** Natural lower bound of the additive contribution. */
  min: number;
  /** Natural upper bound of the additive contribution. */
  max: number;
}

export const NORMALIZED_SIGNAL_SPECS: Readonly<Record<string, NormalizedSignalSpec>> = Object.freeze({
  baseApplicability: { weight: 1.0, min: 0, max: 1.0 },
  exactSymbolMatch: { weight: 1.0, min: 0, max: 1.0 },
  graphOverlap: { weight: 0.4, min: 0, max: 0.4 },
  pathMatch: { weight: 0.4, min: 0, max: 0.4 },
  bm25Match: { weight: 0.3, min: 0, max: 0.3 },
  blastRadius: { weight: 0.25, min: 0, max: 0.25 },
  statusPenalty: { weight: 0.4, min: -1.0, max: 0.4 },
  verificationBonus: { weight: 0.15, min: 0, max: 0.15 },
  salienceBonus: { weight: 0.1, min: 0, max: 0.1 },
  reinforcementBonus: { weight: 0.25, min: -0.25, max: 0.25 },
  dueBonus: { weight: 0.2, min: 0, max: 0.2 },
  utilityBonus: { weight: 0.25, min: -0.25, max: 0.25 },
  negativeWarningBonus: { weight: 0.3, min: 0, max: 0.3 },
  timelessBoost: { weight: 0.2, min: 0, max: 0.2 },
  recencyDecay: { weight: 0.3, min: -0.3, max: 0 },
  trustAdjustment: { weight: 0.4, min: -0.4, max: 0.15 },
  veracityBonus: { weight: 0.15, min: -0.2, max: 0.15 },
  frequencyScore: { weight: 0.3, min: 0, max: 0.3 },
  zeroMatchPenalty: { weight: 0.35, min: -0.35, max: 0 },
  semanticMatch: { weight: 0.5, min: 0, max: 0.5 },
  intentBias: { weight: 0.25, min: 0, max: 0.5 },
  roiAdjustment: { weight: 0.25, min: -0.25, max: 0.25 },
  sourceBonus: { weight: 0.25, min: 0, max: 0.25 },
});

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export interface NormalizedScoreResult {
  score: number;
  applicableWeightSum: number;
  signals: SignalBreakdownItem[];
}

/**
 * Compute the weighted mean over applicable signals using `NORMALIZED_SIGNAL_SPECS`.
 * Inapplicable signals stay `applicable: false` with `weight: null` and
 * `contribution: 0`, and never enter the denominator.
 */
export function normalizeApplicableSignals(signals: SignalBreakdownItem[]): NormalizedScoreResult {
  let denom = 0;
  const prepared: Array<{ sig: SignalBreakdownItem; spec?: NormalizedSignalSpec; normRaw: number }> = [];

  for (const sig of signals) {
    if (!sig.applicable) {
      prepared.push({ sig, normRaw: 0 });
      continue;
    }
    const spec = NORMALIZED_SIGNAL_SPECS[sig.factor];
    if (!spec || spec.weight <= 0 || spec.max <= spec.min) {
      prepared.push({ sig: { ...sig, applicable: false, weight: null, raw: null, contribution: 0 }, normRaw: 0 });
      continue;
    }
    const normRaw = clamp01((sig.contribution - spec.min) / (spec.max - spec.min));
    denom += spec.weight;
    prepared.push({ sig, spec, normRaw });
  }

  if (denom <= 0) {
    return {
      score: 0,
      applicableWeightSum: 0,
      signals: prepared.map((p) =>
        p.sig.applicable ? { ...p.sig, weight: 0, raw: 0, contribution: 0 } : { ...p.sig },
      ),
    };
  }

  let total = 0;
  const normalizedSignals: SignalBreakdownItem[] = prepared.map(({ sig, spec, normRaw }) => {
    if (!sig.applicable || !spec) return { ...sig };
    const weight = spec.weight / denom;
    const contribution = weight * normRaw;
    total += contribution;
    return {
      ...sig,
      weight,
      raw: normRaw,
      contribution,
      evidence: `${sig.evidence} [normalized w=${weight.toFixed(4)}, s=${normRaw.toFixed(4)}]`,
    };
  });

  return {
    score: clamp01(total),
    applicableWeightSum: denom,
    signals: normalizedSignals,
  };
}

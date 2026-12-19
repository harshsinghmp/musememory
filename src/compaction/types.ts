/** T-601: compression contract type is owned by `src/context/contract.ts`, re-exported here. */
export type { CompressionContract, ContractLevel } from "../context/contract.ts";

export interface CompactionInvariants {
  /** 1. High level goal of your build spec */
  highLevelGoal: string;

  /** 2. Current architecture and data flow */
  currentArchitecture: string;

  /** 3. What is already implemented and considered done */
  completedTasks: string[];

  /** 4. What is explicitly not done yet */
  openTasks: string[];

  /** 5. The next concrete task we are working on */
  nextConcreteTask: string;

  /** Optional active constraints to preserve in CURRENT.md */
  activeConstraints?: string[];

  /** Optional decisions or discoveries made during the session */
  decisionsMade?: string[];
}

export interface CompactionEvaluation {
  usedTokens: number;
  maxTokens: number;
  usagePercent: number;
  thresholdExceeded: boolean;
  prompt: string;
}

export interface HandoffResult {
  currentMdPath: string;
  invariants: CompactionInvariants;
  markdownContent: string;
  resumptionPrompt: string;
  timestamp: string;
}

export interface HarvestedMemory {
  id: string;
  type: "decision" | "fix" | "constraint" | "negative";
  title: string;
  content: string;
  source: string;
}

export type PreCompressHook = (
  invariants: CompactionInvariants,
  store?: any,
) => Promise<HarvestedMemory[] | void> | HarvestedMemory[] | void;

/** T-608: one recovery reference written into the handoff's Recoverable context section. */
export interface RecoverableContextRef {
  /** Human label, e.g. "Full pre-compaction transcript". */
  label: string;
  /** Handle that resolves via `tool`; null when the payload was not stored. */
  handle: string | null;
  /** Recovery tool name; defaults to "memory_more". */
  tool?: string;
  /** Optional hint echoed into the call. */
  about?: string;
  /** Shown instead of a handle when the payload was not stored (e.g. secret). */
  note?: string;
}

export interface HandoffOptions {
  agent?: string;
  sessionId?: string;
  project?: string;
  store?: any;
  onPreCompress?: PreCompressHook;
  /** T-608: pre-compaction payloads stored as originals for later recovery. */
  recoverable?: RecoverableContextRef[];
}

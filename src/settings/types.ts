export type MemoryType = 
  | "session" | "decision" | "fix" | "failure" 
  | "architecture" | "operation" | "constraint" | "preference" | "discovery";

export type EntityType = "person" | "product" | "organization" | "file" | "concept";
export type DisclosureDepth = "L1" | "L2" | "L3";
export type RetrievalMode = "tree" | "vector" | "hybrid";
export type GraphLayout = "force" | "circular" | "hierarchical";
export type Theme = "dark" | "light" | "auto";
export type GraphEngine = "barnes-hut" | "webgl" | "auto";

export interface RetrievalSettings {
  defaultMode: RetrievalMode;
  defaultTokenBudget: number;
  defaultDisclosureDepth: DisclosureDepth;
  treeMaxDepth: number;
  enableLLMReasoning: boolean;
  hybridVectorWeight: number;
  hybridTreeWeight: number;
  /** R21: OpenAI-compatible /v1/embeddings endpoint (llama.cpp server, Ollama, hosted). Unset = trigram fallback. */
  embedderUrl?: string;
  /** Embedding model name; omit when the server serves a single model. */
  embedderModel?: string;
  /** T-511: Opt-in native Rust FFI acceleration for cosine top-k (default false = pure TypeScript). */
  nativeAcceleration?: boolean;
  /** T-617: Opt-in applicable-signal normalized scoring in [0, 1] (default false = additive scorer). */
  normalizedScoring?: boolean;
}

export interface LlmSettings {
  /** HTTPS or loopback HTTP OpenAI-compatible endpoint URL (base /v1 or /chat/completions). */
  url?: string;
  /** Model identifier sent in /chat/completions requests. */
  model?: string;
  /** Environment variable name holding the bearer API key (default: MUSE_LLM_API_KEY). */
  apiKeyEnv: string;
  /** Request timeout in milliseconds (default: 30000). */
  timeoutMs: number;
  /** Maximum completion tokens requested (default: 1024). */
  maxTokens: number;
  /** Sampling temperature (default: 0.2). */
  temperature: number;
}

export interface IntelligenceSettings {
  llm: LlmSettings;
}

export interface WikiSettings {
  autoCompile: boolean;
  compileIntervalMinutes: number;
  minClusterSize: number;
  clusteringThreshold: number;
  conceptOverlapThreshold: number;
  includeTypes: MemoryType[];
  outputDir: string;
  incremental: boolean;
}

export interface EntitySettings {
  autoExtract: boolean;
  minMentionsForPage: number;
  cooccurrenceThreshold: number;
  enabledTypes: EntityType[];
  customPatterns: Record<string, string>;
  aliasMap: Record<string, string>;
}

export interface PageIndexSettings {
  enabled: boolean;
  maxIndexesPerProject: number;
  maxDepth: number;
  enableLLMReasoning: boolean;
  reasoningModel?: string;
  localMode: boolean;
  storagePath: string;
}

export interface UISettings {
  defaultMode: "tree" | "graph" | "timeline" | "cluster";
  graphLayout: GraphLayout;
  graphEngine: GraphEngine;
  theme: Theme;
  animationEnabled: boolean;
  sidebarWidth: number;
  detailPaneWidth: number;
  autoRefresh: boolean;
  refreshIntervalMs: number;
}

export interface MCPSettings {
  enabledTools: string[];
  pageindexEnabled: boolean;
  autoConnectAgents: boolean;
  defaultProject: string;
  permissionsAutoApprove: boolean;
  /** T-386: Bearer token or token-to-peer mapping for HTTP MCP server */
  bearerToken?: string;
  bearerTokens?: Record<string, string> | string[];
  /** T-386: Allowlist of authorized peer identifiers */
  allowedPeers?: string[];
  /** T-151: Allowed Origin headers for CSRF protection */
  allowedOrigins?: string[];
  /** T-151: Allowed Host headers for DNS rebinding protection */
  allowedHosts?: string[];
}

export interface SkillSettings {
  autoDistill: boolean;
  minCount: number;
  outputDir: string;
  dryRunByDefault: boolean;
}

export interface ImportSettings {
  allowedProviders: string[];
  secretScanEnabled: boolean;
  overwriteByDefault: boolean;
  dryRunByDefault: boolean;
}

export type AutoSaveState = boolean | "pending";
export type PreflightGuardMode = "off" | "warn" | "deny";

export interface HookSettings {
  /** T-508: Auto-save consent state (`true` | `false` | `"pending"`). Defaults to `"pending"`, which blocks auto-save until TTY consent. */
  autoSave: AutoSaveState;
  /** T-509: Opt-in one-line PostToolUse `systemMessage` narration (default `false`). */
  postToolUseNarration?: boolean;
  /** T-621: Pre-run command guard mode (`"off"` | `"warn"` | `"deny"`). Default `"warn"`. */
  preflight?: PreflightGuardMode;
}

export interface CommandSettings {
  defaultProject: string;
  confirmPrompt: boolean;
  verboseByDefault: boolean;
  outputFormat: "table" | "json" | "yaml";
}

/**
 * T-602: retention settings for the content-addressed originals store. The
 * store is a recovery buffer, not a second memory system: entries expire on a
 * fixed clock and the whole store stays under a disk ceiling.
 */
export interface ContextSettings {
  /** Days a stored original stays recoverable (1, 7 or 30). Default 7. */
  originalsRetentionDays: number;
  /** Soft disk ceiling for stored originals, in megabytes. Default 500. */
  originalsMaxMb: number;
}

export interface GlobalSettings {
  version: number;
  retrieval: RetrievalSettings;
  wiki: WikiSettings;
  entities: EntitySettings;
  pageindex: PageIndexSettings;
  ui: UISettings;
  mcp: MCPSettings;
  skills: SkillSettings;
  imports: ImportSettings;
  commands: CommandSettings;
  context?: ContextSettings;
  intelligence?: IntelligenceSettings;
  hooks?: HookSettings;
  autoSave?: AutoSaveState;
}

export interface ProjectSettings extends Partial<GlobalSettings> {
  project: string;
}

export interface SettingsStore {
  version: number;
  global: GlobalSettings;
  projects: Record<string, ProjectSettings>;
}

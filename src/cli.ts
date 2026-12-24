import { parseFlags, requireRoot, printEntry, type ParsedArgs } from "./cli/shared.ts";
import {
  handleInstallCommand,
  handleDoctorCommand,
  handleUninstallCommand,
  handleInitCommand,
  handleDetectCommand,
  handleMigrateCommand,
  handleAgentsCommand,
  handleConnectCommand,
  handleUiCommand,
  handleGraphCommand,
  handleMcpCommand,
  handleDaemonCommand,
  handleDriftCommand,
  handleCompressCommand,
} from "./cli/ecosystem.ts";
import { handleUpgradeCommand, getCurrentVersion } from "./cli/upgrade.ts";
import { handleMoreCommand, handleOriginalsCommand, handleQueryCommand, handleCompactCommand, handleGainCommand } from "./cli/context.ts";
import { handleLearnCommand } from "./harvester.ts";
import {
  handleContextCommand,
  handleSearchCommand,
  handleRecallCommand,
  handlePreflightCommand,
  handleHarvestCommand,
  handleImportTranscriptCommand,
  handleSearchTranscriptCommand,
  handleHookCommand,
  handleHooksCommand,
  handleHarvestAutoCommand,
  handleReindexCommand,
  handleAskCommand,
} from "./cli/retrieval.ts";
import { handleEnclaveCommand } from "./cli/enclave.ts";
import { handleOverlayCommand } from "./cli/branch.ts";
import { handleAttestCommand } from "./cli/attest.ts";
import { handleMerge3Command } from "./cli/merge3.ts";
import { handleProjectCommand } from "./cli/project.ts";
import { handleProjectsCommand } from "./cli/projects.ts";
import { handleIoCommand } from "./cli/io.ts";
import { handleSentryCommand, handleTestFeedbackCommand, handleFlakyCommand, handleRemediationCommand } from "./cli/test_feedback.ts";
import { handleCurrentCommand, handleUserCommand, handleCoreCommand } from "./cli/persona.ts";
import { handleEmbedCommand } from "./cli/embed.ts";
import { handleWikiCommand } from "./cli/wiki.ts";
import { handleEntitiesCommand, handleExtractEntitiesCommand } from "./cli/entities.ts";
import { handleSettingsCommand } from "./cli/settings.ts";
import {
  handleProposeCommand,
  handleCaptureCommand,
  handleLinkCommand,
  handleConfirmCommand,
  handleSupersedeCommand,
  handleMarkStaleCommand,
  handleRejectCommand,
  handleDeleteCommand,
  handleRestoreCommand,
  handleAuditCommand,
  handleExportCommand,
  handleImportCommand,
  handleValidateCommand,
  handleBriefingCommand,
  handleListCommand,
  handleStatsCommand,
  handleStaleCommand,
  handleConsolidateCommand,
  handleOptimizeCommand,
  handleTraceCommand,
  handleLoopsCommand,
  handleNudgeCommand,
  handleRoutineCommand,
  handleDistillCommand,
  handleDistillRouteCommand,
  handleDailySummaryCommand,
  handleVerifyCommand,
  handleSessionCommand,
} from "./cli/lifecycle.ts";
import {
  handleSourceCommand,
  handleClaimCommand,
  handleFreezeCommand,
  handlePromptCommand,
  handleRollupCommand,
  handleLoopCommand,
} from "./cli/evolution.ts";
import {
  handleHealthCommand,
  handleReconcileCommand,
  handleBenchmarkCommand,
  handleCodeImpactCommand,
  handlePrContextCommand,
} from "./cli/health.ts";
import { handleAdrCommand } from "./cli/adr.ts";
import { handleMetricsCommand, handleTracesCommand } from "./cli/observability.ts";
import { handlePlaybookCommand } from "./cli/playbook.ts";
import { handleConflictsCommand } from "./cli/conflicts.ts";
import { handleContradictionsCommand } from "./cli/contradictions.ts";
import { handleKnowledgeCommand } from "./cli/knowledge.ts";
import { handleCaseCommand } from "./cli/cases.ts";
import { handleSyncCommand } from "./cli/sync.ts";
import { handleMeshCommand } from "./cli/mesh.ts";
import { handleBranchCommand, handleCheckoutCommand, handleBlameCommand, handleLsBranchesCommand } from "./cli/versioning.ts";
import { handleScanSecretsCommand } from "./cli/secrets.ts";
import { handlePolicyCommand } from "./cli/policy.ts";
import { handleTerrainCommand } from "./vault/system.ts";

export { parseFlags, requireRoot, printEntry, type ParsedArgs };

export const USAGE = `
musememory (memory) -- Autonomous Persistent Memory for AI Agents & Agency Networks

Usage:
  memory <command> [arguments] [options]

Core Memory Lifecycle Commands:
  install [dir]                 Run interactive onboarding wizard & auto-wire installed agents
  upgrade / update [--check [--strict|--fail-on-update]] [--dry-run] [--global|--global-only] [--force] Upgrade global CLI, global store, all known project stores & owning Bun lockfiles (--global for global only)
  doctor [dir]                  Run comprehensive ecosystem health diagnostic
  uninstall [agent] [--purge]   Disconnect agents and optionally purge .memory data
  init [dir]                    Initialize .memory/ in workspace or current dir
  capture <text> --project P    Capture new memory unit with Vibeguard secret inspection
  propose <text> --project P    Propose a candidate memory entry
  confirm <id>                  Promote candidate or stale memory to confirmed status
  supersede <old_id> --with <new_id> Replace outdated knowledge with confirmed target
  link <id> --related <id,...>  Link related memories bidirectionally
  mark-stale <id> [--reason R]  Deprecate decaying knowledge
  reject <id>                   Reject candidate entry
  delete <id> [--reason R]      Tombstone entry (soft delete), log audit, restorable
  restore <id> [--replay [--apply]] | --from-mirror [--json]  Restore a tombstoned entry, replay from audit, or rebuild missing DB/index rows from YAML mirror
  list / ls [--status S] [--type T] [--project P] List memory entries with multi-field filtering
  stats                         Display total memory counts and status/type distribution
  io [--json]                   Process read/write counters and on-disk store usage
  stale [--days N]              List entries exceeding staleness policy
  policy show [--json]          Inspect active expiry policy (expiry.yaml or built-in default)
  policy apply-preset <name> [--dry-run] [--json] Apply expiry preset (conservative|balanced|aggressive)
  consolidate [--project P] [--dry-run]  Cluster confirmed memories into scene rollups
  compact [--apply] [--json] [--session-bytes N] [--session-days N] [--lesson-session-days N] [--output-bytes N] Compact aged sessions and bulky successful command outputs without deleting rows (dry-run by default; protects failures, pinned, lessons, confirmed/open-case refs, missing backing files, and originals)
  optimize [--dry-run] [--project P] [--force] Prune test noise, junk, duplicates & vacuum SQLite DB
  trace <id> [--depth N]        Walk causal graph pathways from an entry (default depth 5)
  loops                         Prioritized open-loop report: git state, stale candidates, constraints
  nudge                         Proactive attention list: overdue/due-soon entries, stale-by-policy, open loops
  routine run <name>            Execute a routine's steps from .memory/routines.yaml
  routine install [name]        Print crontab line(s) for routines (user installs; no system mutation)
  distill [--min-count N] [--dry-run] [--llm] [--model M] Distill recurring fix patterns into .agents/skills/ folders
  daily-summary [--date YYYY-MM-DD] [--json] [--llm] [--model M] Deterministic daily summary (optional opt-in --llm synthesis)
  verify <id> [--timeout S] [--strict] Execute test_command or run full strict integrity gate
  briefing [--limit N]          Executive summary of active and stale memories
  test-feedback --command C --exit-code N [--memory ID,...]  Reinforce/penalize applied memories from a real test run
  sentry --command C --exit-code N [--input F|-]  Read-only regression sentry against negative memories
  flaky [--json]                Flaky tests, failure bursts and dependency-file drift from recorded runs
  remediation [--apply]         Synthesize reusable playbooks from recurring, resolved test failures

Evidence, Provenance & Cognitive Governance:
  source [add|list|show]        Manage external documentation and URLs in provenance Source Ledger
  claim [record|list|show]      Record verifiable claims with confidence tags ([RAW], [FETCH], [SEARCH], [INFER])
  freeze --task <task> [--run-id R] Capture immutable execution snapshot with file inventory & sha-256 hashes
  prompt [list|show|run <name>] Manage and run structured prompt templates with live context injection
  rollup --period week|month|quarter Multi-scale temporal compounding & HOT.md working cache generation
  loop [record|status|clear]    Gauntlet iteration ledger & plateau/regression detector

Context & Retrieval Commands:
  context [query] [--limit N] [--token-budget N] [--depth L1|L2|L3] [--tier 0|1|2] [--as-of T] [--expired] [--keep 0.3] [--focus TEXT] Top-ranked prompt context
  ask <question> [--context N] [--json] [--model M] Opt-in LLM Q&A over retrieved context with [id] citations (no writes)
  search <query> [--limit N] [--token-budget N] [--keep 0.3] [--focus TEXT] [--shared-budget] [--explain] [--hybrid] [--candidates vec|union] [--scoring fusion|additive] [--include-drifted] [--include-untrusted] [--min-veracity <class|weight>] [--as-of T] [--expired] [--tree] Scored token retrieval (hybrid: vector+BM25, candidates: vec = vector index only, union = lexical+semantic union, scoring: fusion = cosine/BM25 fusion, additive = the get_context multi-factor scorer; tree: hierarchical reasoning; keep: T-610 focus-aware passage selection keep fraction; shared-budget: T-611 shared budget across results; explain: T-615 per-signal score breakdown; removes zero-content matches only, not a calibrated confidence threshold)
  reindex                       Rebuild the local vector index (.memory/index.json) for hybrid search
  embed [status|build|reindex]  Manage semantic embeddings (llama.cpp / OpenAI-compatible endpoint; opt-in)
  recall [query] [--recent] [--as-of T] [--expired] [--keep 0.3] [--focus TEXT] [--shared-budget] [--explain] Search active/confirmed memories with filters (--recent lists most recently updated entries; non-empty queries drop zero-content matches only, not a calibrated confidence threshold)
  preflight [files...] | -- <command> [--force-anyway] [--json] Speculative file context, or pre-run command guard against confirmed negative lessons
  query <handle> [sql] [--json]  Read-only SQL or shortcut (count|find|grep) query over verified frames of a stored original
  gain [--json] [--price-per-million N] Context token savings meter (today / this week / all time, UTC)
  project [name]                 Show or set the configured project identity
  projects [list|add|remove|open] Manage ~/.config/musememory/projects.json registry & launch Studio
  search-transcript <query> [file.jsonl] [--window N] Full-text transcript search with bookends

Wiki & Entity Knowledge Compounding:
  wiki [compile|list|show]      Compile memories into structured Obsidian-compatible markdown wiki pages
  extract-entities [--dry-run]  Extract named entities (persons, products, orgs, files, concepts) from memories
  entities [list|show|related]  Inspect extracted knowledge graph entities and co-occurrences

Persona, Settings & Constraints Commands:
  settings [get|set|reset|export|import] Manage unified global and project configuration
  user [get|init|set] [--global] Manage USER.md persona & working preferences
  user set "<text>" [--expect H] [--force] Replace all of USER.md (--expect: refuse if it changed)
  current [get|set]             Manage CURRENT.md active project constraints
  core [tier] [--set T|--remove|--show] Manage CORE.md permanent partitions (identity|directives|conventions|context)

Ecosystem, Migration & Connectivity:
  connect [agent|all] [--force] [--with-hooks] [--harness H]
                                 Auto-wire MCP into detected coding agents; --with-hooks also installs
                                 the lifecycle hook pack (SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/Stop) into .agents/hooks.json;
                                 --harness claude is the explicit opt-in for harness-specific paths like ~/.claude
  agents / detect-agents        Scan workstation for detected coding agent platforms
  detect                        Scan machine for external memory formats to migrate
  migrate [--from P] [--all]    Ingest external memories with state preservation & secret scrubbing
  migrate okf <dir> [--dry-run] [--json] Import Open Knowledge Format (OKF v0.2) bundle memories
  learn / sync-chats [--confirm] Auto-discover and harvest memories from all agent chats across machine
  harvest <file|text> --project P Distill conversation transcripts into structured memory units
  harvest-auto [--from <glob>] [--project P] Harvest inbox transcripts as candidates and archive them
  hook install --git            Install the harvester as a git pre-commit hook (never clobbers)
  import-transcript <file.jsonl> Universal JSONL transcript ingestion with session binding
  export [--out file.json]      Export portable JSON memory snapshot
  export --okf <dir> [--split auto|file|type] Export Open Knowledge Format (OKF v0.2) bundle
  import <file.json>            Import portable JSON memory snapshot
  validate [--dry-run]          Validate YAML schemas and referential integrity
  graph [status|index]          Inspect or index CodeGraph/Graphify AST provider symbols
  ui / dashboard [--port 2222]  Launch embedded visual knowledge graph UI
  daemon [--port N]             Real-time agency hub (SSE event stream + publish API, default port 7878)
  sync [status|broadcast|ingest|pool] Cross-agent knowledge sync & P2P gossip mesh
  mesh [query|check|link|unlink|propagate] Multi-repo & monorepo cross-project mesh
  health [--project P]         Run unified 5-pillar architectural health evaluation; --project scopes it to one memory project
  conflicts [--dry-run] [--llm] [--model M] Inspect recorded contradictions; --dry-run previews; --llm gives read-only advice
  contradictions [<a> <b> | list | confirm <id> | reject <id>] [--json] Reviewable heuristic contradiction flags (never mutates memory rows)
  knowledge [import <path> | review | export] [--project P] [--platform S] [--client C] [--allow internal] Reviewable knowledge context packs (filter for honest clients, not a security boundary)
  case [create | list | show <id> | status <id> <S> | export <id> [--format json|markdown]] Evidence case files keeping observations separate from conclusion (protects linked entries from delete/prune)
  reconcile [--prune] [--stale] Reconcile orphaned & drifted code anchors across memories
  adr list [--status S] [--json] List Architecture Decision Records (proposed|accepted|superseded|rejected)
  adr create --title T --context C --decision D --consequences C [--status S] [--supersedes ID|N] [--number N]
  adr record ...                Alias of "adr create"; both verbs are supported
  benchmark [--iterations N]    Run microsecond speed, quality & token economy benchmark suite
  metrics [--json] [--limit N]  Per-tool MCP latency from <memoryDir>/metrics.jsonl (MUSE_METRICS=1 to record)
  traces ingest [--file F] [--slow-ms N] [--costly-tokens N] [--json] Ingest OTel traces.ndjson error/slow/costly spans into deduplicated memories
  playbook [--list|--tag T|<id>] [--success|--fail] Procedural playbooks: list, inspect or record an outcome
  scan-secrets [dir] [--json]   Native Vibeguard secret scanner (zero external dependencies)
  terrain [--workspace] [--out]  Machine terrain, or --workspace for the six workspace maps
  code-impact <file> [--symbol] Synthesize code callers, ADRs, negative warnings & risk score
  pr-context [--base B] [--out] Generate memory-verified PR description from git diff
  mcp [--http] [--host H] [--port N] MCP server: stdio by default, Streamable HTTP with --http/--port
                                 Non-loopback --host requires --token/--tokens (or MUSE_BEARER_TOKEN/
                                 MUSE_AUTH_TOKENS) unless --insecure is passed; Host allowlist is derived
                                 from the bind host + loopback unless --allowed-hosts is given.
                                 Browser origins (any request with an Origin header) are denied unless
                                 listed in --allowed-origins; clients that send no Origin are unaffected

Version Control (R23):
  branch <id> --path <path> [--label L] Tag a memory with semantic dotted-path addressing
  checkout <path|id>              Retrieve memory by mem_path or entry id
  blame <id>                      Show access history & staleness metadata for a memory
  ls-branches [--project P]       List all branch references
`;

export async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    console.log(USAGE);
    return 0;
  }

  const cmd = argv[0];
  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    console.log(`musememory v${getCurrentVersion()}`);
    return 0;
  }
  const rest = argv.slice(1);
  const parsed = parseFlags(rest);

  switch (cmd) {
    // Ecosystem & Installation
    case "install":
      return handleInstallCommand(parsed);
    case "upgrade":
    case "update":
      return handleUpgradeCommand(parsed);
    case "doctor":
      return handleDoctorCommand(parsed);
    case "uninstall":
      return handleUninstallCommand(parsed);
    case "init":
      return handleInitCommand(parsed);
    case "detect":
      return handleDetectCommand(parsed);
    case "migrate":
      return handleMigrateCommand(parsed);
    case "agents":
    case "detect-agents":
      return handleAgentsCommand();
    case "connect":
      return handleConnectCommand(parsed);
    case "ui":
    case "dashboard":
    case "studio":
      return handleUiCommand(parsed);
    case "graph":
      return handleGraphCommand(parsed);
    case "drift":
    case "check":
      return handleDriftCommand(parsed);
    case "compress":
      return handleCompressCommand(parsed);
    case "more":
      return handleMoreCommand(parsed);
    case "query":
      return handleQueryCommand(parsed);
    case "gain":
      return handleGainCommand(parsed);
    case "compact":
      return handleCompactCommand(parsed);
    case "originals":
      return handleOriginalsCommand(parsed);
    case "mcp":
      return handleMcpCommand(parsed);
    case "serve":
      return handleMcpCommand({
        ...parsed,
        flags: { ...parsed.flags, http: "true" },
      });
    case "daemon":
      return handleDaemonCommand(parsed);

    // Context & Retrieval
    case "context":
      return handleContextCommand(parsed);
    case "ask":
      return handleAskCommand(parsed);
    case "search":
      return handleSearchCommand(parsed);
    case "recall":
      return handleRecallCommand(parsed);
    case "preflight":
      return handlePreflightCommand(parsed, rest);
    case "project":
      return handleProjectCommand(parsed);
    case "projects":
      return handleProjectsCommand(parsed);
    case "search-transcript":
    case "search-transcripts":
      return handleSearchTranscriptCommand(parsed);
    case "harvest":
      return handleHarvestCommand(parsed);
    case "learn":
    case "sync-chats":
      return handleLearnCommand(parsed);
    case "harvest-auto":
      return handleHarvestAutoCommand(parsed);
    case "hook":
      return handleHookCommand(parsed);
    case "hooks":
      return handleHooksCommand(parsed);
    case "reindex":
      return handleReindexCommand(parsed);
    case "embed":
      return handleEmbedCommand(parsed);
    case "import-transcript":
    case "import-jsonl":
      return handleImportTranscriptCommand(parsed);

    // Persona & Working Constraints
    case "user":
      return handleUserCommand(parsed);
    case "current":
      return handleCurrentCommand(parsed);
    case "core":
      return handleCoreCommand(parsed);

    // Lifecycle & Governance
    case "propose":
      return handleProposeCommand(parsed);
    case "capture":
      return handleCaptureCommand(parsed);
    case "confirm":
      return handleConfirmCommand(parsed);
    case "supersede":
      return handleSupersedeCommand(parsed);
    case "link":
      return handleLinkCommand(parsed);
    case "mark-stale":
      return handleMarkStaleCommand(parsed);
    case "reject":
      return handleRejectCommand(parsed);
    case "delete":
      return handleDeleteCommand(parsed);
    case "restore":
      return handleRestoreCommand(parsed);
    case "audit":
      return handleAuditCommand(parsed);
    case "export":
      return handleExportCommand(parsed);
    case "import":
      return handleImportCommand(parsed);
    case "validate":
      return handleValidateCommand(parsed);
    case "briefing":
      return handleBriefingCommand(parsed);
    case "ls":
    case "list":
      return handleListCommand(parsed);
    case "stats":
      return handleStatsCommand(parsed);
    case "io":
      return handleIoCommand(parsed);
    case "test-feedback":
      return handleTestFeedbackCommand(parsed);
    case "sentry":
      return handleSentryCommand(parsed);
    case "flaky":
      return handleFlakyCommand(parsed);
    case "remediation":
      return handleRemediationCommand(parsed);
    case "stale":
      return handleStaleCommand(parsed);
    case "policy":
      return handlePolicyCommand(parsed);
    case "consolidate":
      return handleConsolidateCommand(parsed);
    case "optimize":
      return handleOptimizeCommand(parsed);
    case "trace":
      return handleTraceCommand(parsed);
    case "loops":
      return handleLoopsCommand(parsed);
    case "nudge":
      return handleNudgeCommand(parsed);
    case "routine":
      return handleRoutineCommand(parsed);
    case "distill":
      return handleDistillCommand(parsed);
    case "distill-route":
      return handleDistillRouteCommand(parsed);
    case "daily-summary":
      return handleDailySummaryCommand(parsed);
    case "verify":
      return handleVerifyCommand(parsed);
    case "session":
      return handleSessionCommand(parsed);
    case "wiki":
      return handleWikiCommand(parsed);
    case "extract-entities":
      return handleExtractEntitiesCommand(parsed);
    case "entities":
      return handleEntitiesCommand(parsed);
    case "settings":
      return handleSettingsCommand(parsed);

    // Evolution V2 Commands
    case "source":
    case "sources":
      return handleSourceCommand(parsed);
    case "claim":
    case "claims":
      return handleClaimCommand(parsed);
    case "freeze":
      return handleFreezeCommand(parsed);
    case "prompt":
    case "prompts":
      return handlePromptCommand(parsed);
    case "rollup":
      return handleRollupCommand(parsed);
    case "loop":
    case "iterations":
      return handleLoopCommand(parsed);
    case "health":
      return handleHealthCommand(parsed);
    case "adr":
      return handleAdrCommand(parsed);
    case "conflicts":
      return handleConflictsCommand(parsed);
    case "contradictions":
      return handleContradictionsCommand(parsed);
    case "knowledge":
      return handleKnowledgeCommand(parsed);
    case "case":
      return handleCaseCommand(parsed);
    case "reconcile":
      return handleReconcileCommand(parsed);
    case "benchmark":
      return handleBenchmarkCommand(parsed);
    case "metrics":
      return handleMetricsCommand(parsed);
    case "traces":
      return handleTracesCommand(parsed);
    case "playbook":
      return handlePlaybookCommand(parsed);
    case "scan-secrets":
    case "secrets-scan":
    case "vibe-scan":
      return handleScanSecretsCommand(parsed);
    case "terrain":
    case "machine-terrain":
      return handleTerrainCommand(parsed);
    case "code-impact":
    case "impact":
      return handleCodeImpactCommand(parsed);
    case "pr-context":
      return handlePrContextCommand(parsed);
    case "sync":
      return handleSyncCommand(parsed);
    case "mesh":
      return handleMeshCommand(parsed);

    // R23 Versioning Commands
    case "branch":
      return handleBranchCommand(parsed);
    case "enclave":
      return handleEnclaveCommand(parsed);
    case "overlay":
      return handleOverlayCommand(parsed);
    case "attest":
      return handleAttestCommand(parsed);
    case "merge3":
      return handleMerge3Command(parsed);
    case "checkout":
      return handleCheckoutCommand(parsed);
    case "blame":
      return handleBlameCommand(parsed);
    case "ls-branches":
      return handleLsBranchesCommand(parsed);

    default:
      console.error(`Error: unknown command "${cmd}"`);
      return 2;
  }
}

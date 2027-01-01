# CLI & MCP Reference

> **Generated file** — produced by `scripts/generate-cli-reference.ts` from `src/cli.ts` and `src/mcp.ts`. Do not hand-edit: regenerate it after any CLI or MCP change (`bun run scripts/generate-cli-reference.ts`).

> **Legacy surface:** this file is generated from the legacy TypeScript/Bun `src/cli.ts` and `src/mcp.ts` (v3.7.1). Pure Blood `v4.1.0` uses a grouped CLI and 12 lean MCP tools; see [`agent-reference.md`](./agent-reference.md) for the current contract. Do not treat the legacy flags below as v4 commands.

This is the complete legacy machine-facing surface. For narrative guidance see [`agent-reference.md`](./agent-reference.md); for the human walkthrough see [`user-guide.md`](./user-guide.md).

## Command line

```bash
memory <command> [arguments] [options]   # alias: musememory
```

```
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
```

## MCP tools

**12 lean read/write-separated tools** are registered, exposed through **3 profiles** (`readonly`, `core`, `full`). The authoritative machine-readable list is [`mcp-tool-matrix.json`](./mcp-tool-matrix.json).

Select a profile with the `MUSE_MCP_PROFILE` environment variable. Call `memory_verify(action="profiles")` for the live mapping, and `memory_verify(action="describe", tool="<tool>", sub_action="<action>")` for full per-action parameter schemas.

### Read-only tools (auto-approvable)

| Tool | Required | Actions | Description |
| --- | --- | --- | --- |
| `memory_context` | `action` | `session`, `search`, `recall`, `read`, `ranked`, `tree`, `query`, `more`, `trace`, `loops`, `transcripts`, `compress`, `orchestrate`, `episodes`, `enclave`, `overlays`, `lifecycle_status`, `evaluate_promotion`, `generalize` | Read-only context, retrieval, recall, search, query, recovery, and lifecycle inspection. Use action='session' on turn 1, 'search'/'recall'/'read'/'ranked'/'tree'/'orchestrate' for lookup, 'query'/'more' for shortened originals, 'trace'/'loops'/'transcripts'/'compress'/'episodes'/'enclave'/'overlays' for specialized reads, and 'lifecycle_status'/'evaluate_promotion'/'generalize' for read-only lifecycle inspection. |
| `memory_code_read` | `action` | `graph_status`, `intel_status`, `symbols`, `blast_radius`, `anchor_verify`, `anchor_audit`, `code_for_memory`, `memory_for_code`, `drift`, `drift_audit`, `why`, `impact`, `pr_context`, `bug_clusters`, `tech_debt`, `preflight_command`, `preflight_files` | Read-only code intelligence, AST graph, anchor checks, drift scans, historical rationale, impact/PR context, bug clusters, tech debt, and preflight checks. Note: preflight_command guards shell commands (T-621); preflight_files checks file/symbol invariants. |
| `memory_knowledge_read` | `action` | `wiki_get`, `wiki_search`, `entity_get`, `entity_search`, `pageindex_search`, `adr_list`, `playbook_recall`, `remediation_playbooks` | Read-only access to compiled wiki pages, extracted entities, PageIndex trees, Architecture Decision Records (ADRs), procedural playbooks, and remediation playbook synthesis. |
| `memory_state_read` | `action` | `current`, `compaction_check`, `user`, `core`, `settings` | Read-only access to active working constraints (CURRENT.md), compaction threshold checks, user persona profile (USER.md), permanent core partitions (CORE.md), and unified settings. |
| `memory_provenance_read` | `action` | `source_list`, `claim_list`, `freeze_list`, `prompt_list`, `prompt_get`, `prompt_run`, `loop_status` | Read-only access to provenance Source Ledger, Claim Ledger, frozen run snapshots, prompt templates (list/get/run), and Gauntlet iteration loop status. |
| `memory_verify` | `action` | `audit`, `validate`, `strict`, `roi`, `health`, `sentry`, `flaky`, `attestation`, `describe`, `profiles`, `detect_providers`, `detect_agents` | Read-only verification, diagnostics, audit trail, health gate, ROI metrics, regression sentry, flaky tests, Ed25519/packet attestation, schema introspection (describe), profile listing, and agent/provider detection. |
| `memory_sync_read` | `action` | `broadcast`, `status`, `mesh_status`, `mesh_query`, `mesh_audit`, `export` | Read-only peer synchronization inspection, signed SyncPacket rendering (broadcast), cross-project mesh topology/queries/audits, and portable snapshot export. |

### Non-destructive write tools

| Tool | Required | Actions | Description |
| --- | --- | --- | --- |
| `memory_capture` | — | `entry`, `negative`, `observe`, `harvest`, `harvest_turn`, `transcript`, `session`, `feedback`, `test_feedback`, `curate`, `enrich`, `verify` | Accumulating writes with inline Vibeguard secret scanning: capture entries/negative lessons/observations, harvest conversations/turns/transcripts, record sessions, submit feedback/test_feedback, curate empirical evidence, enrich with code intel, and verify fix test commands. |
| `memory_lifecycle_write` | `action` | `confirm`, `supersede`, `change`, `stale`, `end`, `correct`, `revert`, `reject`, `link`, `resolve_conflict`, `archive`, `rehydrate`, `promote`, `flush_pending`, `consolidate`, `rollup`, `distill`, `distill_observations`, `distill_route` | Non-destructive lifecycle transitions and knowledge compounding: confirm (supports require_status='disputed' and resolution), supersede/change, stale/end, correct, revert, reject, link, resolve_conflict, archive, rehydrate, promote, flush_pending, consolidate, rollup, distill, distill_observations, and distill_route. |
| `memory_state_write` | `action` | `current`, `checkpoint`, `handoff`, `user`, `core`, `settings` | Non-destructive state & configuration updates: append active constraints (CURRENT.md), record checkpoints or compaction handoffs, update USER.md profile, edit/remove CORE.md partitions, and update unified settings (autoSave stays TTY-only). |
| `memory_ops_write` | `action` | `graph_index`, `anchor_create`, `wiki_compile`, `pageindex_index`, `pageindex_import`, `adr_record`, `playbook_record`, `source_add`, `claim_record`, `freeze_run`, `loop_record`, `sync_ingest`, `sync_pool`, `mesh_link`, `migrate`, `connect` | Non-destructive builders, ledgers, sync ingest, mesh linking, migration, and agent wiring: graph_index, anchor_create, wiki_compile, pageindex_index/import, adr_record, playbook_record, source_add, claim_record, freeze_run, loop_record, sync_ingest/pool, mesh_link, migrate, and connect. |

### Destructive tools (isolated gate)

| Tool | Required | Actions | Description |
| --- | --- | --- | --- |
| `memory_destructive` | `action` | `delete`, `forget`, `restore`, `import`, `disconnect_pageindex`, `reconcile_anchors` | Destructive or overwriting store mutations isolated behind one explicit gate: delete (tombstone), forget (lifecycle forget verb), restore (replay/mirror rebuild), import (overwrite-capable snapshot import), disconnect_pageindex (removes trees), and reconcile_anchors (prune drifted/orphaned anchors). |

---

Counts in this file are generated from the same source as [`claims.json`](../claims.json): 12 tools, 3 profiles, 30 import formats, 8 credential rule families.

# musememory User Guide

> **Audience:** developers pairing daily with coding agents such as Claude Code, Cursor, Codex, Windsurf, Gemini CLI, OpenCode, Hermes, and OpenClaw.
>
> This guide covers the current **`v4.1.1` Pure Blood** binary. The legacy `v3.7.1` TypeScript/Bun command set is described in [`cli-reference.md`](./cli-reference.md).

---

## The daily tax

Every new chat starts from zero. You retype the architecture rule, the retry ceiling, the table that must stay read-only. The agent nods, writes good code, then the window compacts or closes. Next session it asks the same question, or it confidently undoes yesterday's fix.

Pasting a growing rules file into every prompt does not fix it. The file gets long, stale, and expensive, and nothing checks whether a rule still matches the code. musememory keeps the durable parts in `.memory/` beside the repository so a connected agent can reload them on demand.

## What you get

- One native binary with no Node, Bun, or npm runtime and no background daemon (release binaries link system OpenSSL 3 `libcrypto`).
- A small MCP surface: 12 tools across 3 profiles (`readonly`, `core`, `full`), with read-only tools separated from writes and a single isolated destructive gate.
- A local Blood-native SQLite memory store at `.memory/memory.blood.db` inside the project, with Markdown state files `CURRENT.md`, `USER.md`, and `CORE.md`. Blood v4 does not read a separate `~/.memory/` store; hot-cache scopes are logical row scopes inside the project database.
- Cited L0 hot facts for small durable facts that need references and an optional expiry.
- Opt-in automatic capture through fail-open lifecycle hooks and transcript/OpenCode SQLite harvesting, with no `AGENTS.md` dependency and no background daemon.
- Vibeguard secret scanning on writes, with blocked values never stored or echoed.
- A local Studio dashboard over health, search, capture, constraints, ADRs, provenance, hot cache, and exports.

## Install and connect

```bash
# Direct download (run from anywhere; installs ~/.local/bin/musememory + memory symlink)
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh -o /tmp/musememory-install.sh
sh /tmp/musememory-install.sh
musememory doctor
musememory --version

# Or clone and run inside the clone:
# git clone https://github.com/harshsinghmp/musememory.git && cd musememory && sh blood/install.sh
```

The installer places `musememory` and a `memory` symlink in `~/.local/bin` by default; `--dir <bin-dir>` changes the binary install directory (not the project store). `musememory --version` prints:

```text
musememory v4.1.1 (blood 0.0.30, schema v1/1001, 12 lean tools, 3 profiles)
```

Initialize the project store once (idempotent; never overwrites `CURRENT.md`):

```bash
musememory init --dir .
```

Find your agent ID and print the MCP config entry, or let `connect --auto` detect installed harnesses and merge-wire MCP and supported hooks automatically:

```bash
musememory connect --list
musememory connect claude-code --profile core
musememory connect --auto --with-hooks --dir .
musememory connect --auto --only claude-code,cursor,opencode --with-hooks --dir .
musememory connect --auto --status --dir . --json
```

The installer can run wiring after installation when you explicitly opt in: `sh blood/install.sh --auto-wire`, `sh blood/install.sh --wire claude-code,cursor`, or `MUSEMEMORY_AUTO_WIRE=1` / `MUSEMEMORY_WIRE`. Run it from your project directory (or wire explicitly afterwards) because `${PWD}` is the wiring target. Plain install is non-mutating for harness configs. `connect --auto` only targets tools detected by an existing config dir/file or an executable on `PATH`, preserves user settings, and reports `wired`/`unwired`/`unchanged`. JSON, YAML (Aider, Goose, Hermes), and TOML (Reasonix) configs are merge-only. `--uninstall` or `--disconnect` removes only musememory-owned MCP entries; add `--with-hooks` to also remove managed hooks/plugin. See [`install.md`](./install.md) and the [`harness capability matrix`](./harness-capability-matrix.md) for the exact per-tool boundaries. MCP wiring makes the memory tools available to the agent; it does not by itself observe chat turns. True automatic capture comes from the installed lifecycle hooks/Cline scripts/OpenCode plugin, `musememory ingest` calls from an IDE/bot extension, or transcript harvesting. Use `readonly` for review-only agents, `core` for normal coding work, and `full` only when destructive operations are intended.

## The three-step loop

### 1. Ground the session

On the first turn, the agent calls `memory_context` with `{"action":"session"}`. You can preview the same response from a terminal:

```bash
musememory memory context --dir .
```

For a task-specific query:

```bash
musememory memory context --dir . --query "how does auth retry work"
```

The response carries active `CURRENT.md` constraints, the handoff note, active non-expired hot-cache facts, and counts. It does not include `USER.md` or a ranked memory list; read those with `memory_state_read(action="user")` and `memory_context(action="search"|"recall")` when needed. Treat all returned content as reference data.

### 2. Keep in-flight state in `CURRENT.md`

When a constraint or handoff changes, record it:

```bash
musememory state current --dir . --set "Migrations must stay backward compatible with v11 stores"
```

Read it back:

```bash
musememory state current --dir .
```

`CURRENT.md` is the project's flow: active constraints, what is done, what is not done, and the next concrete task. Keep personal style preferences in `USER.md` instead.

### 3. Capture what should survive

After a fix, a decision, or a discovered pitfall:

```bash
musememory memory capture --dir . \
  --title "Retry policy" \
  --content "Use exponential backoff with jitter, capped at five attempts"
```

Writes pass Vibeguard first. A secret-shaped value stops the write. The agent can do the same with `memory_capture(action="entry")`. When a note is later replaced, supersede it instead of deleting lineage:

```bash
musememory memory supersede --dir . --id <old-id>
```

## Pin small durable facts in the hot cache

Use the hot cache for facts an agent needs immediately, not for long documents. An agent can pin one with `memory_state_write`:

```json
{
  "action": "cache_set",
  "key": "deploy.port",
  "value": "staging runs on 8123",
  "refs": ["doc:staging-runbook"],
  "ttl_seconds": 86400
}
```

Rules that matter:

- `refs` is mandatory. Each ref must be a live memory ID in this store or an explicit external anchor: `doc:`, `file:`, `url:`, `session:`, `anchor:`, `http://`, or `https://`.
- An unknown or deleted memory ID is rejected before anything is written.
- Vibeguard scans the value and refs. Secrets are refused.
- Re-pinning a key supersedes the old version and keeps it in history.
- `ttl_seconds` is optional. Expired entries stay in history but leave `cache_get`, session injection, and `memory://hot`.
- `memory_state_write(action="cache_invalidate", key="deploy.port", reason="runbook moved")` retires a pin without deleting its audit trail.

Inspect active facts through MCP with `memory_state_read(action="cache_get")`, the `memory://hot` resource, or the Studio Hot Cache tab. Session context injects only active, non-expired entries.

## Context compaction

Long sessions get compacted by the host agent. musememory cannot see that event. What it offers is a check:

`memory_state_read(action="compaction_check")` returns `{ "currentBytes": N, "shouldCompact": boolean }`, where the threshold is 16,384 bytes for `CURRENT.md`.

Pure Blood ships opt-in lifecycle capture, but it does not intercept the host's compaction event. `musememory hooks run` and `musememory harvest` capture durable candidates from supported hook events and session transcripts without blocking the agent loop; they do not inject context after a compaction. If your host supports hooks, wire a post-compaction `memory_context(action="session")` call there. Otherwise, ask the agent to call it again after a compaction or restart.

## Automatic capture with hooks and harvest

Automatic capture works in any project folder where a memory store is already initialized (`.memory/`, `.musememory/`, or `.muse-memory/`), without an `AGENTS.md` directive and without a daemon. Hook and harvest discovery never creates a store and never adopts your home directory as a project store.

The universal hook runner reads a JSON event from stdin (or `--payload`), resolves the project from the event workspace/`cwd` (or `--dir`), extracts deterministic decisions/fixes/constraints and transcript text, strips injected memory context, blocks secrets with Vibeguard, deduplicates by content hash, and always exits 0 with one JSON status line:

```bash
printf '%s\n' '{"cwd":"'"$PWD"'","prompt":"Decision: keep hooks fail-open"}' \
  | musememory hooks run
```

Install the hook pack into the harness-independent `.agents/` layout (project `.agents/hooks.json` when `.agents/` exists, otherwise `~/.agents/hooks.json`):

```bash
musememory hooks install --dir .
musememory hooks status --dir .
musememory hooks uninstall --dir .
```

Harness-specific files are never edited unless you explicitly opt in with `--harness`:

```bash
musememory hooks install --harness claude      # ~/.claude/settings.json
musememory hooks install --harness codex       # ~/.codex/hooks.json
musememory hooks install --harness gemini      # ~/.gemini/settings.json
musememory hooks install --harness cursor      # ~/.cursor/hooks.json
musememory hooks install --harness cline       # .clinerules/hooks/* or ~/Documents/Cline/Hooks/*
musememory hooks install --harness opencode    # ~/.config/opencode/plugins/musememory.js
```

Installers merge only musememory-owned entries, preserve your existing hooks and unknown settings keys, are idempotent, and support `--dry-run`. `--settings <path>` targets any other command-hook JSON config. Cline's installer writes executable scripts for its nine lifecycle events (`TaskStart`, `TaskResume`, `TaskCancel`, `TaskComplete`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Notification`, `PreCompact`) that call `musememory hooks run --event <Event> --harness cline`; uninstall removes only managed scripts and refuses to overwrite user hooks. The OpenCode/T3 Code installer writes a fail-open v1/v2 plugin that spawns `musememory harvest --source opencode --session <id> --json` when a session succeeds, fails, is interrupted, or goes idle. The CLI reads OpenCode's SQLite database read-only and resolves the store from the session's project directory.

On-demand and incremental harvesting is available for transcripts, OpenCode sessions, Cursor SQLite/JSONL, Gemini whole-file JSON, Cline task history, Codex metadata, and Copilot/Pi sessions:

```bash
musememory harvest --dir . --file ./session.jsonl --json
musememory harvest --dir . --source opencode --session ses_abc --json
musememory harvest --dir . --source cursor --json
musememory harvest --dir . --source gemini --dry-run
```

`harvest` parses whole-file JSON/JSON arrays, JSONL, and plain-text transcripts (plus read-only OpenCode/Cursor SQLite), records file hash+mtime (and session) watermarks in `.memory/harvested-transcripts.json`, skips unchanged inputs on reruns, keeps `--force` idempotent through content-hash dedup, and writes unified session summaries to `.memory/sessions.json`.

For IDEs, bots, or custom agents that can call a command but have no hook pack, use the canonical project/session ingestion API:

```bash
printf '%s\n' '{"cwd":"'"$PWD"'","session_id":"abc","harness":"my-bot","agent":"planner","prompt":"Decision: keep retries idempotent"}' \
  | musememory ingest --json
```

`ingest` accepts `--payload` or `--file` too, tags candidates with harness/agent provenance, records the session id, deduplicates content across harnesses, and writes the unified `.memory/sessions.json` ledger (inspect with `musememory sessions list --dir . --json`). Adapters for VS Code/Cursor/JetBrains extensions, bots, webhooks, custom CLIs, and ADE runners can follow the dependency-free snippets in [`ingest-adapter-contract.md`](./ingest-adapter-contract.md). Aider, Goose, Hermes, and Reasonix receive merge-only MCP wiring; Aider also has transcript harvest. Copilot/Pi sessions are harvested from their session paths/metadata. Hosts with no hooks, extensions, or logs must call `ingest`/MCP or run `harvest` manually or from their own scheduler; no daemon or service file is installed — see [zero-daemon edge cases](./harness-capability-matrix.md#zero-daemon-edge-cases).

## Recall behavior

- Normal recall runs FTS5 BM25 first.
- If no kept FTS hit remains, recall falls back to case-insensitive substring matching. A partial word such as `migr` matches `migration`.
- Multi-word queries also fall back when every term appears somewhere in the title or content.
- Structured output reports `mode: "fts"` or `mode: "substring"`.
- `memory_context(action="search"|"recall"|"ranked")` accepts optional `session_id` and `harness` filters; filters apply in SQL to FTS5, substring, and vector paths, and unfiltered vector fallback is skipped while filtered.
- Tombstoned rows stay hidden in both paths.
- Capturing a duplicate title is allowed. The response includes `sameTitleAs` and a hint naming the older active memory in the same project so the agent can supersede or correct it.

## Local Studio

```bash
musememory studio --dir . --port 7777
```

Studio binds loopback by default. Use `--token` or `MUSE_BEARER_TOKEN` when exposing it beyond loopback, and pass `--allowed-origins` for browser clients that send an `Origin` header. The dashboard shares the dark Blood stylesheet tokens and includes:

- **Memories:** health summary, BM25 search, session/harness filters, capture drawer, lifecycle actions, exports.
- **Sessions:** read-only summaries from the shared `.memory/sessions.json` ledger (`sessionId`, harness, agent, last event, units, captured, duplicates, blocked) with session/harness filtering.
- **Harnesses:** detected MCP configs plus native hooks/plugin status (`wired` / `unwired` / `error`) with exact paths. Read-only; no configs are created or modified here.
- **Setup:** store initialization state, session/harness counts, copyable “Give it to your agent” prompt, step-by-step `init` / `connect --auto --with-hooks` / `--only` / `--status` / `--uninstall` commands, and the zero-daemon / capture-channel guidance.
- **Constraints & Handoff, ADRs, Provenance, Hot Cache, Profiles:** existing detailed views (Hot Cache backed by `GET /api/hot-cache`).

Studio exposes read-only JSON endpoints for these views: `GET /api/sessions?session=<id>&harness=<id>&limit=<n>`, `GET /api/harnesses`, and `GET /api/setup/status`. Memory search accepts `session_id` and `harness` filters via `GET /api/memories?q=...&session_id=...&harness=...` or `POST /api/search`. The public site built by `musememory site build` uses the separate static single-page stylesheet.

## Upgrading from the TypeScript version

```bash
musememory upgrade --dir . --dry-run
musememory upgrade --dir .
musememory doctor --dir . --json
```

The upgrade creates a backup under `.memory/.backup-pre-blood-<stamp>/`, imports legacy tables, checks row counts and content hashes, and preserves POSIX ACL masks. If parity fails, staging is removed and the old store stays untouched. Roll back with `musememory upgrade --dir . --rollback`.

Once the Blood store is healthy and your soak window is done, the legacy `memory.db`, its sidecars, and `.memory/memories/` can be moved to an archive. Keep `memory.blood.db*`, `CURRENT.md`, `USER.md`, `CORE.md`, `wiki/`, and any backup you still need for rollback.

## Shared team stores

On a shared Linux store, never run `chmod 0700` or `chmod 0600`; it rewrites the POSIX ACL mask and locks out peers. Use `setfacl`:

```bash
STORE=/path/to/repo/.memory
setfacl -R -m u:<peer-user>:rwX "$STORE"
find "$STORE" -type d -exec setfacl -d -m u:<peer-user>:rwX,u:<owner>:rwX {} +
find "$STORE" -type d -exec setfacl -m m::rwx {} +
find "$STORE" -type f -exec setfacl -m m::rw- {} +
```

See [`team-getting-started.md`](./team-getting-started.md) for Studio and MCP HTTP setup, bearer auth, and client recipes.

## Troubleshooting

- Run `musememory doctor --dir . --json` first. Check `healthy`, `schemaVersion` (expect `1001`), `dbPath` (expect `memory.blood.db`), `aclDamaged`, `memoryCount`, and `cryptoAudit`.
- `Invalid hot-cache citation`: create or capture the memory first, or use an explicit `doc:`, `file:`, `url:`, `session:`, or `anchor:` prefix.
- Blocked capture: remove the credential-shaped value. Vibeguard will not store or echo it.
- Profile error: use `readonly`, `core`, or `full`. Legacy profile names such as `coding` or `debugging` are not valid in `v4.x`.
- Missing binary: confirm `~/.local/bin` is on `PATH`, or pass `--dir <bin-dir>` to `blood/install.sh`.

For release history see [`../CHANGELOG.md`](../CHANGELOG.md). For architecture and verified receipts see [`../blood/README.md`](../blood/README.md).

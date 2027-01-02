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
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh | sh
musememory doctor
musememory --version
```

The installer places `musememory` and a `memory` symlink in `~/.local/bin` by default. `musememory --version` prints:

```text
musememory v4.1.1 (blood 0.0.30, schema v1/1001, 12 lean tools, 3 profiles)
```

Find your agent ID and print the MCP config entry:

```bash
musememory connect --list
musememory connect claude-code --profile core
```

Paste the printed `mcpServers` block into your agent's config, or let `connect --auto` detect installed harnesses and merge-wire MCP and capture hooks automatically:

```bash
musememory connect --auto --with-hooks --dir .
musememory connect --auto --dir . --dry-run --json
```

The installer can run this wiring after installation when you explicitly opt in: `sh blood/install.sh --auto-wire` (or `MUSEMEMORY_AUTO_WIRE=1`). `connect --auto` writes MCP entries only into harness configs whose directories already exist, preserves user settings, and reports `unchanged` on reruns. MCP wiring makes the memory tools available to the agent; it does not by itself observe chat turns. True automatic capture comes from the installed lifecycle hooks/OpenCode plugin, `musememory ingest` calls from an IDE/bot extension, or transcript harvesting. Use `readonly` for review-only agents, `core` for normal coding work, and `full` only when destructive operations are intended.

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
musememory hooks install --harness opencode    # ~/.config/opencode/plugins/musememory.js
```

Installers merge only musememory-owned entries, preserve your existing hooks and unknown settings keys, are idempotent, and support `--dry-run`. `--settings <path>` targets any other command-hook JSON config. The OpenCode/T3 Code installer writes a fail-open v1/v2 plugin that spawns `musememory harvest --source opencode --session <id> --json` when a session succeeds, fails, is interrupted, or goes idle. The CLI reads OpenCode's SQLite database read-only and resolves the store from the session's project directory.

On-demand and incremental harvesting is available for transcripts and OpenCode sessions:

```bash
musememory harvest --dir . --file ./session.jsonl --json
musememory harvest --dir . --source opencode --session ses_abc --json
musememory harvest --dir . --source opencode --dry-run
```

`harvest` parses JSONL and plain-text transcripts, records file hash+mtime (and OpenCode session) watermarks in `.memory/harvested-transcripts.json`, skips unchanged inputs on reruns, and keeps `--force` idempotent through content-hash dedup.

For IDEs, bots, or custom agents that can call a command but have no hook pack, use the canonical project/session ingestion API:

```bash
printf '%s\n' '{"cwd":"'"$PWD"'","session_id":"abc","harness":"my-bot","agent":"planner","prompt":"Decision: keep retries idempotent"}' \
  | musememory ingest --json
```

`ingest` accepts `--payload` or `--file` too, tags candidates with harness/agent provenance, records the session id, deduplicates content across harnesses, and stores a per-session watermark in `.memory/ingested-sessions.json`. Aider, Cline, Copilot CLI, Pi, and terminal-only agents have no native hook installer in this release and are covered by transcript harvesting, `ingest` wiring from their extension/bot, or an explicit `--settings` JSON hook config when the host supports command hooks.

## Recall behavior

- Normal recall runs FTS5 BM25 first.
- If no kept FTS hit remains, recall falls back to case-insensitive substring matching. A partial word such as `migr` matches `migration`.
- Multi-word queries also fall back when every term appears somewhere in the title or content.
- Structured output reports `mode: "fts"` or `mode: "substring"`.
- Tombstoned rows stay hidden in both paths.
- Capturing a duplicate title is allowed. The response includes `sameTitleAs` and a hint naming the older active memory in the same project so the agent can supersede or correct it.

## Local Studio

```bash
musememory studio --dir . --port 7777
```

Studio binds loopback by default. Use `--token` or `MUSE_BEARER_TOKEN` when exposing it beyond loopback, and pass `--allowed-origins` for browser clients that send an `Origin` header. The dashboard includes health cards, search, capture, constraints, ADRs, provenance, profiles, exports, and the Hot Cache tab backed by `GET /api/hot-cache`.

Studio keeps the warm-teal `site_stylesheet()` component system. The public site built by `musememory site build` uses the separate dark blood single-page stylesheet.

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

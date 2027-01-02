# Harness Capability Matrix (Pure Blood)

> **Scope:** the Pure Blood `v4.x` native binary. The legacy TypeScript/Bun matrix generated from `src/agents/registry.ts` lives in [`agent-capabilities.md`](./agent-capabilities.md); this page records what the **Blood binary actually implements and tests**.
>
> **Boundary:** none of these adapters starts a daemon, calls a model, or creates a harness directory for an absent tool. `connect --auto` only targets tools detected by an existing config directory/file or an executable in `PATH`. Every installer is merge-only and preserves user settings.

## Legend

- **MCP auto-wire:** `musememory connect --auto` merges the MCP server entry into the host config (`JSON`, `YAML`, or `TOML`). Existing keys/servers are preserved.
- **Native hooks:** `musememory connect --auto --with-hooks` (or explicit `musememory hooks install --harness <id>`) installs managed lifecycle wiring. JSON hooks use the `musememory hooks run` marker; Cline uses executable scripts with `MUSEMEMORY_CLINE_HOOK`.
- **Plugin bridge:** a managed host plugin file installed by `musememory hooks install --harness opencode`.
- **Transcript harvest:** first-class `musememory harvest` discovery/parsing (read-only) with session-id extraction where available.
- **Fallback:** `musememory ingest` is the universal project/session contract when the host has no hook/plugin/log surface; `MCP` alone only gives the agent tools it must call.
- **Tested:** every row marked **tested** has Blood fixture/integration coverage in `blood/packages/cli/{autocapture_tests,universal_setup_tests}.blood`. Rows marked **contract-only** are documented as `ingest`-capable but have no host-specific adapter.

## Matrix

| Harness / surface | MCP auto-wire | Native hooks | Plugin bridge | Transcript harvest | Fallback when unavailable | Tested status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Claude Code** | JSON `~/.claude.json` (or binary `claude`) | JSON `~/.claude/settings.json` — 6 events (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SessionEnd`) | — | Claude `projects/` + `transcripts/` JSON/JSONL | `ingest` | tested (JSON wire, hooks, harvest) |
| **Cursor** | JSON project `.cursor/mcp.json` or `~/.cursor/mcp.json` | JSON `~/.cursor/hooks.json` — 6 events | — | Cursor `projects/` JSON/JSONL + read-only SQLite chats (`~/.cursor/chats` `.db`/`.sqlite`) | `ingest` | tested (JSON wire, hooks, JSONL + SQLite harvest) |
| **Codex** | JSON `~/.codex/mcp.json` / `config.json` | JSON `~/.codex/hooks.json` — 6 events | — | Codex `sessions/` JSON/JSONL; `session_id` and `cwd` metadata extracted | `ingest` | tested (JSON wire, hooks, metadata harvest) |
| **Gemini CLI** | JSON `~/.config/gemini/mcp.json` or `~/.gemini/gemini_mcp.json` / `settings.json` | JSON `~/.gemini/settings.json` — nested matcher group, 6 events | — | Gemini whole-file `.json` / JSONL under `.gemini/antigravity-cli`, `.gemini/tmp`, `.gemini/chats`, `.gemini/exports` | `ingest` | tested (JSON wire, hooks, whole-file JSON harvest) |
| **OpenCode / T3 Code** | JSON project `.opencode/opencode.json` or `~/.config/opencode/opencode.json` (`mcp` local command array) | — (no shell hook JSON contract) | `~/.config/opencode/plugins/musememory.js` (v1/v2 fail-open bridge) | Read-only SQLite (`session_v2`, `session_message`, `session_part`) + JSONL | `ingest` | tested (JSON wire, plugin spawn, SQLite harvest) |
| **Cline** | JSON `~/.cline/mcp_settings.json`, project `.clinerules/mcp_settings.json`, or `~/Documents/Cline/mcp_settings.json` | Executable scripts `.clinerules/hooks/*` / `~/Documents/Cline/Hooks/*` / `~/.cline/hooks/*` — 9 events (`TaskStart`, `TaskResume`, `TaskCancel`, `TaskComplete`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Notification`, `PreCompact`) | — | Cline task history paths (`~/.cline`, `~/Documents/Cline`, VS Code globalStorage `saoudrizwan.claude-dev/tasks`) JSON/JSONL/TXT/MD | `ingest` | tested (JSON wire, executable hooks, task history harvest) |
| **Aider** | YAML `.aider.conf.yml` (`mcp-servers` list) or binary `aider` | — | — | `.aider.chat.history.md` (project-local) | `ingest` / `--settings` JSON where supported | tested (YAML merge/unwire, harvest) |
| **Goose** | YAML `~/.config/goose/config.yaml` / `~/.goose/config.yaml` (`extensions` map: `cmd: memory`, `args: [mcp]`, `enabled`, `type: stdio`) | — | — | — | `ingest` / manual MCP | tested (YAML merge/unwire, binary detection) |
| **Hermes** | YAML `~/.hermes/config.yaml` (`mcp_servers` map) | — | — | — | `ingest` / manual MCP | tested (YAML merge/unwire; plugin issue tracked separately) |
| **Reasonix** | TOML `reasonix.toml` or `~/.reasonix/config.toml` (`[[plugins]]` stdio entry) | — | — | — | `ingest` / manual MCP | tested (TOML merge/unwire) |
| **Pi / OH-MY-PI** | JSON `~/.pi/mcp.json` / `config.json` | — | — | `.pi/agent` + `.pi/sessions` JSON/JSONL, `session_id` from metadata/path | `ingest` | tested (JSON wire, metadata/path harvest) |
| **GitHub Copilot** | — (no Blood auto-writer yet) | — | — | `.copilot/session-state` + `.config/github-copilot` JSON/JSONL, session id from metadata/path | `ingest` / manual MCP | tested (path-derived harvest; MCP manual) |
| **Windsurf** | JSON `~/.codeium/windsurf/mcp_config.json` (dir/binary `windsurf`) | — | — | — | `ingest` | tested (detection/wire contract) |
| **Antigravity** | JSON `~/.gemini/antigravity-cli/mcp_config.json` (dir/binary `antigravity`) | — | — | Shared Gemini antigravity directories (JSON/JSONL) | `ingest` | tested (wire contract + shared harvest parser) |
| **Continue** | JSON `~/.continue/config.json` (`customMcpServers` array) | — | — | — | `ingest` | tested (wire contract) |
| **OpenHands** | JSON `~/.openhands/config.json` / `mcp.json` | — | — | — | `ingest` | tested (wire contract) |
| **Open Interpreter** | JSON `~/.open-interpreter/config.json` | — | — | — | `ingest` | tested (wire contract) |
| **Crush** | JSON `~/.config/crush/crush.json` | — | — | — | `ingest` | tested (wire contract) |
| **Qwen Code** | JSON `~/.qwen/mcp.json` / `~/.config/qwen/mcp.json` | — | — | — | `ingest` | tested (wire contract) |
| **Codewhale / Deep Agents / Kilo Code / Roo Code / Claw Code** | JSON generic profiles under their home config dirs | — | — | — | `ingest` | tested (detection/wire contract) |
| **VS Code / Cursor / JetBrains extensions, bots, webhooks, custom CLIs, ADE runners** | — (no generic auto-wire; editor extensions should use the ingest contract) | — | — | — | `musememory ingest` (canonical contract) | contract-only (`ingest` tests cover payload/file/metadata path) |
| **Hosts with no hooks, extensions, or logs** | — | — | — | — | Call `musememory ingest` from the host/extension, or run `musememory harvest` manually / from an operator scheduler | documented boundary |

## Lifecycle behavior verified in Blood tests

- Detection uses existing config dirs/files **and** executables in `PATH`; empty home + empty `PATH` detects zero targets and creates nothing.
- `connect --auto --only <csv>` accepts canonical ids and aliases (`claude`/`claude-code`, `gemini`/`gemini-cli`, `codex-cli`, `qwen`, `kilo`, etc.).
- `connect --auto --init` creates the project store only when missing (`init` is idempotent and never overwrites `CURRENT.md`).
- `connect --auto --status [--json]` and `musememory doctor` report detected `wired` / `unwired` harnesses without mutation.
- `connect --auto --uninstall` / `connect --auto --disconnect` merge-safely removes only musememory-owned MCP entries; adding `--with-hooks` also removes managed hooks/plugin and leaves user content intact.
- `musememory init [--dir <path>] [--json]` creates `.memory` (or the existing store dir), Blood SQLite schema (`user_version = 1001`), and `CURRENT.md` when missing.
- `musememory sessions [list|show] [--dir <path>] [--session <id>] [--harness <id>] [--json]` reads the shared `.memory/sessions.json` ledger written by `ingest`, `hooks run`, and `harvest`.
- `memory_context(action="search"|"recall"|"ranked")` accepts `session_id` and `harness` filters. Filtering is applied in SQL for FTS5, substring, and vector paths; an unfiltered vector fallback is never returned when filters are active.
- Shared session ledger fields: `hash`, `harness`, `agent`, `sessionId`, `lastEvent`, `updatedAt`, `units`, `captured`, `duplicates`, `blocked`. Legacy `.memory/ingested-sessions.json` is read as a fallback watermark until the shared ledger exists.

## Zero-daemon edge cases

`musememory` never installs a background service, cron job, LaunchAgent, or systemd unit. On hosts without hooks, extensions, plugins, or readable transcripts:

1. **Extension / bot / webhook / ADE path:** forward each completed turn or session summary to `musememory ingest` (JSON stdin, `--payload`, or `--file`). See [`ingest-adapter-contract.md`](./ingest-adapter-contract.md).
2. **Transcript or SQLite log path:** run `musememory harvest --dir . --source <id> --json` on demand or from the operator's own scheduler.
3. **MCP-only host:** the agent can call `memory_context`, `memory_capture`, and `memory_harvest_turn` directly; MCP is request/response, so nothing is captured unless the host or agent calls a tool.
4. **Opt-in scheduling guidance (not created automatically):** users who want periodic harvesting can add their own `cron`/`systemd --user timer`/`launchd`/Task Scheduler entry that runs `musememory harvest --dir /path/to/project --json` after sessions. Keep logs outside `.memory/`, run as the project owner, and never grant the scheduler broad write access beyond the project store. No service file is written by the installer or `connect --auto`.

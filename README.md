<div align="center">

<a href="#why-musememory">
  <img src="./assets/brand/readme-banner.png" alt="musememory: local-first memory for AI coding agents" width="100%" />
</a>

<br />

# musememory

![Releases](https://img.shields.io/badge/Releases-GitHub-DC1F3A?style=for-the-badge&logo=github&logoColor=white)
![Legacy npm](https://img.shields.io/badge/Legacy-npm-3A3938?style=for-the-badge&logo=npm&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Protocol-242424?style=for-the-badge&logo=anthropic)
![SQLite Engine](https://img.shields.io/badge/SQLite-WAL_%2B_FTS5-3A3938?style=for-the-badge&logo=sqlite&logoColor=white)
![Architecture](https://img.shields.io/badge/Architecture-Zero--Daemon_%2F_Local--First-DC1F3A?style=for-the-badge)
![CI Tests](https://img.shields.io/badge/Tests-2318%20Passed-DC1F3A?style=for-the-badge&logo=checkmarx)
![Security](https://img.shields.io/badge/Security-Vibeguard_Zero--Leak-3A3938?style=for-the-badge&logo=shield)
![Agent Coverage](https://img.shields.io/badge/Agents-Majority%20Supported-DC1F3A?style=for-the-badge&logo=openai)
![License](https://img.shields.io/badge/License-MIT-242424?style=for-the-badge)

**Local-first, secret-scanned memory for AI coding agents. One native binary, zero daemons, zero cloud accounts.**

[Live site](https://harshsinghmp.github.io/musememory/) · [Docs](./docs/user-guide.md) · [Agent reference](./docs/agent-reference.md) · [Pure Blood port](./blood/README.md) · [Changelog](./CHANGELOG.md)

</div>

---

## The problem: every session starts blank

You explain the architecture, the retry limit, and the one table that must never be touched. The agent agrees, writes good code, then the chat compacts or closes. Next session it asks the same questions, or worse, it confidently undoes yesterday's fix.

Pasting rules into every prompt does not scale. A cloud memory service adds an account, a network dependency, and a second copy of your architecture notes. musememory keeps the memory in `.memory/` beside the code and gives the agent a small, read/write-separated MCP surface over it.

## Quick start (60 seconds)

### Pure Blood standalone binary (no Node/Bun runtime)

No Node, Bun, npm, or repo clone required. Release binaries link the system OpenSSL 3 `libcrypto` library (plus standard system libraries such as `libc`, `libm`, `libz`, and `libzstd` on Linux):

**Direct download (run from anywhere; installs `musememory` + `memory` symlink into `~/.local/bin`):**

```bash
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh \
  -o /tmp/musememory-install.sh
sh /tmp/musememory-install.sh
musememory doctor
```

**Or clone and run from the clone:**

```bash
git clone https://github.com/harshsinghmp/musememory.git
cd musememory
sh blood/install.sh --dry-run   # inspect target paths, asset/checksum URLs
sh blood/install.sh
```

Plain install only places the binary and symlink (explicit opt-in is required for agent config wiring): `--auto-wire` wires detected harnesses for `${PWD}`, `--wire <csv>` wires selected ones, `MUSEMEMORY_AUTO_WIRE=1` is the env equivalent, `--dir <bin-dir>` selects the install directory, `--version <tag>` pins a release, and `--dry-run` writes nothing. Full guide: [docs/install.md](./docs/install.md).

> **Released:** native binaries for Linux and macOS, Pure Blood SSG site, `playground.wasm`, `SHA256SUMS`, SBOMs, and keyless Cosign bundles are live on [GitHub Releases](https://github.com/harshsinghmp/musememory/releases/latest).

Wire your coding agent with the generated MCP snippet, or let `connect --auto` detect installed harnesses and merge-wire MCP + supported hooks:

```bash
musememory connect --list
musememory connect claude-code --profile core
musememory init --dir .
musememory connect --auto --with-hooks --dir .
musememory connect --auto --status --dir . --json
```

`connect` supports the majority of coding agents and prints the exact config entry. `connect --auto` only targets tools that exist (existing config dir/file or executable on `PATH`), preserves user settings, and reports `wired` / `unwired` without starting a daemon. Use `--only <csv>` to wire selected harnesses/tools/CLIs/bots/IDEs/ADEs, `--uninstall` or `--disconnect [--with-hooks]` to remove only musememory-owned entries, and [`docs/install.md`](./docs/install.md) for the complete flow. Capture channels are listed in [`docs/harness-capability-matrix.md`](./docs/harness-capability-matrix.md).

## Give it to your agent

Paste this into it. The binary, the store, the hooks and MCP all get set up.

```text
Set up musememory for me, the local-first memory engine for coding agents. Run:
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh -o /tmp/musememory-install.sh && sh /tmp/musememory-install.sh
That installs the musememory command and the memory symlink into ~/.local/bin. Then run `musememory init --dir .` to create the project store, and `musememory connect --auto --with-hooks --dir .` to wire MCP and hooks into every harness you detect. To pick tools, add `--only claude-code,cursor,codex,opencode` (or any comma-separated ids you use). Check what is wired with `musememory connect --auto --status --json`, inspect captured sessions with `musememory sessions list --json`, and read docs/agent-reference.md before you start. Tell me what is connected and how to capture from my IDE, bot, or CLI if it has no hooks.
```

Or do it yourself, a line at a time (run the install line from anywhere; run the rest from your project root):

```bash
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh -o /tmp/musememory-install.sh && sh /tmp/musememory-install.sh
musememory init --dir .
musememory connect --auto --with-hooks --dir .
musememory connect --auto --status --dir . --json
```

Works with Claude Code, Cursor, Codex, Gemini CLI, OpenCode/T3 Code, Cline, Aider, Goose, Hermes, Reasonix, Pi, Copilot, Windsurf, Antigravity, Continue, OpenHands, Open Interpreter, Crush, Qwen Code, generic JSON agents, and any IDE/bot/CLI that can call `musememory ingest`. [How agents use it](./docs/agent-reference.md) · [Harness capability matrix](./docs/harness-capability-matrix.md).

### Legacy fallback (TypeScript/Bun)

> **Legacy only:** `npx musememory` runs the legacy TypeScript/Bun package. The Pure Blood line ships exclusively as a native binary via `blood/install.sh`.

```bash
npx musememory connect   # legacy TypeScript/Bun only
npx musememory doctor    # legacy TypeScript/Bun only
```

Full details on the Pure Blood rewrite and upgrade guarantee live in [`blood/README.md`](./blood/README.md).

---

## Why musememory

<a id="why-musememory"></a>

- **Remembers across sessions and tools:** decisions, pitfalls, constraints, and cited hot facts persist in `.memory/` and are available to any connected agent.
- **Blocks secrets before saving:** inline Vibeguard scanning checks credential patterns (AI keys, GitHub tokens, AWS keys, private keys, database URLs) before writing to disk.
- **Separates reads from writes:** lean MCP tools split into read-only, write, and an isolated destructive gate, with `readonly`, `core`, and `full` profiles.
- **Keeps hot facts honest:** cited L0 hot-cache entries require a live memory ID or an explicit external anchor (`doc:`, `file:`, `url:`, `session:`, `anchor:`), support optional TTL, and are invalidated with history instead of overwritten.
- **Stays on your disk:** zero telemetry, zero external calls by default (`openWorldHint: false` on every tool), and no daemon to keep alive.

The single-page website is built by the same native binary (`musememory site build`). The legacy Astro site is retired; its fonts and brand assets now live under [`assets/`](./assets).

---

## How it works

```text
Your AI Agent (stdio or Streamable HTTP /mcp)
        │
        ▼
  lean MCP tools (read-only · write · isolated destructive)
        │
        ├─ Vibeguard secret defense (credential-pattern scanning, fail-closed)
        ├─ Recall (FTS5 BM25 + substring fallback + local trigram vector fallback + abstention)
        ├─ Partial-word and multi-word substring fallback
        ├─ Cited L0 hot cache (TTL, invalidation history, memory://hot)
        ├─ explicit lifecycle (candidate → confirmed → superseded / stale / conflicted / rejected / archived)
        │
        ▼
  .memory/ (project-local Blood store)
```

| Path | Scope | What lives there |
| :--- | :--- | :--- |
| `.memory/` | Project | Blood-native SQLite store (`memory.blood.db`: memories, lifecycle, `hot_cache`, provenance, claims, embeddings, FTS), `CURRENT.md` (project constraints and handoff), `USER.md` (your preferences), `CORE.md`, `audit.jsonl`, `originals/`, optional `wiki/index.md` |

Blood resolves only `<project>/.memory/`. It does not read a separate `~/.memory/` global store; the legacy TypeScript/Bun package had one. Hot-cache rows can still be logically scoped `project`, `project:<name>`, or `global` inside the same SQLite database.

Delete the folder to delete the memory.

---

## Daily workflow

The MCP tools cover the daily loop. The CLI exposes the same actions under grouped commands:

```bash
# 1. Pull active constraints, hot facts, and relevant decisions
musememory memory context --dir . --query "how does auth work"

# 2. Record a constraint or handoff note
musememory state current --dir . --set "Migrations must stay backward compatible with v11 stores"

# 3. Save a decision or bug fix (secret-scanned automatically)
musememory memory capture --dir . --title "Retry policy" \
  --content "Use exponential backoff with jitter, capped at five attempts"

# 4. Inspect store health, ACL mask, and crypto backend
musememory doctor --dir . --json
```

For agents, the important calls are:

1. `memory_context(action="session")` on the first turn of a session.
2. `memory_capture(action="entry")` after a fix, decision, or newly discovered constraint.
3. `memory_lifecycle_write(action="supersede")` when knowledge changes; do not delete lineage.
4. `memory_state_write(action="cache_set")` for small durable facts that need citations and a TTL.
5. `memory_state_read(action="cache_get")` or the `memory://hot` resource to inspect active hot facts.

---

## The lean MCP tools and profiles

| Class | Profiles | Tools |
| :--- | :--- | :--- |
| **Read-only** | `readonly`, `core`, `full` | `memory_context`, `memory_code_read`, `memory_knowledge_read`, `memory_state_read`, `memory_provenance_read`, `memory_verify`, `memory_sync_read` |
| **Write** | `core`, `full` | `memory_capture`, `memory_lifecycle_write`, `memory_state_write`, `memory_ops_write` |
| **Destructive** | `full` | `memory_destructive` |

- `MUSE_TOOL_DESCRIPTIONS=full|compact|lazy` trims schema tokens at list time without removing any tool.
- Full per-action parameter schemas stay available on demand via `memory_verify(action="describe", tool="<name>", sub_action="<action>")`.

---

## Capabilities at a glance

- **Project-local recall:** `.memory/` is the single resolved store root, with BM25 FTS5 search, substring fallback, local trigram similarity fallback, and zero-content abstention so unrelated memories stay out of your prompt. Hot-cache scopes are logical row scopes, not separate directories.
- **Partial-word fallback:** when FTS5 finds no kept hit, `search`, `recall`, and `ranked` fall back to case-insensitive substring matching (single or multi-word). Tombstoned rows stay hidden in both paths.
- **Separate flow and identity:** `CURRENT.md` holds project constraints and handoffs; `USER.md` holds personal preferences and style.
- **Cited L0 hot cache:** pin small durable facts with validated `refs`, optional TTL, and explicit invalidation. `memory_context(action="session")` injects active constraints and hot facts at turn 1; `memory://hot` exposes them as a fenced resource, and Studio includes a Hot Cache tab.
- **Automatic capture and MCP wiring:** `musememory connect --auto --with-hooks` detects installed harnesses by config dir/file or executable on `PATH`, merge-wires JSON/YAML/TOML MCP configs (including Aider, Goose, Hermes, Reasonix), and installs fail-open JSON hooks, Cline executable scripts, or the OpenCode plugin where supported; `--status`, `--uninstall`/`--disconnect [--with-hooks]`, `--only <csv>`, and `--init` cover lifecycle. `musememory init` creates the project store idempotently; `musememory ingest`, `hooks run`, and `harvest` share one `.memory/sessions.json` ledger and capture session-scoped candidates with harness/agent provenance, Vibeguard blocking, and cross-harness content-hash dedup. `musememory sessions [list|show]` summarizes captured sessions, and `memory_context(action="search"|"recall"|"ranked")` accepts `session_id` and `harness` filters.
- **Explicit lifecycle:** `candidate`, `confirmed`, `superseded`, `stale`, `conflicted`, `rejected`, and `archived` (tombstone). The cognition package includes a bi-temporal validity helper; it is not exposed as a current MCP/CLI query flag.
- **Knowledge tools:** compiled wiki index (`wiki/index.md`), entity and provenance tables, ADRs and playbooks stored as typed memories, and snapshot exports.
- **Upgrade path:** the Pure Blood binary migrates legacy stores with `musememory upgrade` (backup, parity gate, rollback). The legacy importer belongs to the TypeScript/Bun package, not the native binary.
- **Local Studio dashboard:** run `musememory studio` for a local web console over health, search (with session/harness filters), capture, the shared Sessions ledger, detected/wired Harnesses status, a Setup/“Give it to your agent” card, constraints, ADRs, provenance, hot cache, and exports.

### Context compaction

`memory_state_read(action="compaction_check")` reports whether `CURRENT.md` has crossed the compaction threshold (16,384 bytes) and returns `{currentBytes, shouldCompact}`. It is a check, not an automatic hook. Pure Blood ships opt-in fail-open capture through `musememory hooks install|run`, `musememory ingest`, `musememory harvest`, and `musememory connect --auto --with-hooks` (see [the agent reference](./docs/agent-reference.md)); those capture durable session-scoped candidates and never create a store or block a session. They do not intercept host compaction, so after a host compacts or restarts a session, call `memory_context(action="session")` again to reload active constraints and cited hot facts. Hosts with no hooks, extensions, or logs must call `ingest`/MCP or run `harvest` manually or from their own scheduler; no daemon or service file is installed. See [zero-daemon edge cases](./docs/harness-capability-matrix.md#zero-daemon-edge-cases).

---

## Upgrading and shared multi-user stores

### Updating

```bash
musememory upgrade --dry-run   # preview changes with zero writes
musememory upgrade             # backup, migrate v11 stores, verify parity
musememory upgrade --rollback  # restore the latest pre-upgrade backup
```

When upgrading from a legacy store, `musememory upgrade` creates a SHA-256-manifested backup at `.memory/.backup-pre-blood-<stamp>/`, imports the legacy tables into `memory.blood.db`, verifies row counts and `content_hash` parity, and preserves POSIX ACL masks. Dry-run performs zero writes.

### Multi-user POSIX ACL warning

> **Never run `chmod 0700` or `chmod 0600` on a shared `.memory/` directory.** Restrictive `chmod` rewrites the POSIX ACL `mask::` entry and locks out peer users (for example, an MCP service running under a separate Linux account). Use `setfacl` instead:

```bash
STORE=/path/to/repo/.memory
setfacl -R -m u:<peer-user>:rwX "$STORE"
find "$STORE" -type d -exec setfacl -d -m u:<peer-user>:rwX,u:<owner>:rwX {} +
find "$STORE" -type d -exec setfacl -m m::rwx {} +
find "$STORE" -type f -exec setfacl -m m::rw- {} +
```

See [team-getting-started.md](./docs/team-getting-started.md) for the server, auth, and ACL setup.

---

## Benchmarks and verification

Measured on `linux-x86_64` (details in [`docs/benchmarks.md`](./docs/benchmarks.md) and [`blood/README.md`](./blood/README.md)):

| Metric | Legacy TypeScript/Bun | Pure Blood |
| :--- | :--- | :--- |
| Runtime requirement | Node.js >= 18 or Bun >= 1.2 | No Node/Bun runtime; dynamically links OpenSSL 3 `libcrypto` (plus standard system libs) |
| Distribution | `dist/index.js` plus runtime | Single native binary |
| Cold start | ~310 ms (2k store open) | 2 ms (`--version`), 14 ms (15.4 MB legacy store open) |
| MCP `tools/list` size | 29,591 tokens (legacy flat catalog) | 2,878 full / 1,596 compact / 866 lazy |
| Migrated store size | 15.4 MB (legacy) | 11.1 MB (Blood) |
| Static site build | Retired Astro workspace | Single page, no JS toolchain |
| Background daemons | None | None |

Legacy test suite baseline (TypeScript/Bun):

```bash
bun test  # 2318 pass, 0 fail, 135350 assertions across 344 files
```

Pure Blood native checks: `blood check --all-errors` clean, `blood test` passes, `tsc --noEmit` clean.

Docker host UID/GID mapping for private `0700` bind mounts:

```bash
docker run --rm -i --user "$(id -u):$(id -g)" -v "$PWD/.memory:/data/.memory" musememory mcp
```

The repository `Dockerfile` currently wraps the legacy TypeScript bundle. For the Pure Blood line, use the native binary on the host or build an internal image from the release asset.

---

## Documentation map

### For humans

| Guide | What it covers |
| :--- | :--- |
| [Install & setup](./docs/install.md) | Direct curl and clone installs, `--auto-wire`/`--wire`, selected harness setup, init/status/uninstall |
| [Harness capability matrix](./docs/harness-capability-matrix.md) | Exact MCP/hook/plugin/harvest/ingest coverage per harness + zero-daemon edge cases |
| [Ingest adapter contract](./docs/ingest-adapter-contract.md) | Canonical payload and dependency-free snippets for extensions, bots, webhooks, CLIs, ADE runners |
| [User guide](./docs/user-guide.md) | Session grounding, `CURRENT.md` coordination, hot facts, and post-fix capture |
| [Core concepts](./docs/concepts.md) | Storage layout, lifecycle states, retrieval, trust gates, and hot cache |
| [Team getting started](./docs/team-getting-started.md) | Single-host Studio/MCP HTTP, bearer auth, and POSIX ACLs |
| [Benchmarks](./docs/benchmarks.md) | Reproducible recall and cold-start measurements |
| [Pure Blood port](./blood/README.md) | Single source of truth for the Blood rewrite, upgrade contract, and verification receipts |
| [Roadmap](./docs/roadmap.md) | Active milestones and deferred items |
| [Design guide](./docs/design-guide.md) | Brand tokens, typography, accessibility, and the dark blood site system |

### For agents

| Reference | What it covers |
| :--- | :--- |
| [Agent reference](./docs/agent-reference.md) | Machine-facing contract: install, layout, session protocol, hot cache, and failure rules |
| [CLI and MCP reference](./docs/cli-reference.md) | Generated legacy CLI/MCP surface; see the Pure Blood section in the agent reference for current commands |
| [Agent capabilities](./docs/agent-capabilities.md) | Generated legacy TypeScript capability matrix (see note in file) |
| [MCP tool matrix](./docs/mcp-tool-matrix.json) | Authoritative JSON list of registered MCP tools |

### Operations and brand

[Studio observability and operations](./docs/daemon-and-observability.md) · [Design guide](./docs/design-guide.md) · [Brand and naming](./docs/brand.md) · [Contributing](./CONTRIBUTING.md) · [Security policy](./SECURITY.md)

### Archived technical guides

Legacy TypeScript-era architecture, retrieval, expiry, provenance, telemetry, crypto, security, evidence, and launch documents moved to [`docs/archive/`](./docs/archive/README.md). They are kept for historical traceability and are not current product documentation.

---

## Clean uninstall

### Binary install (keeps your memories)

```bash
rm -f "${HOME}/.local/bin/musememory" "${HOME}/.local/bin/memory"
```

Remove the `musememory` entry from each agent's MCP config file. Memory directories stay untouched until you delete them.

To also delete the current project's stored memories (irreversible):

```bash
rm -rf .memory
```

Legacy TypeScript/Bun installs may also have a separate `~/.memory/` directory; Blood does not read it.

### Legacy npm/Bun package

```bash
(command -v npm >/dev/null 2>&1 && npm uninstall -g musememory 2>/dev/null || true) && \
(command -v bun >/dev/null 2>&1 && bun remove -g musememory 2>/dev/null || true)
```

---

## Security and contributing

- **Secret defense:** Vibeguard scans writes inline for credential patterns and fails closed on matches.
- **No external network by default:** every MCP tool declares `openWorldHint: false`.
- **Audited crypto backend:** SHA-256, CSPRNG, Ed25519, AES-256-GCM, and constant-time compare route through OpenSSL 3 `libcrypto` via FFI (`crypto_shim.c`), replacing Blood's unaudited `std.crypto`. `musememory doctor` reports the active backend on every run.
- **Security reports:** see [SECURITY.md](./SECURITY.md). Please do not post vulnerabilities in public issues.
- **Contributions:** see [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## Help test on your device

If you try `musememory` on your machine, especially the standalone native binary on Linux (`x86_64` or `arm64`), macOS (`arm64`), or WSL2, real-world device testing directly shapes upcoming patch releases.

Please [open a GitHub issue](https://github.com/harshsinghmp/musememory/issues/new) if you hit install hiccups, migration issues, ACL quirks, broken agent wiring, Studio display glitches, or anything unclear. Helpful details to include (redact private paths and secrets first):

- OS, CPU architecture, and edition (legacy TypeScript/Bun package or native binary)
- Command or coding agent you tested
- Expected versus actual behavior, plus `musememory doctor --json` output if relevant

---

## Companion: muse-skills

Want ready-made workflows for engineering, design, QA, docs, and delivery that pair directly with your local `.memory/` store? Check out [**muse-skills**](https://github.com/harshsinghmp/muse-skills).

---

## License

MIT. See [LICENSE](./LICENSE).

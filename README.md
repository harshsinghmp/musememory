<div align="center">

<a href="#why-musememory">
  <img src="./assets/brand/readme-banner.png" alt="musememory: local-first memory for AI coding agents" width="100%" />
</a>

<br />

# musememory

![GitHub Release](https://img.shields.io/github/v/release/harshsinghmp/musememory?style=for-the-badge&logo=github&color=2563EB)
![Legacy NPM Version](https://img.shields.io/npm/v/musememory?style=for-the-badge&logo=npm&color=CB3837&label=legacy%20npm)
![MCP Protocol](https://img.shields.io/badge/MCP-2025--11--25-green?style=for-the-badge&logo=anthropic)
![SQLite Engine](https://img.shields.io/badge/SQLite-WAL_%2B_FTS5-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![Architecture](https://img.shields.io/badge/Storage-Zero--Daemon_%2F_Local--First-0D9488?style=for-the-badge)
![CI Tests](https://img.shields.io/badge/Tests-2318%20Passed-brightgreen?style=for-the-badge&logo=checkmarx)
![Security](https://img.shields.io/badge/Security-Vibeguard_Zero--Leak-DC2626?style=for-the-badge&logo=shield)
![Agent Coverage](https://img.shields.io/badge/Agents-Majority%20Supported-4F46E5?style=for-the-badge&logo=openai)
![License](https://img.shields.io/badge/License-MIT-9333EA?style=for-the-badge)

**Local-first, secret-scanned memory for AI coding agents. One native binary, zero daemons, zero cloud accounts.**

[Live site](https://harshsinghmp.github.io/musememory/) · [Docs](./docs/user-guide.md) · [Agent reference](./docs/agent-reference.md) · [Pure Blood port](./blood/README.md) · [Changelog](./CHANGELOG.md)

</div>

---

## The problem: every session starts blank

You explain the architecture, the retry limit, and the one table that must never be touched. The agent agrees, writes good code, then the chat compacts or closes. Next session it asks the same questions, or worse, it confidently undoes yesterday's fix.

Pasting rules into every prompt does not scale. A cloud memory service adds an account, a network dependency, and a second copy of your architecture notes. musememory keeps the memory in `.memory/` beside the code and gives the agent a small, read/write-separated MCP surface over it.

## Quick start (60 seconds)

### `v4.x` standalone binary (Pure Blood, no Node/Bun runtime)

No Node, Bun, npm, or repo clone required. Release binaries link the system OpenSSL 3 `libcrypto` library (plus standard system libraries such as `libc`, `libm`, `libz`, and `libzstd` on Linux):

```bash
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh | sh
musememory doctor
```

> **Released:** `v4.1.0` native binaries (`linux-x64`, `linux-arm64`, `darwin-arm64`), Pure Blood SSG site, `playground.wasm`, `SHA256SUMS`, SBOMs, and keyless Cosign bundles are live on [GitHub Releases](https://github.com/harshsinghmp/musememory/releases/tag/v4.1.0).

Wire your coding agent with the generated MCP snippet:

```bash
musememory connect --list
musememory connect claude-code --profile core
```

`connect` supports the majority of coding agents and prints the exact config entry. It does not require an account, API key, or background service.

### Legacy fallback (`v3.7.1`, TypeScript/Bun)

> **Legacy only:** `npx musememory` runs the legacy `v3.7.1` TypeScript/Bun package. `v4.x` ships exclusively as a native binary via `blood/install.sh`.

```bash
npx musememory connect   # legacy v3.7.1 only
npx musememory doctor    # legacy v3.7.1 only
```

Full details on the Pure Blood rewrite and upgrade guarantee live in [`blood/README.md`](./blood/README.md).

---

## Why musememory

<a id="why-musememory"></a>

- **Remembers across sessions and tools:** decisions, pitfalls, constraints, and cited hot facts persist in `.memory/` and are available to any connected agent.
- **Blocks secrets before saving:** inline Vibeguard scanning checks 8 credential rule families (AI keys, GitHub tokens, AWS keys, private keys, database URLs) before writing to disk.
- **Separates reads from writes:** 12 lean MCP tools split into 7 read-only, 4 write, and 1 isolated destructive gate across 3 profiles (`readonly`, `core`, `full`).
- **Keeps hot facts honest:** cited L0 hot-cache entries require a live memory ID or an explicit external anchor (`doc:`, `file:`, `url:`, `session:`, `anchor:`), support optional TTL, and are invalidated with history instead of overwritten.
- **Stays on your disk:** zero telemetry, zero external calls by default (`openWorldHint: false` on every tool), and no daemon to keep alive.

The single-page website is built by the same native binary (`musememory site build`). The legacy Astro site is retired; its fonts and brand assets now live under [`assets/`](./assets).

---

## How it works

```text
Your AI Agent (stdio or Streamable HTTP /mcp)
        │
        ▼
  12 lean MCP tools (7 read-only · 4 write · 1 destructive)
        │
        ├─ Vibeguard secret defense (8 rule families, fail-closed)
        ├─ Recall (FTS5 BM25 + substring fallback + local trigram vector fallback + abstention)
        ├─ Partial-word and multi-word substring fallback
        ├─ Cited L0 hot cache (TTL, invalidation history, memory://hot)
        ├─ 7-state lifecycle (candidate → confirmed → superseded / stale / conflicted / rejected / archived)
        │
        ▼
  .memory/ (project-local Blood store)
```

| Path | Scope | What lives there |
| :--- | :--- | :--- |
| `.memory/` | Project | Blood-native SQLite store (`memory.blood.db`: memories, lifecycle, `hot_cache`, provenance, claims, embeddings, FTS), `CURRENT.md` (project constraints and handoff), `USER.md` (your preferences), `CORE.md`, `audit.jsonl`, `originals/`, optional `wiki/index.md` |

Blood v4 resolves only `<project>/.memory/`. It does not read a separate `~/.memory/` global store; the legacy v3.7.1 package had one. Hot-cache rows can still be logically scoped `project`, `project:<name>`, or `global` inside the same SQLite database.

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

## The 12 lean MCP tools and 3 profiles

| Class | Profiles | Tools |
| :--- | :--- | :--- |
| **Read-only (7)** | `readonly`, `core`, `full` | `memory_context`, `memory_code_read`, `memory_knowledge_read`, `memory_state_read`, `memory_provenance_read`, `memory_verify`, `memory_sync_read` |
| **Write (4)** | `core`, `full` | `memory_capture`, `memory_lifecycle_write`, `memory_state_write`, `memory_ops_write` |
| **Destructive (1)** | `full` | `memory_destructive` |

- `MUSE_TOOL_DESCRIPTIONS=full|compact|lazy` trims schema tokens at list time without removing any tool.
- Full per-action parameter schemas stay available on demand via `memory_verify(action="describe", tool="<name>", sub_action="<action>")`.

---

## Capabilities at a glance

- **Project-local recall:** `.memory/` is the single resolved store root, with BM25 FTS5 search, substring fallback, local trigram similarity fallback, and zero-content abstention so unrelated memories stay out of your prompt. Hot-cache scopes are logical row scopes, not separate directories.
- **Partial-word fallback:** when FTS5 finds no kept hit, `search`, `recall`, and `ranked` fall back to case-insensitive substring matching (single or multi-word). Tombstoned rows stay hidden in both paths.
- **Separate flow and identity:** `CURRENT.md` holds project constraints and handoffs; `USER.md` holds personal preferences and style.
- **Cited L0 hot cache:** pin small durable facts with validated `refs`, optional TTL, and explicit invalidation. `memory_context(action="session")` injects active constraints and hot facts at turn 1; `memory://hot` exposes them as a fenced resource, and Studio includes a Hot Cache tab.
- **7-state lifecycle:** `candidate`, `confirmed`, `superseded`, `stale`, `conflicted`, `rejected`, and `archived` (tombstone). The cognition package includes a bi-temporal validity helper; it is not exposed as a v4 MCP/CLI query flag.
- **Knowledge tools:** compiled wiki index (`wiki/index.md`), entity and provenance tables, ADRs and playbooks stored as typed memories, and snapshot exports.
- **Upgrade path:** the Pure Blood binary migrates legacy v3.7.1 stores with `musememory upgrade` (backup, parity gate, rollback). The 30 Engines importer belongs to the legacy TypeScript/Bun package, not the v4 binary.
- **Local Studio dashboard:** run `musememory studio` for a local web console over health, search, capture, constraints, ADRs, provenance, hot cache, and exports.

### Context compaction

`memory_state_read(action="compaction_check")` reports whether `CURRENT.md` has crossed the compaction threshold (16,384 bytes) and returns `{currentBytes, shouldCompact}`. It is a check, not an automatic hook. Pure Blood `v4.1.0` does not install harness lifecycle hooks; after a host compacts or restarts a session, call `memory_context(action="session")` again to reload active constraints and cited hot facts. If your harness supports lifecycle hooks, wire that reload there yourself.

---

## Upgrading and shared multi-user stores

### Updating

```bash
musememory upgrade --dry-run   # preview changes with zero writes
musememory upgrade             # backup, migrate v11 stores, verify parity
musememory upgrade --rollback  # restore the latest pre-upgrade backup
```

When upgrading from a legacy `v3.7.1` store, `musememory upgrade` creates a SHA-256-manifested backup at `.memory/.backup-pre-blood-<stamp>/`, imports the legacy tables into `memory.blood.db`, verifies row counts and `content_hash` parity, and preserves POSIX ACL masks. Dry-run performs zero writes.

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

| Metric | `v3.7.1` (TS/Bun) | `v4.1.0` (Pure Blood) |
| :--- | :--- | :--- |
| Runtime requirement | Node.js >= 18 or Bun >= 1.2 | No Node/Bun runtime; dynamically links OpenSSL 3 `libcrypto` (plus standard system libs) |
| Distribution | `dist/index.js` plus runtime | Single native binary |
| Cold start | ~310 ms (2k store open) | 2 ms (`--version`), 14 ms (15.4 MB legacy store open) |
| MCP `tools/list` size | 29,591 tokens (legacy flat catalog) | 2,878 full / 1,596 compact / 866 lazy |
| Migrated store size | 15.4 MB (v11) | 11.1 MB (Blood v1) |
| Static site build | Retired Astro workspace | 4 ms (5 files, single page, no JS toolchain) |
| Background daemons | 0 | 0 |

Test suite baseline (`v3.7.1`, legacy TS/Bun):

```bash
bun test  # 2318 pass, 0 fail, 135386 assertions across 344 files
```

Pure Blood native checks (`v4.1.0`, Blood `0.0.30`): `blood check --all-errors` clean, `blood test` 43/43 pass, `tsc --noEmit` clean.

Docker host UID/GID mapping for private `0700` bind mounts:

```bash
docker run --rm -i --user "$(id -u):$(id -g)" -v "$PWD/.memory:/data/.memory" musememory mcp
```

The repository `Dockerfile` currently wraps the legacy TypeScript bundle. For `v4.x`, use the native binary on the host or build an internal image from the release asset.

---

## Documentation map

### For humans

| Guide | What it covers |
| :--- | :--- |
| [User guide](./docs/user-guide.md) | Session grounding, `CURRENT.md` coordination, hot facts, and post-fix capture |
| [Core concepts](./docs/concepts.md) | Storage layout, lifecycle states, retrieval, trust gates, and hot cache |
| [Team getting started](./docs/team-getting-started.md) | Single-host Studio/MCP HTTP, bearer auth, and POSIX ACLs |
| [Benchmarks](./docs/benchmarks.md) | Reproducible recall and cold-start measurements |
| [Pure Blood port](./blood/README.md) | Single source of truth for the `v4.x` Blood rewrite, upgrade contract, and verification receipts |
| [Roadmap](./docs/roadmap.md) | Active milestones and deferred items |
| [Design guide](./docs/design-guide.md) | Brand tokens, typography, accessibility, and the dark blood site system |

### For agents

| Reference | What it covers |
| :--- | :--- |
| [Agent reference](./docs/agent-reference.md) | Machine-facing contract: install, layout, session protocol, hot cache, and failure rules |
| [CLI and MCP reference](./docs/cli-reference.md) | Generated legacy CLI/MCP surface; see the Pure Blood section in the agent reference for v4 commands |
| [Agent capabilities](./docs/agent-capabilities.md) | Generated legacy TypeScript capability matrix (see note in file) |
| [MCP tool matrix](./docs/mcp-tool-matrix.json) | Authoritative JSON list of the 12 lean tools |

### Operations and brand

[Studio observability and operations](./docs/daemon-and-observability.md) · [Design guide](./docs/design-guide.md) · [Brand and naming](./docs/brand.md) · [Contributing](./CONTRIBUTING.md) · [Security policy](./SECURITY.md)

### Archived technical guides

Legacy TypeScript-era architecture, retrieval, expiry, provenance, telemetry, crypto, security, evidence, and launch documents moved to [`docs/archive/`](./docs/archive/README.md). They are kept for historical traceability and are not current `v4.1.0` product documentation.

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

Legacy v3.7.1 installs may also have a separate `~/.memory/` directory; Blood v4 does not read it.

### Legacy npm/Bun package

```bash
(command -v npm >/dev/null 2>&1 && npm uninstall -g musememory 2>/dev/null || true) && \
(command -v bun >/dev/null 2>&1 && bun remove -g musememory 2>/dev/null || true)
```

---

## Security and contributing

- **Secret defense:** Vibeguard scans writes inline against 8 credential rule families and fails closed on matches.
- **No external network by default:** all 12 MCP tools declare `openWorldHint: false`.
- **Audited crypto backend:** SHA-256, CSPRNG, Ed25519, AES-256-GCM, and constant-time compare route through OpenSSL 3 `libcrypto` via FFI (`crypto_shim.c`), replacing Blood's unaudited `std.crypto`. `musememory doctor` reports the active backend on every run.
- **Security reports:** see [SECURITY.md](./SECURITY.md). Please do not post vulnerabilities in public issues.
- **Contributions:** see [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## Help test on your device

If you try `musememory` on your machine, especially the `v4.x` standalone binary on Linux (`x86_64` or `arm64`), macOS (`arm64`), or WSL2, real-world device testing directly shapes upcoming `v4.x` patch releases.

Please [open a GitHub issue](https://github.com/harshsinghmp/musememory/issues/new) if you hit install hiccups, migration issues, ACL quirks, broken agent wiring, Studio display glitches, or anything unclear. Helpful details to include (redact private paths and secrets first):

- OS, CPU architecture, and version (`v3.7.1` on Node/Bun or `v4.x` native binary)
- Command or coding agent you tested
- Expected versus actual behavior, plus `musememory doctor --json` output if relevant

---

## Companion: muse-skills

Want ready-made workflows for engineering, design, QA, docs, and delivery that pair directly with your local `.memory/` store? Check out [**muse-skills**](https://github.com/harshsinghmp/muse-skills).

---

## License

MIT. See [LICENSE](./LICENSE).

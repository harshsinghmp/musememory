<div align="center">

<a href="#why-musememory">
  <img src="./apps/website/public/brand/readme-banner.png" alt="musememory — local-first memory for AI coding agents" width="100%" />
</a>

<br />

# musememory

![GitHub Release](https://img.shields.io/github/v/release/harshsinghmp/musememory?style=for-the-badge&logo=github&color=2563EB)
![NPM Version](https://img.shields.io/npm/v/musememory?style=for-the-badge&logo=npm&color=CB3837)
![MCP Protocol](https://img.shields.io/badge/MCP-2025--11--25-green?style=for-the-badge&logo=anthropic)
![SQLite Engine](https://img.shields.io/badge/SQLite-WAL_%2B_FTS5-003B57?style=for-the-badge&logo=sqlite&logoColor=white)
![Architecture](https://img.shields.io/badge/Storage-Zero--Daemon_%2F_Local--First-0D9488?style=for-the-badge)
![CI Tests](https://img.shields.io/badge/Tests-2318%20Passed-brightgreen?style=for-the-badge&logo=checkmarx)
![Security](https://img.shields.io/badge/Security-Vibeguard_Zero--Leak-DC2626?style=for-the-badge&logo=shield)
![Agent Coverage](https://img.shields.io/badge/Agents-Majority%20Supported-4F46E5?style=for-the-badge&logo=openai)
![License](https://img.shields.io/badge/License-MIT-9333EA?style=for-the-badge)

**Local-first, secret-scanned memory for AI coding agents. Zero daemons, zero cloud accounts, nothing leaves your machine.**

[Live site](https://harshsinghmp.github.io/musememory/) · [Docs](./docs/user-guide.md) · [Agent reference](./docs/agent-reference.md) · [Pure Blood `v4.x` port](./blood/README.md) · [Changelog](./CHANGELOG.md)

</div>

---

## Quick start (60 seconds)

### `v4.x` standalone binary (Pure Blood, zero runtime dependencies)

No Node, Bun, npm, or repo clone required:

```bash
curl -fsSL https://raw.githubusercontent.com/harshsinghmp/musememory/main/blood/install.sh | sh
musememory doctor
```

> **Released:** `v4.1.0` native binaries (`linux-x64`, `linux-arm64`, `darwin-arm64`), Pure Blood SSG site, `playground.wasm`, `SHA256SUMS`, SBOMs, and keyless Cosign bundles are live on [GitHub Releases](https://github.com/harshsinghmp/musememory/releases/tag/v4.1.0).

### Legacy fallback (`v3.7.1`, TypeScript/Bun)

> **Legacy only:** `npx musememory` runs the legacy `v3.7.1` TypeScript/Bun package; `v4.x` ships exclusively as a native binary via `blood/install.sh`.

```bash
npx musememory connect   # legacy v3.7.1 only — wire the majority of coding agents over MCP
npx musememory doctor    # legacy v3.7.1 only — check store layout, schemas, ACLs, and wiring
```

Requires Node.js >= 18 or Bun >= 1.2. No account, no API key, no config file, no background service.

Full details on the `v4.x` rewrite and upgrade guarantee live in one file: **[`blood/README.md`](./blood/README.md)**.

---

## Why musememory

Every new chat session starts blank. You re-explain architecture rules, watch an agent undo yesterday's fix, and lose active constraints after context compaction.

musememory fixes that with plain local files:

- **Remembers across sessions and tools:** project decisions and pitfalls persist in `.memory/` and sync across the majority of coding agents on your machine.
- **Blocks secrets before saving:** inline Vibeguard scanning checks 8 credential rule families (AI keys, GitHub tokens, AWS keys, private keys, DB URLs) before writing to disk.
- **Separates reads from writes:** 12 lean MCP tools split cleanly into 7 read-only, 4 write, and 1 isolated destructive gate across 3 profiles (`readonly`, `core`, `full`).
- **Stays on your disk:** zero telemetry, zero external calls by default (`openWorldHint: false` on every tool).

---

## How it works

```text
Your AI Agent (stdio or Streamable HTTP /mcp)
        │
        ▼
  12 lean MCP tools (7 read-only · 4 write · 1 destructive)
        │
        ├─ Vibeguard secret defense (8 rule families, fail-closed)
        ├─ Hybrid recall (FTS5 BM25 + semantic vectors + abstention)
        ├─ 7-state lifecycle (candidate → confirmed → superseded / stale / conflicted / rejected / archived)
        │
        ▼
  .memory/ (project)  +  ~/.memory/ (global)
```

| Path | Scope | What lives there |
| :--- | :--- | :--- |
| `.memory/` | Project | SQLite store (`memory.db` on `v3.7.1`; `memory.blood.db` on `v4.x`), `CURRENT.md` (project constraints & handoff), `USER.md` (your preferences), `audit.jsonl`, `sources.json`, `claims.json`, `originals/` |
| `~/.memory/` | Global | Same layout. Project scope wins on conflict. |

Delete the folder to delete the memory.

---

## Daily workflow

Four commands cover almost every session:

```bash
# 1. Pull relevant decisions and active constraints inside a token budget
memory context --query "how does auth work" --budget 2000

# 2. Record an active project constraint or handoff note
memory current checkpoint "migrating session tokens to ed25519"

# 3. Save a verified decision or bug fix (secret-scanned automatically)
memory capture "Use ed25519 for session tokens; rs256 rejected on key rotation latency" --project my-app

# 4. Run health, ACL mask, and secret audits
memory doctor
memory scan-secrets
```

---

## The 12 lean MCP tools & 3 profiles

| Class | Profiles | Tools |
| :--- | :--- | :--- |
| **Read-only (7)** | `readonly`, `core`, `full` | `memory_context`, `memory_code_read`, `memory_knowledge_read`, `memory_state_read`, `memory_provenance_read`, `memory_verify`, `memory_sync_read` |
| **Write (4)** | `core`, `full` | `memory_capture`, `memory_lifecycle_write`, `memory_state_write`, `memory_ops_write` |
| **Destructive (1)** | `full` | `memory_destructive` |

- `MUSE_TOOL_DESCRIPTIONS=full|compact|lazy` trims schema tokens at list time without removing any tool.
- Full per-action parameter schemas stay available on demand via `memory_verify(action="describe", tool="<name>", sub_action="<action>")`.

---

## Capabilities at a glance

- **Dual-scope recall:** project `.memory/` overrides global `~/.memory/`, with BM25 FTS5 search, semantic ranking, and zero-content abstention so unrelated memories stay out of your prompt.
- **Separate flow and identity:** `CURRENT.md` holds project constraints and handoffs; `USER.md` holds your personal preferences and style.
- **Cited L0 hot cache:** pin small durable facts with required `refs`, optional TTL, and explicit invalidation; `memory_context(action="session")` injects active constraints and hot facts at turn 1, and superseded versions are archived instead of overwritten.
- **7-state lifecycle:** `candidate`, `confirmed`, `superseded`, `stale`, `conflicted`, `rejected`, and `archived` (tombstone), plus bi-temporal `--as-of` validity checks.
- **Knowledge compounding:** Obsidian-compatible wiki compilation, entity/provenance tracking, ADRs, playbooks, and evidence case files.
- **Universal import (30 Engines):** migrate existing stores from 30 Engines and formats into one local store.
- **Local Studio Dashboard:** run `memory studio` (or `memory ui`) for a local web console over health, search, capture, constraints, ADRs, provenance, and exports.

---

## Upgrading & shared multi-user stores

### Updating

```bash
memory upgrade --dry-run   # preview changes with zero writes
memory upgrade             # upgrade CLI and migrate stores with backup + parity check
```

When upgrading from `v3.7.1` to `v4.x` (Pure Blood), `memory upgrade` creates a SHA-256-manifested backup at `.memory/.backup-pre-blood-<stamp>/`, copies every table verbatim into `memory.blood.db`, verifies row counts and `content_hash` parity, preserves POSIX ACL masks, and supports `musememory upgrade --rollback`.

### Multi-user POSIX ACL warning

> **Never run `chmod 0700` or `chmod 0600` on a shared `.memory/` directory.** Restrictive `chmod` rewrites the POSIX ACL `mask::` entry and locks out peer users (for example, an MCP service running under a separate Linux account). Use `setfacl` instead:

```bash
STORE=/path/to/repo/.memory
setfacl -R -m u:<peer-user>:rwX "$STORE"
find "$STORE" -type d -exec setfacl -d -m u:<peer-user>:rwX,u:<owner>:rwX {} +
find "$STORE" -type d -exec setfacl -m m::rwx {} +
find "$STORE" -type f -exec setfacl -m m::rw- {} +
```

See [team-getting-started.md](./docs/team-getting-started.md) for the full team deployment setup.

---

## Benchmarks & verification

Measured on `linux-x86_64` (details in [`docs/benchmarks.md`](./docs/benchmarks.md) and [`blood/README.md`](./blood/README.md)):

| Metric | `v3.7.1` (TS/Bun) | `v4.x` (Pure Blood port) |
| :--- | :--- | :--- |
| Runtime dependency | Node.js >= 18 or Bun >= 1.2 | None (native binary) |
| Distribution | `dist/index.js` + runtime | Single native binary (no JS runtime) |
| Cold start | ~310 ms (2k store open) | 2 ms (`--version`), 14 ms (15.4 MB legacy DB open) |
| Static site build | Astro + `node_modules` | 4 ms (5 files, single page, zero JS toolchain) |
| Background daemons | 0 | 0 |

Test suite baseline (`v3.7.1`, legacy TS/Bun):

```bash
bun test  # 2318 pass, 0 fail, 135364 assertions across 344 files
```

Docker host UID/GID mapping for private `0700` bind mounts:

```bash
docker run --rm -i --user "$(id -u):$(id -g)" -v "$PWD/.memory:/data/.memory" musememory mcp
```

---

## Documentation map

### For humans
| Guide | What it covers |
| :--- | :--- |
| [User guide](./docs/user-guide.md) | Daily grounding, `CURRENT.md` coordination, and post-fix capture |
| [Core concepts](./docs/concepts.md) | Storage layout, lifecycle states, retrieval, and trust gates |
| [Team getting started](./docs/team-getting-started.md) | Single-host Streamable HTTP, Bearer auth, and POSIX ACLs |
| [Benchmarks](./docs/benchmarks.md) | Reproducible recall and cold-start measurements |
| [Pure Blood `v4.x` port](./blood/README.md) | **Single source of truth** for the `v4.x` Blood rewrite, upgrade contract, and watch checklist |
| [Roadmap](./docs/roadmap.md) | Active milestones and deferred items |

### For agents
| Reference | What it covers |
| :--- | :--- |
| [Agent reference](./docs/agent-reference.md) | Machine-facing contract: layout, session protocol, and failure rules |
| [CLI & MCP reference](./docs/cli-reference.md) | Generated reference of commands, flags, and MCP actions |
| [Agent capabilities](./docs/agent-capabilities.md) | Generated per-platform capability matrix |
| [MCP tool matrix](./docs/mcp-tool-matrix.json) | Authoritative JSON list of the 12 lean tools |

### Deep technical guides
[Failure attribution & negative mining](./docs/failure-attribution-and-negative-mining.md) · [Retrieval performance & limits](./docs/retrieval-performance-and-limits.md) · [Retrieval ranking & invalidation](./docs/retrieval-ranking-and-invalidation.md) · [Graph, provenance & lineage](./docs/graph-provenance-and-lineage.md) · [Living architecture & drift](./docs/living-architecture-and-drift.md) · [Daemon & observability](./docs/daemon-and-observability.md) · [Expiry, decay & confidence](./docs/expiry-decay-and-confidence.md) · [Ingestion, suppression & curation](./docs/ingestion-suppression-and-curation.md) · [Temporal contradiction & trust](./docs/temporal-contradiction-and-trust.md) · [Quality telemetry & honesty gates](./docs/quality-telemetry-and-honesty-gates.md) · [Crypto inventory](./docs/crypto-inventory.md) · [Brand & naming](./docs/brand.md)

---

## Clean uninstall

### Single command (removes CLI, symlinks, and agent wiring — keeps your memories)

```bash
(command -v memory >/dev/null 2>&1 && memory disconnect all || true) && \
rm -f "${HOME}/.local/bin/musememory" "${HOME}/.local/bin/memory" && \
(command -v npm >/dev/null 2>&1 && npm uninstall -g musememory 2>/dev/null || true) && \
(command -v bun >/dev/null 2>&1 && bun remove -g musememory 2>/dev/null || true) && \
echo "Uninstalled musememory. Verify: command -v memory musememory"
```

To also delete all stored project and global memories (irreversible):

```bash
rm -rf .memory "${HOME}/.memory"
```

---

## Security & contributing

- **Secret defense:** Vibeguard scans writes inline against 8 credential rule families and fails closed on matches.
- **No external network by default:** all 12 MCP tools declare `openWorldHint: false`.
- **Audited crypto backend:** SHA-256, CSPRNG, Ed25519, AES-256-GCM, and constant-time compare route through OpenSSL 3 `libcrypto` via FFI (`crypto_shim.c`), replacing Blood's unaudited `std.crypto`. `musememory doctor` reports the active backend on every run.
- **Security reports:** see [SECURITY.md](./SECURITY.md) (please do not post vulnerabilities in public issues).
- **Contributions:** see [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## Help test on your device

If you try `musememory` on your machine — especially the `v4.x` standalone binary on Linux (`x86_64`/`arm64`), macOS (`arm64`), or WSL2 — real-world device testing directly shapes what gets fixed in upcoming `v4.0.x` patch releases.

Please [open a GitHub issue](https://github.com/harshsinghmp/musememory/issues/new) if you hit install hiccups, migration issues, ACL quirks, broken agent wiring, Studio display glitches, or anything unclear. Helpful details to include (redact any private paths or secrets first):

- OS, CPU architecture, and version (`v3.7.1` on Node/Bun or `v4.x` native binary)
- Command or coding agent you tested
- Expected vs actual behavior, plus `musememory doctor --json` output if relevant

---

## Companion: muse-skills

Want ready-made workflows for engineering, design, QA, docs, and delivery that pair directly with your local `.memory/` store? Check out [**muse-skills**](https://github.com/harshsinghmp/muse-skills).

---

## License

MIT — see [LICENSE](./LICENSE).

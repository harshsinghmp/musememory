# musememory — Blood Language Port (`blood/`)

> **Status:** Active port branch (`feat/blood-port`) — Phase 0 blueprint ready; awaiting Blood compiler installation on the dev host to execute the live Go/No-Go spike.
> **Target language:** **Blood** ([blood-lang.org](https://blood-lang.org/), [`anomalyco/blood`](https://github.com/anomalyco/blood)) — pre-alpha (`v0.0.25`, Dec 2026).
> **Baseline:** `musememory` `origin/dev` (`371dd31`) — **12 lean read/write-separated MCP tools**, **3 profiles** (`readonly`, `core`, `full`).

## Locked Port Rules

1. **Forward-only — zero runtime backward compatibility:**
   - Do **not** carry legacy 130-tool aliases, old 7-profile names, deprecated CLI flags, or Bun/TS compatibility shims into the Blood port.
   - Target only the lean **12-tool** surface (`7 RO + 4 W + 1 DEST`) and **3 profiles** (`readonly`, `core`, `full`) already landed on `dev` (#667).
2. **Hard exception — learned memories must survive `memory upgrade`:**
   - Any user running the existing TS/Bun `musememory` (`v3.x` / `v4.x`) must be able to run `memory upgrade` once to replace the entire application with the native Blood binary **without losing any learned memory, provenance chain, constraint, user profile, case file, anchor, or POSIX ACL mask**.
   - Full contract: [UPGRADE-CONTRACT.md](./UPGRADE-CONTRACT.md).
3. **Storage redesign evaluated cleanly:**
   - Replacing plain per-entry YAML/Markdown files and classic SQLite is explicitly in scope for the forward-only port (provided the one-time `memory upgrade` importer reads every existing `.memory/` store read-only into the new engine with a verified backup).
   - Research & recommendation: [STORAGE-RESEARCH.md](./STORAGE-RESEARCH.md).
4. **Effect-enforced safety:**
   - Architecture & typed-effects map: [ARCHITECTURE.md](./ARCHITECTURE.md).

## Phase 0 Go / No-Go Spike Checklist

Run once `blood` is installed (`~/.blood/bin/blood`):

- [ ] Verify `blood --version` and `blood new` / `blood test` / `blood run` on Linux x86_64.
- [ ] **Storage spike:** Open an existing `v11` `.memory/memory.db` and benchmark chosen backend (`bsqlite` vs `libsqlite3` FFI vs `Turso`/Rust FFI vs `redb`/`LanceDB` — see [STORAGE-RESEARCH.md](./STORAGE-RESEARCH.md)).
- [ ] **POSIX ACL spike:** Confirm directory/file creation preserves `default:mask::rwx` and `user:<peer>:rwx` without calling `chmod` on ACL-managed paths.
- [ ] **Crypto boundary spike:** Benchmark SHA-256 + Ed25519 + AEAD enclave encryption behind a single `Crypto` effect (native vs audited C/Rust FFI).
- [ ] **MCP stdio spike:** Implement `initialize`, `tools/list` (12 lean tools), and `tools/call` for `memory_context(action="session")` and pass an end-to-end round-trip with an MCP client.
- [ ] **Upgrade spike:** Run `memory upgrade` from a simulated TS `v3.7.1` install containing a populated `v11` `.memory/` store, verify atomic binary swap + zero-loss learned-memory import + rollback on checksum/migration failure.

## Roadmap After Phase 0

| Phase | Scope | Exit Gate |
| :--- | :--- | :--- |
| **Phase 0** | Toolchain setup + 5 spikes above | All spikes pass (or FFI boundary locked) |
| **Phase 1** | `core`, `security` (Vibeguard + fencing + ACLs), `storage` (+ one-way `v11` importer) | Golden corpus parity + zero-loss import test |
| **Phase 2** | `retrieval` (hybrid + explain + abstention + focus/shared-budget), `cognition`, `context` | `recall@5 >= 0.944`, 0 distractor violations, `std.Tape` property tests |
| **Phase 3** | `mcp` (12 lean tools, stdio + Streamable HTTP), `cli` (`upgrade`, `doctor`, `connect`), `server` | All 12 tools + 3 profiles + 52 agent connectors verified |
| **Phase 4** | Per-platform binary packaging, npm thin launcher, signed releases, `memory upgrade` E2E | Clean TS → Blood cutover on real dogfood stores |

## Installing Blood (Requires Manual Approval)

Because installing Blood pipes a remote script (`curl -fsSL https://blood-lang.org/install.sh | sh`) and writes under `~/.blood`, it must be approved before execution:

```bash
# Inspect first if desired, then install to ~/.blood:
curl -fsSL https://blood-lang.org/install.sh | sh
export PATH="$HOME/.blood/bin:$PATH"
blood --version
```

*Rollback:* `rm -rf ~/.blood` and remove the `PATH` export.

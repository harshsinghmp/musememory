# 🤝 v4 Handoff — Wave 2, T-501 & Remaining Backlog

> **Date**: 2026-12-06
> **Branch**: `dev` @ `3db4dfd` (squash merge of PR #628; prior Wave 2 merge `363f401`)
> **Status**: Wave 2 and T-501 **LANDED** — 7/7 checks on both PRs, `bun run check:landed` on `dev` → LANDED.
> **Product baseline**: `v3.6.0` (package `musememory`, zero-daemon SQLite + YAML mirror).

---

## 1. Completed vs Blocked

- **`T-501` (Global CLI SQLite bind crash — `DONE`, landed via #628)**:
  - Root cause: `node:sqlite` rejects `undefined` parameters, and legacy YAML mirrors missing a string `id` reached `recordAccess -> getMemoryById`; a stale global install also carried the old `list()` sweep.
  - Fixed scalar-key SQLite readers, YAML mirror parsing, access telemetry, read/reconciliation paths, wikilinks, the retrieval engine, and MCP ID validation. Added `test/global_cli_bind.test.ts` (3 pass / 137 assertions) covering non-string/empty IDs, malformed YAML in a fresh temp store, a copied store, and the built `dist/index.js` under Node CLI + MCP stdio.
  - CI now pins Node 24 and reruns the regression after Build, so the `node:sqlite` path is exercised on every PR. Full gate: 2,096 pass / 0 fail / 12,275 assertions / 309 files.

- **`T-513` (Opt-in LLM adapter — `DONE`, landed via #627)**:
  - Added `intelligence.llm` settings (`url`, `model`, `apiKeyEnv`, `timeoutMs`, `maxTokens`, `temperature`) and `validateLlmUrl` SSRF defense in `src/settings/schema.ts`.
  - Implemented `src/intelligence/llm.ts` (OpenAI-compatible `/chat/completions`, no vendor SDK, `AbortController` timeout, 1 MiB response cap, API key redaction, tool-call rejection) and `src/intelligence/workflows.ts`.
  - Added `memory ask <question> [--context N] [--json] [--model <id>]` (read-only retrieval via `queryContext(..., { recordAccess: false })`, fenced `<muse-memory>` context, verified `[id]` citations, zero writes, zero network when unconfigured).
  - Added deterministic `memory daily-summary [--date] [--json]` with optional `--llm` synthesis, `--llm` support on `memory distill`, and read-only advisory `memory conflicts --llm`.
  - Added `docs/llm-adapter.md`, ADR-017 in `.agents/context/decisions.md`, and `test/llm_adapter.test.ts` (11 pass / 0 fail, including refused redirects).

- **`T-511` (Hybrid Rust native core Phase 1 — scaffold landed via #627; ticket `BLOCKED` on missing local Rust toolchain)**:
  - Added `crates/muse-core` (`cdylib` + `staticlib`, pure `std` Rust) implementing `muse_cosine_topk`, `muse_sha256`, and Phase 1b `muse_scan_secrets`.
  - Added `src/native/index.ts` (`bun:ffi` `dlopen` returning `null` when absent + pure-TS fallback) and gated `retrieval.nativeAcceleration` integration in `src/vector.ts`.
  - Added `scripts/build-native.ts`, `package.json` `native:build` / `native:test`, `.github/workflows/native.yml` (Ubuntu/macOS/Windows matrix), `docs/native-core.md`, ADR-018, and `test/native_core.test.ts` (6 pass / 0 fail).
  - **Exact local blocker**: `cargo --version` is missing locally, so `bun run native:build` exits `1` (`Cannot run 'cargo build --release --manifest-path crates/muse-core/Cargo.toml'`). Native parity is verified by `.github/workflows/native.yml` in CI, which passed `cargo test` and FFI parity on Ubuntu, macOS, and Windows for head `f71ef57`.

- **`T-512` (Project-selector Phase 1 — `DONE`, landed via #627; Phase 2 Tauri widget queued)**:
  - Added `memory projects list|add|remove|open` (`src/projects/registry.ts`, `src/cli/projects.ts`) backed by `~/.config/musememory/projects.json`, discovering `~/.memory` and current `.memory` via bounded scan without whole-home crawl or direct `.memory` writes.
  - Covered by `test/projects_registry.test.ts` (2 pass / 0 fail).

---

## 2. Next Up (Open Backlog)

1. **Next code wave**: `T-502`–`T-510` in register order; the P0 `T-501` bind crash is closed.
2. **Toolchain follow-ups**: install Rust to close `T-511` locally (`bun run native:build` then parity) and unblock `T-512` Phase 2 (Tauri 2 tray/popover widget). CI parity is already green on all three operating systems.

## 3. Landing Evidence

- PR #627: 7/7 checks passed on `f71ef57`; squash-merged to `dev` as `363f401`.
- PR #628: 7/7 checks passed on `4a1483d`; squash-merged to `dev` as `3db4dfd`.
- `bun run check:landed` on `dev`: `HEAD 3db4dfd is an ancestor of origin/dev`; no unpushed commits.
- **Global install caveat**: `/home/harsh/.bun/install/global/node_modules/musememory` still carries an October build; reinstall it to pick up the T-501 fix.

---

## 4. Invariants

- Never touch `.memory/**` or delete `docs/reviews/`.
- Never `git add -A`; stage explicit paths only.
- Never claim work is landed before merging to `dev` and running `bun run check:landed`.

# 🤝 Wave 2 Handoff — Opt-In LLM Adapter, Rust Native Core Scaffold & Project Registry

> **Date**: 2026-12-06
> **Branch**: `feat/v4-llm-native-adapter` (off `dev` @ `f4a512f`)
> **Status**: Wave 2 complete locally; PR opened against `dev` (awaiting review/merge before `bun run check:landed`).
> **Product baseline**: `v3.6.0` (package `musememory`, zero-daemon SQLite + YAML mirror).

---

## 1. Completed vs Blocked in Wave 2

- **`T-513` (Opt-in LLM adapter — `DONE` local, PR pending)**:
  - Added `intelligence.llm` settings (`url`, `model`, `apiKeyEnv`, `timeoutMs`, `maxTokens`, `temperature`) and `validateLlmUrl` SSRF defense in `src/settings/schema.ts`.
  - Implemented `src/intelligence/llm.ts` (OpenAI-compatible `/chat/completions`, no vendor SDK, `AbortController` timeout, 1 MiB response cap, API key redaction, tool-call rejection) and `src/intelligence/workflows.ts`.
  - Added `memory ask <question> [--context N] [--json] [--model <id>]` (read-only retrieval via `queryContext(..., { recordAccess: false })`, fenced `<muse-memory>` context, verified `[id]` citations, zero writes, zero network when unconfigured).
  - Added deterministic `memory daily-summary [--date] [--json]` with optional `--llm` synthesis, `--llm` support on `memory distill`, and read-only advisory `memory conflicts --llm`.
  - Added `docs/llm-adapter.md`, ADR-017 in `.agents/context/decisions.md`, and `test/llm_adapter.test.ts` (11 pass / 0 fail, including refused redirects).

- **`T-511` (Hybrid Rust native core Phase 1 — `BLOCKED` on missing local Rust toolchain)**:
  - Added `crates/muse-core` (`cdylib` + `staticlib`, pure `std` Rust) implementing `muse_cosine_topk`, `muse_sha256`, and Phase 1b `muse_scan_secrets`.
  - Added `src/native/index.ts` (`bun:ffi` `dlopen` returning `null` when absent + pure-TS fallback) and gated `retrieval.nativeAcceleration` integration in `src/vector.ts`.
  - Added `scripts/build-native.ts`, `package.json` `native:build` / `native:test`, `.github/workflows/native.yml` (Ubuntu/macOS/Windows matrix), `docs/native-core.md`, ADR-018, and `test/native_core.test.ts` (6 pass / 0 fail).
  - **Exact local blocker**: `cargo --version` is missing locally, so `bun run native:build` exits `1` (`Cannot run 'cargo build --release --manifest-path crates/muse-core/Cargo.toml'`). Native parity is verified by `.github/workflows/native.yml` in CI.

- **`T-512` (Project-selector Phase 1 — `DONE` local, PR pending; Phase 2 Tauri widget queued)**:
  - Added `memory projects list|add|remove|open` (`src/projects/registry.ts`, `src/cli/projects.ts`) backed by `~/.config/musememory/projects.json`, discovering `~/.memory` and current `.memory` via bounded scan without whole-home crawl or direct `.memory` writes.
  - Covered by `test/projects_registry.test.ts` (2 pass / 0 fail).

---

## 2. Next Up (Wave 3 & Open Backlog)

1. **Wave 3 Review & Integration**:
   - Review Wave 2 PR against `.agents/artifacts/2026-12-06-v4-orchestration-brief.md` and observe `.github/workflows/native.yml` matrix pass on CI.
   - Merge to `dev` and run `bun run check:landed`.
2. **Remaining Backlog**:
   - `T-501` (P0 global CLI SQLite bind crash) and `T-502`–`T-510` in `.agents/context/ticket-plan.md`.
   - `T-512` Phase 2 (Tauri 2 tray/popover widget) once Rust toolchain is available.

---

## 3. Invariants

- Never touch `.memory/**` or delete `docs/reviews/`.
- Never `git add -A`; stage explicit paths only.
- Never claim work is landed before merging to `dev` and running `bun run check:landed`.

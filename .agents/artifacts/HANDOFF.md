# 🤝 Wave 1 Handoff — v4 Cleanup, Register Refresh, Docker & Attribution Ledger

> **Date**: 2026-12-06
> **Branch**: `chore/v4-ticket-refresh-cleanup` (off `dev` @ `ec466f7`)
> **Status**: Wave 1 complete locally; PR opened against `dev` (awaiting review/merge before `bun run check:landed`).
> **Product baseline**: `v3.6.0` (package `musememory`, zero-daemon SQLite + YAML mirror).

---

## 1. Completed in Wave 1

- **`T-515` (Archive & Root Cleanup)**:
  - Archived completed Wave 23–27 artifacts, debt ledgers, gauntlet packets, handoffs, and `MISSING_RECEIPTS_REPORT.md` to `.agents/archive/artifacts-2026-12-06/` with index `README.md`.
  - Archived completed October 2026 research briefs, teardowns, four `deep-research-*.md` files, and `docs/sow-memai-parity.md` to `.agents/archive/research-2026-12-06/` with index `README.md` (recording `SOW-101`–`SOW-106` dispositions).
  - Archived completed implementation plans to `.agents/archive/plans-2026-12-06/` with index `README.md`, and archived the historical 751-line ticket register to `.agents/archive/ticket-plan-r17-r18-2026-10-14.md`.
  - Added `.agents/goals/README.md`, `.agents/plans/README.md`, and `.agents/research/README.md`; cleaned `.codegraph/`, `.commandcode/`, `.crush/`, `.docs.hash`, `dist/`, and empty `.worktrees/`.
  - Preserved `.memory/**`, Syncthing metadata (`.stfolder`, `.stignore`, `.stversions`), `node_modules/`, and untracked `docs/reviews/`.

- **`T-516` (Competition-Attribution Ledger & Scrub)**:
  - Designated [`docs/research/musememory-comparison.html`](../../docs/research/musememory-comparison.html) as the sole competition-attribution ledger with the canonical HTML comment immediately after `<!DOCTYPE html>`.
  - Replaced attribution/competitor comments across `src/` with neutral mechanism descriptions and scrubbed competitor names from active docs, `README.md`, `apps/website/src/pages/docs.astro`, and `.agents/context/`.
  - Preserved functional interoperability identifiers (`src/migrator/*`, `src/agents/registry.ts`, `src/settings/defaults.ts` `allowedProviders`, `src/harness/*`) and `CHANGELOG.md` history.
  - Added `scripts/check-attribution.ts` and `bun run attribution:check`.

- **`T-514` (Docker Runtime & Compose Refresh)**:
  - Rewrote `Dockerfile` as a multi-stage `builder` / `prod-deps` / `runtime` build (no `bun test` or `tsc --noEmit` in image build, production dependencies only, non-root `muse` UID `10001`, `MEMORY_DIR=/data/.memory`, `ENTRYPOINT ["bun", "/app/dist/index.js"]`, `CMD ["mcp"]`).
  - Updated `docker-compose.yml` to mount `./.memory:/data/.memory` with `MEMORY_DIR=/data/.memory` (no `MUSE_HOME`), keeping `stdin_open`/`tty` and `command: ["mcp"]`.
  - Added `.dockerignore`, `test/dockerfile_contract.test.ts`, and corrected Docker sections in `README.md` and `docs/team-getting-started.md`.

- **v4 Register & Context Refresh**:
  - Replaced `.agents/context/ticket-plan.md` with the precise v4 register (`T-501`–`T-516`, plus deferred `SOW-101`–`SOW-106` dispositions).
  - Updated `.agents/context/current.md`, `index.md`, `roadmap.md`, `decisions.md`, and `CHANGELOG.md` (`[Unreleased]`).

---

## 2. Next Up (Wave 2 & Open Backlog)

1. **Wave 2 (`feat/v4-llm-native-adapter`, isolated worktree off `dev`)**:
   - **`T-513` (Opt-in LLM adapter)**: `intelligence.llm` settings, SSRF-validated `src/intelligence/llm.ts`, `memory ask`, `--llm` flags on `distill`/`daily-summary`/`conflicts`, tests, `docs/llm-adapter.md`, decision record.
   - **`T-511` (Hybrid Rust native core, phase 1)**: `crates/muse-core` C ABI + `src/native/index.ts` `bun:ffi` facade + pure-TS fallback + `.github/workflows/native.yml` + `docs/native-core.md`. Note: `cargo`/`rustc` are not installed locally — keep `T-511` marked `BLOCKED` on local toolchain unless built in CI; never fake native parity receipts.
   - **`T-512` (Project-selector widget, phase 1)**: `memory projects list|add|remove|open` if time permits.
2. **Wave 1 Code (`T-501`) & Remaining Backlog (`T-502`–`T-510`)**:
   - Prioritize `T-501` (P0 global CLI SQLite bind crash in `recordAccess -> getMemoryById`) on its own branch off `dev`.

---

## 3. Invariants for Next Worker

- Never touch `.memory/**` or delete `docs/reviews/`.
- Never `git add -A`; stage explicit paths only.
- Run `bun run claims:generate` after any CLI/MCP/test-file change before running the gates (`bun test --timeout 20000`, `bunx tsc --noEmit`, `bun run build`, `bun run docs:check`, `bun run claims:check`, `bun run cli:check`, `bun run changelog:check`, `bun run attribution:check`).
- Do not claim work is landed before merging to `dev` and running `bun run check:landed`.

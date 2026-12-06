# 🤝 v4 Handoff — Waves A–C, Wave 2, T-501 & Remaining Backlog

> **Date**: 2026-12-06
> **Branch**: `dev` @ `27afe19` (squash merge of PR #632; prior merges `d9ba4c0`, `2873210`, `702a400`, `67be81a`, `879ae1d`, `3db4dfd`, `363f401`)
> **Status**: Waves A–C, Wave 2, T-501, and T-512 Phase 2 **LANDED** — 8/8 checks on PR #632, `bun run check:landed` on `dev` → LANDED.
> **Product baseline**: `v3.6.0` (package `musememory`, zero-daemon SQLite + YAML mirror).

---

## 1. Completed vs Blocked

- **`T-502` / `T-503` / `T-504` (Wave A — `DONE`, landed via #629)**:
  - T-502: adversarial exposure axes (`stale_exposure`, `poison_exposure`, `foreign_exposure`), `retrieved_tokens`, seeded bootstrap CIs, paired baseline deltas, and per-axis `must_not_return` markers. Clean fixture = 0; each adversarial marker trips only its axis. Fixtures in `test/fixtures/adversarial/fixtures.json`; frozen corpus hash untouched.
  - T-503: verification finding — the 20x/200 candidate pool was already on the gate path, so no production change and no lowered constants. `test/t503_prefilter_pool.test.ts` pins 100-newer-vs-5-older retrieval under `as_of`, status, and hybrid paths.
  - T-504: `#` query sanitization preserving `C#`/`F#`, `--expired` / `include_expired` with `[EXPIRED]` labels, and historical `--as-of` reconstruction across filtering, scoring, CLI, and MCP.
  - Full gate: 2,104 pass / 0 fail / 12,400 assertions / 311 files. Review fixed two T-504 test bugs and three invalid `MemoryType` fixtures in T-503.

- **`T-505` / `T-506` (Wave B — `DONE`, landed via #630)**:
  - T-505: `src/okf.ts` plus `memory export --okf <dir> [--split auto|file|type]` and `memory migrate okf <dir> [--dry-run]`; `<type>/<slug>.md` with stacked `<type>.md` above 50 entries, bijective `<!-- okf-entry -->` escaping, `x_muse` metadata round-trip, auxiliary `daily-summaries/`, `sessions/`, and `metrics/overview.md`, and a bounded import (50 MB/file, 64 MB/bundle, 10k files, depth 32, symlink/traversal fail-closed, schema validation, Vibeguard scan, zero-write dry-run).
  - T-506: `confidence_below` and `provenance` matchers, `conservative`/`balanced`/`aggressive` presets, deterministic YAML serialization, policy diffing, `memory policy show`, and `memory policy apply-preset <name> [--dry-run]`, with pinned entries and timeless constraints unconditionally exempt.
  - Full gate: 2,116 pass / 0 fail / 14,050 assertions / 313 files. Review fix made `propose()` confidence typed and persisted, with a write-time `confidence_below` regression test.

- **`T-507` / `T-508` / `T-509` / `T-510` (Wave C — `DONE`, landed via #631)**:
  - T-507: monotonic audit `seq` + `getAuditReceipts`, shared `src/retrieval/receipts.ts`, additive `content_hash`/`audit_seq`/optional `merkle_proof` on MCP and CLI hits, and `memory restore --from-mirror [--json]` that repairs only missing DB/index rows, never overwrites intact rows, respects tombstones, fails loud per corrupt YAML, and re-enforces `0600`/`0700`.
  - T-508: `UserPromptSubmit` recall in a fenced `<memory-context>` block (markup stripped, secrets redacted, trivial prompts skipped); `autoSave: true | false | "pending"` with `MUSE_AUTO_SAVE=0` as an unoverrideable kill switch, `pending`/`false` blocking PostToolUse/Stop auto-save, TTY-only `memory hooks consent`, and MCP `memory_settings_set` rejection of `autoSave: true`.
  - T-509: `hooks.postToolUseNarration` (default `false`) emits one `systemMessage` line per 10 s TTL via an atomic `0600` lockfile, fail-open, Vibeguard-scrubbed.
  - T-510: `src/observability/bridge.ts` (`ingestTraceSpans`) and `memory traces ingest [--file] [--json]` classify error/slow/costly spans into deduplicated `failure` memories keyed by `sig=sha256(signature)`, reinforce confidence on repeats, skip tombstones, and block secrets before persistence; `memory daily-summary` stays deterministic with deterministic `collectLoops` tie-breaking.
  - Full gate: 2,134 pass / 0 fail / 14,213 assertions / 317 files; typecheck, build, docs, claims, CLI, changelog, attribution, and the retrieval benchmark green.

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

- **`T-511` (Hybrid Rust native core Phase 1 — `DONE`, landed via #627, local parity verified 2026-12-06)**:
  - Added `crates/muse-core` (`cdylib` + `staticlib`, pure `std` Rust) implementing `muse_cosine_topk`, `muse_sha256`, and Phase 1b `muse_scan_secrets`.
  - Added `src/native/index.ts` (`bun:ffi` `dlopen` returning `null` when absent + pure-TS fallback) and gated `retrieval.nativeAcceleration` integration in `src/vector.ts`.
  - Added `scripts/build-native.ts`, `package.json` `native:build` / `native:test`, `.github/workflows/native.yml` (Ubuntu/macOS/Windows matrix), `docs/native-core.md`, ADR-018, and `test/native_core.test.ts` (6 pass / 0 fail).
  - **Local parity (2026-12-06)**: user-approved rustup install brought cargo/rustc `1.100.1`; `bun run native:build` produced `dist/native/linux-x64/libmuse_core.so`, `bun run native:test` passed `6 pass / 0 fail / 58 assertions`, and the `10k×256 top-10` benchmark measured TS 37.60 ms vs native 4.86 ms (**7.74×**). Native parity is also verified by `.github/workflows/native.yml` on Ubuntu, macOS, and Windows for head `f71ef57`.

- **`T-512` (Project-selector widget — `DONE`, Phase 1 via #627; Phase 2 landed via #632)**:
  - Phase 1: `memory projects list|add|remove|open` (`src/projects/registry.ts`, `src/cli/projects.ts`) backed by `~/.config/musememory/projects.json`, discovering `~/.memory` and current `.memory` via bounded scan without whole-home crawl or direct `.memory` writes. Covered by `test/projects_registry.test.ts` (2 pass / 0 fail).
  - Phase 2 (PR #632, head `3ba266a`, squash `27afe19`): Tauri 2 tray/popover widget in `apps/widget` (static `ui/` + `src-tauri/`), tray with window fallback, read-only registry/status/count inspection (symlink-safe), `MUSE_BIN` → `musememory` → `memory` resolution with argv-only spawning, single Studio child per app with teardown on Stop/Quit/Exit, `memory studio --port 0` ephemeral-port support (`src/cli/ecosystem.ts`, `test/ui.test.ts`), `--self-test` JSON oracle, `apps/widget/scripts/qa-linux.sh`, `.github/workflows/widget.yml`, and README/CHANGELOG docs.
  - Final gate on `3ba266a`: 8/8 CI checks; `2135 pass / 0 fail / 14256 assertions / 317 files`; typecheck/build/docs/claims/CLI/changelog/attribution green; `10 pass / 0 fail` Rust tests; release binary `4,919,600` bytes (`4.69 MiB`), `--version` startup `58 ms`, `--self-test` HTTP `200` + `0` orphans, 5 s Xvfb GUI launch/close smoke. Review fix `3ba266a`: browser-handoff failure is a warning after Studio starts, not a launch failure, guarded by a loopback-URL test.

---

## 2. Next Up (Open Backlog)

1. **Global install**: refreshed 2026-12-06 with `bun add -g musememory@file:/home/harsh/projects/github/musememory`; `memory current get`, `memory search "auth token"`, and `memory context "session orientation"` exit 0 with no SQLite bind errors. Known caveat: bun symlinks `dist/index.js` and `package.json` back to this checkout.
2. **Backlog**: no unstarted code tickets remain in the v4 register; new work requires a fresh register entry.

## 3. Landing Evidence

- PR #627: 7/7 checks passed on `f71ef57`; squash-merged to `dev` as `363f401`.
- PR #628: 7/7 checks passed on `4a1483d`; squash-merged to `dev` as `3db4dfd`.
- PR #629: 7/7 checks passed on `18261ba`; squash-merged to `dev` as `67be81a`.
- PR #630: 7/7 checks passed on `ab0c873`; squash-merged to `dev` as `2873210`.
- PR #631: 7/7 checks passed on `6caa607`; squash-merged to `dev` as `d9ba4c0`.
- PR #632: 8/8 checks passed on `3ba266a` (review fix); squash-merged to `dev` as `27afe19`.
- `bun run check:landed` on `dev`: `HEAD 27afe19 is an ancestor of origin/dev`; no unpushed commits.
- **Global install**: refreshed from this checkout on 2026-12-06; bun symlinks `dist/index.js` and `package.json` back to the repo.

---

## 4. Invariants

- Never touch `.memory/**` or delete `docs/reviews/`.
- Never `git add -A`; stage explicit paths only.
- Never claim work is landed before merging to `dev` and running `bun run check:landed`.

# 🤝 v4 Handoff — Waves A–C, Wave 2, T-501 & Remaining Backlog

> **Date**: 2026-12-06
> **Branch**: `dev` @ `d9ba4c0` (squash merge of PR #631; prior merges `2873210`, `702a400`, `67be81a`, `879ae1d`, `3db4dfd`, `363f401`)
> **Status**: Waves A–C, Wave 2, and T-501 **LANDED** — 7/7 checks on every PR, `bun run check:landed` on `dev` → LANDED.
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

- **`T-512` (Project-selector Phase 1 — `DONE`, landed via #627; Phase 2 Tauri widget queued)**:
  - Added `memory projects list|add|remove|open` (`src/projects/registry.ts`, `src/cli/projects.ts`) backed by `~/.config/musememory/projects.json`, discovering `~/.memory` and current `.memory` via bounded scan without whole-home crawl or direct `.memory` writes.
  - Covered by `test/projects_registry.test.ts` (2 pass / 0 fail).

---

## 2. Next Up (Open Backlog)

1. **T-512 Phase 2 (tray/popover widget)**: Rust is installed and T-511 is closed locally; the remaining prerequisite is the Tauri 2 Linux system stack (`libwebkit2gtk-4.1-dev`, GTK3, appindicator, librsvg, patchelf), which needs a working sudo credential. Build the widget in a new wave once the packages are present.
2. **Global install refresh**: reinstall the global `musememory` package so `/home/harsh/.bun/install/global/node_modules/musememory` stops carrying the October build.
3. **Backlog**: no unstarted code tickets remain in the v4 register; new work requires a fresh register entry.

## 3. Landing Evidence

- PR #627: 7/7 checks passed on `f71ef57`; squash-merged to `dev` as `363f401`.
- PR #628: 7/7 checks passed on `4a1483d`; squash-merged to `dev` as `3db4dfd`.
- PR #629: 7/7 checks passed on `18261ba`; squash-merged to `dev` as `67be81a`.
- PR #630: 7/7 checks passed on `ab0c873`; squash-merged to `dev` as `2873210`.
- PR #631: 7/7 checks passed on `6caa607`; squash-merged to `dev` as `d9ba4c0`.
- `bun run check:landed` on `dev`: `HEAD d9ba4c0 is an ancestor of origin/dev`; no unpushed commits.
- **Global install caveat**: `/home/harsh/.bun/install/global/node_modules/musememory` still carries an October build; reinstall it to pick up the T-501 fix.

---

## 4. Invariants

- Never touch `.memory/**` or delete `docs/reviews/`.
- Never `git add -A`; stage explicit paths only.
- Never claim work is landed before merging to `dev` and running `bun run check:landed`.
